import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, setGrants } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { collectExport, writeExport } from '../server/export.ts';
import { maskGuest, nameFor, namePeople } from '../server/lib/guests.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { pronounsFor } from '../server/lib/person-words.ts';
import { allMigrations } from '../server/modules/index.ts';
import { wallActor } from '../server/modules/tasks/pin.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AdminPerson } from '../client/src/api.ts';
import { formFrom, PersonFields, personDraft } from '../client/src/screens/Admin.tsx';

/**
 * Mommy and Daddy (Phase 48; run ISA F4, ISC-15 storage, ISC-28,
 * ISC-30, ISC-32, ISC-48). A person may carry a "called by the girls" word,
 * applied render-only by the one name seam, `maskGuest` in server/lib/guests.ts.
 */

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

const ALEX = userId('Alex');
const SAM = userId('Sam');
const MAYA = userId('Maya');
const NORA = userId('Nora');

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function household() {
  const dir = scratch('people-called-');
  const app = createApp(join(dir, 'db.sqlite'));
  cleanups.unshift(() => app.db.close());
  seedUsers(app.db);
  const guest = createUser(app.db, { name: 'Visiting Nana', username: 'visiting.nana', role: 'guest', auth_kind: 'password', glyph: '🧓' });
  setGrants(app.db, guest.id, ['grocery']);
  const cookies = new Map<string, string>();
  const cookieFor = (who: string) => {
    if (!cookies.has(who)) {
      const raw = rid('session');
      app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
        .run(sha256(raw), who, new Date().toISOString(), '2099-01-01T00:00:00Z');
      cookies.set(who, `${COOKIE}=${raw}`);
    }
    return cookies.get(who)!;
  };
  /** A bound agent token (Butler, Helper, a girl's agent), planted directly. */
  const token = (name: string, boundTo: string, scopes = 'core:read grocery:read grocery:write') => {
    const raw = `bt_${rid('called')}${crypto.randomUUID().replaceAll('-', '')}`;
    app.db.query('INSERT INTO agent_tokens (id,name,token_hash,scopes,created_at,user_id) VALUES (?,?,?,?,?,?)')
      .run(rid('tok'), name, sha256(raw), scopes, new Date().toISOString(), boundTo);
    return raw;
  };
  async function call(
    who: { cookie?: string; bearer?: string },
    method: string,
    path: string,
    body?: unknown,
    status = 200,
  ) {
    const headers: Record<string, string> = { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json' };
    if (who.cookie) headers.cookie = who.cookie;
    if (who.bearer) headers.authorization = `Bearer ${who.bearer}`;
    const response = await app.fetch(new Request(`http://burrow.local/api${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const value = await response.json();
    expect(response.status, `${method} ${path}: ${JSON.stringify(value)}`).toBe(status);
    return value as any;
  }
  const as = (id: string) => ({ cookie: cookieFor(id) });
  return { app, guest, call, as, token };
}

const rosterNames = (roster: { id: string; name: string }[]) =>
  Object.fromEntries(roster.map((person) => [person.id, person.name]));

test('ISC-28: the called word is seeded, set at the Keeper desk, exported as its own field and restored', async () => {
  const { app, call, as } = household();
  const desk = await call(as(ALEX), 'GET', '/admin/people');
  const words = Object.fromEntries(desk.map((p: any) => [p.id, [p.pronoun, p.called]]));
  expect(words[ALEX]).toEqual(['him', 'Daddy']);
  expect(words[SAM]).toEqual(['her', 'Mommy']);
  for (const girl of ['Maya', 'Nora']) expect(words[userId(girl)]).toEqual(['her', null]);
  for (const boy of ['Leo', 'Eli']) expect(words[userId(boy)]).toEqual(['him', null]);

  // Set, normalised and audited at the desk; a blank word clears it.
  const set = await call(as(ALEX), 'PATCH', `/admin/people/${SAM}`, { called: '  Mama  ' });
  expect(set.called).toBe('Mama');
  const audit = app.db.query<{ meta: string }, [string]>(
    "SELECT meta FROM audit_log WHERE action = 'admin.person.edit' AND target = ? ORDER BY id DESC LIMIT 1",
  ).get(SAM)!;
  expect(JSON.parse(audit.meta)).toEqual({ called: 'Mama' });
  expect((await call(as(ALEX), 'PATCH', `/admin/people/${SAM}`, { called: '' })).called).toBeNull();
  await call(as(ALEX), 'PATCH', `/admin/people/${SAM}`, { called: 'x'.repeat(25) }, 400);
  await call(as(ALEX), 'PATCH', `/admin/people/${SAM}`, { called: 'Mom\nmy' }, 400);
  await call(as(NORA), 'PATCH', `/admin/people/${SAM}`, { called: 'Mommy' }, 403);
  expect((await call(as(ALEX), 'PATCH', `/admin/people/${SAM}`, { called: 'Mommy' })).called).toBe('Mommy');

  // Exported as its own field beside the real name, and restored.
  const people = collectExport(app.db).find((file) => file.path === 'people.md')!.content!;
  expect(people).toContain('## Alex\n');
  expect(people).toContain('## Sam\n');
  expect(people).toContain('<!-- called: "Daddy" -->');
  expect(people).toContain('<!-- called: "Mommy" -->');
  const out = scratch('people-called-export-');
  writeExport(app.db, out);
  const target = join(scratch('people-called-restore-'), 'restored.sqlite');
  restore(out, target);
  const restored = openDb(target, allMigrations());
  try {
    const back = restored.query<{ name: string; called: string | null }, []>('SELECT name, called FROM users ORDER BY sort').all();
    expect(back.filter((p) => p.called)).toEqual([{ name: 'Alex', called: 'Daddy' }, { name: 'Sam', called: 'Mommy' }]);
    expect(back.length).toBeGreaterThanOrEqual(7);
  } finally {
    restored.close();
  }
});

test('ISC-28 desk: the Keeper desk edits a person\'s pronoun and called word; a guest has neither field', () => {
  const alex: AdminPerson = {
    id: ALEX, name: 'Alex', username: 'alex', glyph: '👤', role: 'admin', auth_kind: 'password', slug: 'alex',
    birthday: null, blurb: null, sort: 1, has_secret: true, locked: false, disabled_at: null, grants: [],
    pronoun: 'him', called: 'Daddy',
  };
  const form = formFrom(alex);
  expect([form.pronoun, form.called]).toEqual(['him', 'Daddy']);
  const html = renderToStaticMarkup(createElement(PersonFields, { value: form, onChange: () => {}, includeSecret: false, guest: false }));
  expect(html).toContain('Pronouns (used in the house prayer)');
  expect(html).toContain('<option value="him" selected="">him (he)</option>');
  expect(html).toContain('The kids call them');
  expect(html).toContain('value="Daddy"');
  const guestHtml = renderToStaticMarkup(createElement(PersonFields, { value: form, onChange: () => {}, includeSecret: false, guest: true }));
  expect(guestHtml).not.toContain('Pronouns (used in the house prayer)');
  expect(guestHtml).not.toContain('The kids call them');
  expect(personDraft({ ...form, called: '  ' })).toMatchObject({ pronoun: 'him', called: null });
  expect(personDraft({ ...form, called: ' Daddy ' })).toMatchObject({ called: 'Daddy' });
});

test('ISC-28 older export: a pre-Phase-48 export restores with the parents\' words; a newer one is taken as written', async () => {
  const { app, call, as } = household();
  const read = (path: string) => {
    const db = openDb(path, allMigrations());
    try {
      return db.query<{ name: string; pronoun: string; called: string | null }, []>(
        "SELECT name, pronoun, called FROM users WHERE pronoun <> 'her' OR called IS NOT NULL ORDER BY sort",
      ).all();
    } finally {
      db.close();
    }
  };
  // A newer export where the desk cleared both words: restored exactly so.
  await call(as(ALEX), 'PATCH', `/admin/people/${ALEX}`, { pronoun: 'her', called: null });
  await call(as(ALEX), 'PATCH', `/admin/people/${SAM}`, { called: null });
  for (const boy of ['Leo', 'Eli']) {
    await call(as(ALEX), 'PATCH', `/admin/people/${userId(boy)}`, { pronoun: 'her' });
  }
  const cleared = scratch('people-words-cleared-');
  writeExport(app.db, cleared);
  const preamble = readFileSync(join(cleared, 'people.md'), 'utf8').split('\n## ')[0]!;
  expect(preamble).toContain('<!-- people-fields:1 -->\n<!-- person-words:1 -->');
  const clearedDb = join(scratch('people-words-cleared-db-'), 'r.sqlite');
  restore(cleared, clearedDb);
  expect(read(clearedDb)).toEqual([]);

  // The same people as an export written before Phase 48 (no marker, no word
  // lines): the restore gives them what core migration 012 gave the live house.
  const older = scratch('people-words-older-');
  writeExport(app.db, older);
  const path = join(older, 'people.md');
  const legacy = readFileSync(path, 'utf8').replace('<!-- person-words:1 -->\n', '');
  expect(legacy).not.toContain('person-words');
  expect(legacy).not.toMatch(/<!-- (pronoun|called): /);
  await Bun.write(path, legacy);
  const olderDb = join(scratch('people-words-older-db-'), 'r.sqlite');
  restore(older, olderDb);
  expect(read(olderDb)).toEqual([
    { name: 'Alex', pronoun: 'him', called: 'Daddy' },
    { name: 'Sam', pronoun: 'her', called: 'Mommy' },
  ]);
});

test('ISC-15 pronouns: each person carries pronouns, set at the desk, exported and restored', async () => {
  const { app, call, as } = household();
  for (const boy of ['Alex', 'Leo', 'Eli']) {
    expect(pronounsFor(app.db, userId(boy))).toEqual({ object: 'him', possessive: 'his' });
  }
  for (const girl of ['Sam', 'Maya', 'Nora']) {
    expect(pronounsFor(app.db, userId(girl))).toEqual({ object: 'her', possessive: 'her' });
  }
  expect(pronounsFor(app.db, 'user_nobody')).toEqual({ object: 'her', possessive: 'her' });
  await call(as(ALEX), 'PATCH', `/admin/people/${MAYA}`, { pronoun: 'they' }, 400);
  expect((await call(as(ALEX), 'PATCH', `/admin/people/${MAYA}`, { pronoun: 'him' })).pronoun).toBe('him');
  expect(pronounsFor(app.db, MAYA)).toEqual({ object: 'him', possessive: 'his' });

  const out = scratch('people-pronoun-export-');
  writeExport(app.db, out);
  expect(readFileSync(join(out, 'people.md'), 'utf8').match(/<!-- pronoun: him -->/g)).toHaveLength(4);
  const target = join(scratch('people-pronoun-restore-'), 'restored.sqlite');
  restore(out, target);
  const restored = openDb(target, allMigrations());
  try {
    expect(restored.query<{ name: string }, []>("SELECT name FROM users WHERE pronoun = 'him' ORDER BY sort").all())
      .toEqual([{ name: 'Alex' }, { name: 'Maya' }, { name: 'Leo' }, { name: 'Eli' }]);
  } finally {
    restored.close();
  }
});

test('ISC-30 viewers: parents and guests read Alex and Sam, a girl reads Daddy and Mommy, sisters unchanged', async () => {
  const { guest, call, as } = household();
  const forAlex = rosterNames(await call(as(ALEX), 'GET', '/people'));
  const forSam = rosterNames(await call(as(SAM), 'GET', '/people'));
  const forGuest = rosterNames(await call(as(guest.id), 'GET', '/people'));
  const forNora = rosterNames(await call(as(NORA), 'GET', '/people'));
  for (const names of [forAlex, forSam, forGuest]) {
    expect([names[ALEX], names[SAM]]).toEqual(['Alex', 'Sam']);
  }
  expect([forNora[ALEX], forNora[SAM]]).toEqual(['Daddy', 'Mommy']);
  for (const names of [forAlex, forSam, forGuest, forNora]) {
    expect([names[MAYA], names[NORA], names[userId('Eli')]]).toEqual(['Maya', 'Nora', 'Eli']);
  }
  // The roster's shape is unchanged: the words themselves stay server-side.
  const roster = await call(as(NORA), 'GET', '/people');
  for (const person of roster) {
    expect(person).not.toHaveProperty('called');
    expect(person).not.toHaveProperty('pronoun');
  }
});

test('ISC-32 export: name fields never carry the called word; only the called line differs', async () => {
  const { app, call, as } = household();
  // Content written while the words are live: a parent's and a girl's.
  await call(as(ALEX), 'POST', '/m/grocery/items', { name: 'Fixture __called_milk__' });
  await call(as(NORA), 'POST', '/m/grocery/items', { name: 'Fixture __called_bread__' });
  const withWords = collectExport(app.db);
  app.db.query('UPDATE users SET called = NULL').run();
  const without = collectExport(app.db);
  const text = (files: typeof withWords) => new Map(files
    .filter((file) => file.path !== 'manifest.json')
    .map((file) => [file.path, file.content ?? Buffer.from(file.bytes ?? []).toString('base64')]));
  const a = text(withWords);
  const b = text(without);
  expect(a.size).toBeGreaterThan(5);
  expect([...a.keys()]).toEqual([...b.keys()]);
  for (const [path, content] of a) {
    if (path === 'people.md') {
      expect(content.split('\n').filter((line) => !line.startsWith('<!-- called: ')).join('\n')).toBe(b.get(path)!);
    } else {
      expect(content, path).toBe(b.get(path)!);
    }
  }
  const people = a.get('people.md')!;
  expect(people).not.toMatch(/^## (Daddy|Mommy)$/m);
  for (const [path, content] of a) if (path !== 'people.md') expect(content, path).not.toMatch(/\b(Daddy|Mommy)\b/);
});

test('ISC-48 matrix: the called word is render-only and composes with the guest mask, viewer by subject', async () => {
  const { app, guest, call, as, token } = household();
  // Two shared items: one a parent added, one the guest added.
  await call(as(ALEX), 'POST', '/m/grocery/items', { name: 'Fixture __matrix_eggs__' });
  await call(as(guest.id), 'POST', '/m/grocery/items', { name: 'Fixture __matrix_tea__' });
  const adders = (state: any) => Object.fromEntries(state.items.map((item: any) => [item.name, item.added_by_name]));

  const butler = token('Butler', ALEX);
  const helper = token('Helper', SAM);
  const girlsAgent = token('Nora agent', NORA);
  const viewers: [string, { cookie?: string; bearer?: string }, 'girl' | 'grown-up' | 'guest'][] = [
    ['girl', as(NORA), 'girl'],
    ['parent', as(ALEX), 'grown-up'],
    ['other parent', as(SAM), 'grown-up'],
    ['guest', as(guest.id), 'guest'],
    ['Butler bound to Alex', { bearer: butler }, 'grown-up'],
    ['Helper bound to Sam', { bearer: helper }, 'grown-up'],
    ['an agent bound to a girl', { bearer: girlsAgent }, 'girl'],
  ];
  let cells = 0;
  for (const [label, who, kind] of viewers) {
    const names = rosterNames(await call(who, 'GET', '/people'));
    const parents = kind === 'girl' ? ['Daddy', 'Mommy'] : ['Alex', 'Sam'];
    expect([names[ALEX], names[SAM]], label).toEqual(parents);
    expect([names[MAYA], names[NORA]], label).toEqual(['Maya', 'Nora']);
    expect(names[guest.id], label).toBeUndefined();
    const shared = adders(await call(who, 'GET', '/m/grocery/state'));
    expect(shared['Fixture __matrix_eggs__'], label).toBe(parents[0]);
    // The guest mask still applies first: only the guest reads her own name.
    expect(shared['Fixture __matrix_tea__'], label).toBe(kind === 'guest' ? 'Visiting Nana' : 'the house');
    cells += 6;
  }

  // The bare wall: nobody signed in reads first names (ISA fog, until Alex decides).
  expect(nameFor(app.db, ALEX, 'Alex', null)).toBe('Alex');
  expect(JSON.stringify(await (await app.fetch(new Request('http://burrow.local/api/panel'))).json())).not.toMatch(/\b(Daddy|Mommy)\b/);

  // A wall session acting as a girl resolves to her, and the seam answers in her words.
  const wallToken = crypto.randomUUID();
  app.db.query('INSERT INTO tasks_wall_sessions(token_hash,user_id,by_person,parent,expires_at) VALUES (?,?,?,?,?)')
    .run(sha256(wallToken), NORA, NORA, 0, Date.now() + 60_000);
  const wall = wallActor(app.db, new Request('http://burrow.local/api/panel/m/tasks/list', { headers: { 'x-burrow-wall-session': wallToken } }));
  const wallViewer = wall.actor.kind === 'user' ? wall.actor.user.id : null;
  expect(wallViewer).toBe(NORA);
  expect(namePeople(app.db, [{ id: ALEX, name: 'Alex' }, { id: SAM, name: 'Sam' }, { id: MAYA, name: 'Maya' }, { id: guest.id, name: guest.name }], wallViewer)
    .map((p) => p.name)).toEqual(['Daddy', 'Mommy', 'Maya']);
  expect(maskGuest(app.db, { id: guest.id, name: guest.name }, wallViewer).name).toBe('Someone');
  cells += 4;
  expect(cells).toBe(46);

  // Render-only: nothing written carries the word. Rows hold ids and real names.
  expect(app.db.query<{ name: string }, []>("SELECT name FROM users WHERE name IN ('Daddy','Mommy')").all()).toEqual([]);
  const written = app.db.query<{ meta: string; target: string | null }, []>("SELECT meta, target FROM audit_log WHERE action LIKE 'grocery.%'").all();
  expect(written.length).toBeGreaterThan(0);
  for (const row of written) expect(JSON.stringify(row)).not.toMatch(/\b(Daddy|Mommy)\b/);
  const items = app.db.query<{ added_by: string }, []>("SELECT added_by FROM grocery_items WHERE name = 'Fixture __matrix_eggs__'").all();
  expect(items).toEqual([{ added_by: ALEX }]);
});
