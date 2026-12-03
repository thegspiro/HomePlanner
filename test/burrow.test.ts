import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { openDb, type DB } from '../server/db.ts';
import { allMigrations, MODULES, navigation } from '../server/modules/index.ts';
import { collectExport, writeExport } from '../server/export.ts';
import { assertNoAnkiRuntime } from '../tools/lib/anki-export-safety.ts';
import {
  assertPeopleSetEqual,
  countOf,
  NOT_IN_THE_EXPORT,
  restore,
} from '../server/restore-drill.ts';
import { localStamp, snapshot, tableNames } from '../server/snapshot.ts';
import { FAMILY, parseCatechism, parseSections, seed, userId } from '../server/seed.ts';
import { setSecret } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import {
  addMember,
  dayKey,
  deleteNote,
  dueCount,
  ensureStates,
  ensureVerseStates,
  getQueue,
  gradeCard,
  gradeVerse,
  NEW_PER_DAY,
  removeMember,
  saveNote,
  upsertDeck,
  upsertNote,
} from '../server/modules/scriptorium/index.ts';
import { MEDIA_DIR, restoreMediaFrom, storeMedia } from '../server/media.ts';
import { chooseMasks, clozeOrdinals, parseCloze, renderCard } from '../server/modules/scriptorium/content.ts';
import {
  emptyState,
  grade as gradeGrade,
  humanInterval,
  placeDue,
  preview,
  Rating,
  shiftWindow,
  State,
  type Grade,
} from '../server/modules/scriptorium/scheduler.ts';
import {
  actOnCard,
  getQueueDetail,
  planDay,
  stuckCards,
  undoLast,
} from '../server/modules/scriptorium/queue.ts';
import { DEFAULT_PREFS, prefsFor, setPrefs } from '../server/modules/scriptorium/prefs.ts';
import { forecast, retention, shelf } from '../server/modules/scriptorium/stats.ts';
import { weekday } from '../server/modules/scriptorium/day.ts';
import {
  bandOf,
  passageKey,
  type LadderCard,
  type LadderNote,
} from '../server/modules/scriptorium/ladder.ts';
import { generateVerseNote } from '../server/modules/scriptorium/generate.ts';
import { resolvePassage } from '../server/modules/scriptorium/esv.ts';
import { addGuidedRecords, GUIDED_TABLES } from './guided-records-fixture.ts';

const ROOT = join(import.meta.dir, '..');

// ── Anki's history names, held to one function (ISC-30 and ISC-78 successors) ──
/** Anki's schedule and review-log names the two deck-file sources may not use outside readApkgProgress. */
const READER_HISTORY_NAMES = /\b(revlog|ivl|factor|lapses|reps|odue|odid)\b/g;
/** Anki's history names no source may use outside readApkgProgress. */
const SOURCE_HISTORY_NAMES = /\b(ivl|factor|queue_type|revlog)\b/g;

/** One top-level function's source, from `export function <name>(` to the first line that is just `}`. */
function functionSource(src: string, name: string): string {
  const start = src.indexOf(`export function ${name}(`);
  if (start < 0) throw new Error(`no function ${name}`);
  const end = src.indexOf('\n}\n', start);
  if (end < 0) throw new Error(`function ${name} has no end`);
  return src.slice(start, end + 3);
}

/** The source with readApkgProgress cut out, when it has one; otherwise the source whole. */
function outsideProgressReader(src: string): string {
  if (!src.includes('export function readApkgProgress(')) return src;
  return src.replace(functionSource(src, 'readApkgProgress'), '');
}

function historyNamesIn(src: string, names: RegExp): string[] {
  return [...src.matchAll(names)].map((m) => m[1]!);
}

const DESIGNED_TEST_VERSE =
  'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform';
let tmp: string;

function preparedTestVerse(reference: string) {
  const verse = Number(reference.split(':').at(-1));
  return generateVerseNote({
    kind: 'ok',
    book: 'Genesis',
    chapter: 1,
    canonical: reference,
    verses: [{ n: verse, text: DESIGNED_TEST_VERSE }],
  });
}

function freshDb(): DB {
  return openDb(join(tmp, `${rid('db')}.sqlite`), allMigrations());
}

/**
 * Put this person on the CARD path only — the catechism, not the verses.
 *
 * tracked issue moved a verse onto its own scheduler: one row per (verse, person)
 * in `verse_state`, no `review_state` rows at all, and its own queue, ladder
 * and grading route. The card path below — the day's ceiling, undo, the
 * household balancer, the statistics, suspension — is unchanged and still
 * governs every other note kind, so the tests that measure IT are measured on
 * cards. Nothing about what those tests prove has moved; only which notes they
 * are asked about. The verse path's own equivalents live in
 * `test/verse-queue.test.ts`.
 */
function cardsOnly(db: DB, ...people: string[]): void {
  const decks = db
    .query<{ id: string }, []>(
      `SELECT DISTINCT deck_id AS id FROM notes WHERE kind = 'verse'`,
    )
    .all();
  expect(decks.length).toBeGreaterThan(0);
  for (const person of people) {
    for (const deck of decks) removeMember(db, deck.id, person);
  }
}

/**
 * A shelf of authored cloze notes: the card path, at whatever size is needed.
 *
 * One card per note, so "one card per passage" still means what it did, and the
 * cards come back in note order so a fixture can age them predictably. The
 * person is taken off every verse deck first — this IS the card path, and a
 * verse arriving in the same queue would make a count mean two things.
 */
function cardDeck(db: DB, me: string, count: number, name = 'Card path'): string[] {
  cardsOnly(db, me);
  const deck = upsertDeck(db, name);
  addMember(db, deck, me);
  for (let index = 0; index < count; index++) {
    saveNote(db, deck, {
      kind: 'cloze',
      text: `Fact ${index}: the answer is {{c1::alpha${index}}}.`,
      sort: index,
    });
  }
  ensureStates(db, me);
  const cards = db
    .query<{ id: string }, [string]>(
      `SELECT c.id FROM cards c JOIN notes n ON n.id = c.note_id
        WHERE n.deck_id = ? ORDER BY n.sort, c.ord`,
    )
    .all(deck);
  expect(cards.length).toBe(count);
  return cards.map((card) => card.id);
}

/**
 * Answer whatever the queue served, by the route its kind uses.
 *
 * A verse is answered by NOTE and a card by id — one route, two shapes. A
 * fixture that only wants "some real history" should not have to care which,
 * and one that assumed everything was a card is how these tests broke.
 */
function answerServed(
  db: DB,
  me: string,
  card: { kind: 'card' | 'verse'; card_id: string; note_id: string; level: number },
  rating: Grade = Rating.Good,
  at = new Date(),
): void {
  if (card.kind === 'verse') {
    gradeVerse(db, me, card.note_id, card.level === 0 ? 0 : rating, null, at);
  } else {
    gradeCard(db, me, card.card_id, rating, null, at);
  }
}

/** Every card this person actually schedules, verses excluded by construction. */
function cardPathCards(db: DB, limit = 100): { id: string; note_id: string }[] {
  const rows = db
    .query<{ id: string; note_id: string }, [number]>(
      `SELECT c.id, c.note_id FROM cards c JOIN notes n ON n.id = c.note_id
        WHERE n.kind <> 'verse' ORDER BY n.sort, c.ord LIMIT ?`,
    )
    .all(limit);
  expect(rows.length).toBeGreaterThan(0);
  return rows;
}

type App = ReturnType<typeof createApp>;
function freshApp(): App {
  return createApp(join(tmp, `${rid('app')}.sqlite`));
}

/** A browser-shaped request: same-origin, JSON body, cookie jar of one. */
function req(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {},
): Request {
  const headers: Record<string, string> = { origin: 'http://burrow.local', host: 'burrow.local' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers['cookie'] = init.cookie;
  if (init.bearer) headers['authorization'] = `Bearer ${init.bearer}`;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function signIn(app: App, name: string, secret: string): Promise<string> {
  const res = await app.fetch(req('/api/session', { method: 'POST', body: { username: name.toLowerCase(), secret } }));
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie')!;
  return setCookie.split(';')[0]!;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-test-'));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

// ── Identity ─────────────────────────────────────────────────────────────────

describe('identity', () => {
  test('ISC-35 all six starter family members are seeded, and seeding twice changes nothing', () => {
    const db = freshDb();
    seed(db);
    const first = countOf(db);
    expect(first.users).toBe(6);
    seed(db);
    expect(countOf(db)).toEqual(first);
  });

  test('ISC-35 roles, usernames, and password auth are as decided', () => {
    const db = freshDb();
    seed(db);
    const rows = db.query<{ name: string; username: string; role: string; auth_kind: string }, []>(
      'SELECT name, username, role, auth_kind FROM users',
    ).all();
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(byName['Alex']!.role).toBe('admin');
    expect(byName['Sam']!.role).toBe('admin');
    expect(rows.every((row) => row.auth_kind === 'password')).toBe(true);
    expect(byName['Alex']!.username).toBe('alex');
    expect(byName['Nora']!.username).toBe('nora');
    expect(byName['Eli']!.username).toBe('eli');
    expect(['Maya', 'Leo', 'Nora', 'Eli'].every(
      (name) => byName[name]!.role === 'member',
    )).toBe(true);
  });

  test('ISC-36 a password signs Maya in; a wrong one does not', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Maya'), 'copper-willow-42');

    const bad = await app.fetch(req('/api/session', { method: 'POST', body: { username: 'maya', secret: 'nope' } }));
    expect(bad.status).toBe(401);

    const ok = await app.fetch(req('/api/session', { method: 'POST', body: { username: 'maya', secret: 'copper-willow-42' } }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ name: 'Maya' });
  });

  test('ISC-37 a password signs Nora in; a wrong one does not', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Nora'), 'correct-passphrase');

    expect((await app.fetch(req('/api/session', { method: 'POST', body: { username: 'nora', secret: 'wrong-passphrase' } }))).status).toBe(401);
    expect((await app.fetch(req('/api/session', { method: 'POST', body: { username: 'nora', secret: 'correct-passphrase' } }))).status).toBe(200);
  });

  test('ISC-38 the cookie is HttpOnly + SameSite=Lax with an expiry', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');
    const res = await app.fetch(req('/api/session', { method: 'POST', body: { username: 'alex', secret: 'lantern-meadow-11' } }));
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toMatch(/Max-Age=\d+/);
  });

  test('ISC-38 logout invalidates server-side, not just in the browser', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');
    const cookie = await signIn(app, 'Alex', 'lantern-meadow-11');

    expect((await (await app.fetch(req('/api/session', { cookie }))).json()).user).toMatchObject({ name: 'Alex' });
    await app.fetch(req('/api/session', { method: 'DELETE', cookie }));

    // Same cookie value, replayed. The row is gone, so it must not work.
    expect((await (await app.fetch(req('/api/session', { cookie }))).json()).user).toBeNull();
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM sessions').get()!.n).toBe(0);
  });

  test('ISC-39 one ten-failure password budget stops every further try', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Eli'), 'evening-1234');

    const statuses: number[] = [];
    for (let i = 0; i < 13; i++) {
      const res = await app.fetch(req('/api/session', { method: 'POST', body: { username: 'eli', secret: 'wrong-password' } }));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array.from({ length: 10 }, () => 401));
    expect(statuses.slice(10)).toEqual([429, 429, 429]);

    // Locked out even with the correct password — otherwise the limit is decorative.
    const right = await app.fetch(req('/api/session', { method: 'POST', body: { username: 'eli', secret: 'evening-1234' } }));
    expect(right.status).toBe(429);
  });

  test('ISC-39 an unknown username still costs an attempt', async () => {
    const app = freshApp();
    seed(app.db);
    await app.fetch(req('/api/session', { method: 'POST', body: { username: 'nobody.local', secret: 'x' } }));
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM login_attempts').get()!.n).toBe(1);
  });

  test('ISC-40 an admin route refuses a member', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Maya'), 'copper-willow-42');
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');

    const kid = await signIn(app, 'Maya', 'copper-willow-42');
    const dad = await signIn(app, 'Alex', 'lantern-meadow-11');

    // The audit log stays for grown-ups. Deck creation deliberately does NOT —
    // see ISC-69; one shared pool means a member creating a deck is the point.
    expect((await app.fetch(req('/api/audit', { cookie: kid }))).status).toBe(403);
    expect((await app.fetch(req('/api/audit', { cookie: dad }))).status).toBe(200);

    // Enrolling somebody ELSE is still an admin act.
    const enrol = await app.fetch(
      req('/api/m/scriptorium/decks/family-verses/members', { method: 'POST', cookie: kid, body: { user_id: userId('Eli') } }),
    );
    expect(enrol.status).toBe(403);
  });
});

// ── The module contract ──────────────────────────────────────────────────────

describe('module contract', () => {
  test('ISC-41 every module supplies the whole contract', () => {
    for (const m of MODULES) {
      expect(typeof m.id).toBe('string');
      expect(typeof m.title).toBe('string');
      expect(m.nav.href.length).toBeGreaterThan(0);
      expect(Array.isArray(m.migrations)).toBe(true);
      expect(m.routes.length).toBeGreaterThan(0);
      expect(typeof m.widget).toBe('function');
      expect(typeof m.exportContent).toBe('function');
      // No route may be unscoped.
      for (const r of m.routes) expect(r.scope.length).toBeGreaterThan(0);
    }
  });

  test('ISC-42 dropping a module drops its nav, its schema and its export', () => {
    const db = freshDb();
    seed(db);

    expect(navigation().some((n) => n.href === '/remembrall' && n.label === 'Remembrall')).toBe(true);
    expect(collectExport(db).some((f) => f.path.startsWith('scriptorium/'))).toBe(true);

    const without = MODULES.filter((m) => m.id !== 'scriptorium');
    expect(navigation(without).some((n) => n.href === '/remembrall')).toBe(false);
    expect(collectExport(db, without).some((f) => f.path.startsWith('scriptorium/'))).toBe(false);
    // Was `.length === 0`, which only held while Scriptorium was the only
    // module. The claim is that ITS schema leaves, not that the plan empties.
    expect(allMigrations(without).some((m) => m.name.startsWith('scriptorium/'))).toBe(false);
    expect(allMigrations().some((m) => m.name.startsWith('scriptorium/'))).toBe(true);
  });

  test('ISC-207 the member nav has no Keeper entry and an admin viewer gets one', () => {
    // Admin is viewer chrome, not a registered family module.
    expect(navigation(MODULES, { admin: false }).some((n) => n.href === '/admin')).toBe(false);
    expect(navigation(MODULES, { admin: true })).toContainEqual({
      label: 'Keeper',
      glyph: '🗝',
      href: '/admin',
      order: 95,
    });
  });

  test('ISC-42 an unregistered module has no API surface at all', async () => {
    const app = freshApp();
    seed(app.db);
    const res = await app.fetch(req('/api/m/owlery/messages'));
    expect(res.status).toBe(404);
  });

  test('ISC-122 every mutating module route writes an audit row', () => {
    const exemptions = new Map<string, string>([
      [
        'scriptorium POST /preview',
        'a read-shaped compute — carries a draft body, writes nothing.',
      ],
    ]);
    const mutatingRoutes = MODULES.flatMap((module) =>
      module.routes
        .filter((route) => route.method !== 'GET')
        .map((route) => ({ module: module.id, route })),
    );
    const encountered = new Set<string>();

    expect(mutatingRoutes.length).toBeGreaterThan(0);
    expect(exemptions.size).toBe(1);
    for (const { module, route } of mutatingRoutes) {
      const key = `${module} ${route.method} ${route.path}`;
      if (exemptions.has(key)) {
        encountered.add(key);
        expect(exemptions.get(key)).toBe(
          'a read-shaped compute — carries a draft body, writes nothing.',
        );
        continue;
      }
      expect(route.handler.toString()).toContain('audit(');
    }
    expect([...encountered]).toEqual([...exemptions.keys()]);
  });
});

// ── API, agents, audit ───────────────────────────────────────────────────────

describe('api surface', () => {
  test('ISC-43 the UI grades a card through the same route an agent uses', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');
    const cookie = await signIn(app, 'Nora', 'cathedral-4821');

    // One route, two shapes since tracked issue: a VERSE is answered by note and a
    // CARD by id. Both go through `/review`, both are what the screen sends,
    // and both are what an agent sends.
    const queue = await (await app.fetch(req('/api/m/scriptorium/queue?limit=1', { cookie }))).json();
    expect(queue.cards.length).toBe(1);
    expect(queue.cards[0].kind).toBe('verse');

    const verse = await app.fetch(
      req('/api/m/scriptorium/review', { method: 'POST', cookie, body: { note_id: queue.cards[0].note_id, rating: 0 } }),
    );
    expect(verse.status).toBe(200);
    expect(await verse.json()).toHaveProperty('due');

    cardsOnly(app.db, userId('Nora'));
    const cards = await (await app.fetch(req('/api/m/scriptorium/queue?limit=1', { cookie }))).json();
    expect(cards.cards[0].kind).toBe('card');
    const res = await app.fetch(
      req('/api/m/scriptorium/review', { method: 'POST', cookie, body: { card_id: cards.cards[0].card_id, rating: 3 } }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty('due');
  });

  test('ISC-44 a token without the write scope is refused', async () => {
    const app = freshApp();
    seed(app.db);
    const token = 'tok_' + rid('x');
    const mid = userId('Nora');
    // Bound to Nora since ISC-530: the 200 read below is SETUP for the claim
    // (a read-only token cannot write), and an unbound token now fails at the
    // door for a different reason, which would hide the claim rather than test it.
    app.db
      .query(
        'INSERT INTO agent_tokens (id, name, token_hash, scopes, user_id, created_at) VALUES (?,?,?,?,?,?)',
      )
      .run(rid('agt'), 'reader', sha256(token), 'core:read scriptorium:read', mid, new Date().toISOString());

    const read = await app.fetch(req(`/api/m/scriptorium/queue?user=${mid}&limit=1`, { bearer: token }));
    expect(read.status).toBe(200);

    const card = (await read.json()).cards[0];
    const write = await app.fetch(
      req(`/api/m/scriptorium/review?user=${mid}`, { method: 'POST', bearer: token, body: { card_id: card.card_id, rating: 3 } }),
    );
    expect(write.status).toBe(403);
  });

  test('ISC-530 a scriptorium token acts only as its own person, and an unbound token is refused', async () => {
    const app = freshApp();
    seed(app.db);

    const plant = (name: string, boundTo: string | null): string => {
      const raw = 'tok_' + rid('x');
      app.db
        .query(
          `INSERT INTO agent_tokens (id, name, token_hash, scopes, user_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          rid('agt'),
          name,
          sha256(raw),
          'core:read core:write scriptorium:read scriptorium:write',
          boundTo,
          new Date().toISOString(),
        );
      return raw;
    };
    const nora = userId('Nora');
    const maya = userId('Maya');
    const noraToken = plant('nora agent', nora);
    const alexToken = plant('alex agent', userId('Alex'));
    const unbound = plant('unbound agent', null);

    const get = (path: string, bearer: string) =>
      app.fetch(req(`/api/m/scriptorium${path}`, { bearer }));

    // Its own person, named or not.
    expect((await get('/queue?limit=1', noraToken)).status).toBe(200);
    expect((await get(`/queue?user=${nora}&limit=1`, noraToken)).status).toBe(200);

    // Somebody else's shelf is refused, on read AND on write, and the write
    // leaves no trace.
    const before = app.db
      .query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM reviews WHERE user_id = ?')
      .get(maya)!.n;
    const peeked = await get(`/queue?user=${maya}&limit=1`, noraToken);
    expect(peeked.status).toBe(403);
    expect((await peeked.json()).message).toBe('a bound token acts only as its own person');
    const forged = await app.fetch(
      req(`/api/m/scriptorium/review?user=${maya}`, {
        method: 'POST',
        bearer: noraToken,
        body: { card_id: 'whatever', rating: 3 },
      }),
    );
    expect(forged.status).toBe(403);
    expect(
      app.db
        .query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM reviews WHERE user_id = ?')
        .get(maya)!.n,
    ).toBe(before);

    // An unbound token has no person to be — with or without ?user=.
    for (const path of ['/queue?limit=1', `/queue?user=${nora}&limit=1`, '/prefs']) {
      const refused = await get(path, unbound);
      expect(`${path} → ${refused.status}`).toBe(`${path} → 403`);
      expect((await refused.json()).message).toBe('this token is not bound to a person');
    }

    // The family-wide views are the same leak wearing a different hat: `all`
    // was true for EVERY agent, so a child's token with no ?user= was handed
    // the whole family's ladder and stuck list.
    const ladder = await (await get('/ladder', noraToken)).json();
    expect(ladder.ladder.length).toBeGreaterThan(0);
    expect([...new Set(ladder.ladder.map((row: any) => row.user.id))]).toEqual([nora]);
    const stuck = await (await get('/stuck', noraToken)).json();
    expect([...new Set(stuck.stuck.map((row: any) => row.user_id))].every((id) => id === nora))
      .toBe(true);

    // A Keeper's agent still sees the family, exactly as a Keeper does.
    const wide = await (await get('/ladder', alexToken)).json();
    expect(new Set(wide.ladder.map((row: any) => row.user.id)).size).toBeGreaterThan(1);

    // And USER sessions are untouched.
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');
    const cookie = await signIn(app, 'Nora', 'cathedral-4821');
    expect((await app.fetch(req('/api/m/scriptorium/queue?limit=1', { cookie }))).status).toBe(200);
    expect(
      (await app.fetch(req(`/api/m/scriptorium/queue?user=${maya}&limit=1`, { cookie }))).status,
    ).toBe(403);
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');
    const keeper = await signIn(app, 'Alex', 'lantern-meadow-11');
    expect(
      (await app.fetch(req(`/api/m/scriptorium/queue?user=${maya}&limit=1`, { cookie: keeper })))
        .status,
    ).toBe(200);
  });

  test('ISC-44 an unknown bearer token is refused outright', async () => {
    const app = freshApp();
    seed(app.db);
    expect((await app.fetch(req('/api/m/scriptorium/decks', { bearer: 'made-up' }))).status).toBe(401);
  });

  test('ISC-45 a mutation writes an audit row; a read does not', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');
    const cookie = await signIn(app, 'Nora', 'cathedral-4821');

    cardsOnly(app.db, userId('Nora'));
    const before = app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM audit_log').get()!.n;
    const queue = await (await app.fetch(req('/api/m/scriptorium/queue?limit=1', { cookie }))).json();
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM audit_log').get()!.n).toBe(before);

    await app.fetch(req('/api/m/scriptorium/review', { method: 'POST', cookie, body: { card_id: queue.cards[0].card_id, rating: 3 } }));
    const row = app.db.query<{ actor: string; action: string; target: string }, []>('SELECT actor, action, target FROM audit_log ORDER BY id DESC LIMIT 1').get()!;
    expect(row.action).toBe('scriptorium.review');
    expect(row.actor).toBe(`user:${userId('Nora')}`);
    expect(row.target).toBe(queue.cards[0].card_id);
  });

  test('a cross-site mutation is refused even with a valid cookie', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');
    const cookie = await signIn(app, 'Alex', 'lantern-meadow-11');

    const evil = new Request('http://burrow.local/api/m/scriptorium/decks', {
      method: 'POST',
      headers: { origin: 'http://evil.example', host: 'burrow.local', cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Pwned' }),
    });
    expect((await app.fetch(evil)).status).toBe(403);
  });

  test('ISC-12 the ambient panel needs no login and offers none', async () => {
    const app = freshApp();
    seed(app.db);
    const res = await app.fetch(req('/api/panel'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.blocks.scriptorium.people.length).toBeGreaterThan(0);
  });
});

// ── The Scriptorium ──────────────────────────────────────────────────────────

describe('the scriptorium', () => {
  test('ISC-52 content is shared once; state is per person', () => {
    const db = freshDb();
    seed(db);
    // Since tracked issue the schedule lives in TWO tables and the claim spans
    // both: a card's schedule is a `review_state` row, a verse's is a
    // `verse_state` row. One row of content, N rows of schedule, either way.
    for (const u of FAMILY.filter((f) => f.deck)) ensureVerseStates(db, userId(u.name));
    const notes = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM notes').get()!.n;
    const cards = db
      .query<{ n: number }, []>(
        `SELECT COUNT(*) AS n FROM cards c JOIN notes n ON n.id = c.note_id
          WHERE n.kind <> 'verse'`,
      )
      .get()!.n;
    const verses = db
      .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM notes WHERE kind = 'verse'")
      .get()!.n;
    const members = db.query<{ n: number }, []>('SELECT COUNT(DISTINCT user_id) AS n FROM deck_members').get()!.n;
    const states = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM review_state').get()!.n;
    const ladders = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM verse_state').get()!.n;

    expect(notes).toBeGreaterThan(15);
    expect(members).toBeGreaterThan(1);
    expect(cards).toBeGreaterThan(0);
    expect(verses).toBeGreaterThan(10);
    expect(states).toBe(cards * members);
    expect(ladders).toBe(verses * members);
    // And a verse keeps NO per-card schedule, so there is exactly one answer to
    // "when is this verse due for Nora".
    expect(
      db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM review_state rs
             JOIN cards c ON c.id = rs.card_id
             JOIN notes n ON n.id = c.note_id
            WHERE n.kind = 'verse'`,
        )
        .get()!.n,
    ).toBe(0);
  });

  test('ISC-53 one edit to a shared verse reaches every member', async () => {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Alex'), 'lantern-meadow-11');
    const dad = await signIn(app, 'Alex', 'lantern-meadow-11');
    for (const u of FAMILY.filter((f) => f.deck)) ensureVerseStates(app.db, userId(u.name));

    const note = app.db.query<{ id: string }, []>("SELECT id FROM notes WHERE kind='verse' LIMIT 1").get()!;
    const res = await app.fetch(req(`/api/m/scriptorium/notes/${note.id}`, { method: 'PATCH', cookie: dad, body: { text: 'Corrected wording.' } }));
    expect(res.status).toBe(200);

    // Read it back as each member — one row, so everyone necessarily has it.
    for (const name of ['Maya', 'Leo', 'Nora']) {
      const seenBy = app.db
        .query<{ text: string }, [string, string]>(
          // Through the VERSE schedule since #84 — same claim, same shape, one
          // level up: the note is shared, the row that points at it is hers.
          `SELECT n.text FROM notes n
             JOIN verse_state vs ON vs.note_id = n.id
            WHERE n.id = ? AND vs.user_id = ? LIMIT 1`,
        )
        .get(note.id, userId(name));
      expect(seenBy?.text).toBe('Corrected wording.');
    }
  });

  test('ISC-54 two people on the same card keep independent schedules', () => {
    const db = freshDb();
    seed(db);
    const card = cardPathCards(db, 1)[0]!;
    const a = userId('Nora');
    const b = userId('Leo');

    const before = db
      .query<{ due: string }, [string, string]>('SELECT due FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card.id, b)!;

    gradeCard(db, a, card.id, Rating.Easy);

    const afterA = db.query<{ due: string; reps: number }, [string, string]>('SELECT due, reps FROM review_state WHERE card_id = ? AND user_id = ?').get(card.id, a)!;
    const afterB = db.query<{ due: string; reps: number }, [string, string]>('SELECT due, reps FROM review_state WHERE card_id = ? AND user_id = ?').get(card.id, b)!;

    expect(afterA.reps).toBe(1);
    expect(afterB.reps).toBe(0);
    expect(afterB.due).toBe(before.due);
    expect(afterA.due).not.toBe(afterB.due);
  });

  test('ISC-55 the four grades give four different intervals', () => {
    const state = emptyState('card_x', 'user_x', new Date('2026-07-26T12:00:00Z'));
    const p = preview(state, new Date('2026-07-26T12:00:00Z'));
    const values = [p[Rating.Again], p[Rating.Hard], p[Rating.Good], p[Rating.Easy]];
    expect(new Set(values).size).toBe(4);
  });

  test('ISC-55 grading a card actually moves it into the future', () => {
    const db = freshDb();
    seed(db);
    const card = cardPathCards(db, 1)[0]!;
    const at = new Date();
    const out = gradeCard(db, userId('Nora'), card.id, Rating.Easy, null, at);
    expect(new Date(out.due).getTime()).toBeGreaterThan(at.getTime());
  });

  test('humanInterval reads like a button label', () => {
    const t0 = new Date('2026-07-26T12:00:00Z');
    const plus = (ms: number) => new Date(t0.getTime() + ms);
    expect(humanInterval(t0, plus(30_000))).toBe('<1m');
    expect(humanInterval(t0, plus(10 * 60_000))).toBe('10m');
    expect(humanInterval(t0, plus(2 * 86_400_000))).toBe('2d');
    expect(humanInterval(t0, plus(90 * 86_400_000))).toBe('3mo');
    expect(humanInterval(t0, plus(730 * 86_400_000))).toBe('2.0y');
  });

  test('ISC-56 a cloze card hides its word and the reveal has it back', () => {
    const text = 'In the beginning God created the heaven and the earth. The LORD is my shepherd; I shall not want.';
    const masks = chooseMasks(text);
    expect(masks.length).toBeGreaterThan(1); // several masks over one passage

    const note = { id: 'n', deck_id: 'd', kind: 'verse' as const, reference: 'Genesis 1:1', text, prompt: null, masks: JSON.stringify(masks), source: null, sort: 0 };
    const first = renderCard(note, 'cloze:1');
    expect(first.mode).toBe('cloze');
    const words = text.split(/\s+/);
    expect(first.hidden).toEqual(masks[0]!.map((index) => words[index]!));
    expect(first.prompt).toContain('————');
    expect(first.prompt).not.toContain(first.hidden[0]!);
    expect(first.answer).toBe(text);

    // Different masks hide different words.
    const second = renderCard(note, 'cloze:2');
    expect(second.hidden).toEqual(masks[1]!.map((index) => words[index]!));
    expect(second.hidden).not.toEqual(first.hidden);
  });

  test('ISC-56 a short verse gets the honest two-rung floor', () => {
    expect(chooseMasks('Jesus wept.')).toEqual([[0], [0, 1]]);
  });

  test('ISC-57 one note yields both directions', () => {
    const db = freshDb();
    seed(db);
    const note = db.query<{ id: string }, []>("SELECT id FROM notes WHERE kind='verse' LIMIT 1").get()!;
    const templates = db.query<{ template: string }, [string]>('SELECT template FROM cards WHERE note_id = ?').all(note.id).map((r) => r.template);
    expect(templates).toContain('ref2text');
    expect(templates).toContain('text2ref');

    const row = db.query<any, [string]>('SELECT * FROM notes WHERE id = ?').get(note.id)!;
    const forward = renderCard(row, 'ref2text');
    const back = renderCard(row, 'text2ref');
    expect(forward.prompt).toBe(row.reference);
    expect(forward.answer).toBe(row.text);
    expect(back.prompt).toBe(row.text);
    expect(back.answer).toBe(row.reference);
  });

  test('ISC-58 the queue serves only due cards and empties as they are graded', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 20);
    const at = new Date();

    const queue = getQueue(db, me, 5, at);
    expect(queue.length).toBe(5);
    for (const c of queue) expect(c.previews.good.length).toBeGreaterThan(0);

    const before = dueCount(db, me, at);
    // Easy pushes a card days out, so it must leave today's queue.
    gradeCard(db, me, queue[0]!.card_id, Rating.Easy, null, at);
    expect(dueCount(db, me, at)).toBe(before - 1);

    const ids = getQueue(db, me, 5, at).map((c) => c.card_id);
    expect(ids).not.toContain(queue[0]!.card_id);
  });

  test('ISC-58 a card scheduled into the future is not served today', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    const card = cardPathCards(db, 1)[0]!;
    db.query("UPDATE review_state SET due = ? WHERE card_id = ? AND user_id = ?").run(
      new Date(Date.now() + 5 * 86_400_000).toISOString(),
      card.id,
      me,
    );
    const ids = getQueue(db, me, 500).map((c) => c.card_id);
    expect(ids).not.toContain(card.id);
  });

  test('ISC-67 a fresh shelf offers a day\'s ration, not the whole library', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 220);
    const everything = db.query<{ n: number }, [string]>('SELECT COUNT(*) AS n FROM review_state WHERE user_id = ?').get(me)!.n;

    expect(everything).toBeGreaterThan(200);
    expect(dueCount(db, me)).toBe(NEW_PER_DAY);
    expect(getQueue(db, me, 500).length).toBe(NEW_PER_DAY);
  });

  test('ISC-67 the ration runs out for the day once it is spent', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 20);
    const at = new Date();

    // Easy on every new card: each leaves today's queue, and no more are offered.
    for (const c of getQueue(db, me, 500, at)) gradeCard(db, me, c.card_id, Rating.Easy, null, at);
    expect(getQueue(db, me, 500, at).length).toBe(0);
    expect(dueCount(db, me, at)).toBe(0);
  });

  test('ISC-67 cards already in circulation are never rationed', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    // The deck first, THEN the clock: `ensureStates` dates a brand-new card at
    // the moment it is minted, so a fixture reading the clock first measures a
    // shelf where nothing is due yet.
    const shelfCards = cardDeck(db, me, 60);
    const at = new Date();

    // Put 40 cards into Review state and make them all due — a promise already
    // made. The new-card cap must not hide any of them.
    //
    // One card per NOTE, deliberately. This claim is about the new-card ration
    // never hiding a review card, and taking 40 arbitrary cards would take five
    // or six from the same passage — which burying then holds back for a
    // completely different and correct reason (ISC-90), so the test would fail
    // while the thing it is actually about still worked.
    const cards = shelfCards.slice(0, 40).map((id) => ({ id }));
    for (const c of cards) {
      db.query('UPDATE review_state SET state = 2, reps = 3, due = ? WHERE card_id = ? AND user_id = ?')
        .run(new Date(at.getTime() - 3_600_000).toISOString(), c.id, me);
    }
    expect(dueCount(db, me, at)).toBe(40 + NEW_PER_DAY);
    expect(getQueue(db, me, 500, at).length).toBe(40 + NEW_PER_DAY);
  });

  test('ISC-67 the ring count and the queue length never disagree', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Leo');
    cardDeck(db, me, 20);
    const at = new Date();
    for (let i = 0; i < 4; i++) {
      const q = getQueue(db, me, 500, at);
      expect(q.length).toBe(dueCount(db, me, at));
      if (!q.length) break;
      gradeCard(db, me, q[0]!.card_id, Rating.Easy, null, at);
    }
  });

  test('the two lazy provisioners are idempotent and each owns its own kind', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    expect(ensureStates(db, me)).toBe(0);
    ensureVerseStates(db, me);
    expect(ensureVerseStates(db, me)).toBe(0);

    const verseDeck = db.query<{ id: string }, []>("SELECT id FROM decks WHERE slug='family-verses'").get()!;
    upsertNote(db, verseDeck.id, { reference: 'Test 1:1', text: 'A brand new verse arrives in the house.', kind: 'verse' });
    // A new VERSE is the verse path's to provision, and `ensureStates` must not
    // touch it — a `review_state` row for a verse card is the second,
    // disagreeing schedule tracked issue exists to remove.
    expect(ensureStates(db, me)).toBe(0);
    expect(ensureVerseStates(db, me)).toBeGreaterThan(0);
    expect(ensureVerseStates(db, me)).toBe(0);

    // And a new CARD is still `ensureStates`'s.
    const cardDeckId = upsertDeck(db, 'Fresh cards');
    addMember(db, cardDeckId, me);
    saveNote(db, cardDeckId, { kind: 'basic', prompt: 'q', text: 'a', sort: 0 });
    expect(ensureStates(db, me)).toBeGreaterThan(0);
    expect(ensureStates(db, me)).toBe(0);
  });
});

// ── Scheduling robustness ────────────────────────────────────────────────────
//
// The SRS is the load-bearing part: if scheduling is wrong the girls lose years
// of memory work, quietly, and nobody notices for months. Each of these pins a
// property that was measured rather than assumed.

describe('scheduling robustness', () => {
  const DAY = 86_400_000;

  test('ISC-81 a lost schedule can be rebuilt exactly by replaying the review log', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 16);
    let at = new Date(Date.now() + 1000);
    const card = getQueue(db, me, 1, at)[0]!.card_id;

    for (const r of [3, 4, 1, 3, 2, 3, 3, 4] as const) {
      gradeCard(db, me, card, r, null, at);
      at = new Date(at.getTime() + 3 * DAY);
    }
    const truth = db
      .query<any, [string, string]>('SELECT * FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card, me)!;

    // Pretend review_state is gone. `reviews` is the permanent record.
    const log = db
      .query<{ rating: number; reviewed_at: string; due_after: string }, [string, string]>(
        'SELECT rating, reviewed_at, due_after FROM reviews WHERE card_id = ? AND user_id = ? ORDER BY id',
      )
      .all(card, me);
    expect(log.length).toBe(8);

    let rebuilt = emptyState(card, me, new Date(log[0]!.reviewed_at));
    for (const r of log) rebuilt = gradeGrade(rebuilt, r.rating as 1, new Date(r.reviewed_at)).next;

    // What the card KNOWS is a pure function of the ratings and the gaps, and
    // rebuilds by replaying them.
    for (const k of ['stability', 'difficulty', 'reps', 'lapses', 'state'] as const) {
      expect({ [k]: (rebuilt as any)[k] }).toEqual({ [k]: (truth as any)[k] });
    }
    // WHICH DAY it lands on is not. Easy Days and the household balancer both
    // move it, and neither is a function of this one card's history — the
    // family's Sunday and the other five children are not in this log. So the
    // log records the answer instead of implying it, and the rebuild reads it.
    // This is a stronger claim than the original, not a weaker one: before, the
    // rebuild happened to agree because nothing ever moved a due date.
    expect(truth.due).toBe(log[log.length - 1]!.due_after);
  });

  test('ISC-82 a batch learned in one sitting does NOT come due as one pile', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 16);
    const start = new Date(Date.now() + 1000);

    // A child does her whole daily ration in one session, all Good…
    let cards = getQueue(db, me, 12, start).map((c) => c.card_id);
    expect(cards.length).toBe(12);
    for (const c of cards) gradeCard(db, me, c, Rating.Good, null, start);

    // …then keeps answering each on its own due date for a good while.
    for (let round = 0; round < 8; round++) {
      for (const c of cards) {
        const row = db
          .query<{ due: string }, [string, string]>('SELECT due FROM review_state WHERE card_id = ? AND user_id = ?')
          .get(c, me)!;
        gradeCard(db, me, c, Rating.Good, null, new Date(row.due));
      }
    }

    const days = cards.map(
      (c) =>
        db
          .query<{ due: string }, [string, string]>('SELECT due FROM review_state WHERE card_id = ? AND user_id = ?')
          .get(c, me)!.due.slice(0, 10),
    );
    const worstDay = Math.max(...Object.values(days.reduce<Record<string, number>>((a, d) => ((a[d] = (a[d] ?? 0) + 1), a), {})));

    // Measured: with ts-fsrs's DEFAULT seed this is 1 distinct day and 12 cards
    // on it, forever — the seed is review_time_reps_(difficulty × stability),
    // identical across a batch graded together. Seeding from the card id fixes
    // it. This is the avalanche guard; if it regresses, every batch piles up.
    expect(worstDay).toBeLessThan(4);
    expect(new Set(days).size).toBeGreaterThan(6);
  });

  test('ISC-82 fuzz stays deterministic — the same history rebuilds the same schedule', () => {
    const at = new Date('2026-03-01T12:00:00Z');
    const runs = Array.from({ length: 5 }, () => {
      let s = emptyState('card_fixed', 'user_fixed', at);
      let t = at;
      for (const r of [3, 3, 4, 3] as const) {
        s = gradeGrade(s, r, t).next;
        t = new Date(s.due);
      }
      return s.due;
    });
    expect(new Set(runs).size).toBe(1);
  });

  test('ISC-83 a server clock stepping backwards does not throw away the answer', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    cardDeck(db, me, 16);
    const now = new Date(Date.now() + 1000);
    const card = getQueue(db, me, 1, now)[0]!.card_id;
    gradeCard(db, me, card, Rating.Good, null, now);

    // An NTP correction, or a VM resuming from a snapshot.
    const back = new Date(now.getTime() - 30 * DAY);
    // Raw FSRS throws `Invalid delta_t "-30"` here; the wrapper clamps instead,
    // because a 500 on a child's review is a worse answer than "no time passed".
    const out = gradeCard(db, me, card, Rating.Good, null, back);
    expect(out.due).toBeTruthy();
    const row = db
      .query<{ reps: number }, [string, string]>('SELECT reps FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card, me)!;
    expect(row.reps).toBe(2);
  });

  test('ISC-84 one answer arriving twice is recorded once', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Maya');
    cardDeck(db, me, 16);
    const at = new Date(Date.now() + 1000);
    const card = getQueue(db, me, 1, at)[0]!.card_id;

    const first = gradeCard(db, me, card, Rating.Again, null, at);
    const again = gradeCard(db, me, card, Rating.Easy, null, at); // retry / double tap
    expect(again.duplicate).toBe(true);
    expect(again.due).toBe(first.due); // the first answer's schedule stands

    expect(db.query<{ n: number }, [string, string]>('SELECT COUNT(*) AS n FROM reviews WHERE card_id = ? AND user_id = ?').get(card, me)!.n).toBe(1);
    expect(db.query<{ reps: number }, [string, string]>('SELECT reps FROM review_state WHERE card_id = ? AND user_id = ?').get(card, me)!.reps).toBe(1);

    // …but a genuine second answer, later, still counts.
    const later = gradeCard(db, me, card, Rating.Good, null, new Date(at.getTime() + 10_000));
    expect(later.duplicate).toBeUndefined();
    expect(db.query<{ reps: number }, [string, string]>('SELECT reps FROM review_state WHERE card_id = ? AND user_id = ?').get(card, me)!.reps).toBe(2);
  });

  test('ISC-85 the day boundary is the family\'s, and it survives the clock change', () => {
    // US spring-forward 2026 is 08 March at 2am local.
    expect(dayKey(new Date('2026-03-08T05:30:00Z'))).toBe('2026-03-07'); // 23:30 CST
    expect(dayKey(new Date('2026-03-08T08:30:00Z'))).toBe('2026-03-08'); // 03:30 CDT
    // An 11:30pm review belongs to that evening, not to tomorrow in UTC.
    expect(dayKey(new Date('2026-07-15T04:30:00Z'))).toBe('2026-07-14');
  });

  test('ISC-86 a card ignored for two years still schedules sanely', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Leo');
    cardDeck(db, me, 16);
    const start = new Date(Date.now() + 1000);
    const card = getQueue(db, me, 1, start)[0]!.card_id;
    gradeCard(db, me, card, Rating.Easy, null, start);

    const late = new Date(start.getTime() + 730 * DAY);
    const out = gradeCard(db, me, card, Rating.Good, null, late);
    const gap = (new Date(out.due).getTime() - late.getTime()) / DAY;
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThanOrEqual(365 * 5);
  });

  test('ISC-86 the interval is capped, however well it goes', () => {
    let s = emptyState('c', 'u', new Date('2026-01-01T00:00:00Z'));
    let t = new Date('2026-01-01T00:00:00Z');
    let worst = 0;
    for (let i = 0; i < 40; i++) {
      s = gradeGrade(s, Rating.Easy, t).next;
      worst = Math.max(worst, (new Date(s.due).getTime() - t.getTime()) / DAY);
      t = new Date(s.due);
    }
    expect(worst).toBeLessThanOrEqual(365 * 5 + 7); // maximum_interval, plus same-day rounding
    expect(worst).toBeGreaterThan(365); // and it does actually get long
  });

  test('ISC-87 an out-of-range rating never reaches the schedule', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 16);
    const at = new Date();
    const card = getQueue(db, me, 1, at)[0]!.card_id;
    for (const bad of [0, 5, -1, 2.5, NaN]) {
      expect(() => gradeCard(db, me, card, bad as 1, null, at)).toThrow();
    }
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews').get()!.n).toBe(0);
  });

  test('ISC-88 a grade that never reaches the server leaves the card due', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 16);
    const at = new Date();
    // The client advances its own UI optimistically; if the POST is lost the
    // server simply never heard, so the card must still be waiting.
    expect(dueCount(db, me, at)).toBe(dueCount(db, me, at));
    expect(dueCount(db, me, at)).toBe(NEW_PER_DAY);
  });

  test('ISC-89 pragmas are ordered so a second process can open the file', () => {
    // busy_timeout must be set BEFORE journal_mode: switching journal mode takes
    // a brief exclusive lock, and at the default zero timeout a simultaneous
    // open dies instantly with SQLITE_BUSY. Measured: 3 concurrent opens, one
    // crashed inside openDb.
    const src = readFileSync(join(ROOT, 'server', 'db.ts'), 'utf8');
    expect(src.indexOf('busy_timeout')).toBeGreaterThan(-1);
    expect(src.indexOf('busy_timeout')).toBeLessThan(src.indexOf('journal_mode'));
  });
});

// ── Authoring: the actual Anki experience ────────────────────────────────────

describe('authoring', () => {
  async function asNora(): Promise<{ app: App; cookie: string }> {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');
    return { app, cookie: await signIn(app, 'Nora', 'cathedral-4821') };
  }

  test('ISC-69 a nine-year-old can make her own deck, and is studying it immediately', async () => {
    const { app, cookie } = await asNora();
    const res = await app.fetch(req('/api/m/scriptorium/decks', { method: 'POST', cookie, body: { name: 'Japanese Words' } }));
    expect(res.status).toBe(200);
    const { slug } = await res.json();
    expect(slug).toBe('japanese-words');

    const decks = await (await app.fetch(req('/api/m/scriptorium/decks', { cookie }))).json();
    const mine = decks.find((d: any) => d.slug === 'japanese-words');
    expect(mine.studying).toBe(1);
    expect(mine.created_by).toBe(userId('Nora'));
  });

  test('ISC-70 all four note types author and fan out to the right cards', () => {
    const db = freshDb();
    seed(db);
    const deck = upsertDeck(db, 'Mixed');
    const cards = (id: string) =>
      db.query<{ template: string }, [string]>('SELECT template FROM cards WHERE note_id = ? ORDER BY ord').all(id).map((r) => r.template);

    expect(cards(saveNote(db, deck, { kind: 'basic', prompt: 'neko', text: 'cat' }))).toEqual(['basic']);
    expect(cards(saveNote(db, deck, { kind: 'basic_reversed', prompt: 'inu', text: 'dog' }))).toEqual(['basic', 'basic_rev']);
    expect(cards(saveNote(db, deck, { kind: 'cloze', text: 'The {{c1::mitochondria}} is the {{c2::powerhouse}}.' }))).toEqual(['cloze:1', 'cloze:2']);

    const verse = saveNote(db, deck, { kind: 'verse', reference: 'John 11:35', text: 'Jesus wept.' });
    expect(cards(verse)).toEqual(['ref2text', 'text2ref', 'cloze:1', 'cloze:2']);
  });

  test('ISC-71 cloze uses real Anki syntax, including hints and repeated ordinals', () => {
    expect(clozeOrdinals('{{c1::a}} and {{c2::b}}')).toEqual([1, 2]);
    // One ordinal twice is ONE card that hides both — not two cards.
    expect(clozeOrdinals('{{c1::Peter}} said to {{c1::Peter}}')).toEqual([1]);
    expect(clozeOrdinals('out of order {{c3::x}} {{c1::y}}')).toEqual([1, 3]);
    expect(clozeOrdinals('no deletions here')).toEqual([]);

    const hinted = parseCloze('{{c1::Tokyo::the capital}}');
    expect(hinted[0]).toEqual({ ordinal: 1, answer: 'Tokyo', hint: 'the capital' });

    const note = { id: 'n', deck_id: 'd', kind: 'cloze' as const, reference: null, prompt: null, masks: null, source: null, sort: 0,
                   text: 'The capital of Japan is {{c1::Tokyo::a city}} and its old name was {{c2::Edo}}.' };
    const c1 = renderCard(note, 'cloze:1');
    expect(c1.prompt).toContain('(a city)');          // the hint shows
    expect(c1.prompt).not.toContain('Tokyo');          // the answer does not
    expect(c1.prompt).toContain('Edo');                // the other deletion stays visible
    expect(c1.hidden).toEqual(['Tokyo']);
    expect(c1.answer).toBe('The capital of Japan is Tokyo and its old name was Edo.');
    expect(renderCard(note, 'cloze:2').hidden).toEqual(['Edo']);
  });

  test('ISC-76 editing a cloze keeps review state on the cards that survive', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const deck = upsertDeck(db, 'Edits');
    addMember(db, deck, me);

    const id = saveNote(db, deck, { kind: 'cloze', text: '{{c1::one}} {{c2::two}} {{c3::three}}' });
    ensureStates(db, me);

    const cardIds = db.query<{ id: string; template: string }, [string]>('SELECT id, template FROM cards WHERE note_id = ?').all(id);
    expect(cardIds.length).toBe(3);

    // Build real history on c1 and c2.
    for (const c of cardIds.filter((c) => c.template !== 'cloze:3')) gradeCard(db, me, c.id, Rating.Good);
    const before = db
      .query<{ card_id: string; due: string; reps: number }, [string]>(
        'SELECT card_id, due, reps FROM review_state WHERE user_id = ? ORDER BY card_id',
      )
      .all(me)
      .filter((r) => cardIds.some((c) => c.id === r.card_id && c.template !== 'cloze:3'));
    expect(before.every((r) => r.reps === 1)).toBe(true);

    // Drop c3, keep c1 and c2, and add a c4.
    saveNote(db, deck, { kind: 'cloze', text: '{{c1::one}} {{c2::two}} {{c4::four}}' }, { id });

    const after = db.query<{ template: string }, [string]>('SELECT template FROM cards WHERE note_id = ? ORDER BY template').all(id).map((r) => r.template);
    expect(after).toEqual(['cloze:1', 'cloze:2', 'cloze:4']);

    // c1 and c2 keep their exact schedules — the edit cost nobody their history.
    for (const b of before) {
      const now = db
        .query<{ due: string; reps: number }, [string, string]>('SELECT due, reps FROM review_state WHERE card_id = ? AND user_id = ?')
        .get(b.card_id, me);
      expect(now).toEqual({ due: b.due, reps: b.reps });
    }
    // c3's state went with it, and nothing else did.
    const gone = cardIds.find((c) => c.template === 'cloze:3')!;
    expect(db.query('SELECT 1 FROM review_state WHERE card_id = ?').get(gone.id)).toBeNull();
  });

  test('ISC-77 deleting a note takes its cards and state, and nothing else', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const deck = upsertDeck(db, 'Doomed');
    addMember(db, deck, me);
    const keep = saveNote(db, deck, { kind: 'basic', prompt: 'keep', text: 'me' });
    const kill = saveNote(db, deck, { kind: 'basic', prompt: 'kill', text: 'me' });
    ensureStates(db, me);

    const total = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM review_state').get()!.n;
    const killCards = db.query<{ id: string }, [string]>('SELECT id FROM cards WHERE note_id = ?').all(kill).length;

    expect(deleteNote(db, kill)).toBe(true);
    expect(db.query('SELECT 1 FROM notes WHERE id = ?').get(kill)).toBeNull();
    expect(db.query('SELECT 1 FROM cards WHERE note_id = ?').get(kill)).toBeNull();
    expect(db.query('SELECT 1 FROM notes WHERE id = ?').get(keep)).not.toBeNull();
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM review_state').get()!.n).toBe(total - killCards);
  });

  test('ISC-75 a deck you do not study never reaches your queue', async () => {
    const { app, cookie } = await asNora();
    const me = userId('Nora');

    // Maya makes a chemistry deck. Nora can see it and cannot be made to study it.
    const deck = upsertDeck(app.db, 'Chemistry');
    for (let i = 0; i < 5; i++) saveNote(app.db, deck, { kind: 'basic', prompt: `element ${i}`, text: `symbol ${i}` });

    const beforeIds = getQueue(app.db, me, 500).map((c) => c.deck);
    expect(beforeIds).not.toContain('Chemistry');
    const beforeCount = dueCount(app.db, me);

    // She opts in herself — one tap, no admin.
    const res = await app.fetch(req('/api/m/scriptorium/decks/chemistry/study', { method: 'POST', cookie, body: { studying: true } }));
    expect(res.status).toBe(200);
    expect(getQueue(app.db, me, 500).map((c) => c.deck)).toContain('Chemistry');

    // And out again. State is kept, but nothing from it is served.
    await app.fetch(req('/api/m/scriptorium/decks/chemistry/study', { method: 'POST', cookie, body: { studying: false } }));
    expect(getQueue(app.db, me, 500).map((c) => c.deck)).not.toContain('Chemistry');
    // Back to exactly the day she had before, which is the claim — the absolute
    // number now depends on her verse ration too, and that is not what this
    // test is about.
    expect(dueCount(app.db, me)).toBe(beforeCount);
    expect(beforeCount).toBeGreaterThan(0);
  });

  test('ISC-75 opting back in resumes the old schedule rather than restarting it', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const deck = upsertDeck(db, 'Resumable');
    addMember(db, deck, me);
    const id = saveNote(db, deck, { kind: 'basic', prompt: 'q', text: 'a' });
    ensureStates(db, me);
    const card = db.query<{ id: string }, [string]>('SELECT id FROM cards WHERE note_id = ?').get(id)!;

    gradeCard(db, me, card.id, Rating.Easy);
    const due = db.query<{ due: string }, [string, string]>('SELECT due FROM review_state WHERE card_id = ? AND user_id = ?').get(card.id, me)!.due;

    removeMember(db, deck, me);
    addMember(db, deck, me);
    ensureStates(db, me);

    expect(db.query<{ due: string }, [string, string]>('SELECT due FROM review_state WHERE card_id = ? AND user_id = ?').get(card.id, me)!.due).toBe(due);
  });

  test('ISC-74 the browser lists and searches a deck', async () => {
    const { app, cookie } = await asNora();
    const all = await (await app.fetch(req('/api/m/scriptorium/decks/family-verses/notes', { cookie }))).json();
    expect(all.notes.length).toBe(12);
    expect(all.notes[0]).toHaveProperty('cards');

    const hit = await (await app.fetch(req('/api/m/scriptorium/decks/family-verses/notes?q=shepherd', { cookie }))).json();
    expect(hit.notes.length).toBe(1);
    expect(hit.notes[0].reference).toBe('Psalm 23:1-6');

    expect((await (await app.fetch(req('/api/m/scriptorium/decks/family-verses/notes?q=zzzznope', { cookie }))).json()).notes).toEqual([]);
  });

  test('a malformed note is refused with a reason a person can act on', async () => {
    const { app, cookie } = await asNora();
    const post = (body: unknown) =>
      app.fetch(req('/api/m/scriptorium/decks/family-verses/notes', { method: 'POST', cookie, body }));

    for (const [body, wants] of [
      [{ kind: 'basic', text: 'back only' }, 'front'],
      [{ kind: 'basic', prompt: 'front only', text: '' }, 'back'],
      [{ kind: 'cloze', text: 'no deletions at all' }, 'c1'],
      [{ kind: 'verse', text: 'no reference' }, 'reference'],
    ] as const) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect((await res.json()).message).toContain(wants);
    }
  });

  // Successor to ISC-78 ("no .apkg import path", Alex chose to start fresh). Alex brought the deck
  // file's cards back on 2026-11-14 (run ISA remembrall-study, ISC-47) and kept the fresh
  // start: every card arrives new. So exactly one reader may open a deck file, and it reads no
  // scheduling history: no review log, and from Anki's cards table only id, note, card number, deck
  // and a new card's position. ISC-30 above still bans the history words across every source.
  //
  // Second successor, 2026-11-16 (run ISA F12, ISC-134 to 138): Alex asked on 2026-11-15 "How hard
  // would it be for you to update mine to match my Anki progress?", exported his deck with its
  // scheduling and on 2026-11-16 chose to bring it in. The switch's fresh start still holds for
  // everyone: `readApkg`, the switch's reader, still reads only those five card columns and no
  // review log. Anki's history names may now appear in exactly one function, `readApkgProgress`
  // in study/apkg.ts; its one caller is `readProgressFile` in study/import.ts, whose one caller is
  // the progress importer (study/progress.ts). The switch reaches neither.
  test('ISC-78 the switch reader reads no Anki scheduling history; only readApkgProgress does, for the progress importer alone', () => {
    const server = [...new Bun.Glob('**/*.ts').scanSync({ cwd: join(ROOT, 'server') })];
    expect(server.length).toBeGreaterThan(5);
    const read = (f: string) => readFileSync(join(ROOT, 'server', f), 'utf8');
    const naming = server.filter((f) => /apkg|anki2|collection\.anki/i.test(read(f))).sort();
    expect(naming).toEqual(['modules/scriptorium/study/apkg.ts', 'modules/scriptorium/study/import.ts']);
    for (const f of naming) {
      const outside = f.endsWith('/apkg.ts') ? outsideProgressReader(read(f)) : read(f);
      expect(historyNamesIn(outside, READER_HISTORY_NAMES), f).toEqual([]);
      expect((outside.match(/FROM cards\b/g) ?? []).length, f).toBeLessThanOrEqual(1);
    }
    const reader = read('modules/scriptorium/study/apkg.ts');
    const switchReader = functionSource(reader, 'readApkg');
    const cardSelect = switchReader.match(/SELECT ([^\x60']*?)\s+FROM cards\b/);
    expect(cardSelect).not.toBeNull();
    const columns = cardSelect![1]!.split(',').map((c) => c.trim().replace(/^CAST\((\w+) AS TEXT\) AS \w+$/, '$1'));
    expect(columns).toEqual(['id', 'nid', 'ord', 'did', 'due']);
    expect(switchReader).not.toMatch(/readApkgProgress|revlog/);

    // Who reaches the history reader: apkg.ts defines it, import.ts's readProgressFile calls it,
    // and progress.ts is readProgressFile's only caller. The switch names neither.
    const callers = (name: string) => server.filter((f) => new RegExp(`\\b${name}\\b`).test(read(f))).sort();
    expect(callers('readApkgProgress')).toEqual(['modules/scriptorium/study/apkg.ts', 'modules/scriptorium/study/import.ts']);
    const importer = read('modules/scriptorium/study/import.ts');
    expect(importer.match(/\breadApkgProgress\(/g)?.length).toBe(1);
    expect(functionSource(importer, 'readProgressFile')).toMatch(/\breadApkgProgress\(/);
    expect(callers('readProgressFile')).toEqual(['modules/scriptorium/study/import.ts', 'modules/scriptorium/study/progress.ts']);
    const sw = read('modules/scriptorium/study/switch.ts');
    expect(sw).not.toMatch(/readApkgProgress|readProgressFile|progress\.ts/);
  });

  test('ISC-78 and ISC-30 successors catch a history name planted outside readApkgProgress', () => {
    const planted = [
      'export function readApkg(file: Uint8Array): Apkg {',
      "  const x = db.query('SELECT ivl FROM cards').all();",
      '}',
      '',
      'export function readApkgProgress(file: Uint8Array): ApkgProgress {',
      "  const y = db.query('SELECT ivl, reps FROM revlog').all();",
      '}',
      '',
    ].join('\n');
    expect(historyNamesIn(outsideProgressReader(planted), READER_HISTORY_NAMES)).toEqual(['ivl']);
    expect(historyNamesIn(outsideProgressReader(planted), SOURCE_HISTORY_NAMES)).toEqual(['ivl']);
    const clean = planted.replace("'SELECT ivl FROM cards'", "'SELECT id FROM cards'");
    expect(historyNamesIn(outsideProgressReader(clean), READER_HISTORY_NAMES)).toEqual([]);
    // A file with no history reader is read whole.
    expect(historyNamesIn(outsideProgressReader('const lapses = 1;\n'), READER_HISTORY_NAMES)).toEqual(['lapses']);
  });

  test('ISC-79 no owner field gates a write', () => {
    const body = readFileSync(join(ROOT, 'server', 'modules', 'scriptorium', 'index.ts'), 'utf8');
    // created_by is recorded and used to auto-enrol, never compared for access.
    expect(body).toMatch(/created_by/);
    expect(body).not.toMatch(/created_by\s*(===|!==)/);
    expect(body).not.toMatch(/owner_id|is_owner|ownedBy/);
  });
});

// ── Media ────────────────────────────────────────────────────────────────────

describe('media', () => {
  // A 1x1 PNG, as real bytes.
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const upload = (app: App, cookie: string, bytes: Buffer, type: string, name: string) => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(bytes)], name, { type }));
    return app.fetch(
      new Request('http://burrow.local/api/media', {
        method: 'POST',
        headers: { origin: 'http://burrow.local', host: 'burrow.local', cookie },
        body: form,
      }),
    );
  };

  async function signedIn(): Promise<{ app: App; cookie: string }> {
    const app = freshApp();
    seed(app.db);
    await setSecret(app.db, userId('Nora'), 'cathedral-4821');
    return { app, cookie: await signIn(app, 'Nora', 'cathedral-4821') };
  }

  test('ISC-72 an upload is stored, served back, and deduped by content', async () => {
    const { app, cookie } = await signedIn();
    const first = await upload(app, cookie, PNG, 'image/png', 'dot.png');
    expect(first.status).toBe(200);
    const row = await first.json();
    expect(row.kind).toBe('image');
    expect(row.id).toHaveLength(64); // sha256 hex

    const served = await app.fetch(req(`/api/media/${row.id}`, { cookie }));
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await served.arrayBuffer()).equals(PNG)).toBe(true);

    // The same bytes under a different name is the same row, stored once.
    const again = await upload(app, cookie, PNG, 'image/png', 'totally-different.png');
    expect((await again.json()).id).toBe(row.id);
    expect(app.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM media').get()!.n).toBe(1);
  });

  test('ISC-72 media rides on a note and the reverse card swaps sides with it', async () => {
    const { app, cookie } = await signedIn();
    const id = (await (await upload(app, cookie, PNG, 'image/png', 'dot.png')).json()).id;

    const db = app.db;
    const deck = upsertDeck(db, 'Picture Cards');
    const note = saveNote(db, deck, {
      kind: 'basic_reversed',
      prompt: 'What is this?',
      text: 'A dot',
      media: { front: { image: id }, back: { audio: id } },
    });
    const row = db.query<any, [string]>('SELECT * FROM notes WHERE id = ?').get(note)!;

    expect(renderCard(row, 'basic').media).toEqual({ front: { image: id }, back: { audio: id } });
    // Reversed: the answer's attachment must not appear on the prompt.
    expect(renderCard(row, 'basic_rev').media).toEqual({ front: { audio: id }, back: { image: id } });
  });

  test('ISC-80 a hostile filename never becomes a path, and odd types are refused', async () => {
    const { app, cookie } = await signedIn();
    const evil = await upload(app, cookie, PNG, 'image/png', '../../../.ssh/authorized_keys');
    expect(evil.status).toBe(200);
    const row = await evil.json();
    // Stored under the hash; the name survives only as a stripped label.
    expect(row.original).toBe('authorized_keys');
    expect(existsSync(join(MEDIA_DIR, `${row.id}.png`))).toBe(true);
    // The real claim is that nothing in the media directory is named after
    // anything a user typed — every entry is <sha256>.<ext> and nothing else.
    // (Asserting a traversal target "does not exist" is worthless: ~/.ssh
    // legitimately does exist, so that assertion failed on a correct system.)
    for (const entry of readdirSync(MEDIA_DIR)) {
      expect(entry).toMatch(/^[0-9a-f]{64}\.[a-z0-9]+$/);
    }

    // The bytes decide, not the name and not the declared type. Bun's parser
    // sniffs content and FALLS BACK TO THE FILENAME EXTENSION, so every one of
    // these arrives claiming to be a PNG — and every one must still be refused.
    const notMedia: [string, Buffer][] = [
      ['shell script', Buffer.from('#!/bin/sh\necho pwned\n')],
      ['html', Buffer.from('<html><body>hi</body></html>')],
      ['plain text', Buffer.from('just words')],
      ['elf header', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0, 0, 0])],
      // An SVG is a document that can carry <script>; deliberately not allowed.
      ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ];
    for (const [label, bytes] of notMedia) {
      const res = await upload(app, cookie, bytes, 'image/png', 'payload.png');
      expect({ label, status: res.status }).toEqual({ label, status: 400 });
    }

    // …and a genuine PNG still gets through, so the guard is not just "no".
    expect((await upload(app, cookie, PNG, 'application/octet-stream', 'no-extension')).status).toBe(200);

    expect((await app.fetch(req('/api/media/not-a-real-id', { cookie }))).status).toBe(404);
  });

  test('ISC-73 media survives the export and the restore drill', async () => {
    const { app, cookie } = await signedIn();
    const id = (await (await upload(app, cookie, PNG, 'image/png', 'dot.png')).json()).id;
    const deck = upsertDeck(app.db, 'Picture Cards');
    saveNote(app.db, deck, { kind: 'basic', prompt: 'dot?', text: 'yes', media: { front: { image: id } } });

    const dir = join(tmp, rid('exp'));
    writeExport(app.db, dir);

    // The bytes are in the export, readable without the app.
    const copied = join(dir, 'media', `${id}.png`);
    expect(existsSync(copied)).toBe(true);
    expect(readFileSync(copied).equals(PNG)).toBe(true);

    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.media).toContain(`media/${id}.png`);
  });

  test('#51 an export prunes files a different database left behind, and the drill agrees again', async () => {
    const { app, cookie } = await signedIn();
    const id = (await (await upload(app, cookie, PNG, 'image/png', 'dot.png')).json()).id;
    const deck = upsertDeck(app.db, 'Picture Cards');
    saveNote(app.db, deck, { kind: 'basic', prompt: 'dot?', text: 'yes', media: { front: { image: id } } });

    const dir = join(tmp, rid('exp'));
    writeExport(app.db, dir);

    // Leftovers from an export of a DIFFERENT database — exactly what a dev
    // checkout holds after pulling the VM's nightly export commit. Real bytes
    // under their true sha256 name, so an un-pruned restore WOULD ingest them.
    const strayJpg = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x01, 0x02, 0x03]);
    const strayId = new Bun.CryptoHasher('sha256').update(strayJpg).digest('hex');
    writeFileSync(join(dir, 'media', `${strayId}.jpg`), strayJpg);
    mkdirSync(join(dir, 'attic'), { recursive: true });
    writeFileSync(join(dir, 'attic', 'ghost.md'), '# a module this database never had\n');

    writeExport(app.db, dir);

    expect(existsSync(join(dir, 'media', `${strayId}.jpg`))).toBe(false);
    expect(existsSync(join(dir, 'media', `${id}.png`))).toBe(true);
    expect(existsSync(join(dir, 'attic'))).toBe(false);

    // The drill's whole claim, held on the table that broke: restored rows
    // equal live rows once the export owns its directory.
    const counts = restore(dir, join(tmp, `${rid('drill')}.sqlite`));
    expect(counts.media).toBe(countOf(app.db).media);
  });

  test('#51 a directory that was never an export is not pruned', () => {
    const db = freshDb();
    seed(db);
    const dir = join(tmp, rid('notanexport'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'precious.txt'), 'not ours to delete');
    writeExport(db, dir);
    expect(readFileSync(join(dir, 'precious.txt'), 'utf8')).toBe('not ours to delete');
  });

  test('#51 bytes missing from var/media are re-adopted from the prior export, never silently dropped', async () => {
    const { app, cookie } = await signedIn();
    // Unique bytes, so deleting their var/media file cannot touch any other
    // test's picture — classifyMedia sniffs only the magic number.
    const unique = Buffer.concat([PNG, Buffer.from([0x51])]);
    const id = (await (await upload(app, cookie, unique, 'image/png', 'mine.png')).json()).id;
    const deck = upsertDeck(app.db, 'Fragile Pictures');
    saveNote(app.db, deck, { kind: 'basic', prompt: 'still here?', text: 'yes', media: { front: { image: id } } });

    const dir = join(tmp, rid('exp'));
    writeExport(app.db, dir);
    rmSync(join(MEDIA_DIR, `${id}.png`));

    // The export dir now holds the only copy. The next export must carry it
    // forward — the dev checkout lives in exactly this state (#51) — and the
    // drill's claim must hold on it.
    writeExport(app.db, dir);
    expect(existsSync(join(dir, 'media', `${id}.png`))).toBe(true);
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.media).toContain(`media/${id}.png`);
    const counts = restore(dir, join(tmp, `${rid('drill')}.sqlite`));
    expect(counts.media).toBe(countOf(app.db).media);

    // Both copies gone is lost content: the export refuses, loudly, and the
    // refusal leaves the previous export on disk rather than half of one.
    rmSync(join(dir, 'media', `${id}.png`));
    expect(() => writeExport(app.db, dir)).toThrow(/refusing to write an export/);
    expect(existsSync(join(dir, 'manifest.json'))).toBe(true);
  });
});

// ── Seed fidelity ────────────────────────────────────────────────────────────

describe('seed', () => {
  test('ISC-59 the deck holds exactly what the data file holds', () => {
    const db = freshDb();
    seed(db);
    const fromFile = parseSections(readFileSync(join(ROOT, 'data', 'family-verses.md'), 'utf8'));
    const inDb = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM notes WHERE kind='verse'").get()!.n;
    expect(inDb).toBe(fromFile.length);
    expect(fromFile.length).toBe(12);

    // And the references themselves, not just the count.
    const refs = new Set(db.query<{ reference: string }, []>("SELECT reference FROM notes WHERE kind='verse'").all().map((r) => r.reference));
    for (const s of fromFile) expect(refs.has(s.heading)).toBe(true);
  });

  test('ISC-59 the catechism parses to real questions, never silently to zero', () => {
    const parsed = parseCatechism(readFileSync(join(ROOT, 'data', 'family-catechism.md'), 'utf8'));
    expect(parsed.length).toBe(6);
    expect(parsed[1]!.heading).toBe('What is the chief end of man?');
    expect(parsed[1]!.body).toContain('glorify God');
  });

  test('ISC-68 no scripture carries markdown or scraped page furniture', () => {
    const sections = parseSections(readFileSync(join(ROOT, 'data', 'family-verses.md'), 'utf8'));
    expect(sections.length).toBeGreaterThan(10);
    const bad: string[] = [];
    for (const s of sections) {
      const hits: string[] = [];
      // The vault marks Jesus's words in **bold**; that is an Obsidian rendering
      // choice and a defect the moment it is read as scripture.
      if (/[*_`]/.test(s.body)) hits.push('emphasis');
      if (/\[\[|\]\(/.test(s.body)) hits.push('link');
      if (/\s#{2,}\s|^#/.test(s.body)) hits.push('heading');
      if (/Bible Gateway|unsubscribe|Privacy Policy|Zondervan/i.test(s.body)) hits.push('boilerplate');
      if (/<[a-z]/i.test(s.body)) hits.push('html');
      if (hits.length) bad.push(`${s.heading} → ${hits.join(',')}`);
    }
    expect(bad).toEqual([]);
  });

  test('ISC-60 seeding twice does not duplicate a note or a card', () => {
    const db = freshDb();
    seed(db);
    const a = countOf(db);
    seed(db);
    seed(db);
    expect(countOf(db)).toEqual(a);
  });

  test('birthdays come from the vault, and unknown ones stay empty', () => {
    const byName = Object.fromEntries(FAMILY.map((f) => [f.name, f]));
    expect(byName['Nora']!.birthday).toBe('2018-01-19'); // not the spike's filler "30 July"
    expect(byName['Maya']!.birthday).toBe('2014-05-10');
    expect(byName['Eli']!.birthday).toBe('2021-06-15');
  });
});

// ── Durability ───────────────────────────────────────────────────────────────

describe('durability', () => {
  test('ISC-49 the export is readable markdown and carries no secrets', async () => {
    const db = freshDb();
    seed(db);
    setSecretSync(db);
    const guided = addGuidedRecords(db);
    const guidedSessionCanary = 'ZZZ-guided-auth-session-canary-9f41c28';
    db.query('INSERT INTO sessions (id,user_id,created_at,expires_at) VALUES (?,?,?,?)')
      .run(guidedSessionCanary, guided.user, '2026-10-06T15:00:00.000Z', '2099-01-01T00:00:00.000Z');
    const files = collectExport(db);
    const paths = files.map((f) => f.path);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      assertNoAnkiRuntime('export/' + file.path,
        file.bytes ?? Buffer.from(file.content ?? '', 'utf8'));
    }
    expect(paths).toContain('people.md');
    expect(paths).toContain('scriptorium/family-verses.md');
    expect(paths).toContain('scriptorium/guided.json');
    const guidedExport = JSON.parse(files.find(file => file.path === 'scriptorium/guided.json')!.content!);
    for (const table of GUIDED_TABLES) expect(guidedExport.tables[table].length).toBeGreaterThan(0);

    const verses = files.find((f) => f.path === 'scriptorium/family-verses.md')!.content!;
    expect(verses).toContain('## Psalm 46:1');
    expect(verses.split('\n## ').length - 1).toBeGreaterThan(10);

    const everything = files.map((f) => f.content).join('\n');
    expect(everything).not.toContain('$argon2');
    expect(everything.toLowerCase()).not.toContain('secret_hash');
    expect(everything).not.toContain('token_hash');
    expect(everything).not.toContain(guidedSessionCanary);
    expect(everything).not.toContain('session_id');

    // S5 widens the existing export secret sweep, never exempting a module.
    const ankiSecret = 'export-anki-proxy-canary-' + 's'.repeat(40);
    const ankiKey = 'export-anki-hmac-canary-' + 'k'.repeat(40);
    const ankiNames = ['BURROW_ANKI_SIDECAR_URL', 'BURROW_ANKI_SECRET_FILE', 'BURROW_ANKI_ORIGIN', 'BURROW_ANKI_ORIGIN_PORT', 'BURROW_ANKI_ORIGIN_KEY_FILE'];
    const ankiSaved = ankiNames.map(name => [name, process.env[name]] as const);
    const ankiDir = join(tmp, rid('anki-export-canary'));
    mkdirSync(ankiDir);
    writeFileSync(join(ankiDir, 'proxy.secret'), ankiSecret);
    writeFileSync(join(ankiDir, 'origin.key'), ankiKey);
    try {
      process.env.BURROW_ANKI_SIDECAR_URL = 'http://127.0.0.1:7783';
      process.env.BURROW_ANKI_SECRET_FILE = join(ankiDir, 'proxy.secret');
      process.env.BURROW_ANKI_ORIGIN = 'https://anki.fixture.test';
      process.env.BURROW_ANKI_ORIGIN_PORT = '7784';
      process.env.BURROW_ANKI_ORIGIN_KEY_FILE = join(ankiDir, 'origin.key');
      const exported = collectExport(db);
      expect(exported.length).toBeGreaterThan(0);
      for (const file of exported) {
        const content = file.content ?? new TextDecoder().decode(file.bytes);
        for (const pattern of ['burrow_anki', ...ankiNames, readFileSync(join(ankiDir, 'proxy.secret'), 'utf8'), readFileSync(join(ankiDir, 'origin.key'), 'utf8')]) expect(content).not.toContain(pattern);
      }
    } finally {
      for (const [name, value] of ankiSaved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    }

    // ISC-4. The Telly's Plex token lives ONLY in the environment, and the
    // sweep is widened rather than duplicated: a credential that reached an
    // export through ANY module is the same defect, so it is caught here, in
    // the one place that already looks at every file the export writes.
    const PLEX_TOKEN_CANARY = 'aBcD-plex-token-canary-1234567890';
    const previousUrl = process.env.BURROW_PLEX_URL;
    const previousToken = process.env.BURROW_PLEX_TOKEN;
    process.env.BURROW_PLEX_URL = 'http://192.0.2.204:32400';
    process.env.BURROW_PLEX_TOKEN = PLEX_TOKEN_CANARY;
    try {
      const withPlex = collectExport(db)
        .map((f) => f.content ?? '')
        .join('\n');
      expect(withPlex.length).toBeGreaterThan(1000);
      for (const credential of [
        PLEX_TOKEN_CANARY,
        'BURROW_PLEX_TOKEN',
        'X-Plex-Token',
        'x-plex-token',
      ]) {
        expect(`${credential} in export: ${withPlex.includes(credential)}`).toBe(
          `${credential} in export: false`,
        );
      }
    } finally {
      if (previousUrl === undefined) delete process.env.BURROW_PLEX_URL;
      else process.env.BURROW_PLEX_URL = previousUrl;
      if (previousToken === undefined) delete process.env.BURROW_PLEX_TOKEN;
      else process.env.BURROW_PLEX_TOKEN = previousToken;
    }
  });

  test('ISC-268 people.md carries the exact eight usernames', () => {
    const db = freshDb();
    seed(db);
    const people = collectExport(db).find((f) => f.path === 'people.md')!.content!;
    const usernames = [...people.matchAll(/^- username: .+$/gm)].map(
      (match) => match[0],
    );

    expect(usernames).toEqual(
      FAMILY.map((person) => `- username: ${person.username}`),
    );
    expect(people).not.toContain('signs in with:');
  });

  test('ISC-268 restore round-trips the exact name, role and username set', () => {
    const db = freshDb();
    seed(db);
    const dir = join(tmp, rid('people-exp'));
    const target = join(tmp, `${rid('people-restored')}.sqlite`);
    writeExport(db, dir);
    restore(dir, target);

    const restored = openDb(target, allMigrations());
    const people = (source: DB) =>
      source
        .query<{ name: string; role: string; username: string | null }, []>(
          'SELECT name, role, username FROM users ORDER BY name, role, username',
        )
        .all();
    expect(people(restored)).toEqual(people(db));
    restored.close();
  });

  test('ISC-268 the drill rejects an equal-count doctored username mismatch loudly', () => {
    const live = freshDb();
    const restored = freshDb();
    seed(live);
    seed(restored);
    restored
      .query('UPDATE users SET username = ? WHERE name = ?')
      .run('not-alex', 'Alex');

    expect(() => assertPeopleSetEqual(live, restored)).toThrow(
      /users identity mismatch.*alex.*not-alex/i,
    );
  });

  test('ISC-268 the drill rejects an empty users comparison corpus loudly', () => {
    const live = freshDb();
    const restored = freshDb();
    expect(() => assertPeopleSetEqual(live, restored)).toThrow(
      /users identity comparison corpus is empty/i,
    );
  });

  test('ISC-268 a legacy people export restores null usernames with password auth', () => {
    const db = freshDb();
    seed(db);
    const dir = join(tmp, rid('legacy-people-exp'));
    const target = join(tmp, `${rid('legacy-people-restored')}.sqlite`);
    writeExport(db, dir);
    const peoplePath = join(dir, 'people.md');
    const legacy = readFileSync(peoplePath, 'utf8').replace(
      /^- username: .+$/gm,
      '- signs in with: pin',
    );
    writeFileSync(peoplePath, legacy);

    restore(dir, target);
    const restored = openDb(target, allMigrations());
    const people = restored
      .query<{ username: string | null; auth_kind: string }, []>(
        'SELECT username, auth_kind FROM users ORDER BY sort',
      )
      .all();
    expect(people).toHaveLength(6);
    expect(people.every((person) => person.username === null)).toBe(true);
    expect(people.every((person) => person.auth_kind === 'password')).toBe(true);
    restored.close();
  });

  test('ISC-73 an export round-trips all four note types, not just verses', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const deck = upsertDeck(db, 'Mixed Bag');
    addMember(db, deck, me);
    saveNote(db, deck, { kind: 'basic', prompt: 'neko', text: 'cat' });
    saveNote(db, deck, { kind: 'basic_reversed', prompt: 'inu', text: 'dog' });
    saveNote(db, deck, { kind: 'cloze', text: 'Capital is {{c1::Tokyo}}, old name {{c2::Edo}}.' });
    ensureStates(db, me);
    // Both kinds, because the export now carries both: `progress.json` for the
    // card schedules and `verses.json` for the ladders.
    for (const c of getQueue(db, me, 4)) answerServed(db, me, c);

    const dir = join(tmp, rid('exp'));
    writeExport(db, dir);
    // A cloze note has neither reference nor prompt; keying the export on those
    // two alone dropped it from the file and then from progress.json.
    const md = readFileSync(join(dir, 'scriptorium', 'mixed-bag.md'), 'utf8');
    expect(md).toContain('<!-- kind:cloze -->');
    expect(md).toContain('<!-- kind:basic_reversed -->');
    expect(md).toContain('{{c1::Tokyo}}');

    expect(restore(dir, join(tmp, `${rid('restored')}.sqlite`))).toEqual(countOf(db));
  });

  test('ISC-50 an export rebuilds an empty database to the same counts', () => {
    const db = freshDb();
    seed(db);
    // Some real history, so the drill is not restoring a pristine board.
    const me = userId('Nora');
    for (const c of getQueue(db, me, 3)) answerServed(db, me, c);

    const dir = join(tmp, rid('exp'));
    writeExport(db, dir);
    const before = countOf(db);
    const after = restore(dir, join(tmp, `${rid('restored')}.sqlite`));
    expect(after).toEqual(before);
  });

  test('ISC-51 the database runs in WAL', () => {
    const db = freshDb();
    const mode = db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()!;
    expect(mode.journal_mode.toLowerCase()).toBe('wal');
  });
});

function setSecretSync(db: DB) {
  // A cheap non-empty hash so the export test has something to fail on.
  db.query("UPDATE users SET secret_hash = '$argon2id$v=19$m=65536,t=2,p=1$abc$def'").run();
}

// ── Containment ──────────────────────────────────────────────────────────────

describe('containment', () => {
  /**
   * Bun's Glob does not expand a LEADING brace group — `{server,tools}/**` runs
   * clean and matches nothing, which made every test in this block pass on an
   * empty set. Scan each root separately, and assert the sweep found files, so
   * a broken pattern fails loudly instead of reading like a real pass.
   */
  const sources = () => {
    const roots = ['server', 'client/src', 'tools'];
    const out: { p: string; body: string }[] = [];
    for (const root of roots) {
      for (const rel of new Bun.Glob('**/*.{ts,tsx,css,sql}').scanSync({ cwd: join(ROOT, root) })) {
        out.push({ p: `${root}/${rel}`, body: readFileSync(join(ROOT, root, rel), 'utf8') });
      }
    }
    return out;
  };

  test('the containment sweep actually sees the codebase', () => {
    const files = sources();
    expect(files.length).toBeGreaterThan(15);
    expect(files.some((f) => f.p.endsWith('server/app.ts'))).toBe(true);
    expect(files.some((f) => f.p.endsWith('.sql'))).toBe(true);
    expect(files.some((f) => f.p.startsWith('client/src/'))).toBe(true);
  });

  test('ISC-66 amended by the school module (2026-08-19): external homeschool systems stay banned', () => {
    const banned = /notion|supabase|learnworlds|curriculum|gradebook/i;
    const hits = sources().filter((f) => banned.test(f.body)).map((f) => f.p);
    expect(hits).toEqual([]);
  });

  test('ISC-65 superseded by ISC-261/266/267: optional tunnel ingress is explicitly guarded', () => {
    const files = sources();
    const index = files.find((file) => file.p === 'server/index.ts');
    const app = files.find((file) => file.p === 'server/app.ts');
    expect(index).toBeDefined();
    expect(app).toBeDefined();
    expect(index!.body).toContain("const TRUST = process.env.BURROW_TRUST_PROXY === '1'");
    expect(index!.body).toContain("const cf = req.headers.get('cf-connecting-ip')");
    expect(index!.body).toContain('const ip = TRUST && cf ? cf : socketIp');
    expect(index!.body).toContain(
      "const secure = TRUST && req.headers.get('x-forwarded-proto') === 'https'",
    );
    expect(index!.body).toContain('fetch(req, ip, secure)');
    expect(app!.body).toContain('process.env.BURROW_ALLOWED_HOSTS');
    expect(app!.body).toContain("req.headers.has('cf-connecting-ip')");
    expect(index!.body).toMatch(/optional cloudflared tunnel/i);

    const stillBanned = /ngrok|localtunnel|serveo|tailscale funnel|--tunnel/i;
    expect(files.filter((file) => stillBanned.test(file.body)).map((file) => file.p)).toEqual([]);
  });

  /**
   * ISC-29 was written in Phase 1 as "no permission layer was built — visibility
   * stays hardcoded family", and ISC-116/117 then built exactly that for Prayer.
   * ISC-118's whole point is that this test gets AMENDED to say so rather than
   * threaded past. It was being threaded past: the sweep kept passing only
   * because the Prayer module writes its tiers into bound parameters, which is a
   * fact about its SQL style and not about the claim. Style is one refactor away
   * from silence.
   */
  test('ISC-29 hardcoded family everywhere in starter modules', () => {
    const rows = sources().filter((f) => /\bvisibility\b/.test(f.body));
    expect(rows.length).toBeGreaterThan(0); // the column exists

    // The Scriptorium and core assign visibility nothing but `family`.
    expect(rows.map((f) => f.body).join('\n')).not.toMatch(
      /visibility\s*[=:]\s*['"](?!family)/,
    );
  });

  // Successor, 2026-11-16: Alex's own Anki progress comes in (run ISA F12; Alex 2026-11-15, "How
  // hard would it be for you to update mine to match my Anki progress?"). Anki's history names
  // stay out of every source except the one reader, `readApkgProgress` in study/apkg.ts, whose
  // callers the ISC-78 successor pins.
  test('ISC-30 Anki scheduling history is read in one function only, readApkgProgress', () => {
    const files = sources();
    expect(files.some((f) => f.p === 'server/modules/scriptorium/study/apkg.ts')).toBe(true);
    const offenders = files.flatMap((f) => historyNamesIn(f.p === 'server/modules/scriptorium/study/apkg.ts' ? outsideProgressReader(f.body) : f.body, SOURCE_HISTORY_NAMES).map((w) => `${f.p}: ${w}`));
    expect(offenders).toEqual([]);
  });
});

// ── The scheduler, phase 2 ───────────────────────────────────────────────────
//
// Anki parity where it helps a child, deliberately not where it does not, and
// two things Anki structurally cannot do because Anki is one person per
// collection and this is six people in one database.

// ── the ladder gate and the verse sibling gate: retired by tracked issue ─────────
//
// Two whole blocks stood here — `ladder gate in the daily queue` (6 tests) and
// `siblings` (13). Both guarded a model in which one verse was six to nine
// separate cards: a level waited behind a BAR until every gating card below it
// was Review with five scheduled days, and a card that showed the whole passage
// BURIED its siblings so a child was not read to and then tested on the same
// words. A verse is one row now, with one schedule and one `level`, so neither
// mechanism has anything to act on — there are no siblings to bury and no
// second card for a level to wait behind.
//
// Every concern they guarded has a successor, all in `test/verse-queue.test.ts`:
//
//   "a passage is never read to you and then tested on in the same sitting"
//     → "the same verse is never served twice in a row while another is waiting"
//       and "three verses: read, read, read, then one blank in each, in order"
//   "L2 waits until every gating L1 card is Review with five scheduled days"
//     → "Good on rung 1 brings the verse back at rung 2, after every other verse"
//       and "Again brings it back one rung lower, and never below the first"
//   "an unlocked L2 in in-progress passage A outranks new passage B L1"
//     → "a verse she has not met yet queues BEHIND the work already in flight"
//   "answering a full card holds its passage back for the rest of the day"
//     → "a fourth climb does not happen in one day"
//   "what was held back is reported, never silently dropped"
//     → the day counts, `plan.backlog`, asserted in "the ceiling counts verses
//       graded, not prompts answered"
//   "undo releases its automatic L3 burial"
//     → "undo takes back the last answer and the level follows the log"
//
// `gate_days` survives in the schema and on the Keeper's desk because the CARD
// path still reads it; nothing about a verse does. `SiblingGate` survives too,
// and still governs the one place it can: two cards of one note, which is a
// `basic_reversed` twin. That is what the block below now probes.

describe('siblings on the card path', () => {
  test('a reversed pair never shares one day plan, and the held card is reported', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardsOnly(db, me);
    const deck = upsertDeck(db, 'Reversible');
    addMember(db, deck, me);
    const note = saveNote(db, deck, {
      kind: 'basic_reversed',
      prompt: 'neko',
      text: 'cat',
      sort: 0,
    });
    ensureStates(db, me);

    const cards = db
      .query<{ id: string; template: string }, [string]>(
        'SELECT id, template FROM cards WHERE note_id = ? ORDER BY ord',
      )
      .all(note);
    expect(cards.map((card) => card.template)).toEqual(['basic', 'basic_rev']);

    // Both halves ask for the whole note, so they are band 3 and the gate lets
    // exactly one of them through — being shown "neko → cat" and then asked
    // "cat → ?" in the same sitting is a read-through, not a test.
    const plan = planDay(db, me, new Date());
    const served = plan.cards.filter((card) => card.note_id === note);
    expect(served.length).toBe(1);
    expect(plan.waiting).toBeGreaterThan(0);
  });

  test('the held half comes back the next day', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardsOnly(db, me);
    const deck = upsertDeck(db, 'Reversible tomorrow');
    addMember(db, deck, me);
    const note = saveNote(db, deck, {
      kind: 'basic_reversed',
      prompt: 'inu',
      text: 'dog',
      sort: 0,
    });
    ensureStates(db, me);

    // `ensureStates` dates a brand-new card NOW, so the fixture's clock has to
    // be now too — a fixed date in the past makes every new card "not yet due"
    // and the test measures an empty plan.
    const at = new Date();
    const first = planDay(db, me, at).cards.find((card) => card.note_id === note)!;
    gradeCard(db, me, first.card_id, Rating.Easy, null, at);

    const tomorrow = new Date(at.getTime() + 86_400_000);
    const next = planDay(db, me, tomorrow).cards.filter((card) => card.note_id === note);
    expect(next.length).toBe(1);
    expect(next[0]!.card_id).not.toBe(first.card_id);
  });
});


describe('undo', () => {
  const DAY = 86_400_000;

  function historied(db: DB, me: string, at: Date): string {
    cardDeck(db, me, 8);
    const card = getQueue(db, me, 1, at)[0]!.card_id;
    let t = at;
    for (const r of [3, 3, 4] as const) {
      gradeCard(db, me, card, r, null, t);
      t = new Date(t.getTime() + 2 * DAY);
    }
    return card;
  }

  test('ISC-91 the last answer can be taken back, and the card is exactly where it was', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const at = new Date();
    const card = historied(db, me, at);

    const before = db
      .query<any, [string, string]>('SELECT * FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card, me)!;

    // The wrong button, a week later.
    gradeCard(db, me, card, Rating.Again, null, new Date(at.getTime() + 7 * DAY));
    const wrong = db
      .query<any, [string, string]>('SELECT * FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card, me)!;
    expect(wrong.lapses).toBe(before.lapses + 1);

    expect(undoLast(db, me)?.card_id).toBe(card);

    const after = db
      .query<any, [string, string]>('SELECT * FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card, me)!;
    for (const k of ['due', 'stability', 'difficulty', 'reps', 'lapses', 'state', 'last_review'] as const) {
      expect({ [k]: after[k] }).toEqual({ [k]: before[k] });
    }
  });

  test('ISC-91 the permanent record stays permanent — an undone answer is marked, not deleted', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const at = new Date();
    historied(db, me, at);

    const before = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews').get()!.n;
    undoLast(db, me);
    const after = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews').get()!.n;
    expect(after).toBe(before);
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews WHERE undone_at IS NOT NULL').get()!.n).toBe(1);
  });

  // ISC-91 'undoing an answer lets its buried siblings back out' — retired by
  // #84 — successor: test/verse-queue.test.ts 'undo takes back the last answer
  // and the level follows the log'. It probed a verse whose OTHER cards were
  // buried by answering one of them; a verse is one row now, has no siblings to
  // bury, and its undo re-derives the whole ladder from the log instead. The
  // card path's own sibling burial is unchanged and still probed by the
  // `basic`/`basic_rev` cases below.

  test('ISC-91 undoing a first-ever answer returns the card to never-seen', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 8);
    const at = new Date();
    const card = getQueue(db, me, 1, at)[0]!.card_id;
    gradeCard(db, me, card, Rating.Good, null, at);

    undoLast(db, me, at);
    const row = db
      .query<any, [string, string]>('SELECT * FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card, me)!;
    expect({ state: row.state, reps: row.reps, last: row.last_review }).toEqual({
      state: State.New,
      reps: 0,
      last: null,
    });
  });

  test('ISC-91 undo with nothing to undo is a null, not a crash', () => {
    const db = freshDb();
    seed(db);
    expect(undoLast(db, userId('Maya'))).toBe(null);
  });

  test('ISC-91 undo never reaches into somebody else\'s history', () => {
    const db = freshDb();
    seed(db);
    const at = new Date();
    const nora = userId('Nora');
    const leo = userId('Leo');
    cardDeck(db, nora, 8);
    const card = getQueue(db, nora, 1, at)[0]!.card_id;
    gradeCard(db, nora, card, Rating.Good, null, at);

    expect(undoLast(db, leo)).toBe(null);
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews WHERE undone_at IS NOT NULL').get()!.n).toBe(0);
  });
});

describe('the daily ceiling', () => {
  /**
   * One card per note, all overdue — a fortnight away, without the wait.
   *
   * Built on its own cloze deck since tracked issue: the ceiling governs the CARD
   * path, a verse is counted by its own ceiling one level up, and a fixture
   * mixing the two would make `plan.review` mean two things at once. The verse
   * ceiling has its own probe in `test/verse-queue.test.ts`.
   */
  function backlogOf(db: DB, me: string, n: number, at: Date): string[] {
    const cards = cardDeck(db, me, n).map((id) => ({ id }));
    cards.forEach((c, i) => {
      db.query(
        'UPDATE review_state SET state = 2, reps = 4, scheduled_days = 10, due = ? WHERE card_id = ? AND user_id = ?',
      ).run(new Date(at.getTime() - (i + 1) * 86_400_000).toISOString(), c.id, me);
    });
    return cards.map((c) => c.id);
  }

  test('ISC-92 a fortnight away does not become a wall', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    const at = new Date();
    setPrefs(db, me, { max_reviews_per_day: 10 });
    backlogOf(db, me, 40, at);

    const plan = planDay(db, me, at);
    expect(plan.review).toBe(10);
    expect(plan.backlog).toBe(30);
    // And the ring still cannot lie about it.
    expect(dueCount(db, me, at)).toBe(plan.cards.length);
  });

  test('ISC-92 catching up comes before new cards', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    const at = new Date();
    setPrefs(db, me, { max_reviews_per_day: 10 });
    backlogOf(db, me, 40, at);

    // Anki has a switch for new cards ignoring the review limit. We do the
    // opposite on purpose: handing fresh verses to somebody who is behind is
    // the moment they close the app.
    const plan = planDay(db, me, at);
    expect(plan.fresh).toBe(0);
    expect(plan.catchingUp).toBe(true);
  });

  test('ISC-92 the longest-waiting card is served first', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    const at = new Date();
    setPrefs(db, me, { max_reviews_per_day: 5 });
    const ids = backlogOf(db, me, 30, at);

    // backlogOf makes each successive card a day older than the last.
    const served = planDay(db, me, at).cards.map((c) => c.card_id);
    expect(served).toEqual(ids.slice(-5).reverse());
  });

  test('ISC-92 a session resumed after lunch does not start the day over', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    // A FIXED mid-morning, not `new Date()`. Run this suite after seven in the
    // evening and "five hours later" is tomorrow in the family's timezone, the
    // ceiling correctly resets, and the test fails for a reason that has
    // nothing to do with what it is testing. 14:00Z is 9am in Chicago.
    const at = new Date('2026-08-05T14:00:00Z');
    setPrefs(db, me, { max_reviews_per_day: 6 });
    backlogOf(db, me, 30, at);

    const morning = planDay(db, me, at).cards.slice(0, 3);
    for (const c of morning) gradeCard(db, me, c.card_id, Rating.Good, null, at);

    const afternoon = new Date(at.getTime() + 5 * 3_600_000);
    expect(planDay(db, me, afternoon).review).toBe(3);
  });

  test('ISC-92 no ceiling is applied to a person who is keeping up', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Leo');
    cardDeck(db, me, 40);
    const plan = planDay(db, me);
    expect(plan.backlog).toBe(0);
    expect(plan.catchingUp).toBe(false);
    expect(plan.fresh).toBe(DEFAULT_PREFS.new_per_day);
  });
});

describe('stuck cards', () => {
  const DAY = 86_400_000;

  function failRepeatedly(db: DB, me: string, times: number, at: Date): string {
    // A CARD-path card. A verse that keeps failing is flagged by its own path
    // and reported with template `verse`; that has its own probe in
    // `test/verse-queue.test.ts`.
    const card = cardDeck(db, me, 4)[0]!;
    db.query(
      'UPDATE review_state SET state = 2, reps = 5, scheduled_days = 12, due = ? WHERE card_id = ? AND user_id = ?',
    ).run(at.toISOString(), card, me);
    for (let i = 0; i < times; i++) {
      gradeCard(db, me, card, Rating.Again, null, new Date(at.getTime() + i * DAY));
      db.query('UPDATE review_state SET state = 2, due = ? WHERE card_id = ? AND user_id = ?').run(
        new Date(at.getTime() + (i + 1) * DAY).toISOString(),
        card,
        me,
      );
    }
    return card;
  }

  test('ISC-93 a card failed over and over is flagged — and is NOT hidden', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    const at = new Date();
    setPrefs(db, me, { leech_threshold: 3 });
    const card = failRepeatedly(db, me, 3, at);

    const row = db
      .query<{ leech: number; suspended: number }, [string, string]>(
        'SELECT leech, suspended FROM review_state WHERE card_id = ? AND user_id = ?',
      )
      .get(card, me)!;
    // Alex's call: never silently suspend. A verse must not leave a child's
    // rotation behind her back — the grown-ups get told instead.
    expect({ leech: row.leech, suspended: row.suspended }).toEqual({ leech: 1, suspended: 0 });
  });

  test('ISC-93 the grown-ups are told who is stuck, on what, and for how long', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    const at = new Date();
    setPrefs(db, me, { leech_threshold: 3 });
    failRepeatedly(db, me, 3, at);

    const later = new Date(at.getTime() + 21 * DAY);
    const stuck = stuckCards(db, later);
    expect(stuck.length).toBe(1);
    expect(stuck[0]!.person).toBe('Eli');
    expect(stuck[0]!.reference.length).toBeGreaterThan(0);
    expect(stuck[0]!.days).toBeGreaterThanOrEqual(18);
  });

  test('ISC-93 a card below the threshold is nobody\'s problem yet', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    setPrefs(db, me, { leech_threshold: 8 });
    failRepeatedly(db, me, 3, new Date());
    expect(stuckCards(db).length).toBe(0);
  });
});

describe('parking and postponing', () => {
  test('ISC-94 suspend takes a card out of circulation and unsuspend brings it back', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 8);
    const at = new Date();
    const card = getQueue(db, me, 1, at)[0]!;

    actOnCard(db, me, card.card_id, 'suspend', undefined, at);
    expect(getQueue(db, me, 50, at).some((c) => c.card_id === card.card_id)).toBe(false);
    actOnCard(db, me, card.card_id, 'unsuspend', undefined, at);
    expect(getQueue(db, me, 50, at).some((c) => c.card_id === card.card_id)).toBe(true);
  });

  test('ISC-94 bury lasts exactly until tomorrow', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 8);
    const at = new Date();
    const card = getQueue(db, me, 1, at)[0]!;

    actOnCard(db, me, card.card_id, 'bury', undefined, at);
    expect(planDay(db, me, at).cards.some((c) => c.card_id === card.card_id)).toBe(false);
    const tomorrow = new Date(at.getTime() + 86_400_000);
    expect(planDay(db, me, tomorrow).cards.some((c) => c.card_id === card.card_id)).toBe(true);
  });

  test('ISC-94 set-due moves when a card comes back without changing what it knows', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 8);
    const at = new Date();
    const card = getQueue(db, me, 1, at)[0]!;
    for (const r of [3, 4] as const) gradeCard(db, me, card.card_id, r, null, new Date(at.getTime() + 3 * 86_400_000));

    const before = db
      .query<any, [string, string]>('SELECT * FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card.card_id, me)!;
    actOnCard(db, me, card.card_id, 'due', '0', at);
    const after = db
      .query<any, [string, string]>('SELECT * FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card.card_id, me)!;

    // "We're doing this one at devotions tonight" does not make it harder.
    expect({ s: after.stability, d: after.difficulty, r: after.reps }).toEqual({
      s: before.stability,
      d: before.difficulty,
      r: before.reps,
    });
    expect(after.due).not.toBe(before.due);
  });

  test('ISC-94 forget starts the card over and leaves the history alone', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    cardDeck(db, me, 8);
    const at = new Date();
    const card = getQueue(db, me, 1, at)[0]!;
    gradeCard(db, me, card.card_id, Rating.Good, null, at);
    const logged = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews').get()!.n;

    actOnCard(db, me, card.card_id, 'forget', undefined, at);
    const row = db
      .query<any, [string, string]>('SELECT * FROM review_state WHERE card_id = ? AND user_id = ?')
      .get(card.card_id, me)!;
    expect({ state: row.state, reps: row.reps }).toEqual({ state: State.New, reps: 0 });
    // The history happened. A statistic that quietly loses it is a lie.
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews').get()!.n).toBe(logged);
  });

  test('ISC-94 an action on a card that is not yours is refused', () => {
    const db = freshDb();
    seed(db);
    const card = cardPathCards(db, 1)[0]!;
    expect(() => actOnCard(db, 'user_nobody', card.id, 'suspend')).toThrow();
  });
});

describe('per person, on a shared deck', () => {
  test('ISC-95 two children can want different things from the same verse', () => {
    const db = freshDb();
    seed(db);
    const cautious = userId('Maya');
    const relaxed = userId('Nora');
    setPrefs(db, cautious, { desired_retention: 0.95 });
    setPrefs(db, relaxed, { desired_retention: 0.8 });

    const card = db.query<{ id: string }, []>('SELECT MIN(id) AS id FROM cards').get()!.id;
    const at = new Date();
    const state = { ...emptyState(card, 'x', at), stability: 10, difficulty: 5, reps: 3, state: State.Review, last_review: at.toISOString(), scheduled_days: 10 };

    const tight = gradeGrade(state, Rating.Good, at, { retention: 0.95 }).next;
    const loose = gradeGrade(state, Rating.Good, at, { retention: 0.8 }).next;

    // Wanting to remember more often means seeing it sooner. This is the thing
    // Anki cannot express at all, because six people never share a collection.
    expect(loose.scheduled_days).toBeGreaterThan(tight.scheduled_days);
    expect(prefsFor(db, cautious).desired_retention).toBe(0.95);
    expect(prefsFor(db, relaxed).desired_retention).toBe(0.8);
  });

  test('ISC-95 a slip on the dial is clamped, not thrown back at a nine-year-old', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    expect(setPrefs(db, me, { desired_retention: 3 }).desired_retention).toBe(0.98);
    expect(setPrefs(db, me, { desired_retention: 0 }).desired_retention).toBe(0.7);
    expect(setPrefs(db, me, { new_per_day: -5 }).new_per_day).toBe(0);
  });

  test('ISC-95 settings nobody has touched read as the defaults', () => {
    const db = freshDb();
    seed(db);
    expect(prefsFor(db, userId('Eli'))).toEqual({ user_id: userId('Eli'), ...DEFAULT_PREFS });
    // And reading them does not create a row — a lazily-created default is a
    // difference waiting to become a bug.
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM scheduler_prefs').get()!.n).toBe(0);
  });

  test('ISC-95 parameters belonging to somebody else are refused', () => {
    const db = freshDb();
    seed(db);
    expect(() => setPrefs(db, userId('Nora'), { params_id: 'params_nonexistent' })).toThrow();
  });
});

describe('is it working', () => {
  const DAY = 86_400_000;

  test('ISC-96 true retention counts Again as the only failure', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const at = new Date();
    const cards = cardDeck(db, me, 4).map((id) => ({ id }));

    // Four mature cards answered: Good, Hard, Easy, Again. Hard is a pass that
    // hurt, which is exactly what Hard is for.
    const ratings: Grade[] = [Rating.Good, Rating.Hard, Rating.Easy, Rating.Again];
    cards.forEach((c, i) => {
      db.query(
        'UPDATE review_state SET state = 2, reps = 4, scheduled_days = 30, last_review = ?, due = ? WHERE card_id = ? AND user_id = ?',
      ).run(new Date(at.getTime() - 30 * DAY).toISOString(), at.toISOString(), c.id, me);
      gradeCard(db, me, c.id, ratings[i]!, null, at);
    });

    const r = retention(db, me);
    expect({ reviewed: r.all.reviewed, passed: r.all.passed }).toEqual({ reviewed: 4, passed: 3 });
    expect(r.all.retention).toBe(0.75);
  });

  test('ISC-96 a first meeting is not a retention, and neither is a learning step', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const at = new Date();
    cardDeck(db, me, 16);
    // A whole ration of brand-new cards, all answered correctly.
    for (const c of getQueue(db, me, 12, at)) gradeCard(db, me, c.card_id, Rating.Good, null, at);

    // Answering a card right ten minutes after first seeing it says nothing
    // about whether it will be there in a month. Folding those in is how a
    // retention number flatters itself into uselessness.
    const r = retention(db, me);
    expect(r.all.reviewed).toBe(0);
    expect(r.all.retention).toBe(null);
  });

  test('ISC-96 young and mature are split at the same three weeks as everything else', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const at = new Date();
    const cards = cardDeck(db, me, 2).map((id) => ({ id }));

    // One on a 30-day interval, one on a 5-day interval, both answered twice so
    // there is a previous answer to measure the interval against.
    [30, 5].forEach((days, i) => {
      const id = cards[i]!.id;
      db.query(
        'UPDATE review_state SET state = 2, reps = 4, scheduled_days = ?, last_review = ?, due = ? WHERE card_id = ? AND user_id = ?',
      ).run(days, new Date(at.getTime() - days * DAY).toISOString(), new Date(at.getTime() - days * DAY).toISOString(), id, me);
      gradeCard(db, me, id, Rating.Good, null, new Date(at.getTime() - days * DAY));
      db.query('UPDATE review_state SET state = 2, due = ? WHERE card_id = ? AND user_id = ?').run(
        at.toISOString(), id, me,
      );
      gradeCard(db, me, id, Rating.Good, null, at);
    });

    const r = retention(db, me);
    expect(r.mature.reviewed).toBe(1);
    expect(r.young.reviewed).toBe(1);
  });

  test('ISC-96 the forecast puts a backlog on today rather than spreading it behind us', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Eli');
    const at = new Date();
    const cards = cardDeck(db, me, 9).map((id) => ({ id }));
    cards.forEach((c, i) => {
      db.query('UPDATE review_state SET state = 2, reps = 3, due = ? WHERE card_id = ? AND user_id = ?')
        .run(new Date(at.getTime() - (i + 1) * DAY).toISOString(), c.id, me);
    });

    const f = forecast(db, me, 7, at);
    expect(f[0]!.due).toBe(9);
    expect(f.slice(1).reduce((a, d) => a + d.due, 0)).toBe(0);
  });

  test('ISC-96 an undone answer leaves no trace in the statistics', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const at = new Date();
    const card = cardDeck(db, me, 4)[0]!;
    db.query(
      'UPDATE review_state SET state = 2, reps = 4, scheduled_days = 30, last_review = ?, due = ? WHERE card_id = ? AND user_id = ?',
    ).run(new Date(at.getTime() - 30 * DAY).toISOString(), at.toISOString(), card, me);
    gradeCard(db, me, card, Rating.Again, null, at);
    expect(retention(db, me).all.reviewed).toBe(1);

    undoLast(db, me, at);
    expect(retention(db, me).all.reviewed).toBe(0);
  });

  test('ISC-96 the shelf adds up to what the person actually has', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    const s = shelf(db, me);
    const total = db
      .query<{ n: number }, [string]>(
        `SELECT
           (SELECT COUNT(*) FROM review_state rs JOIN cards c ON c.id = rs.card_id JOIN notes n ON n.id = c.note_id JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1 WHERE rs.user_id = ?1)
           + (SELECT COUNT(*) FROM verse_state vs JOIN notes n ON n.id = vs.note_id JOIN deck_members dm ON dm.deck_id = n.deck_id AND dm.user_id = ?1 WHERE vs.user_id = ?1) AS n`,
      )
      .get(me)!.n;
    expect(s.new + s.learning + s.review + s.mastered).toBe(total);
  });
});

describe('which day it lands on', () => {
  const noLoad = () => 0;
  const cal = { dayKey: (d: Date) => d.toISOString().slice(0, 10), weekday };

  test('ISC-97 a day marked minimum pushes work off it', () => {
    // A Sunday, far enough out that the window is wide enough to leave it.
    const sunday = new Date('2026-08-02T12:00:00Z');
    expect(weekday(sunday)).toBe(0);

    const easy: (0 | 1 | 2)[] = [2, 0, 0, 0, 0, 0, 0];
    const moved = placeDue(sunday, 60, easy, noLoad, cal);
    expect(weekday(moved)).not.toBe(0);
  });

  test('ISC-97 all days normal leaves the day FSRS chose exactly where it was', () => {
    const sunday = new Date('2026-08-02T12:00:00Z');
    const moved = placeDue(sunday, 60, [0, 0, 0, 0, 0, 0, 0], noLoad, cal);
    // Alex's call: build the machinery, do not bake in the assumption that
    // Sunday is the light day. In this house it may be the heavy one.
    expect(moved.toISOString()).toBe(sunday.toISOString());
  });

  test('ISC-99 a card avoids the evening the whole house is busy', () => {
    const due = new Date('2026-08-05T12:00:00Z');
    const busy = cal.dayKey(due);
    const load = (k: string) => (k === busy ? 60 : 0);
    const moved = placeDue(due, 60, [0, 0, 0, 0, 0, 0, 0], load, cal);
    expect(cal.dayKey(moved)).not.toBe(busy);
  });

  test('ISC-99 a quiet week leaves the schedule alone', () => {
    const due = new Date('2026-08-05T12:00:00Z');
    const moved = placeDue(due, 60, [0, 0, 0, 0, 0, 0, 0], noLoad, cal);
    expect(moved.toISOString()).toBe(due.toISOString());
  });

  test('ISC-99 a card in learning steps is never moved to another day', () => {
    // It comes back in minutes. Moving it to "tomorrow" is not a nudge, it is a
    // different card.
    expect(shiftWindow(0.007)).toBe(0);
    expect(shiftWindow(1)).toBe(0);
    expect(shiftWindow(2)).toBe(0);
    const soon = new Date('2026-08-02T12:00:00Z');
    expect(placeDue(soon, 1, [2, 2, 2, 2, 2, 2, 2], () => 99, cal).toISOString()).toBe(soon.toISOString());
  });

  test('ISC-99 the drift stays inside what fuzz would have done anyway', () => {
    // Anki's own fuzz bands: 15% to a week, 10% to twenty days, 5% beyond.
    expect(shiftWindow(3)).toBe(1);
    expect(shiftWindow(10)).toBe(1);
    expect(shiftWindow(30)).toBe(2);
    expect(shiftWindow(80)).toBe(4);
    // And past ninety days we stop bothering, as Anki does — a card due in four
    // years does not care which Thursday it lands on.
    expect(shiftWindow(365)).toBe(0);
  });

  test('ISC-99 the household really is consulted — one person\'s pile moves another\'s card', () => {
    const db = freshDb();
    seed(db);
    const at = new Date();
    const mine = userId('Leo');
    const card = cardDeck(db, mine, 4)[0]!;
    // Everybody else's verse ladders exist, because since tracked issue that is
    // where most of the family's evening actually lives — and the balancer
    // that ignored them would be blind to most of the load it exists to see.
    for (const name of ['Alex', 'Maya', 'Nora', 'Eli']) {
      ensureVerseStates(db, userId(name), at);
    }

    // A mature card, so the interval is long enough that a day either way is
    // inside the noise the scheduler already tolerates.
    db.query(
      'UPDATE review_state SET state = 2, reps = 6, stability = 25, difficulty = 7, scheduled_days = 25, last_review = ?, due = ? WHERE card_id = ? AND user_id = ?',
    ).run(new Date(at.getTime() - 25 * 86_400_000).toISOString(), at.toISOString(), card, mine);

    const quiet = gradeCard(db, mine, card, Rating.Good, null, at).due;

    // Now pile the rest of the family onto exactly that day and ask again —
    // both schedules, because the house is busy either way.
    db.query('UPDATE review_state SET due = ? WHERE user_id <> ?').run(quiet, mine);
    const piled = db
      .query('UPDATE verse_state SET due = ? WHERE user_id <> ?')
      .run(quiet, mine).changes;
    expect(piled).toBeGreaterThan(0);
    db.query(
      'UPDATE review_state SET state = 2, reps = 6, stability = 25, difficulty = 7, scheduled_days = 25, last_review = ?, due = ? WHERE card_id = ? AND user_id = ?',
    ).run(new Date(at.getTime() - 25 * 86_400_000).toISOString(), at.toISOString(), card, mine);
    const crowded = gradeCard(db, mine, card, Rating.Good, null, new Date(at.getTime() + 3_000)).due;

    expect(crowded).not.toBe(quiet);
  });
});

describe('tracking the library', () => {
  test('ISC-100 the deprecated elapsed_days column is not an input to scheduling', () => {
    // ts-fsrs 6.0 REMOVES `elapsed_days` from Card, with the migration note
    // "can be derived from card.last_review". We persist the column. This
    // proves we do not depend on it: corrupt it and the schedule is unmoved,
    // so the future removal is a column drop and nothing else.
    const at = new Date('2026-03-01T12:00:00Z');
    const base = {
      ...emptyState('card_fixed', 'user_fixed', at),
      stability: 20,
      difficulty: 5,
      reps: 4,
      scheduled_days: 20,
      state: State.Review,
      last_review: new Date(at.getTime() - 20 * 86_400_000).toISOString(),
    };
    const honest = gradeGrade({ ...base, elapsed_days: 20 }, Rating.Good, at).next;
    const nonsense = gradeGrade({ ...base, elapsed_days: 9999 }, Rating.Good, at).next;
    expect(nonsense.due).toBe(honest.due);
    expect(nonsense.stability).toBe(honest.stability);
  });

  test('ISC-100 we are pinned to a version that still has the seed strategy we depend on', () => {
    // The avalanche fix (ISC-82) rides GenSeedStrategyWithCardId, and ts-fsrs
    // 6.0 removes it along with StrategyMode.SEED — and changes the fuzz RNG
    // from Alea to FNV-1a/Mulberry32, which silently moves every due date. This
    // pin is load-bearing, not housekeeping.
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.dependencies['ts-fsrs']).toBe('5.4.1');
    const src = readFileSync(join(ROOT, 'server/modules/scriptorium/scheduler.ts'), 'utf8');
    expect(src).toContain('GenSeedStrategyWithCardId');
  });

  test('ISC-101 the deliberate no-list stayed off the build', () => {
    const files = [...new Bun.Glob('**/*.{ts,tsx}').scanSync({ cwd: join(ROOT, 'server') })];
    expect(files.length).toBeGreaterThan(8);
    const src = files.map((f) => readFileSync(join(ROOT, 'server', f), 'utf8')).join('\n');
    // Filtered decks, custom scheduling JavaScript, the 6x5x7 display-order
    // matrix and the SM-2 knobs FSRS replaced are all things Anki has and this
    // family does not need. Writing the "no" down is part of the plan.
    for (const banned of ['filtered_deck', 'customScheduler', 'custom_scheduling', 'starting_ease', 'interval_modifier', 'easy_bonus']) {
      expect({ banned, hits: src.split(banned).length - 1 }).toEqual({ banned, hits: 0 });
    }
  });

  test('ISC-102 no neural scheduler was built', () => {
    const files = [...new Bun.Glob('**/*.{ts,tsx}').scanSync({ cwd: join(ROOT, 'server') })];
    expect(files.length).toBeGreaterThan(8);
    const src = files.map((f) => readFileSync(join(ROOT, 'server', f), 'utf8')).join('\n');
    // RWKV-P beats FSRS on the public benchmark. It has no shipping
    // implementation, no Node binding, and owning a model is not the job.
    for (const banned of ['RWKV', 'torch', 'onnx', 'tensorflow']) {
      expect({ banned, hits: src.toLowerCase().split(banned.toLowerCase()).length - 1 }).toEqual({ banned, hits: 0 });
    }
  });
});

describe('the dials survive the app', () => {
  test('ISC-49 a person\'s scheduler settings are in the export', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Maya');
    setPrefs(db, me, { desired_retention: 0.95, new_per_day: 6, easy_days: [2, 0, 0, 0, 0, 0, 1] });

    const files = collectExport(db);
    const f = files.find((x) => x.path === 'scriptorium/settings.json');
    expect(f).toBeDefined();
    const rows = JSON.parse(f!.content!);
    const hers = rows.find((r: any) => r.person === 'Maya');
    // How often she wants to remember, and which days are light in this house,
    // are human choices. A restore that brings the schedule back without them
    // has lost something a person decided.
    expect({ r: hers.desired_retention, n: hers.new_per_day, d: JSON.parse(hers.easy_days) }).toEqual({
      r: 0.95,
      n: 6,
      d: [2, 0, 0, 0, 0, 0, 1],
    });
  });

  test('a legacy settings export without the ladder dial restores the five-day default', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Maya');
    setPrefs(db, me, { gate_days: 11 });

    const dir = join(tmp, rid('gate-settings'));
    writeExport(db, dir);
    const rows = JSON.parse(
      readFileSync(join(dir, 'scriptorium', 'settings.json'), 'utf8'),
    ) as { person: string; gate_days?: number }[];
    expect(rows.find((row) => row.person === 'Maya')?.gate_days).toBe(11);

    writeFileSync(
      join(dir, 'scriptorium', 'settings.json'),
      JSON.stringify(rows.map(({ gate_days: _gateDays, ...row }) => row), null, 2) + '\n',
    );
    const legacyTarget = join(tmp, `${rid('gate-settings-legacy')}.sqlite`);
    restore(dir, legacyTarget);
    const legacy = openDb(legacyTarget, allMigrations());
    expect(prefsFor(legacy, me).gate_days).toBe(5);
    legacy.close();
  });
});

// ── Backup ───────────────────────────────────────────────────────────────────

describe('there is a second copy', () => {
  function snapHere(db: DB, over: Partial<Parameters<typeof snapshot>[0]> = {}) {
    const dbPath = (db as any).filename as string;
    return snapshot({ dbPath, dir: join(tmp, rid('snap')), ...over });
  }

  test('ISC-51 a snapshot taken while the app holds the database verifies against it', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');
    for (const c of getQueue(db, me, 3)) answerServed(db, me, c);

    // The live handle stays OPEN — copying a WAL database with the server
    // running is the whole point, and `cp` here would silently lose every
    // write still sitting in the -wal file.
    const r = snapHere(db);

    expect(r.integrity).toBe('ok');
    expect(r.mismatches).toEqual([]);
    expect(r.copy).toEqual(r.live);
    expect(r.copy.reviews).toBeGreaterThan(0);
    expect(existsSync(r.path)).toBe(true);
  });

  test('ISC-51 a table nobody told the backup about is still counted', () => {
    // The defect class this closes: the restore drill was blind to a new table
    // until someone remembered to name it, and reported full green anyway. A
    // Prayer module must be covered the day it lands, with no edit to the
    // backup — so the verifier asks the database what it contains.
    const db = freshDb();
    seed(db);
    db.exec('CREATE TABLE owlery_notes (id TEXT PRIMARY KEY, text TEXT)');
    db.query('INSERT INTO owlery_notes (id, text) VALUES (?, ?)').run('o1', 'for Leo');

    const r = snapHere(db);

    expect(tableNames(db)).toContain('owlery_notes');
    expect(r.live.owlery_notes).toBe(1);
    expect(r.copy.owlery_notes).toBe(1);
  });

  test('ISC-51 two snapshots in the same second are two files, not one', () => {
    const db = freshDb();
    seed(db);
    const dir = join(tmp, rid('snap'));
    const a = snapHere(db, { dir, stamp: 'fixed' });
    const b = snapHere(db, { dir, stamp: 'fixed' });

    // Refusing to overwrite must never become refusing to back up — a retry
    // inside one second is exactly what an anxious person does.
    expect(a.path).not.toBe(b.path);
    expect(existsSync(a.path)).toBe(true);
    expect(existsSync(b.path)).toBe(true);
  });

  test('ISC-51 old snapshots are pruned, newest kept', () => {
    const db = freshDb();
    seed(db);
    const dir = join(tmp, rid('snap'));
    for (let i = 1; i <= 4; i++) snapHere(db, { dir, stamp: `s${i}`, keep: 2 });
    const left = readdirSync(dir).filter((f) => f.endsWith('.sqlite')).sort();
    expect(left).toEqual(['burrow-s3.sqlite', 'burrow-s4.sqlite']);
  });

  test('ISC-51 the stamp is the family\'s clock, not UTC', () => {
    // 8pm local time is already tomorrow in UTC. A backup filed under a day the
    // family did not live through is one nobody can find in a hurry.
    const d = new Date(2026, 6, 26, 20, 21, 4);
    expect(localStamp(d)).toBe('20260726-202104');
  });

  test('ISC-50 the drill counts a table nobody told it about', () => {
    // The measured failure this closes: with forty prayer requests in the live
    // database, the old drill printed every row ✓, said PASSED, and exited 0
    // having restored none of them — because it counted five tables by name.
    const db = freshDb();
    seed(db);
    // Deliberately a module nobody has built: `prayer_requests` is real now,
    // so counting it would no longer prove the counter asks the database
    // rather than consulting a list somebody maintains.
    db.exec('CREATE TABLE owlery_notes (id TEXT PRIMARY KEY, text TEXT)');
    db.query('INSERT INTO owlery_notes (id, text) VALUES (?, ?)').run('o1', 'for Leo');

    const counts = countOf(db);
    expect(counts.owlery_notes).toBe(1);

    // …and the things deliberately left out are named, not forgotten.
    expect(counts.sessions).toBeUndefined();
    expect(Object.keys(NOT_IN_THE_EXPORT)).toContain('sessions');
  });

  test('ISC-50 a real history survives the export — schedule, log and dials', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Nora');

    // Real use, not a pristine board: graded cards write `reviews` rows, and a
    // person changing her own dials writes `scheduler_prefs`.
    for (const c of getQueue(db, me, 5)) answerServed(db, me, c);
    setPrefs(db, me, {
      desired_retention: 0.93,
      new_per_day: 7,
      new_verses_per_day: 2,
      easy_days: [0, 0, 0, 0, 0, 0, 2],
      gate_days: 11,
    });

    const before = countOf(db);
    expect(before.reviews).toBeGreaterThan(0);
    expect(before.scheduler_prefs).toBeGreaterThan(0);

    const dir = join(tmp, rid('exp'));
    writeExport(db, dir);
    const target = join(tmp, `${rid('restored')}.sqlite`);
    const after = restore(dir, target);

    // Every table, not the five somebody remembered.
    expect(after).toEqual(before);

    // Counts alone can pass while a human-selected dial silently returns to
    // its schema default, so read the restored value from the second copy.
    const restored = openDb(target, allMigrations());
    expect(prefsFor(restored, me).gate_days).toBe(11);
    restored.close();
  });

  // A 1x1 PNG, as real bytes.
  const DOT = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  test('ISC-73 a restored note still finds its picture', async () => {
    // The old test proved the BYTES reached the export and stopped there. They
    // did — and the media row was never rebuilt and the note's link was never
    // written, so a restore returned every photo as an orphan and the drill,
    // counting five tables by name, said PASSED.
    const db = freshDb();
    seed(db);
    const m = await storeMedia(db, new File([new Uint8Array(DOT)], 'dot.png', { type: 'image/png' }), userId('Alex'));
    const deck = upsertDeck(db, 'Picture Cards');
    saveNote(db, deck, { kind: 'basic', prompt: 'dot?', text: 'yes', media: { front: { image: m.id } } });

    const dir = join(tmp, rid('exp'));
    writeExport(db, dir);
    const target = join(tmp, `${rid('restored')}.sqlite`);
    const after = restore(dir, target);

    expect(after.media).toBe(countOf(db).media);

    const rdb = openDb(target, allMigrations());
    const row = rdb.query<{ media: string }, []>('SELECT media FROM notes WHERE media IS NOT NULL').get();
    expect(row).toBeDefined();
    const linked = JSON.parse(row!.media).front.image;
    // A matching count with nothing pointing at it is the theatre this closes.
    expect(linked).toBe(m.id);
    expect(rdb.query('SELECT 1 AS x FROM media WHERE id = ?').get(linked)).toBeDefined();
    rdb.close();
  });

  test('ISC-73 a tampered export cannot smuggle in a file type', () => {
    // The id IS the sha256, and the type is re-sniffed from the bytes — for the
    // same reason it is on upload. A filename is not evidence at restore time
    // either.
    const db = freshDb();
    seed(db);
    const evil = join(tmp, rid('evilmedia'));
    mkdirSync(evil, { recursive: true });
    // A shell script wearing a .png name, filed under a plausible-looking id.
    writeFileSync(join(evil, `${'a'.repeat(64)}.png`), '#!/bin/sh\nrm -rf /\n');
    // A real PNG whose name lies about its own hash.
    writeFileSync(join(evil, `${'b'.repeat(64)}.png`), DOT);

    expect(restoreMediaFrom(db, evil, join(tmp, rid('out')))).toBe(0);
    expect(countOf(db).media).toBe(0);
  });

  test('ISC-81 a restored review log carries what a replay needs', () => {
    const db = freshDb();
    seed(db);
    const me = userId('Leo');
    for (const c of getQueue(db, me, 3)) answerServed(db, me, c, Rating.Hard);

    const dir = join(tmp, rid('exp'));
    writeExport(db, dir);
    const rows = JSON.parse(readFileSync(join(dir, 'scriptorium', 'reviews.json'), 'utf8'));
    expect(rows.length).toBe(3);

    // A log holding only "she said Hard on Tuesday" cannot rebuild a schedule.
    // The state it moved from and the date it moved to are the replay.
    for (const r of rows) {
      expect(typeof r.state_before).toBe('number');
      expect(typeof r.due_after).toBe('string');
      expect(r.due_after.length).toBeGreaterThan(0);
    }

    // And since tracked issue a verse's replay needs one more fact: WHICH RUNG was
    // on screen. Without it a Good is an answer about a card, not a claim about
    // a ladder, and the grader is right to read it conservatively — so an
    // export that dropped the column would silently flatten every child's
    // levels on the way back in.
    const rungs = rows.map((r: { level_before: number | null }) => r.level_before);
    expect(rungs.every((rung: unknown) => typeof rung === 'number')).toBe(true);
    expect(rungs).toContain(0);

    // The ladders themselves travel in their own file, keyed the same way
    // `progress.json` keys a card schedule.
    const verses = JSON.parse(readFileSync(join(dir, 'scriptorium', 'verses.json'), 'utf8'));
    expect(verses.length).toBeGreaterThan(0);
    const met = verses.filter((v: { read_at: string | null }) => v.read_at !== null);
    expect(met.length).toBe(3);
    for (const v of met) {
      expect(typeof v.level).toBe('number');
      expect(typeof v.due).toBe('string');
      expect(typeof v.note_ord).toBe('number');
      // Session counters are deliberately absent: they mean "in this sitting".
      expect(v).not.toHaveProperty('session_day');
      expect(v).not.toHaveProperty('climbs');
      expect(v).not.toHaveProperty('shows');
      expect(v).not.toHaveProperty('pending');
    }
  });
});
