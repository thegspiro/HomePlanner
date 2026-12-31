import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { openDb, defaultDbPath } from './db.ts';
import { allMigrations, MODULES } from './modules/index.ts';
import type { DB } from './db.ts';
import type { ExportFile } from './module.ts';
import { familyGrants, listGrants, listUsers } from './auth.ts';
import { TextNormalization } from './lib/text.ts';
import { PERSON_WORDS_MARKER } from './lib/person-words.ts';
import { mediaPath, referencedMedia, type MediaRow } from './media.ts';
import { assertNoAnkiRuntime } from '../tools/lib/anki-export-safety.ts';
import { carriedAnkiManifest, publishAnkiManifest } from './lib/anki-manifest.ts';
import { sidecarExportPath } from './lib/export-differences.ts';
import { HOUSE_EXPORT_PATH, houseSettingsExport } from './house-settings.ts';
import { PRINT_NOTES_EXPORT_PATH, printNotesExport } from './printer/notes.ts';
import { WEATHER_PLACE_EXPORT_PATH, weatherPlaceExport } from './weather-place.ts';
import { AI_HELPER_EXPORT_PATH, aiHelperExport } from './ai-helper.ts';
import { PRINTER_EXPORT_PATH, printerExport } from './printer/store.ts';

const EXPORT_DIR = process.env.BURROW_EXPORT ?? join(import.meta.dir, '..', 'export');

/**
 * Everything a human would want to still have if The Burrow stopped running.
 *
 * Plain markdown for the content, JSON only for things that are genuinely
 * machine state (scheduling). Secrets never leave the database — no password
 * hashes, no PIN hashes, no session ids, no tokens.
 */
export function collectExport(db: DB, mods = MODULES, priorDir?: string): ExportFile[] {
  const files: ExportFile[] = [];
  const text = new TextNormalization();

  const people = listUsers(db)
    .map(
      (u) =>
        `## ${text.line(u.name, `users:${u.id}:name`)}\n\n- role: ${u.role}\n- username: ${u.username}\n` +
        `- birthday: ${u.birthday ?? '—'}\n` +
        // Old readers treat unknown bullet fields as a legacy blurb. Comments
        // keep rollback restores unchanged; escaping brackets keeps glyph text inside one comment.
        `<!-- auth_kind: ${u.auth_kind} -->\n` +
        `<!-- glyph: ${commentJson(u.glyph)} -->\n` +
        // Phase 48: the house prayer's pronoun and the girls' word for this
        // person, each its own field, written only when set. The name heading
        // above is always the real name; the called word never replaces it.
        (u.pronoun === 'him' ? `<!-- pronoun: him -->\n` : '') +
        (u.called !== null ? `<!-- called: ${commentJson(u.called)} -->\n` : '') +
        (u.role === 'guest'
          ? `- standing: guest\n- access: ${familyGrants(listGrants(db, u.id)).join(', ') || '—'}\n`
          : '') +
        (u.disabled_at ? `- disabled: ${u.disabled_at}\n` : '') +
        (u.blurb !== null
          ? `- blurb: ${JSON.stringify(u.blurb).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}\n`
          : ''),
    )
    .join('\n');
  files.push({
    path: 'people.md',
    // people-fields:1 stays exactly as older readers expect it (rollback);
    // person-words:1 says pronoun and called lines are authoritative here.
    content: `# The Burrow\n\nEveryone with a place in The Burrow.\n\n<!-- people-fields:1 -->\n${PERSON_WORDS_MARKER}\n\n${people}`,
  });

  // House settings, only when one differs from its default: a house that never
  // changed a setting exports exactly what it did before (server/house-settings.ts).
  const house = houseSettingsExport(db);
  if (house !== null) files.push({ path: HOUSE_EXPORT_PATH, content: house });
  // The AI helper, only when a parent set one up, and never its key (server/ai-helper.ts).
  const helper = aiHelperExport(db);
  if (helper !== null) files.push({ path: AI_HELPER_EXPORT_PATH, content: helper });
  // Where the weather is read for, only when a parent set a place (server/weather-place.ts).
  const place = weatherPlaceExport(db);
  if (place !== null) files.push({ path: WEATHER_PLACE_EXPORT_PATH, content: place });
  // The daily printout's people, only when someone has printout settings (server/printer/store.ts).
  const printer = printerExport(db);
  if (printer !== null) files.push({ path: PRINTER_EXPORT_PATH, content: printer });
  // Notes sent to someone's slip, only when there are any (server/printer/notes.ts).
  const printNotes = printNotesExport(db);
  if (printNotes !== null) files.push({ path: PRINT_NOTES_EXPORT_PATH, content: printNotes });

  for (const m of mods) files.push(...m.exportContent(db, text));

  // The bytes themselves, named by their own sha256 — so a picture in the
  // export can be opened, and proved, without the app. (ISC-73)
  // In sha256 order: the order rows are stored in does not survive a restore,
  // and the manifest must come back byte-identical (#115).
  const mediaFiles: string[] = [];
  for (const id of referencedMedia(db, mods).sort()) {
    const row = db.query<MediaRow, [string]>('SELECT * FROM media WHERE id = ?').get(id);
    if (!row) continue;
    const rel = `media/${row.id}.${row.ext}`;
    const src = mediaPath(row);
    let bytes: Buffer | null = existsSync(src) ? readFileSync(src) : null;
    if (!bytes && priorDir && existsSync(join(priorDir, rel))) {
      // The media dir is not the only copy: a prior export carries the same
      // bytes under their own sha256, so they can be re-adopted — but only
      // after proving the name still tells the truth about the content.
      const prior = readFileSync(join(priorDir, rel));
      const hash = new Bun.CryptoHasher('sha256').update(prior).digest('hex');
      if (hash === row.id) bytes = prior;
    }
    // A referenced picture that cannot be produced is lost family content, and
    // an export that omitted it would look complete while lying. Refuse — the
    // old export stays on disk untouched, and the failure is loud. (#51)
    if (!bytes) {
      throw new Error(
        `media ${row.id} is referenced by the library but its bytes are missing from ${src}` +
          (priorDir ? ` and from the prior export` : '') +
          ` — refusing to write an export that silently drops it`,
      );
    }
    files.push({ path: rel, bytes });
    mediaFiles.push(rel);
  }

  const anki = carriedAnkiManifest(priorDir);
  if (anki !== undefined) files.push({ path: 'anki/manifest.txt', content: anki });
  for (const file of files) {
    assertNoAnkiRuntime('export/' + file.path,
      file.bytes ?? Buffer.from(file.content ?? '', 'utf8'));
  }

  files.push({
    path: 'manifest.json',
    content:
      JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          modules: mods.map((m) => m.id),
          media: mediaFiles,
          // Sidecar evidence accompanies the export; it is not database-owned
          // content and must not change the ordinary export's inventory.
          files: files.filter(f => !sidecarExportPath(f.path)).map((f) => f.path),
          note: 'Content is markdown on purpose. If the app is gone, read the markdown.',
        },
        null,
        2,
      ) + '\n',
  });

  text.report('export');
  return files;
}

/** JSON inside an HTML comment: escaped brackets keep the text inside one comment. */
function commentJson(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function writeExport(db: DB, dir = EXPORT_DIR): string[] {
  // Decided BEFORE the fresh manifest lands: only a directory that provably
  // already was an export may be pruned. Without this, a mispointed
  // BURROW_EXPORT would let the prune below delete someone's unrelated files.
  const prune = existsSync(join(dir, 'manifest.json'));

  const files = collectExport(db, MODULES, dir);
  const anki = files.find(f => f.path === 'anki/manifest.txt');
  if (anki && !publishAnkiManifest(dir, anki.content!)) {
    files.splice(files.indexOf(anki), 1);
  }
  const written: string[] = [];
  for (const f of files) {
    const target = join(dir, f.path);
    if (f.path === 'anki/manifest.txt') { written.push(target); continue; }
    mkdirSync(dirname(target), { recursive: true });
    if (f.bytes) writeFileSync(target, f.bytes);
    else writeFileSync(target, f.content ?? '', 'utf8');
    written.push(target);
  }

  // The export owns database content, excluding the sidecar pass-through paths.
  // A file this database no longer knows —
  // media whose note was deleted, or anything left by an export of a DIFFERENT
  // database (a dev checkout pulls the VM's nightly export via git) — would
  // survive forever and be faithfully re-ingested by a restore, so the drill's
  // "live equals restored" claim would fail on rows the live side never had.
  if (prune) {
    const keep = new Set(files.map((f) => f.path));
    // Bun's recursive readdir follows directory symlinks. Prune owns entries,
    // never the family files or arbitrary host files reached through an alias.
    const entries = ownedEntries(dir);
    for (const rel of entries) {
      try {
        if (keep.has(rel) || lstatSync(join(dir, rel)).isDirectory()) continue;
        rmSync(join(dir, rel));
      }
      catch (error) { if (!sidecarExportPath(rel + '/')) throw error; }
    }
    // Deepest first, so an emptied tree collapses from the leaves.
    const dirs = entries
      .filter((rel) => {
        try { return existsSync(join(dir, rel)) && lstatSync(join(dir, rel)).isDirectory(); }
        catch (error) { if (sidecarExportPath(rel + '/')) return false; throw error; }
      })
      .sort((a, b) => b.split('/').length - a.split('/').length);
    for (const rel of dirs) {
      try { if (readdirSync(join(dir, rel)).length === 0) rmdirSync(join(dir, rel)); }
      catch (error) { if (!sidecarExportPath(rel + '/')) throw error; }
    }
  }

  return written;
}

function ownedEntries(root: string, prefix = ''): string[] {
  let children;
  try { children = readdirSync(join(root, prefix), { withFileTypes: true }); }
  catch (error) { if (sidecarExportPath(prefix + '/')) return []; throw error; }
  const entries: string[] = [];
  for (const child of children) {
    const path = prefix ? `${prefix}/${child.name}` : child.name;
    // The sidecar owns these entries. Do not inspect or descend into them:
    // an absent optional source must leave the committed evidence on disk.
    if (sidecarExportPath(path + '/')) continue;
    entries.push(path);
    if (child.isDirectory() && !child.isSymbolicLink()) entries.push(...ownedEntries(root, path));
  }
  return entries;
}

if (import.meta.main) {
  const db = openDb(defaultDbPath(), allMigrations());
  const written = writeExport(db);
  console.log(`Exported ${written.length} files to ${EXPORT_DIR}`);
  for (const w of written) console.log('  ' + w.replace(EXPORT_DIR + '/', ''));
}
