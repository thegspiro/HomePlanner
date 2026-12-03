import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { claimOwl } from '../server/modules/owlery/index.ts';
import { allMigrations } from '../server/modules/index.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';

// The seam is the whole app's restore (#113, #126): an export folder goes
// through `restore()`, and the restored database's own export says what came
// back. An older export could carry a voice letter's audio only under
// owlery/media, not in the top-level media/ folder; the core media step reads
// both, so the letter and its voice still come back.
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const voiceBytes = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
]);
const sha = (bytes: Uint8Array) => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

test('a voice letter whose audio sits only under owlery/media comes back with its voice', async () => {
  const root = mkdtempSync(join(tmpdir(), 'burrow-owlery-restore-'));
  roots.push(root);
  const source = openDb(join(root, 'source.sqlite'), allMigrations());
  seedUsers(source);
  const maya = userId('Maya');
  const leo = userId('Leo');
  claimOwl(source, maya, 1, 'Athena', new Date('2026-07-27T15:00:00.000Z'));
  const exportDir = join(root, 'export');
  writeExport(source, exportDir);
  source.close();

  const voiceId = sha(voiceBytes);
  expect(existsSync(join(exportDir, 'media', `${voiceId}.wav`))).toBe(false);
  mkdirSync(join(exportDir, 'owlery', 'media'), { recursive: true });
  writeFileSync(join(exportDir, 'owlery', 'media', `${voiceId}.wav`), voiceBytes);
  const letter = {
    id: 'ow_voice_only_in_owlery_media',
    sender: maya,
    audience: leo,
    body_text: 'Listen to this one.',
    ink_json: null,
    stamps_json: null,
    voice_media_id: voiceId,
    voice_seconds: 7,
    sent_at: '2026-07-27T15:00:00.000Z',
    deliver_at: '2026-07-27T15:02:00.000Z',
    opened: true,
  };
  writeFileSync(join(exportDir, 'owlery', 'letters.json'), JSON.stringify([letter], null, 2) + '\n');

  const target = join(root, 'restored.sqlite');
  const mediaDir = join(root, 'restored-media');
  const counts = restore(exportDir, target, mediaDir);
  expect(counts.owlery_letters).toBe(1);
  expect(counts.media).toBe(1);

  // The Owlery's exporter reads voice bytes from MEDIA_DIR, fixed when
  // media.ts loads, so the restored database is exported by a child started
  // with BURROW_MEDIA at the restored media folder (as the drill does).
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { openDb } from ${JSON.stringify(join(import.meta.dir, '..', 'server', 'db.ts'))};
       import { collectExport } from ${JSON.stringify(join(import.meta.dir, '..', 'server', 'export.ts'))};
       import { allMigrations } from ${JSON.stringify(join(import.meta.dir, '..', 'server', 'modules', 'index.ts'))};
       const db = openDb(${JSON.stringify(target)}, allMigrations());
       const files = collectExport(db);
       db.close();
       console.log(JSON.stringify(files
         .filter((f) => f.path.startsWith('owlery/') || f.path.startsWith('media/'))
         .map((f) => ({ path: f.path, content: f.content, sha: f.bytes ? new Bun.CryptoHasher('sha256').update(f.bytes).digest('hex') : null }))));`,
    ],
    { env: { ...process.env, BURROW_MEDIA: mediaDir }, stdout: 'pipe', stderr: 'pipe' },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`exporting the restored database failed\n${stderr}`);
  const exported = JSON.parse(stdout.trim().split('\n').at(-1)!) as {
    path: string;
    content?: string;
    sha: string | null;
  }[];
  expect(exported.find((f) => f.path === `owlery/media/${voiceId}.wav`)?.sha).toBe(voiceId);
  expect(exported.find((f) => f.path === `media/${voiceId}.wav`)?.sha).toBe(voiceId);
  expect(
    JSON.parse(exported.find((f) => f.path === 'owlery/letters.json')!.content!),
  ).toEqual([letter]);
  expect(readFileSync(join(mediaDir, `${voiceId}.wav`))).toEqual(Buffer.from(voiceBytes));
});
