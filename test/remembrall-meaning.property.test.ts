// Meaning drafts, as properties (P7b): a drafted meaning card that no parent approved is in
// no deck list number and no study queue (ISC-91, anti), over many made-up houses where people have
// studied and drafts are written, edited and deleted; approving one adds exactly its one card. And the
// writer's answer always becomes two to four drafts or none (ISC-65).
import { describe, expect, test } from 'bun:test';
import type { Question } from '../server/ai.ts';
import { MAX_DRAFTS, MIN_DRAFTS, approveDraft, deleteDraft, editDraft, usableQuestions } from '../server/modules/scriptorium/study/meaning.ts';
import { deckQueue } from '../server/modules/scriptorium/study/queue.ts';
import { insertMeaningDraft, listVerses, type MeaningDraftRow } from '../server/modules/scriptorium/study/store.ts';
import { switchOn } from './fixtures/remembrall-answers.ts';
import { LEO, MAYA, NORA, at, between, later, makeDeck, makeVerse, pick, press, random, someRating, studyDb } from './fixtures/remembrall-study.ts';
import { userId } from '../server/seed.ts';

const PEOPLE = [MAYA, LEO, NORA];
const PARENTS = [userId('Alex'), userId('Sam')];
const RUNS = 40;

type Seen = { counts: { new: number; learn: number; due: number }; cards: string[] };

function made(seed: number) {
  const rnd = random(seed);
  const db = studyDb();
  switchOn(db);
  const deckId = makeDeck(db, {
    name: `Verses ${seed}`,
    kind: 'verses',
    members: PEOPLE,
    options: { newPerDay: between(rnd, 1, 12), reviewsPerDay: between(rnd, 5, 200) },
  });
  const verses = between(rnd, 2, 6);
  const cards: string[] = [];
  for (let i = 0; i < verses; i += 1) {
    cards.push(
      ...makeVerse(db, {
        deckId,
        reference: `Psalm ${i + 1}:${between(rnd, 1, 9)}`,
        position: between(rnd, 0, 30),
        status: rnd() < 0.15 ? 'waiting' : 'live',
        pile: { words: between(rnd, 0, 3), phrases: between(rnd, 0, 2), whole: rnd() < 0.8, reversed: rnd() < 0.5, meaning: rnd() < 0.2 },
      }).cards,
    );
  }
  // Some study first, over a few days, so learning cards and reviews sit beside the new ones.
  let clock = at('2026-11-20', '08:00');
  for (let day = 0; day < between(rnd, 0, 3); day += 1) {
    for (const person of PEOPLE) {
      for (let k = 0; k < between(rnd, 0, 4); k += 1) {
        const next = deckQueue(db, person, deckId, clock).cards[0];
        if (next) press(db, person, deckId, next.cardId, someRating(rnd), clock);
        clock = later(clock, between(rnd, 1, 900) * 1000);
      }
    }
    clock = later(clock, 86_400_000);
  }
  return { rnd, db, deckId, clock };
}

const seen = (h: ReturnType<typeof made>, person: string): Seen => {
  const q = deckQueue(h.db, person, h.deckId, h.clock);
  return { counts: q.counts, cards: q.cards.map((c) => c.cardId) };
};
const everyone = (h: ReturnType<typeof made>) => Object.fromEntries(PEOPLE.map((p) => [p, seen(h, p)]));

describe('ISC-91 · anti: a drafted meaning card that no parent approved appears in a deck list number or a study queue', () => {
  test('drafts in counts or queues: never', () => {
    let drafted = 0;
    let approvedLive = 0;
    for (let seed = 1; seed <= RUNS; seed += 1) {
      const h = made(seed);
      const baseline = everyone(h);
      // Audit the audit: a run whose queues are all empty would pass looking at nothing.
      if (seed === 1) expect(Object.values(baseline).some((s) => s.cards.length > 0)).toBe(true);

      // Drafts written, edited and deleted on any verse, live or waiting, as the writer and the switch write them.
      const verses = listVerses(h.db, h.deckId);
      const drafts: MeaningDraftRow[] = [];
      for (let i = 0; i < between(h.rnd, 1, 10); i += 1) {
        const verse = pick(h.rnd, verses);
        drafts.push(
          insertMeaningDraft(h.db, {
            verseId: verse.id,
            question: `Question ${i} on ${verse.reference}?`,
            answer: `Answer ${i}`,
            origin: h.rnd() < 0.3 ? `burrow:note_${i}` : 'drafted',
            at: new Date(h.clock.now).toISOString(),
          }),
        );
      }
      drafted += drafts.length;
      for (const d of drafts) {
        const r = h.rnd();
        if (r < 0.3) editDraft(h.db, { draftId: d.id, question: `Edited ${d.question}`, answer: 'edited', parent: pick(h.rnd, PARENTS) });
        else if (r < 0.5) deleteDraft(h.db, { draftId: d.id, parent: pick(h.rnd, PARENTS) });
      }
      // Not one draft reaches a number or a queue.
      expect(everyone(h)).toEqual(baseline);

      // Approving some adds exactly their cards, each new for everyone, and nothing for the rest.
      const waiting = drafts.filter(() => true).map((d) => h.db.query<MeaningDraftRow, [string]>('SELECT * FROM scriptorium_meaning_drafts WHERE id = ?').get(d.id)!).filter((d) => d.status === 'draft');
      const chosen = waiting.filter(() => h.rnd() < 0.5);
      const live = new Set(verses.filter((v) => v.status === 'live').map((v) => v.id));
      const approved = chosen.map((d) => {
        const parent = pick(h.rnd, PARENTS);
        const out = approveDraft(h.db, { draftId: d.id, parent, presser: { byUser: parent, byActor: `user:${parent}` }, day: '2026-11-20', at: new Date(h.clock.now).toISOString() });
        return { card: out.card.id, live: live.has(d.verse_id) };
      });
      approvedLive += approved.filter((a) => a.live).length;
      const unapprovedNotes = h.db
        .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM scriptorium_notes n JOIN scriptorium_meaning_drafts m ON n.origin = 'meaning-draft:' || m.id WHERE m.status <> 'approved'")
        .get()!.n;
      expect(unapprovedNotes).toBe(0);
      for (const person of PEOPLE) {
        const now = seen(h, person);
        const before = baseline[person]!;
        const added = now.cards.filter((c) => !before.cards.includes(c));
        // Only an approved card on a live verse may be new in her queue; a waiting verse still serves nothing.
        const allowed = new Set(approved.filter((a) => a.live).map((a) => a.card));
        for (const c of added) expect(allowed.has(c)).toBe(true);
        expect(now.counts.learn).toBe(before.counts.learn);
        expect(now.counts.due).toBe(before.counts.due);
        expect(now.counts.new).toBeGreaterThanOrEqual(before.counts.new);
        expect(now.counts.new - before.counts.new).toBeLessThanOrEqual(allowed.size);
      }
    }
    // The property ran over real material.
    expect(drafted).toBeGreaterThan(RUNS);
    expect(approvedLive).toBeGreaterThan(5);
  });
});

describe('ISC-65 · the writer\'s questions become two to four drafts, or none', () => {
  test('usable questions from any answer: 0, or 2 to 4, each one line with an answer', () => {
    const rnd = random(65);
    const PROMPTS = ['What does it mean?', 'Who is the Lord?', '', '   ', 'Two\nlines?', 'Put the words in the right order', 'Unscramble this', 'x'.repeat(301), 'Why?', 'why?', 'What is hope?'];
    const ANSWERS = ['Because God loves us.', '', ' ', 'Line one\nline two', 'y'.repeat(2001), 'Jesus.'];
    const counts = new Set<number>();
    for (let i = 0; i < 2000; i += 1) {
      const questions: Question[] = Array.from({ length: between(rnd, 0, 9) }, () => ({
        prompt: `${pick(rnd, PROMPTS)}${rnd() < 0.5 ? ` ${between(rnd, 1, 6)}` : ''}`,
        answer: pick(rnd, ANSWERS),
      }));
      const out = usableQuestions(questions);
      counts.add(out.length);
      expect(out.length === 0 || (out.length >= MIN_DRAFTS && out.length <= MAX_DRAFTS)).toBe(true);
      const keys = out.map((q) => q.prompt.toLowerCase());
      expect(new Set(keys).size).toBe(keys.length);
      for (const q of out) {
        expect(q.prompt.trim()).toBe(q.prompt);
        expect(q.prompt).not.toMatch(/[\r\n]/);
        expect(q.prompt.length).toBeGreaterThan(0);
        expect(q.answer.trim().length).toBeGreaterThan(0);
        expect(q.prompt).not.toMatch(/order|unscramble/i);
      }
    }
    // Every outcome was reached.
    expect([...counts].sort()).toEqual([0, 2, 3, 4]);
  });
});
