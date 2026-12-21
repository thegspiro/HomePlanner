// Ad blockers (AdBlock, uBlock Origin, Brave Shields) hide any element whose class or id looks like
// an advert: `.ad-area`, `.ad-section`, `.ad-card` are on their generic lists. The Keeper's Desk
// used an `ad-` prefix (for "admin") and, with AdBlock on, drew only its heading: no tabs, no areas.
// Its parts are `kd-` (Keeper's Desk) now. This keeps any `ad-`/`ads-` name out of the client.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const CLIENT = join(import.meta.dir, '..', 'client', 'src');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(css|tsx|ts)$/.test(name) ? [path] : [];
  });
}

// A whole name starting ad- or ads-: not "read-only", "bread-", "load-".
const BAIT = /(?<![A-Za-z0-9_-])ads?-[a-z0-9]/g;

describe('no ad-blocker bait in the client', () => {
  test('no class, id or selector in client/src starts with ad- or ads-', () => {
    const hits: string[] = [];
    for (const path of files(CLIENT)) {
      const text = readFileSync(path, 'utf8');
      text.split('\n').forEach((line, i) => {
        for (const m of line.matchAll(BAIT)) hits.push(`${path.slice(CLIENT.length + 1)}:${i + 1}: ${line.trim().slice(0, 100)} [${m[0]}]`);
      });
    }
    expect(hits).toEqual([]);
  });

  test('the Keeper\'s Desk draws its tabs and work area under kd- names', () => {
    const admin = readFileSync(join(CLIENT, 'screens', 'Admin.tsx'), 'utf8');
    expect(admin).toContain('className="kd-areas"');
    expect(admin).toContain('className="kd-area"');
    expect(admin).toContain('className="kd-work"');
    const css = readFileSync(join(CLIENT, 'app.css'), 'utf8');
    expect(css).toMatch(/\.kd-areas\s*\{/);
    expect(css).toMatch(/\.kd-area\s*\{/);
  });
});
