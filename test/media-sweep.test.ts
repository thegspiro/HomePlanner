import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { rid } from '../server/lib/ids.ts';
import { referencedMedia, sweepUnreferencedMedia } from '../server/media.ts';
import { addNote } from '../server/modules/scriptorium/study/edit.ts';
import { insertDeck, noteMedia } from '../server/modules/scriptorium/study/store.ts';
import { seedUsers, userId } from '../server/seed.ts';

/**
 * THE NIGHTLY MEDIA SWEEP (#64).
 *
 * An orphan `media` row — uploaded, never attached — is counted by the restore
 * drill and absent from the export, so it fails the drill every night forever.
 * The sweep is the nightly complement to `discardUnreferencedMediaRow`: it is
 * the one place allowed to delete the BYTES, and it is fenced by an age window
 * and by taking the media directory as an argument.
 */

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-media-sweep-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

/** A real PNG header, so these bytes classify as an image if anything asks. */
function png(tail: string): Uint8Array {
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return new Uint8Array([...head, ...[...tail].map((c) => c.charCodeAt(0))]);
}

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-08-26T12:00:00.000Z');

type Planted = { id: string; path: string };

function plantMedia(
  app: ReturnType<typeof createApp>,
  mediaDir: string,
  tail: string,
  createdAt: string,
): Planted {
  const bytes = png(tail);
  const id = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
  mkdirSync(mediaDir, { recursive: true });
  const path = join(mediaDir, `${id}.png`);
  writeFileSync(path, bytes);
  app.db
    .query(
      `INSERT INTO media (id, kind, mime, ext, bytes, original, uploaded_by, created_at)
       VALUES (?, 'image', 'image/png', 'png', ?, NULL, NULL, ?)`,
    )
    .run(id, bytes.byteLength, createdAt);
  return { id, path };
}

function plantVoiceLetter(
  app: ReturnType<typeof createApp>,
  mediaId: string,
  audience: string,
): void {
  app.db
    .query(
      `INSERT INTO owlery_letters
         (id, sender, audience, body_text, ink_json, stamps_json, objects_json,
          voice_media_id, voice_seconds, sent_at, deliver_at, opened_at)
       VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
    )
    .run(
      rid('letter'),
      userId('Alex'),
      audience,
      mediaId,
      8,
      '2026-08-01T12:00:00.000Z',
      '2026-08-01T12:00:00.000Z',
    );
}

describe('sweepUnreferencedMedia', () => {
  test('deletes the aged orphan row AND its file, and nothing else', () => {
    const app = createApp(join(tmp, `${rid('sweep-app')}.sqlite`));
    seedUsers(app.db);
    const mediaDir = join(tmp, rid('media'));

    // Referenced exactly the way the Owlery references a voice letter.
    const kept = plantMedia(app, mediaDir, 'kept', '2020-01-01T00:00:00.000Z');
    plantVoiceLetter(app, kept.id, userId('Sam'));

    const aged = plantMedia(app, mediaDir, 'aged', new Date(NOW - 48 * HOUR).toISOString());
    const fresh = plantMedia(app, mediaDir, 'fresh', new Date(NOW - 1 * HOUR).toISOString());

    // The corpus is real before anything is judged about it.
    expect(new Set([kept.id, aged.id, fresh.id]).size).toBe(3);
    expect(referencedMedia(app.db)).toContain(kept.id);
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM media').get()?.n).toBe(3);
    for (const m of [kept, aged, fresh]) expect(existsSync(m.path)).toBe(true);

    const swept = sweepUnreferencedMedia(app.db, { mediaDir, now: NOW });

    expect(swept).toEqual([aged.id]);
    expect(existsSync(aged.path)).toBe(false);
    expect(app.db.query('SELECT id FROM media WHERE id = ?').get(aged.id)).toBeNull();

    // The referenced row and the young orphan are both untouched, row and file.
    for (const m of [kept, fresh]) {
      expect(existsSync(m.path)).toBe(true);
      expect(app.db.query('SELECT id FROM media WHERE id = ?').get(m.id)).not.toBeNull();
    }
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM media').get()?.n).toBe(2);

    app.db.close();
  });

  test('never sweeps a referenced row, however old it is', () => {
    const app = createApp(join(tmp, `${rid('sweep-ref')}.sqlite`));
    seedUsers(app.db);
    const mediaDir = join(tmp, rid('media'));

    const kept = plantMedia(app, mediaDir, 'ancient', '1999-01-01T00:00:00.000Z');
    plantVoiceLetter(app, kept.id, 'everyone');

    expect(referencedMedia(app.db)).toContain(kept.id);
    expect(sweepUnreferencedMedia(app.db, { mediaDir, now: NOW })).toEqual([]);
    expect(existsSync(kept.path)).toBe(true);

    app.db.close();
  });

  test('keeps an old picture that only a new Remembrall card uses ', () => {
    const app = createApp(join(tmp, `${rid('sweep-study')}.sqlite`));
    seedUsers(app.db);
    const mediaDir = join(tmp, rid('media'));
    const at = '2026-11-15T12:00:00.000Z';

    const picture = plantMedia(app, mediaDir, 'study-card', '2020-01-01T00:00:00.000Z');
    const orphan = plantMedia(app, mediaDir, 'study-orphan', '2020-01-01T00:00:00.000Z');
    app.db
      .query(
        `INSERT INTO scriptorium_switch (id, switched_at, switched_by, code_commit, snapshot_sha256, counts)
         VALUES (1, ?, ?, 'sweep-test', 'sweep-test', '{}')`,
      )
      .run(at, userId('Alex'));
    const deck = insertDeck(app.db, { name: 'Sweep Deck', kind: 'plain', sort: 0, createdBy: null, at });
    // The real add-a-card path, so the note's media list is the one the store writes.
    const note = addNote(app.db, {
      deck,
      kind: 'basic',
      fields: { front: ['Front', { t: 'img', m: picture.id }], back: ['Back'] },
      person: userId('Alex'),
      at,
    });

    // The corpus is real: the picture is named by the new card and nothing else.
    expect(noteMedia(app.db, note.id)).toEqual([picture.id]);
    expect(
      app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM notes WHERE media IS NOT NULL').get()!.n,
    ).toBe(0);
    expect(referencedMedia(app.db)).toContain(picture.id);

    expect(sweepUnreferencedMedia(app.db, { mediaDir, now: NOW })).toEqual([orphan.id]);
    expect(existsSync(picture.path)).toBe(true);
    expect(app.db.query('SELECT id FROM media WHERE id = ?').get(picture.id)).not.toBeNull();

    app.db.close();
  });

  test('leaves a row whose created_at cannot be read', () => {
    const app = createApp(join(tmp, `${rid('sweep-bad')}.sqlite`));
    seedUsers(app.db);
    const mediaDir = join(tmp, rid('media'));

    const odd = plantMedia(app, mediaDir, 'unreadable', 'not a timestamp');
    expect(sweepUnreferencedMedia(app.db, { mediaDir, now: NOW })).toEqual([]);
    expect(existsSync(odd.path)).toBe(true);

    app.db.close();
  });

  test('a missing file is not a reason to keep the orphan row', () => {
    const app = createApp(join(tmp, `${rid('sweep-gone')}.sqlite`));
    seedUsers(app.db);
    const mediaDir = join(tmp, rid('media'));

    const gone = plantMedia(app, mediaDir, 'gone', new Date(NOW - 48 * HOUR).toISOString());
    rmSync(gone.path);

    expect(sweepUnreferencedMedia(app.db, { mediaDir, now: NOW })).toEqual([gone.id]);
    expect(app.db.query('SELECT id FROM media WHERE id = ?').get(gone.id)).toBeNull();

    app.db.close();
  });

  test('the window is honoured at its own boundary', () => {
    const app = createApp(join(tmp, `${rid('sweep-edge')}.sqlite`));
    seedUsers(app.db);
    const mediaDir = join(tmp, rid('media'));

    // Exactly at the cutoff is NOT older than the window.
    const onCutoff = plantMedia(app, mediaDir, 'edge', new Date(NOW - 24 * HOUR).toISOString());
    expect(sweepUnreferencedMedia(app.db, { mediaDir, now: NOW })).toEqual([]);
    expect(existsSync(onCutoff.path)).toBe(true);

    // A second past it is.
    expect(sweepUnreferencedMedia(app.db, { mediaDir, now: NOW + 1000 })).toEqual([onCutoff.id]);
    expect(existsSync(onCutoff.path)).toBe(false);

    app.db.close();
  });
});

/**
 * The sweep is the only thing in the codebase that deletes family bytes, so
 * WHERE it may be called from is part of the feature, not a style preference.
 * The corpus is asserted non-empty first — this repo has shipped three sweeps
 * that passed while looking at nothing.
 */
describe('the sweep has one call site', () => {
  function serverFiles(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) serverFiles(path, out);
      else if (name.endsWith('.ts')) out.push(path);
    }
    return out;
  }

  test('nothing but media-sweep.ts calls it', () => {
    const root = join(import.meta.dir, '..', 'server');
    const files = serverFiles(root);
    expect(files.length).toBeGreaterThan(20);
    expect(files.some((f) => f.endsWith('/app.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('/restore-drill.ts'))).toBe(true);

    const callers = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      // The declaration in media.ts is not a call site.
      return /(?<!export function )\bsweepUnreferencedMedia\s*\(/.test(src);
    });

    expect(callers.map((f) => f.slice(root.length + 1)).sort()).toEqual([
      'media-sweep.ts',
    ]);
  });
});
