import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from './db.ts';
import { badRequest, notFound } from './lib/http.ts';
import { now } from './lib/ids.ts';
import { studySwitched } from './modules/scriptorium/study/state.ts';

/**
 * Pictures and sound for cards.
 *
 * Content-addressed: the id IS the sha256 of the bytes. The same photo uploaded
 * from two iPads is stored once, an id can be cached forever because it can
 * never mean different bytes, and the export can name a file after what it
 * provably contains.
 *
 * The uploader's filename is kept for display and is NEVER part of a path.
 * A path is always `<sha256>.<ext>` where ext is derived from an allow-listed
 * mime type — so a file called `../../.ssh/authorized_keys` is just a label.
 * (ISC-80)
 */

export const MEDIA_DIR = process.env.BURROW_MEDIA ?? join(import.meta.dir, '..', 'var', 'media');

export type MediaType = { kind: 'image' | 'audio'; mime: string; ext: string };

/**
 * What kind of file this ACTUALLY is, read from its own first bytes.
 *
 * `File.type` is not evidence. Bun's multipart parser sniffs the content and
 * then FALLS BACK TO THE FILENAME EXTENSION, so a shell script uploaded as
 * `payload.png` arrives claiming `image/png` — measured 2026-07-27. Trusting it
 * would let the filename decide what is allowed, which is the precise thing
 * ISC-80 forbids. The magic number is the only thing here that cannot lie.
 *
 * SVG is deliberately absent: it is the one image format that is really a
 * document, it can carry `<script>`, and nobody makes a flashcard out of one.
 */
export function classifyMedia(b: Uint8Array): MediaType | null {
  const at = (i: number, ...sig: number[]) => sig.every((v, k) => b[i + k] === v);
  const ascii = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));

  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { kind: 'image', mime: 'image/png', ext: 'png' };
  if (at(0, 0xff, 0xd8, 0xff)) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
  if (ascii(0, 'GIF8')) return { kind: 'image', mime: 'image/gif', ext: 'gif' };
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return { kind: 'image', mime: 'image/webp', ext: 'webp' };

  if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) return { kind: 'audio', mime: 'audio/wav', ext: 'wav' };
  if (ascii(0, 'OggS')) return { kind: 'audio', mime: 'audio/ogg', ext: 'ogg' };
  if (ascii(0, 'ID3') || at(0, 0xff, 0xfb) || at(0, 0xff, 0xf3) || at(0, 0xff, 0xf2)) {
    return { kind: 'audio', mime: 'audio/mpeg', ext: 'mp3' };
  }
  if (ascii(4, 'ftyp')) {
    // Brands are 4 bytes and space-padded on disk — 'M4A ' is what an encoder actually
    // writes, so the brand must be trimmed before matching (bit Leo's iPad, 2026-08-20).
    const brand = String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!).trim();
    if (/^(M4A|M4B|mp42|isom|iso2|iso4|iso5|iso6|mp41|3gp4)$/.test(brand)) {
      return { kind: 'audio', mime: 'audio/mp4', ext: 'm4a' };
    }
  }
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return { kind: 'audio', mime: 'audio/webm', ext: 'webm' };

  // An unclassified upload reads as a plain refusal to the family; the journal keeps the
  // evidence so the NEXT mystery encoder is a one-look diagnosis instead of a guess.
  console.warn(
    'classifyMedia: unrecognized header',
    [...b.slice(0, 16)].map((x) => x.toString(16).padStart(2, '0')).join(' '),
  );
  return null;
}

const MAX_BYTES = 20 * 1024 * 1024;

export type MediaRow = {
  id: string;
  kind: 'image' | 'audio';
  mime: string;
  ext: string;
  bytes: number;
  original: string | null;
  uploaded_by: string | null;
  created_at: string;
};

export function mediaPath(row: Pick<MediaRow, 'id' | 'ext'>, dir = MEDIA_DIR): string {
  return join(dir, `${row.id}.${row.ext}`);
}

export async function storeMedia(
  db: DB,
  file: File,
  uploadedBy: string | null,
): Promise<MediaRow> {
  if (file.size > MAX_BYTES) throw badRequest('that file is too big — 20 MB is the limit');

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0) throw badRequest('that file is empty');

  // The bytes decide, not the upload's claim about itself.
  const spec = classifyMedia(bytes);
  if (!spec) throw badRequest("that isn't a picture or a sound I recognise");

  const id = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  const row: MediaRow = {
    id,
    kind: spec.kind,
    mime: spec.mime,
    ext: spec.ext,
    bytes: bytes.byteLength,
    // Display only. Stripped of any path so it cannot be mistaken for one.
    original: (file.name || '').split(/[\\/]/).pop()?.slice(0, 120) ?? null,
    uploaded_by: uploadedBy,
    created_at: now(),
  };

  mkdirSync(MEDIA_DIR, { recursive: true });
  const target = mediaPath(row);
  if (!existsSync(target)) writeFileSync(target, bytes);

  db.query(
    `INSERT INTO media (id, kind, mime, ext, bytes, original, uploaded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
  ).run(row.id, row.kind, row.mime, row.ext, row.bytes, row.original, row.uploaded_by, row.created_at);

  return db.query<MediaRow, [string]>('SELECT * FROM media WHERE id = ?').get(id)!;
}

export function getMedia(db: DB, id: string): { row: MediaRow; bytes: Buffer } {
  // Look the id up in the database rather than trusting it as a path fragment —
  // an id that is not a row never reaches the filesystem at all.
  const row = db.query<MediaRow, [string]>('SELECT * FROM media WHERE id = ?').get(id);
  if (!row) throw notFound('no such file');
  const path = mediaPath(row);
  if (!existsSync(path)) throw notFound('that file is missing from disk');
  return { row, bytes: readFileSync(path) };
}

/**
 * Rebuild the media table, and the files, from an export directory.
 *
 * An export carries the bytes named by their own sha256 — but nothing rebuilt
 * the ROW describing them, so a restored library had every picture sitting on
 * disk and no record that any of them existed. The export's own test proved the
 * file was present and never asked whether a restored note could find it.
 *
 * The type is re-sniffed from the bytes rather than read off the filename, for
 * exactly the reason it is on upload: a filename is not evidence. That also
 * means an export someone has tampered with cannot smuggle in a file type this
 * app would have refused. The id is re-derived and checked too — the id IS the
 * hash, so a name that disagrees with its own content is not our file.
 */
export function restoreMediaFrom(db: DB, dir: string, mediaDir = MEDIA_DIR): number {
  if (!existsSync(dir)) return 0;
  mkdirSync(mediaDir, { recursive: true });

  let restored = 0;
  for (const name of readdirSync(dir)) {
    const bytes = readFileSync(join(dir, name));
    const type = classifyMedia(new Uint8Array(bytes.subarray(0, 32)));
    if (!type) continue;

    const id = name.replace(/\.[^.]+$/, '');
    if (id !== new Bun.CryptoHasher('sha256').update(bytes).digest('hex')) continue;

    db.query(
      `INSERT INTO media (id, kind, mime, ext, bytes, original, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?) ON CONFLICT(id) DO NOTHING`,
    ).run(id, type.kind, type.mime, type.ext, bytes.length, now());

    writeFileSync(join(mediaDir, `${id}.${type.ext}`), bytes);
    restored++;
  }
  return restored;
}

export function referencedMedia(db: DB, mods?: readonly { id: string }[]): string[] {
  const active = mods ? new Set(mods.map(({ id }) => id)) : null;
  const tables = new Set(
    db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map(({ name }) => name),
  );
  const ids = new Set<string>();
  if ((!active || active.has('scriptorium')) && tables.has('notes')) {
    const rows = db
      .query<{ media: string | null }, []>('SELECT media FROM notes WHERE media IS NOT NULL')
      .all();
    for (const r of rows) {
      try {
        const m = JSON.parse(r.media!) as Record<string, { image?: string; audio?: string }>;
        for (const slot of Object.values(m)) {
          if (slot?.image) ids.add(slot.image);
          if (slot?.audio) ids.add(slot.audio);
        }
      } catch {
        /* a malformed row must not take the export down */
      }
    }
  }
  if ((!active || active.has('scriptorium')) && tables.has('draft_sets')) {
    const drafts = db
      .query<{ payload: string }, []>('SELECT payload FROM draft_sets')
      .all();
    for (const draft of drafts) {
      try {
        const payload = JSON.parse(draft.payload) as {
          illustration_media_id?: unknown;
        };
        if (
          typeof payload.illustration_media_id === 'string' &&
          payload.illustration_media_id
        ) {
          ids.add(payload.illustration_media_id);
        }
      } catch {
        /* a malformed draft must not take the rest of the export down */
      }
    }
  }
  // The second card store's pictures and recordings (ISC-48), from
  // its own list of what each note names. Read only once the switch marker
  // exists, like the rest of that store, so the export before it is unchanged.
  if ((!active || active.has('scriptorium')) && tables.has('scriptorium_note_media') && studySwitched(db)) {
    const rows = db
      .query<{ media_id: string }, []>('SELECT DISTINCT media_id FROM scriptorium_note_media')
      .all();
    for (const r of rows) ids.add(r.media_id);
  }
  if ((!active || active.has('school')) && tables.has('school_narrations')) {
    const narrations = db
      .query<{ media_id: string }, []>(
        'SELECT media_id FROM school_narrations WHERE media_id IS NOT NULL',
      )
      .all();
    for (const narration of narrations) ids.add(narration.media_id);
  }
  if ((!active || active.has('owlery')) && tables.has('owlery_letters')) {
    const letters = db
      .query<{ voice_media_id: string }, []>(
        'SELECT voice_media_id FROM owlery_letters WHERE voice_media_id IS NOT NULL',
      )
      .all();
    for (const letter of letters) ids.add(letter.voice_media_id);
  }
  if ((!active || active.has('map')) && tables.has('map_plans')) {
    const plans = db
      .query<{ picture_media_id: string; ink_media_id: string }, []>('SELECT picture_media_id, ink_media_id FROM map_plans')
      .all();
    for (const plan of plans) ids.add(plan.picture_media_id).add(plan.ink_media_id);
  }
  return [...ids];
}

/**
 * Forget an unreferenced media row without touching the content-addressed file.
 *
 * Draft replacement/deletion must not leave the `media` table with a row the
 * export cannot reproduce: the restore drill counts that table. The file is
 * deliberately retained. A test database and the development database may
 * share a media directory, and the same hash may belong to the other database;
 * deleting by one database's view would be unsafe.
 */
export function discardUnreferencedMediaRow(db: DB, id: string | null): boolean {
  if (!id || referencedMedia(db).includes(id)) return false;
  return db.query('DELETE FROM media WHERE id = ?').run(id).changes > 0;
}

/**
 * The nightly complement to `discardUnreferencedMediaRow`: forget an
 * unreferenced media row AND delete its bytes.
 *
 * `discardUnreferencedMediaRow` above deliberately keeps the file, because it
 * runs inside a request on whatever database is in front of it — a test
 * database and the development database may share one media directory, and the
 * same content-addressed hash may still belong to the other one. Deleting on
 * one database's view would destroy the other's picture. This function accepts
 * that risk by narrowing it twice: it takes the media directory as an argument
 * rather than assuming the process-wide one, and it only touches rows that have
 * been unreferenced for longer than the window (24 h by default), so an upload
 * still being attached in another tab is never in scope. Its one production
 * call site is `backup()` — which has already taken a verified snapshot of the
 * database AND copied every media file into the snapshot directory before the
 * sweep runs, so the bytes survive even when this is wrong. It is deliberately
 * NOT called from `createApp`, from a test's app boot, or from the restore
 * drill.
 *
 * Why it exists: the `media` table is counted by the restore drill, but the
 * export only carries REFERENCED media. One orphan row — a picture uploaded and
 * never attached to anything — therefore fails the nightly drill forever, with
 * a count mismatch that describes nothing anyone can act on. (#64)
 *
 * A row whose `created_at` cannot be parsed is left alone. An unreadable
 * timestamp is not evidence of age, and this function deletes files.
 */
export function sweepUnreferencedMedia(
  db: DB,
  opts: { mediaDir?: string; olderThanMs?: number; now?: Date | number } = {},
): string[] {
  const mediaDir = opts.mediaDir ?? MEDIA_DIR;
  const olderThanMs = opts.olderThanMs ?? 24 * 60 * 60 * 1000;
  const nowMs = opts.now instanceof Date ? opts.now.getTime() : (opts.now ?? Date.now());
  const cutoff = nowMs - olderThanMs;

  const referenced = new Set(referencedMedia(db));
  const rows = db
    .query<Pick<MediaRow, 'id' | 'ext' | 'created_at'>, []>(
      'SELECT id, ext, created_at FROM media',
    )
    .all();

  const swept: string[] = [];
  for (const row of rows) {
    if (referenced.has(row.id)) continue;
    const age = Date.parse(row.created_at);
    if (!Number.isFinite(age) || age >= cutoff) continue;

    const path = mediaPath(row, mediaDir);
    if (existsSync(path)) rmSync(path);
    db.query('DELETE FROM media WHERE id = ?').run(row.id);
    swept.push(row.id);
  }
  return swept;
}
