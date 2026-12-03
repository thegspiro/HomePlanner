// The study screen's server half on the new Remembrall's queue (P4a): Anki's
// learn-ahead limit and the congratulations line (ISC-114), learning steps that cross midnight,
// the cards the queue skips, and that it serves only the new store's cards (ISC-122's queue half).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { deckCounts, deckQueue, nextCard } from '../server/modules/scriptorium/study/queue.ts';
import { nextDayAt, todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { getCardState, putCardState, setCardEmpty, type CardState } from '../server/modules/scriptorium/study/store.ts';
import { MAYA, at, drain, later, makeDeck, makeNote, makeVerse, press, studyDb } from './fixtures/remembrall-study.ts';
import { populateEveryModule } from './fixtures/every-module.ts';
import { controlsOf, field, studyHouse, textOf } from './fixtures/remembrall-client.ts';
import { userId } from '../server/seed.ts';

const MIN = 60_000;
const DAY = 86_400_000;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function learning(dueMs: number, lastDay: string): CardState {
  return {
    type: 1,
    due_at: new Date(dueMs).toISOString(),
    due_day: null,
    interval_days: 0,
    stability: 2.3,
    difficulty: 5,
    step: 1,
    reps: 1,
    lapses: 0,
    last_review_at: null,
    last_review_day: lastDay,
    suspended: 0,
    buried_on: null,
    buried_kind: null,
    leech: 0,
  };
}

describe('ISC-114 · the learn-ahead limit and the congratulations line', () => {
  test('a learning card due within 20 minutes is served early and one due later leaves the congratulations line', () => {
    const db = studyDb();
    const deckId = makeDeck(db, { name: 'One card', options: { newPerDay: 1 } });
    const [card] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    const noon = at('2026-02-10', '12:00:00');
    const today = todayOf(noon);

    // Good on the new card: due again in 10 minutes. Nothing else is left, so it is served now,
    // early, and counted in Learn.
    press(db, MAYA, deckId, card!, 3, noon);
    const now = later(noon, 1000);
    let next = nextCard(db, MAYA, deckId, now);
    expect(next.card?.cardId).toBe(card!);
    expect(next.card?.kind).toBe('learning');
    expect(next.counts).toEqual({ new: 0, learn: 1, due: 0 });
    expect(next.congratulations).toBe(false);

    // Due exactly 20 minutes from now: still inside the limit (Anki compares due <= now + 1200 s).
    putCardState(db, card!, MAYA, learning(now.now + 20 * MIN, today));
    next = nextCard(db, MAYA, deckId, now);
    expect([next.card?.cardId, next.counts.learn, next.congratulations]).toEqual([card!, 1, false]);

    // Due 20 minutes and a second from now: not served, not counted, and the line shows.
    putCardState(db, card!, MAYA, learning(now.now + 20 * MIN + 1000, today));
    next = nextCard(db, MAYA, deckId, now);
    expect(next.card).toBeNull();
    expect(next.counts).toEqual({ new: 0, learn: 0, due: 0 });
    expect(next.congratulations).toBe(true);

    // A second later it is inside the limit again, and is served.
    next = nextCard(db, MAYA, deckId, later(now, 1000));
    expect([next.card?.cardId, next.counts.learn, next.congratulations]).toEqual([card!, 1, false]);
  });

  test('a learning card is not served early while any other card is left', () => {
    const db = studyDb();
    const deckId = makeDeck(db, { name: 'Two cards', options: { newPerDay: 2 } });
    const [first, second] = [0, 1].map((place) => makeNote(db, { deckId, kind: 'basic', place }).cards[0]!);
    const noon = at('2026-02-10', '12:00:00');
    press(db, MAYA, deckId, first!, 3, noon);
    const next = nextCard(db, MAYA, deckId, later(noon, 1000));
    expect([next.card?.cardId, next.card?.kind]).toEqual([second, 'new']);
    expect(next.counts).toEqual({ new: 1, learn: 1, due: 0 });
  });
});

describe('learning steps that cross midnight', () => {
  test('a step that ends after midnight waits for its day, then counts in Learn under the reviews number', () => {
    const db = studyDb();
    const deckId = makeDeck(db, { name: 'Late', options: { newPerDay: 5, reviewsPerDay: 1 } });
    const [late] = makeNote(db, { deckId, kind: 'basic', place: 0 }).cards;
    const night = at('2026-02-10', '23:55:00');
    // Good at 23:55: the 10-minute step ends after midnight, so the card is due at the start of
    // tomorrow and stored as a learning card (Anki's day learning).
    const after = press(db, MAYA, deckId, late!, 3, night);
    expect(after.type).toBe(1);
    expect(Date.parse(after.due_at!)).toBe(nextDayAt(night));

    // At 23:56 it is due within 20 minutes, but not before its day: neither served nor counted.
    const nearly = later(night, MIN);
    expect(nextCard(db, MAYA, deckId, nearly)).toMatchObject({ card: null, congratulations: true });
    expect(deckCounts(db, MAYA, deckId, nearly).learn).toBe(0);

    // A review card due tomorrow too, and four more new cards. With a reviews number of 1 the day
    // learning card takes it, so neither the review nor a new card is served tomorrow.
    const review = makeNote(db, { deckId, kind: 'basic', place: 1 }).cards[0]!;
    putCardState(db, review, MAYA, {
      ...learning(0, '2026-02-01'),
      type: 2,
      due_at: null,
      due_day: '2026-02-11',
      interval_days: 3,
    });
    for (let i = 0; i < 4; i += 1) makeNote(db, { deckId, kind: 'basic', place: 10 + i });
    const morning = at('2026-02-11', '08:00:00');
    expect(deckCounts(db, MAYA, deckId, morning)).toEqual({ new: 0, learn: 1, due: 0 });
    const { served } = drain(db, MAYA, deckId, morning, () => 4);
    expect(served.map((s) => [s.cardId, s.kind])).toEqual([[late, 'learning']]);
  });
});

describe('cards the queue skips', () => {
  test('suspended, buried and empty cards are neither served nor counted', () => {
    const db = studyDb();
    const deckId = makeDeck(db, { name: 'Skips', options: { newPerDay: 10 } });
    const cards = makeNote(db, { deckId, kind: 'cloze', clozes: 5, place: 0 }).cards;
    const now = at('2026-02-10', '12:00:00');
    const today = todayOf(now);
    const base = (extra: Partial<CardState>): CardState => ({ ...learning(0, today), type: 0, due_at: null, step: 0, reps: 0, ...extra });
    putCardState(db, cards[0]!, MAYA, base({ suspended: 1 }));
    putCardState(db, cards[1]!, MAYA, base({ buried_on: today, buried_kind: 'manual' }));
    putCardState(db, cards[2]!, MAYA, base({ buried_on: '2026-02-09', buried_kind: 'manual' }));
    setCardEmpty(db, cards[3]!, true);
    const queue = deckQueue(db, MAYA, deckId, now);
    // Only the card buried yesterday (it comes back today) and the plain new card are left.
    expect(queue.cards.map((c) => c.cardId)).toEqual([cards[2], cards[4]]);
    expect(queue.counts).toEqual({ new: 2, learn: 0, due: 0 });
    // The card buried today is back the next family day.
    expect(deckQueue(db, MAYA, deckId, later(now, DAY)).cards.map((c) => c.cardId)).toEqual([cards[1], cards[2], cards[4]]);
  });

  test('a verse waiting in Add a verse gives no card', () => {
    const db = studyDb();
    const deckId = makeDeck(db, { name: 'Verses', kind: 'verses', options: { newPerDay: 20 } });
    const live = makeVerse(db, { deckId, reference: 'John 1:1', position: 1, pile: { words: 2, whole: true } }).cards;
    makeVerse(db, { deckId, reference: 'John 1:2', position: 0, pile: { words: 2, whole: true }, status: 'waiting' });
    const queue = deckQueue(db, MAYA, deckId, at('2026-02-10', '12:00:00'));
    expect(queue.cards.map((c) => c.cardId)).toEqual(live);
    expect(queue.counts.new).toBe(3);
  });
});

describe('ISC-122 (queue half) · only the new store\'s cards', () => {
  test('the queue serves only cards of the new store, never an old card, and writes nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'burrow-remembrall-study-'));
    roots.push(root);
    const db = openDb(join(root, 'house.sqlite'), allMigrations());
    // A house with the old Remembrall's decks, cards, schedules and answers in it.
    populateEveryModule(db, join(root, 'export'));
    const oldCards = db.query<{ id: string }, []>('SELECT id FROM cards').all().map((r) => r.id);
    const oldAnswers = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews').get()!.n;
    expect(oldCards.length).toBeGreaterThan(0);
    expect(oldAnswers).toBeGreaterThan(0);

    const deckId = makeDeck(db, { name: 'After the switch', kind: 'verses', options: { newPerDay: 8 } });
    const mine = makeVerse(db, { deckId, reference: 'Psalm 23:1', position: 0, pile: { words: 3, whole: true, reversed: true } }).cards;
    const now = at('2026-02-10', '12:00:00');
    const changes = () => db.query<{ n: number }, []>('SELECT total_changes() AS n').get()!.n;
    const before = changes();
    const queue = deckQueue(db, MAYA, deckId, now);
    nextCard(db, MAYA, deckId, now);
    deckCounts(db, MAYA, deckId, now);
    expect(changes()).toBe(before);
    expect(queue.cards.map((c) => c.cardId).sort()).toEqual([...mine].sort());

    const { served } = drain(db, MAYA, deckId, now, () => 3, { stepMs: 30_000 });
    expect(served.length).toBeGreaterThan(mine.length);
    for (const s of served) {
      expect(oldCards).not.toContain(s.cardId);
      expect(db.query('SELECT 1 FROM scriptorium_cards WHERE id = ?').get(s.cardId)).not.toBeNull();
    }
    expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM reviews').get()!.n).toBe(oldAnswers);
    expect(getCardState(db, mine[0]!, MAYA)).not.toBeNull();
    db.close();
  });
});

// ── The study screen's client half (P8a) ─────────────────────────────────────────────
// The real screen (client/src/screens/remembrall/Study.tsx) in the hook harness, every request it
// sends handed to the real app signed in as the person (test/fixtures/remembrall-client.ts).

const ALEX = userId('Alex');

/** Family Verses with Basic cards that Maya and Alex study. */
function screenHouse(newPerDay = 3, cards = 4) {
  const h = studyHouse();
  const fv = h.deck('Family Verses', [MAYA, ALEX], 'plain', { newPerDay });
  for (let i = 1; i <= cards; i += 1) h.note(fv.id, 'basic', { front: field(`Front ${i}`), back: field(`Back ${i}`) }, i);
  return { h, fv };
}

const gradeLabels = (html: string) => [...html.matchAll(/<span class="ak-ease">([^<]*)<\/span>/g)].map((m) => m[1]);
const gradeTimes = (html: string) => [...html.matchAll(/<span class="ak-time">([^<]*)<\/span>/g)].map((m) => textOf(m[1]!));
const shownCounts = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/<li class="ak-count[^"]*" data-q="(new|learn|due)"[^>]*><b>(\d+)<\/b>(New|Learn|Due)<\/li>/g)].map((m) => [m[1], Number(m[2])]),
  );
const answersSent = (h: ReturnType<typeof studyHouse>) => h.sent.filter((s) => s.method === 'POST' && s.path.startsWith('/api/m/scriptorium/study/answer'));

describe('the study screen (client half)', () => {
  const houses: Array<ReturnType<typeof studyHouse>> = [];
  afterEach(() => {
    for (const h of houses.splice(0)) h.restore();
  });
  const open = (newPerDay?: number, cards?: number) => {
    const made = screenHouse(newPerDay, cards);
    houses.push(made.h);
    return made;
  };

  test('the front shows one button reading Show Answer', async () => {
    const { h, fv } = open();
    h.signIn(MAYA);
    const s = await h.study(fv.slug);
    const html = s.html();
    expect(controlsOf(html).filter((c) => c === 'button:Show Answer')).toHaveLength(1);
    expect(html).not.toContain('ak-grade');
    expect(textOf(html)).toContain('Front 1');
    expect(textOf(html)).not.toContain('Back 1');
  });

  test('the back shows Again, Hard, Good and Easy in that order', async () => {
    const { h, fv } = open();
    h.signIn(MAYA);
    const s = await h.study(fv.slug);
    s.view().props.onReveal();
    await s.settle();
    const html = s.html();
    expect(gradeLabels(html)).toEqual(['Again', 'Hard', 'Good', 'Easy']);
    expect(controlsOf(html)).not.toContain('button:Show Answer');
    expect(textOf(html)).toContain('Front 1 Back 1');
  });

  test('each grade button shows the time the server gives, and Good writes the time it showed', async () => {
    const { h, fv } = open();
    h.signIn(MAYA);
    const s = await h.study(fv.slug);
    s.view().props.onReveal();
    await s.settle();
    const served = (await h.call(MAYA, 'GET', `/study/decks/${fv.slug}/next`)).body;
    const times = gradeTimes(s.html());
    expect(times).toEqual(served.card.buttons.map((b: { time: string }) => b.time));
    expect(times.slice(0, 3)).toEqual(['<1m', '<6m', '<10m']);
    expect(times[3]).toMatch(/^\d+d$/);
    s.view().props.onGrade(3);
    await s.settle();
    const [sent] = answersSent(h);
    expect(sent!.body.rating).toBe(3);
    expect(sent!.reply.label).toBe(times[2]);
  });

  test('the study numbers equal the deck list numbers after every answer', async () => {
    const { h, fv } = open(3, 4);
    h.signIn(MAYA);
    const s = await h.study(fv.slug);
    const ratings = [3, 1, 4, 2, 3, 3, 4, 3, 1, 4, 4, 4, 4, 4];
    let answered = 0;
    for (const rating of ratings) {
      const listed = (await h.call(MAYA, 'GET', '/study/decks')).body.decks.find((d: { slug: string }) => d.slug === fv.slug).counts;
      const props = s.view().props;
      if (!props.view.card) break;
      expect(props.view.counts).toEqual(listed);
      expect(shownCounts(s.html())).toEqual(listed);
      props.onReveal();
      await s.settle();
      s.view().props.onGrade(rating);
      await s.settle();
      answered += 1;
    }
    expect(answered).toBeGreaterThan(5);
    expect(h.answers()).toHaveLength(answered);
  });

  test('each study number carries its word', async () => {
    const { h, fv } = open();
    h.signIn(MAYA);
    const s = await h.study(fv.slug);
    const html = s.html();
    expect(shownCounts(html)).toEqual({ new: 3, learn: 0, due: 0 });
    // Each number sits beside its own word; the current card's number is underlined (a class and
    // aria-current), never told apart by colour or place alone.
    expect(html).toContain('<li class="ak-count is-current" data-q="new" aria-current="true"><b>3</b>New</li>');
    expect(html).toContain('<li class="ak-count" data-q="learn"><b>0</b>Learn</li>');
    expect(html).toContain('<li class="ak-count" data-q="due"><b>0</b>Due</li>');
  });

  test("the end of the deck reads Anki's congratulations line exactly", async () => {
    const { h, fv } = open(1, 1);
    h.signIn(MAYA);
    const s = await h.study(fv.slug);
    s.view().props.onReveal();
    await s.settle();
    s.view().props.onGrade(4);
    await s.settle();
    const html = s.html();
    expect(/<p class="ak-congrats-line">([^<]*)<\/p>/.exec(html)?.[1]).toBe('Congratulations! You have finished this deck for now.');
    expect(textOf(html)).toBe('Decks Family Verses Congratulations! You have finished this deck for now. Undo');
  });

  test('the study screen holds only the allowed text and controls', async () => {
    const { h, fv } = open();
    // Maya may not edit a shared card: her screen has no Edit.
    h.signIn(MAYA);
    let s = await h.study(fv.slug);
    expect(textOf(s.html())).toBe('Family Verses 3 New 0 Learn 0 Due Front 1 Show Answer Undo More');
    expect(controlsOf(s.html())).toEqual(['button:Show Answer', 'button:Undo', 'button:More']);
    s.view().props.onReveal();
    await s.settle();
    s.view().props.onMenu();
    await s.settle();
    const controls = controlsOf(s.html());
    expect(controls.slice(0, 3)).toEqual(['button:<1m Again', 'button:<6m Hard', 'button:<10m Good']);
    expect(controls[3]).toMatch(/^button:\d+d Easy$/);
    expect(controls.slice(4)).toEqual(['button:Undo', 'button:More', 'button:Bury Card', 'button:Suspend Card', 'button:Reset Card', 'button:Set Due Date']);
    expect(textOf(s.html())).toMatch(
      /^Family Verses 3 New 0 Learn 0 Due Front 1 Back 1 <1m Again <6m Hard <10m Good \d+d Easy Undo More Bury Card Suspend Card Reset Card Set Due Date$/,
    );
    s.ui.close();

    // Alex may: Edit is on his screen, and nothing else is added.
    h.signIn(ALEX);
    const went: string[] = [];
    s = await h.study(fv.slug, (to) => went.push(to));
    expect(controlsOf(s.html())).toEqual(['button:Show Answer', 'button:Undo', 'button:Edit', 'button:More']);
    s.view().props.onEdit();
    expect(went).toEqual([`/remembrall/notes/${encodeURIComponent(s.view().props.view.card.note_id)}/edit?deck=${fv.slug}`]);
  });

  test('no text input or draggable word is on the study screen', async () => {
    const { h, fv } = open(1, 1);
    h.signIn(ALEX);
    const s = await h.study(fv.slug);
    const seen = [s.html()];
    s.view().props.onReveal();
    await s.settle();
    s.view().props.onMenu();
    await s.settle();
    seen.push(s.html());
    h.drops.push({ match: (x) => x.path.includes('/study/answer'), when: 'before', times: 1 });
    s.view().props.onGrade(3);
    await s.settle();
    seen.push(s.html());
    s.view().props.onRetry();
    await s.settle();
    s.view().props.onReveal();
    await s.settle();
    s.view().props.onGrade(4);
    await s.settle();
    seen.push(s.html());
    expect(seen[2]).toContain('Not saved');
    expect(seen[3]).toContain('Congratulations!');
    for (const html of seen) expect(html).not.toMatch(/<(input|textarea|select)\b|contenteditable|draggable/i);
  });

  test('Space shows the answer, then Space is Good; 1 to 4 grade', async () => {
    const { h, fv } = open(5, 5);
    h.signIn(MAYA);
    const s = await h.study(fv.slug);
    await s.key(' ');
    expect(gradeLabels(s.html())).toEqual(['Again', 'Hard', 'Good', 'Easy']);
    await s.key(' ');
    for (const key of ['1', '2', '3', '4']) {
      await s.key(' ');
      await s.key(key);
    }
    expect(answersSent(h).map((a) => a.body.rating)).toEqual([3, 1, 2, 3, 4]);
    // On the front a number key grades nothing.
    await s.key('3');
    expect(answersSent(h)).toHaveLength(5);
  });
});
