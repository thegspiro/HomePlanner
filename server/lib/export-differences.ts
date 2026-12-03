import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * The round trip's comparison of two exports (#115), shared by
 * `bun run roundtrip` and the restore drill's generation 2. It reads only
 * the two folders it is given and imports nothing from the app.
 */

/** The one line of the manifest that is allowed to differ. */
const EXPORTED_AT = /^ {2}"exported_at": "[^"\n]*",$/m;

/** Sidecar-owned evidence cannot be reconstructed from the Burrow database. */
export const SIDECAR_EXPORT_PATHS = ['anki/'] as const;
export function sidecarExportPath(path: string): boolean {
  return SIDECAR_EXPORT_PATHS.some(prefix => path.startsWith(prefix));
}

/** Every file under `dir`, as export paths with forward slashes, sorted. */
export function filesUnder(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((entry) => !lstatSync(join(dir, entry)).isDirectory())
    .map((entry) => entry.split(sep).join('/'))
    .sort();
}

/** The manifest's bytes with its timestamp line blanked, or null when that line is not there exactly once. */
function withoutTimestamp(bytes: Buffer): string | null {
  const text = bytes.toString('utf8');
  const lines = text.match(new RegExp(EXPORTED_AT.source, 'gm'));
  if (lines?.length !== 1) return null;
  const blanked = text.replace(EXPORTED_AT, '  "exported_at": "",');
  return blanked.replace(/("files": \[\n)([\s\S]*?)(\n  \])/,
    (_whole, start: string, items: string, end: string) => {
      const kept = items.split('\n').filter(line => {
        const path = line.match(/^    "([^"\n]+)"[,]?$/)?.[1];
        return !path || !sidecarExportPath(path);
      });
      if (kept.length) kept[kept.length - 1] = kept.at(-1)!.replace(/,$/, '');
      return start + kept.join('\n') + end;
    });
}

/** Each differing path with what differs about it, in path order. */
export function exportDifferences(first: string, second: string): string[] {
  const a = new Set(filesUnder(first));
  const b = new Set(filesUnder(second));
  const problems: string[] = [];
  for (const path of [...new Set([...a, ...b])].sort()) {
    if (sidecarExportPath(path)) continue;
    if (!b.has(path)) {
      problems.push(`${path}  missing from the second export`);
      continue;
    }
    if (!a.has(path)) {
      problems.push(`${path}  only in the second export`);
      continue;
    }
    const left = readFileSync(join(first, path));
    const right = readFileSync(join(second, path));
    if (path === 'manifest.json') {
      const l = withoutTimestamp(left);
      const r = withoutTimestamp(right);
      if (l === null || r === null) problems.push(`${path}  has no single exported_at line to ignore`);
      else if (l !== r) problems.push(`${path}  differs beyond exported_at`);
    } else if (!left.equals(right)) {
      problems.push(`${path}  differs`);
    }
  }
  return problems;
}
