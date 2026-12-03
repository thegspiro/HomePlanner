/**
 * The wall's network doors (run ISA burrow-wall-command-center).
 *
 * ISC-12: the login-free wall's API answers 404 to any request that came
 * through the public tunnel (it carries `cf-connecting-ip`), on the real
 * handler. The page document `/panel` itself is not covered here: see the
 * lane's report (the shell is served by the static path, which reads no header).
 *
 * ISC-6, the source half: the code the wall page runs (every file reachable by
 * import from `client/src/screens/Panel.tsx`, plus `client/src/wall/**`) names
 * no host but the page's own and the Pi's loopback feed. The browser half,
 * every host a request actually went to, is `bun tools/wall/measure.ts` (the
 * measure tool lands with the wall's test tools, a later piece of this release).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createApp } from '../server/app.ts';
import { seedUsers } from '../server/seed.ts';
import { PAT_FEED_URL } from '../client/src/wall/contract.ts';

const ROOT = resolve(import.meta.dir, '..');
const ENTRY = join(ROOT, 'client/src/screens/Panel.tsx');
const WALL_DIR = join(ROOT, 'client/src/wall');

/** URL schemes in a string or template literal, and absolute urls in CSS. */
const QUOTED_URL = /['"`]((?:https?|wss?):\/\/[^'"`\s)]*)/g;
const CSS_URL = /url\(\s*['"]?((?:https?:)?\/\/[^'")\s]+)/g;
const CSS_IMPORT = /@import\s+(?:url\()?['"]?((?:https?:)?\/\/[^'")\s;]+)/g;
/** XML namespace names: identifiers, never fetched. */
const NAMESPACES = new Set(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xlink', 'http://www.w3.org/1999/xhtml']);
const ALLOWED = new Set([PAT_FEED_URL]);

function resolveImport(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/**
 * Every local file the entry reaches by a value import (static or dynamic, CSS
 * included): the code the browser actually loads. `import type` and `export type`
 * bring in no code, so they are not followed.
 */
function reachable(entries: string[]): string[] {
  const seen = new Set<string>();
  const queue = [...entries];
  const IMPORTS = /(?:^|[;\n])\s*((?:import|export)(?:\s+type\b)?)\s[^'"`;]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|(?:^|[;\n])\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/g;
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.(tsx?|jsx?)$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(IMPORTS)) {
      if (m[1] && /\btype$/.test(m[1])) continue;
      const spec = m[2] ?? m[3] ?? m[4];
      if (!spec) continue;
      const target = resolveImport(file, spec);
      if (target) queue.push(target);
    }
  }
  return [...seen];
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

/** A host under the reserved `.invalid` name never resolves: a URL parsing base, never a load. */
const unloadable = (url: string) => /^[a-z]+:\/\/[^/]*\.invalid(?:[:/]|$)/i.test(url);

/** Hosts a source names, with where, once each. */
function namedHosts(file: string, text: string): string[] {
  const found = new Set<string>();
  for (const re of [QUOTED_URL, CSS_URL, CSS_IMPORT]) {
    for (const m of text.matchAll(re)) {
      const url = m[1]!;
      if (NAMESPACES.has(url) || ALLOWED.has(url) || unloadable(url)) continue;
      // A bare scheme followed by an interpolation (`ws://${...}`) still names a host: report it.
      found.add(`${relative(ROOT, file)}: ${url}`);
    }
  }
  return [...found];
}

let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'burrow-wall-network-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('ISC-12 the wall\'s API refuses the public door', () => {
  test('lan-only: /api/panel and /api/panel/m/* answer 404 to a request carrying cf-connecting-ip, 200 without', async () => {
    const app = createApp(join(tmp, 'doors.sqlite'));
    try {
      seedUsers(app.db);
      const get = (path: string, tunnel: boolean) => app.fetch(new Request(`http://burrow.local${path}`, {
        headers: { host: 'burrow.local', ...(tunnel ? { 'cf-connecting-ip': '203.0.113.7' } : {}) },
      }));
      const paths = ['/api/panel', '/api/panel/m/tasks/today', '/api/panel/m/grocery/state', '/api/panel/m/map/state', '/api/panel/m/tasks/zone-mode', '/api/panel/m/pensieve/asset/x/preview', '/api/panel/m/pensieve/asset/x/thumb', '/api/panel/m/pensieve/memories', '/api/panel/m/nobody/here'];
      expect((await get('/api/panel', false)).status, 'the LAN reads the wall').toBe(200);
      for (const path of paths) expect((await get(path, true)).status, path).toBe(404);
      // Writes through the door are refused the same way.
      const post = await app.fetch(new Request('http://burrow.local/api/panel/m/tasks/open', {
        method: 'POST', headers: { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7' }, body: JSON.stringify({ user_id: 'x', pin: '0000' }),
      }));
      expect(post.status).toBe(404);
    } finally {
      app.db.close();
    }
  });
});

describe('ISC-6 the wall\'s source names no outside host', () => {
  test('hosts: the scanner sees an outside host, a CSS url and an import (the audit of the audit)', () => {
    const sample = `const a = 'https://cdn.example.com/x.js'; const ok = '${PAT_FEED_URL}'; const ns = 'http://www.w3.org/2000/svg';\n.x{background:url(//img.example.org/a.png)} @import url('https://fonts.example.net/f.css');`;
    expect(namedHosts(join(ROOT, 'sample.tsx'), sample).sort()).toEqual([
      'sample.tsx: //img.example.org/a.png',
      'sample.tsx: https://cdn.example.com/x.js',
      'sample.tsx: https://fonts.example.net/f.css',
    ]);
    // A value import is followed and a type-only one is not (oura.ts is reached only by `import type`).
    const reached = reachable([ENTRY]);
    expect(reached.some((f) => f.endsWith('client/src/api.ts')), 'Panel reaches the api client').toBe(true);
    expect(reached.some((f) => f.endsWith('server/modules/cycle/oura.ts')), 'a type-only import brings no code').toBe(false);
  });

  test('hosts: every file the wall page reaches names only its own origin and the loopback feed', () => {
    const files = [...new Set([...reachable([ENTRY]), ...walk(WALL_DIR)])].filter((f) => /\.(tsx?|css)$/.test(f));
    expect(files.length, 'the wall source corpus is not empty').toBeGreaterThan(5);
    expect(files.some((f) => f.endsWith('contract.ts')), 'the contract is in the corpus').toBe(true);
    // The contract's own feed address is seen and allowed, so the scanner did read it.
    const contract = readFileSync(join(WALL_DIR, 'contract.ts'), 'utf8');
    expect([...contract.matchAll(QUOTED_URL)].map((m) => m[1])).toContain(PAT_FEED_URL);
    const hits = files.flatMap((f) => namedHosts(f, readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
