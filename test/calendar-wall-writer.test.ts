/**
 * The wall's writer: its grant check, its access proof, where it may send, and
 * its token (run ISA wall-kit ISC-66, ISC-67, ISC-143; plan
 * v3 sections 3, 4 and 16). Each guard is paired with the case that must fail.
 */

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { READONLY_SCOPE, TOKEN_URL, WRITE_SCOPES, assertReadOnlyScope } from '../server/modules/calendar/google.ts';
import { tick } from '../server/modules/calendar/sync.ts';
import { wallIdFor } from '../server/modules/calendar/write/ids.ts';
import {
  WALL_SCOPE, WallRefusal, assertWallScope, deleteWallEvent, getWallEvent, ownedByWall, patchWallEvent, wallToken, writerStatus, wrongAccount,
} from '../server/modules/calendar/write/writer.ts';
import { EVENTS, PROOF, WALL_ACCOUNT, WORK_ACCOUNT, cleanupWall, configureWall, picnic, removeWallDir, wallHouse } from './fixtures/calendar-wall.ts';

afterEach(cleanupWall);
afterAll(removeWallDir);

const refusal = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    if (error instanceof WallRefusal) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('the grant must be exactly calendar.events (ISC-67)', () => {
  test('only the one scope passes; more, less or another is refused', () => {
    expect(WALL_SCOPE).toBe('https://www.googleapis.com/auth/calendar.events');
    expect(WALL_SCOPE).toBe(WRITE_SCOPES[1]!);
    expect(assertWallScope(WALL_SCOPE)).toBe(WALL_SCOPE);
    for (const bad of [
      '', '   ', undefined, `${WALL_SCOPE} ${READONLY_SCOPE}`, WRITE_SCOPES[0], `${WALL_SCOPE}.owned`,
      `openid ${WALL_SCOPE}`, `email ${WALL_SCOPE}`, READONLY_SCOPE, 'https://www.googleapis.com/auth/calendar.app.created',
    ]) {
      expect(() => assertWallScope(bad), String(bad)).toThrow(WallRefusal);
    }
    // The two read keys keep their own exact check, which refuses the wall's scope.
    expect(() => assertReadOnlyScope(WALL_SCOPE)).toThrow(/can WRITE/);
  });

  test('a wider grant on the wall key switches adding off before the access proof, and leaves reading alone', async () => {
    const h = wallHouse({ allow: true });
    configureWall();
    h.google.wallScope = `${WALL_SCOPE} ${READONLY_SCOPE}`;
    expect((await h.add(picnic(), { session: h.pin('Nora') })).status).toBe(200);
    expect(h.google.calls.map((c) => c.url)).toEqual([TOKEN_URL]);
    expect(writerStatus(h.app.db).state).toBe('refused');
    const panel = await (await h.app.fetch(new Request('http://burrow.local/api/panel'), '192.0.2.42')).json();
    expect(panel.blocks.calendar.adds.allowed).toBe(false);
    // A refused key is not asked again until a parent's check.
    await h.add(picnic(2), { session: h.pin('Nora') });
    expect(h.google.calls).toHaveLength(1);
    // The family feed still syncs with its read-only key.
    const outcomes = await tick(h.app.db, Date.now());
    expect(outcomes.find((o) => o.feed === 'family')?.result).toBe('synced');
  });
});

describe('the access proof (plan v3 section 3, with the lead\'s correction)', () => {
  test('writerWithoutPrivateAccess and writer pass; owner and every other role are refused', async () => {
    for (const [role, state] of [['writerWithoutPrivateAccess', 'ready'], ['writer', 'ready'], ['owner', 'refused'], ['reader', 'refused'], ['freeBusyReader', 'refused']] as const) {
      const h = wallHouse();
      configureWall();
      h.google.role = role;
      await wallToken(h.app.db).catch(() => undefined);
      expect(writerStatus(h.app.db), role).toMatchObject({ state, role: state === 'ready' ? role : null });
      cleanupWall();
    }
  });

  test('404, 401 and a plain 403 are refused; 429, 5xx, a rate-limit 403 and a lost answer are busy', async () => {
    const cases: [Response | 'lost', string][] = [
      [Response.json({}, { status: 404 }), 'refused'], [Response.json({}, { status: 401 }), 'refused'], [Response.json({}, { status: 403 }), 'refused'],
      [Response.json({}, { status: 429 }), 'busy'], [Response.json({}, { status: 503 }), 'busy'], ['lost', 'busy'],
      [Response.json({ error: { errors: [{ reason: 'rateLimitExceeded' }] } }, { status: 403 }), 'busy'],
    ];
    for (const [reply, state] of cases) {
      const h = wallHouse();
      configureWall();
      h.google.answer = (call) => (call.url === PROOF ? reply : undefined);
      const no = await refusal(wallToken(h.app.db));
      expect(`${cases.findIndex((c) => c[0] === reply)} ${no.state}`).toBe(`${cases.findIndex((c) => c[0] === reply)} ${state}`);
      cleanupWall();
    }
  });

  test('one refresh in flight is joined, and the token is cached', async () => {
    const h = wallHouse();
    configureWall();
    await Promise.all([wallToken(h.app.db), wallToken(h.app.db), wallToken(h.app.db)]);
    await wallToken(h.app.db);
    expect(h.google.calls.map((c) => c.url)).toEqual([TOKEN_URL, PROOF]);
  });
});

describe('where the wall may send (ISC-66, ISC-143)', () => {
  const destinationCases: [string, () => void, RegExp][] = [
    ['the alias primary', () => { process.env.BURROW_CAL_FAMILY_CALENDAR_ID = 'Primary'; }, /never "primary"/],
    ['the wall account\'s own calendar', () => { process.env.BURROW_CAL_FAMILY_CALENDAR_ID = WALL_ACCOUNT.toUpperCase(); }, /wall account's own/],
    ['the explicit work id, in other case', () => {
      process.env.BURROW_CAL_WORK_CALENDAR_ID = 'FAMILY-CAL@group.calendar.google.com';
    }, /work calendar/],
    ['a work feed not yet resolved', () => {
      process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';
    }, /cannot yet tell/],
    ['no family id', () => { delete process.env.BURROW_CAL_FAMILY_CALENDAR_ID; }, /not set/],
  ];
  for (const [name, set, words] of destinationCases) {
    test(`refused before any request: ${name}`, async () => {
      const h = wallHouse({ allow: true });
      configureWall();
      set();
      expect((await refusal(wallToken(h.app.db))).message).toMatch(words);
      const res = await h.add(picnic(), { session: h.pin('Nora') });
      expect(res.status).toBe(409);
      expect(h.google.calls).toEqual([]);
    });
  }

  test('the family id equal to the work feed\'s learned address, in other case, is refused', async () => {
    const h = wallHouse();
    configureWall();
    process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';
    h.app.db.query("UPDATE calendar_feeds SET account_email = ? WHERE id = 'work'").run('Family-Cal@Group.Calendar.Google.com');
    expect((await refusal(wallToken(h.app.db))).message).toMatch(/work calendar/);
    expect(h.google.calls).toEqual([]);
    // A learned work address that is another calendar lets the wall through.
    h.app.db.query("UPDATE calendar_feeds SET account_email = ? WHERE id = 'work'").run(WORK_ACCOUNT);
    await wallToken(h.app.db);
    expect(h.google.calls.map((c) => c.url)).toEqual([TOKEN_URL, PROOF]);
  });

  test('a get of an id that is not the wall\'s shape is refused with no request', async () => {
    const h = wallHouse();
    configureWall();
    const token = await wallToken(h.app.db);
    const before = h.google.calls.length;
    for (const id of ['phoneevent123', `${wallIdFor('sheet-key-00000001')}/../x`, `${wallIdFor('sheet-key-00000001')}?alt=x`]) {
      expect((await refusal(getWallEvent(h.app.db, token, id))).message).toMatch(/outside what the wall may send/);
      // H2: a change or a removal of another shape of id is refused the same way, before any request.
      expect((await refusal(patchWallEvent(h.app.db, token, id, {}, '"1"', () => {}))).message).toMatch(/outside what the wall may send/);
      expect((await refusal(deleteWallEvent(h.app.db, token, id, '"1"', () => {}))).message).toMatch(/outside what the wall may send/);
    }
    expect(h.google.calls.length).toBe(before);
  });

  test('a recorded add and sync: every wall request is under the family id; the read keys never carry the wall\'s token', async () => {
    const h = wallHouse({ allow: true });
    configureWall();
    process.env.BURROW_CAL_WORK_REFRESH_TOKEN = 'work-refresh';
    process.env.BURROW_CAL_WORK_CALENDAR_ID = WORK_ACCOUNT;
    await tick(h.app.db, Date.now());
    await h.add(picnic(), { session: h.pin('Nora') });
    await tick(h.app.db, Date.now() + 600_000);
    const wall = h.google.calls.filter((c) => c.auth === 'Bearer at:wall-refresh');
    expect(wall.length).toBeGreaterThan(1);
    for (const call of wall) expect(call.url.startsWith(EVENTS), call.url).toBe(true);
    const nonGet = h.google.calls.filter((c) => c.method !== 'GET' && c.url !== TOKEN_URL);
    expect(nonGet.map((c) => `${c.auth} ${c.method} ${c.url}`)).toEqual([`Bearer at:wall-refresh POST ${EVENTS}`]);
    for (const call of h.google.calls.filter((c) => c.auth?.includes('family') || c.auth?.includes('work'))) expect(call.method).toBe('GET');
    expect(h.google.calls.some((c) => c.url.includes(encodeURIComponent(WORK_ACCOUNT)) && c.auth === 'Bearer at:wall-refresh')).toBe(false);
  });
});

describe('an event is the wall\'s own only when its mark reads back (plan v3 section 6)', () => {
  const id = wallIdFor('sheet-key-00000001');
  const mine = { id, source: { title: 'The Burrow wall', url: `https://burrow.invalid/wall/${id}` }, creator: { email: WALL_ACCOUNT } };
  // Restated 2026-11-22 for review finding 2: the mark alone proves the key made the event; another
  // creator is the wrong account, said by `wrongAccount`, and no longer makes the event someone else's.
  test('the same id and the source url; another creator is the wrong account, not another event', () => {
    const h = wallHouse();
    configureWall();
    expect(ownedByWall(mine, id)).toBe(true);
    expect(ownedByWall({ ...mine, creator: { email: 'family@example.test' } }, id)).toBe(true);
    for (const bad of [
      { ...mine, id: wallIdFor('other-key-0000001') }, { ...mine, source: undefined }, { ...mine, source: { url: 'https://burrow.invalid/wall/x' } },
    ]) {
      expect(ownedByWall(bad as Record<string, unknown>, id)).toBe(false);
    }
    expect(wrongAccount(h.app.db, mine)).toBe(false);
    expect(wrongAccount(h.app.db, { ...mine, creator: { email: WALL_ACCOUNT.toUpperCase() } })).toBe(false);
    expect(wrongAccount(h.app.db, { ...mine, creator: undefined })).toBe(false);
    expect(wrongAccount(h.app.db, { ...mine, creator: { email: 'family@example.test' } })).toBe(true);
    delete process.env.BURROW_CAL_WALL_ACCOUNT;
    expect(wrongAccount(h.app.db, { ...mine, creator: { email: 'family@example.test' } })).toBe(false);
  });
});
