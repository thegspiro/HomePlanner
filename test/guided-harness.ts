import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, mintToken } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { addMember, ensureStates, ensureVerseStates, saveNote, setPrefs, upsertDeck } from '../server/modules/scriptorium/index.ts';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { ONE_CORINTHIANS_10_31 } from './fixtures/family-verses.ts';

export const START = '2026-10-06T15:00:00.000Z';
export const M = '/api/m/scriptorium';
export function fixture(count = 4) {
  const dir = mkdtempSync(join(tmpdir(), 'burrow-guided-'));
  const path = join(dir, 'test.sqlite');
  const app = createApp(path);
  const db = app.db;
  seedUsers(db);
  const me = userId('Nora'), other = userId('Eli'), keeper = userId('Alex');
  const deck = upsertDeck(db, 'Guided fixture');
  for (const user of [me, other]) addMember(db, deck, user);
  const f = ONE_CORINTHIANS_10_31;
  const notes = Array.from({ length: count }, (_, i) => saveNote(db, deck,
    { kind: 'verse', reference: `Fixture ${i}:1`, text: f.text, sort: i },
    { prepared: { masks: f.masks, extras: f.extras } }));
  for (const user of [me, other]) { ensureStates(db, user); ensureVerseStates(db,user); }
  const session = (user: string) => {
    const raw = rid('guided-session');
    db.query('INSERT INTO sessions (id,user_id,created_at,expires_at,user_agent) VALUES (?,?,?,?,?)')
      .run(sha256(raw), user, START, '2028-01-01T00:00:00Z', 'guided-test');
    return { cookie: `${COOKIE}=${raw}` };
  };
  const token = (user: string, keeperScope = false) => ({ bearer: mintToken(db, 'guided fixture',
    ['core:read', 'scriptorium:read', 'scriptorium:write', ...(keeperScope ? ['scriptorium:keeper'] : [])], user).token });
  const member = session(me), adult = session(keeper);
  const call = async (route: string, method = 'GET', body?: unknown, auth = member) => {
    const headers: Record<string, string> = { host: 'burrow.local', origin: 'http://burrow.local' };
    if ('cookie' in auth) headers.cookie = auth.cookie;
    if ('bearer' in auth) headers.authorization = `Bearer ${auth.bearer}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const r = await app.fetch(new Request(`http://burrow.local${route.startsWith('/api/') ? route : M + route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: r.status, body: await r.json() as any };
  };
  return { app, db, dir, path, me, other, keeper, deck, notes, session, token, member, adult, call,
    enable: (user = me) => setPrefs(db, user, { guided_learning: true }),
    clone: () => {const target=join(dir,`${rid('clone')}.sqlite`); db.query('VACUUM INTO ?').run(target); return openDb(target,allMigrations());},
    close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}
export type Fixture = ReturnType<typeof fixture>;
export function rows(f: Fixture, table: string) { return f.db.query(`SELECT * FROM ${table} ORDER BY rowid`).all(); }
export function history(f: Fixture) { return { verses: rows(f, 'verse_state'), reviews: rows(f, 'reviews') }; }
