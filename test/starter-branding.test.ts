import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { readBranding, seedUsers } from '../server/seed.ts';

const ROOT = join(import.meta.dir, '..');

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx|css|svg|json|md)$/.test(name)) out.push(full);
  }
  return out;
}

describe('ISC-13 configurable house branding and zero hardcoded legacy branding', () => {
  test('readBranding returns defaults from data/family.json and supports custom overrides', async () => {
    expect(readBranding()).toEqual({
      houseName: 'The Burrow',
      dailyTitle: 'The Daily Burrow',
      coinName: 'Burrow Koin',
    });

    const tmp = mkdtempSync(join(tmpdir(), 'burrow-branding-test-'));
    const customConfig = join(tmp, 'family.json');
    writeFileSync(
      customConfig,
      JSON.stringify({
        houseName: 'The Oak House',
        dailyTitle: 'The Daily Oak',
        coinName: 'Oak Koin',
        members: [
          { name: 'Alex', username: 'alex', role: 'admin', glyph: '🧭', sort: 10 },
          { name: 'Maya', username: 'maya', role: 'member', glyph: '🦊', sort: 20 },
        ],
      }),
    );

    const prev = process.env.BURROW_FAMILY_CONFIG;
    process.env.BURROW_FAMILY_CONFIG = customConfig;
    try {
      expect(readBranding()).toEqual({
        houseName: 'The Oak House',
        dailyTitle: 'The Daily Oak',
        coinName: 'Oak Koin',
      });

      const app = createApp(join(tmp, 'test.sqlite'));
      seedUsers(app.db);
      const res = await app.fetch(
        new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { branding: unknown };
      expect(body.branding).toEqual({
        houseName: 'The Oak House',
        dailyTitle: 'The Daily Oak',
        coinName: 'Oak Koin',
      });
      app.db.close();
    } finally {
      if (prev === undefined) delete process.env.BURROW_FAMILY_CONFIG;
      else process.env.BURROW_FAMILY_CONFIG = prev;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('server/, client/, and shared/ contain zero hardcoded legacy Koin or family strings', () => {
    const forbidden = new RegExp(['K' + 'eith Koin', 'K' + 'eith Family', 'The K' + 'eiths'].join('|'), 'i');
    const hits: string[] = [];
    for (const dir of ['server', 'client', 'shared']) {
      for (const file of walkFiles(join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        if (forbidden.test(text)) hits.push(file.slice(ROOT.length + 1));
      }
    }
    expect(hits).toEqual([]);
  });
});
