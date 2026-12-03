import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertAnkiManifest, assertNoAnkiRuntime } from './lib/anki-export-safety.ts';

/** Inspect bounded chunks from a staged blob. Packages and credentials may be large. */
function inspect(path: string, file: string): void {
  const normalized = path.replaceAll('\\', '/').toLowerCase();
  if (normalized === 'export/anki/manifest.txt' && statSync(file).size <= 1024 * 1024) {
    try { assertAnkiManifest(readFileSync(file, 'utf8')); return; }
    catch { /* Malformed credential-bearing files still fail the byte sweep. */ }
  }
  const fd = openSync(file, 'r');
  const buffer = Buffer.alloc(64 * 1024);
  let first = true, zip = false, tail = '', awaitingColon = false;
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      const chunk = buffer.subarray(0, n);
      if (first) { assertNoAnkiRuntime(path, chunk); zip = chunk.subarray(0, 2).toString() === 'PK'; first = false; }
      const raw = chunk.toString('latin1');
      const text = tail + raw;
      let credential = /"hkey"\s*:|\$(?:argon2(?:id|i|d)?|pbkdf2-sha256)\$/.test(text);
      // Only whitespace BETWEEN the exact key and colon is optional. Removing
      // whitespace inside tokens would falsely turn "h key" into a credential.
      if (awaitingColon) {
        const whitespace = raw.match(/^\s*/)![0].length;
        if (whitespace < raw.length) {
          credential ||= raw[whitespace] === ':';
          awaitingColon = false;
        }
      }
      awaitingColon ||= /"hkey"\s*$/.test(text);
      if ((zip && /collection\.anki(?:2|21b?)/i.test(text)) ||
          ((normalized.startsWith('export/') || /\.(?:json|txt|conf)$/.test(normalized)) &&
           credential)) {
        throw new Error('refusing private database, Anki package or credential bytes: ' + path);
      }
      tail = text.slice(-64);
    }
  } finally { closeSync(fd); }
}

export function checkStaged(options: { cwd?: string; env?: NodeJS.ProcessEnv; paths?: string[]; warn?: (message: string) => void } = {}): number {
  const { cwd, env, warn = console.warn } = options;
  const paths = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z', '--', ...(options.paths ?? [])], { cwd, env, encoding: 'utf8' });
  if (paths.status !== 0) throw new Error('cannot enumerate staged files');
  const files = paths.stdout.split('\0').filter(Boolean);
  const scratch = mkdtempSync(join(tmpdir(), 'burrow-staged-'));
  try {
    for (const path of files) {
      assertNoAnkiRuntime(path);
      const blob = join(scratch, 'blob');
      const fd = openSync(blob, 'w', 0o600);
      let result;
      try { result = spawnSync('git', ['show', ':' + path], { cwd, env, stdio: ['ignore', fd, 'pipe'] }); }
      finally { closeSync(fd); }
      if (result.status !== 0) throw new Error('cannot inspect staged file');
      inspect(path, blob);
      if (path === 'export/anki/manifest.txt') {
        try {
          if (statSync(blob).size > 1024 * 1024) throw new Error();
          assertAnkiManifest(readFileSync(blob, 'utf8'));
        } catch { warn('Anki manifest warning: invalid staged manifest; family commits remain available'); }
      }
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
  return files.length;
}

if (import.meta.main) {
  try {
    const count = checkStaged();
    console.log('private-file sweep: inspected ' + count + ' staged files' +
      (count === 0 ? ' (empty index; no files to commit)' : ''));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'private-file sweep failed');
    process.exitCode = 1;
  }
}
