import { Database } from 'bun:sqlite';
import { openDb, type DB } from '../../server/db.ts';
import { instantOf } from '../../server/modules/calendar/time.ts';
import { allMigrations } from '../../server/modules/index.ts';
import { nextCard, type QueueKind, type QueueOptions, type DeckCounts } from '../../server/modules/scriptorium/study/queue.ts';
import {
  ANKI_DEFAULT_OPTIONS,
  FSRS6_DEFAULT_WEIGHTS,
  answerCard,
  todayOf,
  type Rating,
  type SchedCard,
  type SchedClock,
  type SchedOptions,
} from '../../server/modules/scriptorium/study/sched.ts';
import {
  PILE_PLACE,
  addDeckMember,
  getCardState,
  getDeckOptions,
  insertAnswer,
  insertCard,
  insertDeck,
  insertNote,
  insertVerse,
  putCardState,
  setDeckOptions,
  type CardState,
  type DeckKind,
  type DeckOptions,
  type NoteKind,
  type PileKind,
} from '../../server/modules/scriptorium/study/store.ts';
import { seedUsers, userId } from '../../server/seed.ts';

/**
 * A house for the study-queue tests (P4a): the family seeded, the new card store
 * empty, and small helpers to build decks, verses and piles, and to answer a card the way the
 * study screen will (the scheduler's answer written as a schedule row plus an answer row). The
 * answer helper stands in for P4b's answer path; it writes only what the queue reads.
 */

export const ZONE = 'America/Chicago';
export const MAYA = userId('Maya');
export const LEO = userId('Leo');
export const NORA = userId('Nora');

let template: Uint8Array | null = null;

/** A fresh database with every migration and the family, cloned from one template (fast). */
export function studyDb(): DB {
  if (!template) {
    const db = openDb(':memory:', allMigrations());
    seedUsers(db);
    template = db.serialize();
    db.close();
  }
  const db = Database.deserialize(template);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

export const at = (day: string, time: string): SchedClock => ({ now: instantOf(day, time, ZONE), zone: ZONE });
export const later = (clock: SchedClock, ms: number): SchedClock => ({ ...clock, now: clock.now + ms });

export const LAUNCH_OPTIONS: DeckOptions = {
  presetName: 'Family Verses',
  newPerDay: 5,
  reviewsPerDay: 200,
  learningSteps: [1, 10],
  relearningSteps: [10],
  leechThreshold: 8,
  leechAction: 'tag',
  desiredRetention: 0.9,
  buryNew: false,
  buryReviews: false,
  buryInterday: false,
  maxIntervalDays: 36500,
  weights: null,
  updatedBy: null,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

let stamp = 0;
/** Creation instants that increase in the order things are made, as Anki's card ids do. */
export function nextStamp(): string {
  stamp += 1;
  return new Date(Date.UTC(2026, 0, 1) + stamp).toISOString();
}

export function makeDeck(
  db: DB,
  input: { name: string; kind?: DeckKind; options?: Partial<DeckOptions>; members?: string[] },
): string {
  const deck = insertDeck(db, { name: input.name, kind: input.kind ?? 'plain', sort: 0, createdBy: null, at: nextStamp() });
  setDeckOptions(db, deck.id, { ...LAUNCH_OPTIONS, ...input.options });
  for (const member of input.members ?? [MAYA]) addDeckMember(db, deck.id, member, null, nextStamp());
  return deck.id;
}

const ORDS: Record<NoteKind, number> = { basic: 1, basic_reversed: 2, cloze: 0 };

/** A note and its cards; `clozes` sets a cloze note's card count. Returns the card ids in ord order. */
export function makeNote(
  db: DB,
  input: {
    deckId: string;
    kind: NoteKind;
    place: number;
    clozes?: number;
    verseId?: string | null;
    pileKind?: PileKind | null;
    label?: string;
  },
): { noteId: string; cards: string[] } {
  const at = nextStamp();
  const note = insertNote(db, {
    deckId: input.deckId,
    verseId: input.verseId ?? null,
    kind: input.kind,
    fields: { label: input.label ?? 'note' },
    pileKind: input.pileKind ?? null,
    place: input.place,
    origin: 'added',
    createdBy: null,
    at,
  });
  const count = input.kind === 'cloze' ? (input.clozes ?? 1) : ORDS[input.kind];
  const cards: string[] = [];
  for (let ord = 0; ord < count; ord += 1) cards.push(insertCard(db, { noteId: note.id, ord, at: nextStamp() }).id);
  return { noteId: note.id, cards };
}

export type Pile = { words?: number; phrases?: number; whole?: boolean; reversed?: boolean; meaning?: boolean };

/** A verse with its pile (Alex's place order: words, phrases, whole, reversed, meaning). */
export function makeVerse(
  db: DB,
  input: { deckId: string; reference: string; position: number; pile: Pile; status?: 'live' | 'waiting' },
): { verseId: string; cards: string[] } {
  const verse = insertVerse(db, {
    deckId: input.deckId,
    reference: input.reference,
    text: `text of ${input.reference}`,
    position: input.position,
    status: input.status ?? 'live',
    source: null,
    createdBy: null,
    at: nextStamp(),
  });
  const cards: string[] = [];
  const pile = (kind: NoteKind, pileKind: PileKind, clozes?: number) =>
    cards.push(
      ...makeNote(db, { deckId: input.deckId, kind, clozes, verseId: verse.id, pileKind, place: PILE_PLACE[pileKind] }).cards,
    );
  if (input.pile.words) pile('cloze', 'words', input.pile.words);
  if (input.pile.phrases) pile('cloze', 'phrases', input.pile.phrases);
  if (input.pile.whole) pile('basic', 'whole');
  if (input.pile.reversed) pile('basic_reversed', 'reversed');
  if (input.pile.meaning) pile('basic', 'meaning');
  return { verseId: verse.id, cards };
}

export function schedOptionsOf(db: DB, deckId: string): SchedOptions {
  const o = getDeckOptions(db, deckId);
  if (!o) return ANKI_DEFAULT_OPTIONS;
  return {
    learningSteps: o.learningSteps,
    relearningSteps: o.relearningSteps,
    desiredRetention: o.desiredRetention,
    maxIntervalDays: o.maxIntervalDays,
    leechThreshold: o.leechThreshold,
    leechAction: o.leechAction,
    weights: o.weights ?? FSRS6_DEFAULT_WEIGHTS,
  };
}

export function asState(card: SchedCard): CardState {
  return { ...card, buried_on: null, buried_kind: null };
}

let answers = 0;

/**
 * Answer one card as the study screen will: the scheduler's next schedule written, and an answer
 * row recorded (`due_after` the due day for a review, the due instant for a learning card).
 */
export function press(db: DB, user: string, deckId: string, cardId: string, rating: Rating, clock: SchedClock): CardState {
  const before = getCardState(db, cardId, user);
  const sched: SchedCard | null = before && before.type !== 0 ? before : null;
  const { card, state } = answerCard(sched, rating, schedOptionsOf(db, deckId), clock, null);
  const after = asState(card);
  putCardState(db, cardId, user, after);
  answers += 1;
  insertAnswer(db, {
    answerId: `test-answer-${answers}`,
    cardId,
    userId: user,
    byUser: user,
    byActor: `user:${user}`,
    rating,
    typeBefore: before?.type ?? 0,
    typeAfter: card.type,
    intervalBefore: before?.interval_days ?? 0,
    intervalAfter: card.interval_days,
    stabilityAfter: state.memory.stability,
    difficultyAfter: state.memory.difficulty,
    dueAfter: card.due_day ?? card.due_at!,
    answeredAt: new Date(clock.now).toISOString(),
    day: todayOf(clock),
    durationMs: 1000,
    paramsId: null,
  });
  return after;
}

export type Served = {
  cardId: string;
  kind: QueueKind;
  counts: DeckCounts;
  /** The person's schedule for the card as it was served. */
  state: CardState | null;
  /** The family day it was served on, and the instant. */
  day: string;
  at: number;
};

/**
 * Study a deck until the congratulations line: take the next card, answer it with `rate`, move the
 * clock on by `stepMs`. Fails loudly rather than loop for ever.
 */
export function drain(
  db: DB,
  user: string,
  deckId: string,
  clock: SchedClock,
  rate: (served: Served, index: number) => Rating,
  options: { stepMs?: number; cap?: number; queue?: QueueOptions } = {},
): { served: Served[]; clock: SchedClock; end: DeckCounts } {
  const served: Served[] = [];
  let now = clock;
  for (let i = 0; i < (options.cap ?? 5000); i += 1) {
    const next = nextCard(db, user, deckId, now, options.queue);
    if (!next.card) return { served, clock: now, end: next.counts };
    const item: Served = {
      cardId: next.card.cardId,
      kind: next.card.kind,
      counts: next.counts,
      state: next.card.state,
      day: todayOf(now),
      at: now.now,
    };
    served.push(item);
    press(db, user, deckId, next.card.cardId, rate(item, i), now);
    now = later(now, options.stepMs ?? 1000);
  }
  throw new Error('the deck did not drain');
}

/** A small seeded random source (mulberry32), so a property run is the same run every time. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(rnd: () => number, items: readonly T[]): T => items[Math.floor(rnd() * items.length)]!;
export const between = (rnd: () => number, lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));

/**
 * A random deck: a verses deck of 2 to 6 verses, each with a random pile (words and phrases
 * clozes, the whole verse, the reversed pair, sometimes a meaning card) at shuffled positions, or a
 * plain deck of basic, reversed and cloze notes.
 */
export function randomDeck(
  db: DB,
  rnd: () => number,
  input: { name: string; options?: Partial<DeckOptions>; members?: string[] },
): { deckId: string; kind: DeckKind; cards: number } {
  const kind: DeckKind = rnd() < 0.7 ? 'verses' : 'plain';
  const deckId = makeDeck(db, { name: input.name, kind, options: input.options, members: input.members });
  let cards = 0;
  if (kind === 'verses') {
    const verses = between(rnd, 2, 6);
    const positions = Array.from({ length: verses }, (_, i) => i).sort(() => rnd() - 0.5);
    for (let i = 0; i < verses; i += 1) {
      cards += makeVerse(db, {
        deckId,
        reference: `Psalm ${i + 1}:${between(rnd, 1, 9)}`,
        position: positions[i]! * 10,
        pile: {
          words: between(rnd, 0, 4),
          phrases: between(rnd, 0, 3),
          whole: rnd() < 0.8,
          reversed: rnd() < 0.6,
          meaning: rnd() < 0.3,
        },
      }).cards.length;
    }
  } else {
    const notes = between(rnd, 3, 12);
    for (let i = 0; i < notes; i += 1) {
      const k = pick(rnd, ['basic', 'basic_reversed', 'cloze'] as const);
      cards += makeNote(db, { deckId, kind: k, clozes: between(rnd, 1, 3), place: between(rnd, 0, 20) }).cards.length;
    }
  }
  return { deckId, kind, cards };
}

/** A rating drawn mostly Good, sometimes Again, Hard or Easy. */
export function someRating(rnd: () => number): Rating {
  const x = rnd();
  return x < 0.15 ? 1 : x < 0.3 ? 2 : x < 0.85 ? 3 : 4;
}
