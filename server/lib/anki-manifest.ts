import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { assertAnkiManifest, staleAnkiManifest } from '../../tools/lib/anki-export-safety.ts';

/** Optional sidecar evidence can never become a prerequisite for family export. */
export function readAnkiManifest(source: string): string {
  if (!lstatSync(source).isFile()) throw new Error('not a regular manifest');
  const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('invalid manifest file');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) throw new Error('incomplete manifest');
      offset += n;
    }
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    assertAnkiManifest(content);
    return content;
  } finally { closeSync(fd); }
}

/** Replace only our local entry, never write through a symlink or FIFO. */
export function publishAnkiManifest(dir: string, content: string): boolean {
  const parent = join(dir, 'anki');
  let stage: string | undefined;
  try {
    let prior;
    try { prior = lstatSync(parent); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (prior?.isSymbolicLink()) rmSync(parent);
    else if (prior && !prior.isDirectory()) throw new Error('unsafe manifest directory');
    mkdirSync(parent, { recursive: true });
    stage = mkdtempSync(join(parent, '.manifest-'));
    const file = join(stage, 'manifest.txt');
    writeFileSync(file, content);
    renameSync(file, join(parent, 'manifest.txt'));
    return true;
  } catch {
    console.warn('Anki manifest publication: optional evidence could not be written; family export continues');
    return false;
  } finally {
    if (stage) {
      try { rmSync(stage, { recursive: true, force: true }); }
      catch { /* Optional cleanup cannot prevent family export. */ }
    }
  }
}

export function carriedAnkiManifest(priorDir?: string): string | undefined {
  const source = process.env.BURROW_ANKI_MANIFEST;
  if (!source) return;
  let content: string | undefined;
  let reason = '';
  try {
    content = readAnkiManifest(source);
  } catch {
    content = undefined;
    reason = 'source missing, unreadable or invalid';
    if (priorDir) {
      try {
        const cwd = dirname(resolve(priorDir));
        const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 2000 });
        if (root.status === 0) {
          const path = relative(root.stdout.trim(), resolve(realpathSync(priorDir), 'anki/manifest.txt'));
          if (!path.startsWith('../')) {
            const old = spawnSync('git', ['show', `HEAD:${path}`], { cwd, encoding: 'utf8', timeout: 2000, maxBuffer: 1024 * 1024 });
            if (old.status === 0) { assertAnkiManifest(old.stdout); content = old.stdout; }
          }
        }
      } catch { /* Optional evidence, including a broken git lookup, stays optional. */ }
    }
    reason += content ? '; carrying last committed valid copy' : '; no valid committed copy';
  }
  if (content && staleAnkiManifest(content)) reason += (reason ? '; ' : '') + 'newest nightly older than 48 h';
  if (reason) console.warn('Anki manifest: ' + reason);
  return content;
}
