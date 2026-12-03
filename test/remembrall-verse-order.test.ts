// Verse order (P7b; ISA F7): a parent can move a verse to any place in a deck's order
// (ISC-69), and a verse moved to the front supplies the next new cards for every person who has new
// cards left in that deck (ISC-70; behaviour list AB-53, Anki's Reposition New Cards done once for the
// house). A move rewrites the verse's place and nothing else: no card or schedule row (ISC-121).
import { describe, expect, test } from 'bun:test';
import { tz } from '../server/modules/calendar/time.ts';
import { deckQueue } from '../server/modules/scriptorium/study/queue.ts';
import { getCard, getNote, listVerses } from '../server/modules/scriptorium/study/store.ts';
import { SAM, LEO, MAYA, ALEX, NORA, routeHouse } from './fixtures/remembrall-routes.ts';
import { makeDeck, makeVerse, press } from './fixtures/remembrall-study.ts';
import { controlsOf, studyHouse, textOf } from './fixtures/remembrall-client.ts';
import { screen } from './fixtures/remembrall-screens.ts';
import { VerseOrder } from '../client/src/screens/remembrall/VerseOrder.tsx';

const REFERENCES = ['Psalm 1:1', 'Psalm 23:1', 'John 3:16', 'Romans 8:28', 'Micah 6:8'];
const PEOPLE = [MAYA, LEO, NORA];

function house() {
  const h = routeHouse();
  const deckId = makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: PEOPLE, options: { newPerDay: 6 } });
  // Positions as the deck file leaves them: not 0, 1, 2, ... (the move writes them so).
  const verses = REFERENCES.map((reference, i) => ({ reference, ...makeVerse(h.db, { deckId, reference, position: i * 10 + 5, pile: { words: 2, whole: true, reversed: true } }) }));
  return { ...h, deckId, verses };
}

const clock = () => ({ now: Date.now(), zone: tz() });
const order = (h: ReturnType<typeof house>) => listVerses(h.db, h.deckId).map((v) => v.reference);
const move = (h: ReturnType<typeof house>, who: string | { token: string }, verseId: unknown, to: unknown) =>
  h.call(who, 'PATCH', '/study/decks/family-verses/order', { verse_id: verseId, to });

/** The verse a queued card belongs to. */
const verseOf = (h: ReturnType<typeof house>, cardId: string) => getNote(h.db, getCard(h.db, cardId)!.note_id)!.verse_id;

/** Every card and every schedule row, as stored. */
const stored = (h: ReturnType<typeof house>) => ({
  cards: h.db.query('SELECT * FROM scriptorium_cards ORDER BY id').all(),
  notes: h.db.query('SELECT * FROM scriptorium_notes ORDER BY id').all(),
  states: h.db.query('SELECT * FROM scriptorium_card_state ORDER BY card_id, user_id').all(),
});

describe('ISC-69 · a parent can move a verse to any place in a deck\'s order', () => {
  test('a parent moves a verse: order holds after reload', async () => {
    const h = house();
    const mover = h.verses[2]!; // John 3:16
    for (let to = 0; to < REFERENCES.length; to += 1) {
      const r = await move(h, to % 2 ? SAM : ALEX, mover.verseId, to);
      expect(r.status).toBe(200);
      const expected = REFERENCES.filter((x) => x !== mover.reference);
      expected.splice(to, 0, mover.reference);
      expect(r.body.verses.map((v: any) => v.reference)).toEqual(expected);
      // After a reload, from the stored rows and from the route the screen reads.
      expect(order(h)).toEqual(expected);
      const read = await h.call(MAYA, 'GET', '/study/decks/family-verses/order');
      expect(read.status).toBe(200);
      expect(read.body.verses.map((v: any) => v.reference)).toEqual(expected);
      expect(read.body.verses.map((v: any) => v.position)).toEqual([0, 1, 2, 3, 4]);
      expect(read.body.may_change).toBe(false);
    }
    expect((await h.call(SAM, 'GET', '/study/decks/family-verses/order')).body.may_change).toBe(true);
    // Each move is one record row naming the parent and the mouth; moving a verse to its own place is no move.
    expect((await move(h, ALEX, mover.verseId, 4)).body.moved).toBe(false);
    const rows = h.db
      .query<{ user_id: string; by_actor: string; detail: string }, []>("SELECT user_id, by_actor, detail FROM scriptorium_actions WHERE kind = 'order' ORDER BY id")
      .all();
    expect(rows.map((r) => JSON.parse(r.detail).to)).toEqual([0, 1, 2, 3, 4]);
    expect(rows.map((r) => r.by_actor)).toEqual([ALEX, SAM, ALEX, SAM, ALEX].map((p) => `user:${p}`));
    expect(rows.map((r) => r.user_id)).toEqual([ALEX, SAM, ALEX, SAM, ALEX]);
  });

  test('only a parent moves a verse, and a place outside the deck is refused', async () => {
    const h = house();
    const before = order(h);
    for (const who of [MAYA, LEO, { token: h.token(ALEX, ['scriptorium:read', 'scriptorium:write']).token }]) {
      expect((await move(h, who, h.verses[4]!.verseId, 0)).status).toBe(403);
    }
    for (const to of [-1, 5, 1.5, '0', null]) expect((await move(h, ALEX, h.verses[4]!.verseId, to)).status).toBe(400);
    expect((await move(h, ALEX, 'sverse_missing', 0)).status).toBe(404);
    expect((await move(h, ALEX, undefined, 0)).status).toBe(400);
    // A verse of another deck is not this deck's to move.
    const other = makeDeck(h.db, { name: 'Recitation', kind: 'verses', members: [MAYA] });
    const stranger = makeVerse(h.db, { deckId: other, reference: 'Luke 2:1', position: 0, pile: { whole: true } });
    expect((await move(h, ALEX, stranger.verseId, 0)).status).toBe(404);
    const plain = makeDeck(h.db, { name: 'Catechism', members: [MAYA] });
    expect(plain).toBeTruthy();
    expect((await h.call(ALEX, 'PATCH', '/study/decks/catechism/order', { verse_id: h.verses[0]!.verseId, to: 0 })).status).toBe(400);
    expect(order(h)).toEqual(before);
    // Alex's agent, in the Keeper's lane, moves as Alex and is named as the agent.
    const keeper = h.token(ALEX, ['scriptorium:read', 'scriptorium:write', 'scriptorium:keeper']);
    expect((await move(h, { token: keeper.token }, h.verses[4]!.verseId, 0)).status).toBe(200);
    expect(order(h)[0]).toBe('Micah 6:8');
    const row = h.db.query<{ user_id: string; by_actor: string }, []>("SELECT user_id, by_actor FROM scriptorium_actions WHERE kind = 'order'").get();
    expect(row).toEqual({ user_id: ALEX, by_actor: `agent:${keeper.id}` });
  });
});

describe('ISC-70 · a verse moved to the front supplies the next new cards for every person who has new cards left in that deck', () => {
  test('a verse moved to the front supplies the next new cards', async () => {
    const h = house();
    // Everyone has started the deck: Maya met Psalm 1:1's first two cards, Leo its first, Nora nothing.
    press(h.db, MAYA, h.deckId, h.verses[0]!.cards[0]!, 3, clock());
    press(h.db, MAYA, h.deckId, h.verses[0]!.cards[1]!, 4, clock());
    press(h.db, LEO, h.deckId, h.verses[0]!.cards[0]!, 3, clock());
    const newOf = (person: string) => deckQueue(h.db, person, h.deckId, clock()).cards.filter((c) => c.kind === 'new');
    for (const person of PEOPLE) expect(verseOf(h, newOf(person)[0]!.cardId)).toBe(h.verses[0]!.verseId);

    const front = h.verses[3]!; // Romans 8:28, fourth
    const snapshot = stored(h);
    expect((await move(h, ALEX, front.verseId, 0)).status).toBe(200);
    for (const person of PEOPLE) {
      const next = newOf(person);
      // Her next new cards, as many as her day allows, are the front verse's, in its pile's order.
      const firsts = Math.min(next.length, front.cards.length);
      expect(next.slice(0, firsts).map((c) => c.cardId)).toEqual(front.cards.slice(0, firsts));
      expect(next.length).toBeGreaterThan(0);
    }
    // The move wrote the verses' places and nothing else (ISC-121).
    expect(stored(h)).toEqual(snapshot);

    // Someone who already met the front verse's cards gets her next new card from the verse after it.
    for (const cardId of front.cards) press(h.db, NORA, h.deckId, cardId, 3, clock());
    expect(verseOf(h, newOf(NORA)[0]!.cardId)).toBe(h.verses[0]!.verseId);
    expect(verseOf(h, newOf(MAYA)[0]!.cardId)).toBe(front.verseId);
  });
});

describe('ISC-69 · verse order, the screen (P8b)', () => {
  /** The verse decks as the screen sees them: five verses of 4 cards each, 6 new a day. */
  function screenHouse() {
    const h = studyHouse();
    const deckId = makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: PEOPLE, options: { newPerDay: 6 } });
    const verses = REFERENCES.map((reference, i) => ({ reference, ...makeVerse(h.db, { deckId, reference, position: i, pile: { words: 3, whole: true } }) }));
    makeVerse(h.db, { deckId, reference: 'Isaiah 40:31', position: 9, pile: {}, status: 'waiting' });
    return { ...h, deckId, verses };
  }
  const rows = (html: string) => [...html.matchAll(/<span class="ak-pos">(\d+)<\/span><div class="ak-title">([^<]+)/g)].map((m) => `${m[1]} ${m[2]}`);

  test('a parent moves a verse up, down, to the front and to a numbered place, and Undo moves it back', async () => {
    const h = screenHouse();
    h.signIn(SAM);
    try {
      const s = screen(() => VerseOrder({ slug: 'family-verses', go: () => {} }));
      await s.settle();
      expect(rows(s.html())).toEqual(['1 Psalm 1:1', '2 Psalm 23:1', '3 John 3:16', '4 Romans 8:28', '5 Micah 6:8', '6 Isaiah 40:31']);
      const text = textOf(s.html());
      expect(text).toContain('6 verses · 20 cards · 4 days at 6 a day');
      expect(text).toContain('Psalm 1:1 Next new cards 4 cards · day 1');
      expect(text).toContain('Psalm 23:1 4 cards · days 1–2');
      expect(text).toContain('Isaiah 40:31 Waiting for a parent 0 cards');

      await s.press('Move John 3:16 to front');
      expect(h.sent.filter((x) => x.method === 'PATCH')).toMatchObject([
        { path: '/api/m/scriptorium/study/decks/family-verses/order', body: { verse_id: h.verses[2]!.verseId, to: 0 }, status: 200 },
      ]);
      expect(rows(s.html()).slice(0, 3)).toEqual(['1 John 3:16', '2 Psalm 1:1', '3 Psalm 23:1']);
      expect(textOf(s.html())).toContain("John 3:16 moved to 1. Everyone's next new cards come from it. Undo");
      expect(listVerses(h.db, h.deckId).map((v) => v.reference).slice(0, 3)).toEqual(['John 3:16', 'Psalm 1:1', 'Psalm 23:1']);

      await s.press('Undo');
      expect(rows(s.html()).slice(0, 3)).toEqual(['1 Psalm 1:1', '2 Psalm 23:1', '3 John 3:16']);
      expect(textOf(s.html())).toContain('Move undone.');
      expect(controlsOf(s.html())).not.toContain('button:Undo');

      await s.press('Move Micah 6:8 up');
      await s.press('Move Psalm 1:1 down');
      expect(rows(s.html()).slice(0, 5)).toEqual(['1 Psalm 23:1', '2 Psalm 1:1', '3 John 3:16', '4 Micah 6:8', '5 Romans 8:28']);
      // The first verse cannot go up, the last cannot go down.
      await expect(s.press('Move Psalm 23:1 up')).rejects.toThrow('disabled');
      await expect(s.press('Move Isaiah 40:31 down')).rejects.toThrow('disabled');

      await s.press('Reposition Romans 8:28');
      expect(s.html()).toContain('value="5"');
      await s.type('vo-place', '2');
      await s.press('OK');
      expect(rows(s.html()).slice(0, 3)).toEqual(['1 Psalm 23:1', '2 Romans 8:28', '3 Psalm 1:1']);
      expect(textOf(s.html())).toContain('Romans 8:28 repositioned to 2.');
      // Every move is one record row naming the parent; the order holds after reload.
      expect(listVerses(h.db, h.deckId).map((v) => v.reference)).toEqual(['Psalm 23:1', 'Romans 8:28', 'Psalm 1:1', 'John 3:16', 'Micah 6:8', 'Isaiah 40:31']);
      expect(h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM scriptorium_actions WHERE kind = 'order'").get()!.n).toBe(5);
    } finally {
      h.restore();
    }
  });

  test('a girl opening verse order is told it is for a parent and gets no control', async () => {
    const h = screenHouse();
    h.signIn(MAYA);
    try {
      const s = screen(() => VerseOrder({ slug: 'family-verses', go: () => {} }));
      await s.settle();
      expect(textOf(s.html())).toBe('Decks Family Verses Verse order Only Daddy or Mommy can change the verse order. You meet new verses in the order they set, at your daily number.');
      expect(controlsOf(s.html())).toEqual(['a:Decks']);
    } finally {
      h.restore();
    }
  });
});
