// The parents' page, server half (P5): for each girl and each of the last fourteen family
// days, the cards she answered (ISC-79), her minutes with each answer capped at 60 seconds (ISC-80)
// and the share that were Again (ISC-81), from her own answers only (ISC-116), with a path from her
// row to her new-cards number (ISC-82). Only a parent reads it (ISC-95).
import { describe, expect, test } from 'bun:test';
// The app (and with it the module registry) loads before any one module's file, as in the server.
import { SAM, LEO, MAYA, ALEX, NORA, routeHouse } from './fixtures/remembrall-routes.ts';
import { createUser, familyGrants, setGrants } from '../server/auth.ts';
import { instantOf, shiftDay } from '../server/modules/calendar/time.ts';
import { MODULES } from '../server/modules/index.ts';
import { ANSWER_CAP_MS, FAMILY_DAYS } from '../server/modules/scriptorium/study/routes.ts';
import { todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { getPersonLimit, insertAnswer, markAnswerUndone, type Rating } from '../server/modules/scriptorium/study/store.ts';
import { makeDeck, makeNote, ZONE } from './fixtures/remembrall-study.ts';
import { field, studyHouse, textOf } from './fixtures/remembrall-client.ts';
import { screen } from './fixtures/remembrall-screens.ts';
import { FamilyStats } from '../client/src/screens/remembrall/FamilyStats.tsx';
import type { Person } from '../client/src/api.ts';

let seq = 0;

function house() {
  const h = routeHouse();
  const today = todayOf({ now: Date.now(), zone: ZONE });
  const verses = makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: [MAYA, LEO] });
  const catechism = makeDeck(h.db, { name: 'Catechism', members: [MAYA] });
  const cards = Array.from({ length: 40 }, (_, place) => makeNote(h.db, { deckId: verses, kind: 'basic', place }).cards[0]!);
  /** One answer row, as the answer path writes it, on a family day `ago` days before today. */
  const put = (
    owner: string,
    ago: number,
    rating: Rating,
    durationMs: number | null,
    by: { user?: string; actor?: string } = {},
  ) => {
    seq += 1;
    const day = shiftDay(today, -ago);
    const answeredAt = new Date(Math.min(instantOf(day, '12:00:00', ZONE), Date.now() - 1000)).toISOString();
    return insertAnswer(h.db, {
      answerId: `fam-${String(seq).padStart(6, '0')}`,
      cardId: cards[seq % cards.length]!,
      userId: owner,
      byUser: by.user ?? owner,
      byActor: by.actor ?? `user:${by.user ?? owner}`,
      rating,
      typeBefore: 2,
      typeAfter: 2,
      intervalBefore: 1,
      intervalAfter: 3,
      stabilityAfter: 3,
      difficultyAfter: 5,
      dueAfter: shiftDay(day, 3),
      answeredAt,
      day,
      durationMs,
      paramsId: null,
    }).row;
  };
  return { ...h, today, verses, catechism, cards, put };
}

const girlOf = (body: any, id: string) => body.girls.find((g: any) => g.id === id);
const dayOf = (girl: any, day: string) => girl.days.find((d: any) => d.day === day);

describe('ISC-79, ISC-80, ISC-81 · fourteen days per girl, from the record', () => {
  test('cards, minutes and the Again share for each girl and each of the last fourteen days', async () => {
    const h = house();
    // Maya today: three of her own answers; one of them longer than a minute counts 60 seconds.
    h.put(MAYA, 0, 1, 5_000);
    h.put(MAYA, 0, 3, 90_000);
    h.put(MAYA, 0, 3, null);
    // Five days ago: two Agains.
    h.put(MAYA, 5, 1, 61_000);
    h.put(MAYA, 5, 1, 1_000);
    // The oldest day shown, and the day before it (not shown).
    h.put(MAYA, FAMILY_DAYS - 1, 4, 2_000);
    h.put(MAYA, FAMILY_DAYS, 3, 2_000);
    // An undone answer is not in the record any more.
    markAnswerUndone(h.db, h.put(MAYA, 0, 1, 30_000).id, new Date().toISOString());
    // Leo yesterday.
    h.put(LEO, 1, 2, 12_345);

    const { status, body } = await h.call(ALEX, 'GET', '/study/family');
    expect(status).toBe(200);
    expect(body.days.length).toBe(14);
    expect(body.days[0]).toBe(shiftDay(h.today, -13));
    expect(body.days.at(-1)).toBe(h.today);
    // Girls who study a deck or answered in the window; no parent, no one with nothing.
    expect(body.girls.map((g: any) => g.name)).toEqual(['Maya', 'Leo']);

    const maya = girlOf(body, MAYA);
    expect(maya.days.map((d: any) => d.day)).toEqual(body.days);
    expect(dayOf(maya, h.today)).toEqual({ day: h.today, cards: 3, ms: 65_000, minutes: 1.1, again: 1, again_share: 1 / 3 });
    expect(dayOf(maya, shiftDay(h.today, -5))).toEqual({
      day: shiftDay(h.today, -5), cards: 2, ms: 61_000, minutes: 1, again: 2, again_share: 1,
    });
    expect(dayOf(maya, shiftDay(h.today, -13))).toMatchObject({ cards: 1, ms: 2_000, again: 0, again_share: 0 });
    expect(dayOf(maya, shiftDay(h.today, -1))).toEqual({ day: shiftDay(h.today, -1), cards: 0, ms: 0, minutes: 0, again: 0, again_share: null });
    expect(maya.days.reduce((n: number, d: any) => n + d.cards, 0)).toBe(6);
    expect(dayOf(girlOf(body, LEO), shiftDay(h.today, -1))).toMatchObject({ cards: 1, ms: 12_345, again: 0 });

    // The same numbers, counted independently from the record.
    for (const girl of body.girls) {
      for (const d of girl.days) {
        const rows = h.db
          .query<{ rating: number; duration_ms: number | null }, [string, string]>(
            `SELECT rating, duration_ms FROM scriptorium_answers
              WHERE user_id = ? AND day = ? AND undone_at IS NULL AND by_user = user_id AND by_actor = 'user:' || user_id`,
          )
          .all(girl.id, d.day);
        expect(d.cards).toBe(rows.length);
        expect(d.ms).toBe(rows.reduce((n, r) => n + Math.min(r.duration_ms ?? 0, ANSWER_CAP_MS), 0));
        expect(d.again).toBe(rows.filter((r) => r.rating === 1).length);
      }
    }
  });

  test('only answers after the switch count', async () => {
    const h = house();
    h.put(MAYA, 5, 3, 1_000);
    h.put(MAYA, 1, 3, 1_000);
    expect(girlOf((await h.call(ALEX, 'GET', '/study/family')).body, MAYA).days.reduce((n: number, d: any) => n + d.cards, 0)).toBe(2);
    h.db.query('UPDATE scriptorium_switch SET switched_at = ? WHERE id = 1').run(new Date(instantOf(shiftDay(h.today, -2), '00:00:00', ZONE)).toISOString());
    expect(girlOf((await h.call(ALEX, 'GET', '/study/family')).body, MAYA).days.reduce((n: number, d: any) => n + d.cards, 0)).toBe(1);
  });
});

describe('ISC-116 · the parents\' page counts only answers she gave herself', () => {
  test('a parent\'s or an agent\'s answers on her cards move none of her numbers', async () => {
    const h = house();
    h.put(MAYA, 0, 3, 4_000);
    const before = girlOf((await h.call(SAM, 'GET', '/study/family')).body, MAYA);

    // Through the real answer route: Dad on her card, Dad's agent, and her own bound agent.
    const keeper = h.token(ALEX, ['scriptorium:read', 'scriptorium:write', 'scriptorium:keeper']);
    const hers = h.token(MAYA, ['scriptorium:read', 'scriptorium:write']);
    const callers = [
      [ALEX, `?user=${MAYA}`],
      [keeper, `?user=${MAYA}`],
      [hers, ''],
    ] as const;
    for (const [who, query] of callers) {
      const next = await h.call(who, 'GET', `/study/decks/family-verses/next${query}`);
      expect(next.status).toBe(200);
      const reply = await h.call(who, 'POST', `/study/answer${query}`, {
        answer_id: `not-hers-${Math.random().toString(36).slice(2, 10)}`,
        card_id: next.body.card.id,
        rating: 1,
        duration_ms: 50_000,
      });
      expect(reply.status).toBe(200);
    }
    // The three answers are on her cards, recorded as not hers.
    const rows = h.db.query<{ by_user: string; by_actor: string }, [string]>(
      "SELECT by_user, by_actor FROM scriptorium_answers WHERE user_id = ? AND answer_id LIKE 'not-hers-%' ORDER BY id",
    ).all(MAYA);
    expect(rows.map((r) => r.by_user)).toEqual([ALEX, ALEX, MAYA]);
    expect(girlOf((await h.call(SAM, 'GET', '/study/family')).body, MAYA)).toEqual(before);

    // Her own answer through the same route does move them: the page is reading the route's rows.
    const next = await h.call(MAYA, 'GET', '/study/decks/family-verses/next');
    await h.call(MAYA, 'POST', '/study/answer', { answer_id: 'hers-00000001', card_id: next.body.card.id, rating: 1, duration_ms: 70_000 });
    const after = dayOf(girlOf((await h.call(SAM, 'GET', '/study/family')).body, MAYA), h.today);
    expect(after).toMatchObject({ cards: 2, ms: 64_000, again: 1, again_share: 0.5 });
  });
});

describe('ISC-82 · from a girl\'s row to the control that sets her number', () => {
  test('each of her decks carries the path that sets her new-cards number, and it works', async () => {
    const h = house();
    const maya = girlOf((await h.call(ALEX, 'GET', '/study/family')).body, MAYA);
    expect(maya.decks.map((d: any) => d.name)).toEqual(['Catechism', 'Family Verses']);
    const verses = maya.decks.find((d: any) => d.slug === 'family-verses');
    expect(verses).toMatchObject({ new_per_day: 5, own_new_per_day: null, limit: { method: 'PUT' } });
    const path = verses.limit.path.replace('/api/m/scriptorium', '');
    expect((await h.call(ALEX, verses.limit.method, path, { new_per_day: 2 })).status).toBe(200);
    expect(getPersonLimit(h.db, h.verses, MAYA)?.new_per_day).toBe(2);
    expect(getPersonLimit(h.db, h.verses, LEO)).toBeNull();
    const again = girlOf((await h.call(ALEX, 'GET', '/study/family')).body, MAYA).decks.find((d: any) => d.slug === 'family-verses');
    expect(again).toMatchObject({ new_per_day: 2, own_new_per_day: 2 });
  });
});

describe('ISC-82 · the parents\' page, the screen (P8b)', () => {
  test('from her row a parent reaches the control that sets her new-cards number, and Save sets it', async () => {
    const h = studyHouse();
    const verses = h.deck('Family Verses', [MAYA, LEO], 'verses');
    h.deck('Catechism', [MAYA]);
    h.note(verses.id, 'basic', { front: field('Q'), back: field('A') }, 0);
    const alex = { id: ALEX, name: 'Alex', role: 'admin' } as Person;
    h.signIn(ALEX);
    try {
      const s = screen(() => FamilyStats({ me: alex, go: () => {} }));
      await s.settle();
      const page = (await h.call(ALEX, 'GET', '/study/family')).body;
      const maya = girlOf(page, MAYA);
      // Her row: fourteen days, her number on each deck, and the control's door.
      expect(textOf(s.html())).toContain('Maya');
      expect(textOf(s.html())).toContain('New cards/day: Catechism 5 · Family Verses 5');
      await s.press("Change Maya's new cards a day");
      // The control: one box per deck she studies, blank for the deck's number.
      const ids = maya.decks.map((d: any) => `fam-n-${MAYA}-${d.slug}`);
      for (const id of ids) expect(s.html()).toContain(`id="${id}"`);
      await s.type(`fam-n-${MAYA}-family-verses`, '2');
      await s.press('Save');
      // Save sends her deck's own PUT, the path the page carried, and nothing for the deck left blank.
      const writes = h.sent.filter((x) => x.method !== 'GET');
      const verseLimit = maya.decks.find((d: any) => d.slug === 'family-verses').limit;
      expect(writes).toMatchObject([{ method: verseLimit.method, path: verseLimit.path, body: { new_per_day: 2 }, status: 200 }]);
      expect(getPersonLimit(h.db, verses.id, MAYA)?.new_per_day).toBe(2);
      expect(getPersonLimit(h.db, verses.id, LEO)).toBeNull();
      expect(textOf(s.html())).toContain('New cards/day: Catechism 5 · Family Verses 2 (theirs)');
      expect(textOf(s.html())).not.toContain('Save');
    } finally {
      h.restore();
    }
  });

  test('a girl gets the one line and nothing is fetched', async () => {
    const h = studyHouse();
    h.deck('Family Verses', [MAYA], 'verses');
    h.signIn(MAYA);
    try {
      const s = screen(() => FamilyStats({ me: { id: MAYA, name: 'Maya', role: 'member' } as Person, go: () => {} }));
      await s.settle();
      expect(textOf(s.html())).toBe('This page is for Daddy and Mommy. Your own decks are on the deck list. Back to my decks');
      expect(h.sent).toEqual([]);
    } finally {
      h.restore();
    }
  });
});

describe('ISC-95 · a girl or a guest neither opens the parents\' page nor reads its numbers', () => {
  test('the parents\' page refuses a girl, a guest and their agents, and answers a parent and a Keeper\'s agent', async () => {
    const h = house();
    h.put(MAYA, 0, 1, 9_000);
    const guest = createUser(h.db, { name: 'Visiting Guest', username: 'visiting.guest', role: 'guest', auth_kind: 'password', glyph: '🧪' });
    setGrants(h.db, guest.id, familyGrants(MODULES.map((m) => m.id)));
    const refused = [
      MAYA,
      NORA,
      guest.id,
      h.token(MAYA, ['scriptorium:read', 'scriptorium:write']),
      h.token(guest.id, ['scriptorium:read']),
      // Dad's token without the keeper lane is not a parent at this door.
      h.token(ALEX, ['scriptorium:read']),
    ];
    for (const who of refused) {
      const reply = await h.call(who, 'GET', '/study/family');
      expect(reply.status).toBe(403);
      const text = JSON.stringify(reply.body);
      expect(text).not.toContain('9000');
      expect(text).not.toContain('Maya');
      expect(Object.keys(reply.body).sort()).toEqual(['error', 'message']);
    }
    for (const who of [ALEX, SAM, h.token(ALEX, ['scriptorium:read', 'scriptorium:keeper'])]) {
      const reply = await h.call(who, 'GET', '/study/family');
      expect(reply.status).toBe(200);
      expect(dayOf(girlOf(reply.body, MAYA), h.today).ms).toBe(9_000);
      // No guest on the page.
      expect(JSON.stringify(reply.body)).not.toContain(guest.id);
    }
  });
});
