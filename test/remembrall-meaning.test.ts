// Meaning cards (P7b; ISA F6): adding a verse drafts two to four meaning questions, each
// with an answer, marked as drafts (ISC-65); only Alex and Sam, or an agent acting as one of them,
// approve one, and the record names the agent when one did (ISC-66); a parent edits a draft's question
// and answer before approving it, or deletes it (ISC-67); an approved meaning card is studied like any
// other card of its verse (ISC-68). The question writer is the injected fake, never a paid call.
import { afterEach, describe, expect, test } from 'bun:test';
import { resetAiFetch, setAiFetch, type AiFetch, type Question } from '../server/ai.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { requestTimeoutSeconds, WRITER_QUIET_SECONDS } from '../server/lib/request-timeout.ts';
import { tz } from '../server/modules/calendar/time.ts';
import { faceText } from '../server/modules/scriptorium/study/import.ts';
import { previewCard } from '../server/modules/scriptorium/study/answer.ts';
import { buildPile } from '../server/modules/scriptorium/study/pile.ts';
import { deckQueue } from '../server/modules/scriptorium/study/queue.ts';
import {
  cardsOfNote,
  getMeaningDraft,
  getNote,
  insertMeaningDraft,
  meaningDrafts,
  notesOfVerse,
} from '../server/modules/scriptorium/study/store.ts';
import { SAM, LEO, MAYA, ALEX, routeHouse } from './fixtures/remembrall-routes.ts';
import { makeDeck, makeVerse } from './fixtures/remembrall-study.ts';

const KEY = process.env.BURROW_ANTHROPIC_KEY;

/** The question writer, faked: each call answers with the next list (the last one again after that). */
function fakeWriter(...answers: Array<Question[] | 'refuse'>): { calls: string[] } {
  const seen = { calls: [] as string[] };
  const fetch: AiFetch = async (_url, init) => {
    seen.calls.push(JSON.parse(String(init?.body)).messages[0].content);
    const next = answers[Math.min(seen.calls.length - 1, answers.length - 1)]!;
    if (next === 'refuse') return Response.json({ stop_reason: 'refusal', content: [] });
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ questions: next }) }] });
  };
  process.env.BURROW_ANTHROPIC_KEY = 'fake-key-for-tests';
  setAiFetch(fetch);
  return seen;
}

afterEach(() => {
  resetAiFetch();
  if (KEY === undefined) delete process.env.BURROW_ANTHROPIC_KEY;
  else process.env.BURROW_ANTHROPIC_KEY = KEY;
});

const THREE: Question[] = [
  { prompt: 'What does it mean that God is the God of hope?', answer: 'Our hope comes from him, and he keeps his promises.' },
  { prompt: 'Who fills us with joy and peace?', answer: 'God does, as we trust him.' },
  { prompt: 'What power makes us abound in hope?', answer: 'The power of the Holy Spirit.' },
];

const VERSE = {
  reference: 'Romans 15:13',
  text: 'Now the God of hope fill you with all joy and peace in believing, so that ye may abound in hope through the power of the Holy Ghost.',
};

function house() {
  const h = routeHouse();
  const deckId = makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: [MAYA, LEO, ALEX], options: { newPerDay: 500 } });
  // Psalm 1:1 at the front, Psalm 23:1 after it; a verse added through Add a verse goes last.
  const psalm = makeVerse(h.db, { deckId, reference: 'Psalm 1:1', position: 0, pile: { words: 2, whole: true } });
  const later = makeVerse(h.db, { deckId, reference: 'Psalm 23:1', position: 1, pile: { words: 1, whole: true } });
  return { ...h, deckId, psalm, later };
}

/** A draft waiting on Psalm 1:1, as the switch writes the old shelf's twelve question cards. */
function oldShelfDraft(h: ReturnType<typeof house>, question = 'Who is blessed?', answer = 'The one who does not walk with the wicked.') {
  return insertMeaningDraft(h.db, { verseId: h.psalm.verseId, question, answer, origin: 'burrow:note_old_1', at: new Date().toISOString() });
}

const save = (h: ReturnType<typeof house>, who: string | { token: string }, verse = VERSE) =>
  h.call(who, 'POST', '/study/decks/family-verses/verses', { ...verse, pile: buildPile(verse.reference, verse.text).pile });

describe('ISC-65 · adding a verse produces between two and four drafted meaning questions, each with an answer, marked as drafts', () => {
  test('drafted meaning questions per added verse: 2 to 4, all marked draft', async () => {
    const h = house();
    const writer = fakeWriter(THREE);
    const saved = await save(h, ALEX);
    expect(saved.status).toBe(200);
    expect(writer.calls).toHaveLength(1);
    expect(writer.calls[0]).toContain(VERSE.reference);
    expect(writer.calls[0]).toContain(VERSE.text);
    const { meaning } = saved.body;
    expect(meaning.status).toBe('ok');
    expect(meaning.drafts).toHaveLength(3);
    for (const d of meaning.drafts) {
      expect(d.status).toBe('draft');
      expect(d.question.length).toBeGreaterThan(0);
      expect(d.answer.length).toBeGreaterThan(0);
      expect(d.approved_by).toBeNull();
      expect(d.note_id).toBeNull();
      expect(d.verse_id).toBe(saved.body.verse.id);
      expect(d.reference).toBe(VERSE.reference);
    }
    const stored = meaningDrafts(h.db, saved.body.verse.id);
    expect(stored.map((d) => [d.question, d.answer, d.status, d.origin])).toEqual(THREE.map((q) => [q.prompt, q.answer, 'draft', 'drafted']));
    // A draft is never a note: the verse holds only its pile.
    expect(notesOfVerse(h.db, saved.body.verse.id).map((n) => n.pile_kind)).not.toContain('meaning');
  });

  test('the writer is asked for a child\'s questions, and for an adult\'s once the kids switch is off', async () => {
    const h = house();
    const writer = fakeWriter(THREE);
    await save(h, ALEX);
    expect(writer.calls[0]).toContain('questions for a child about');
    expect(writer.calls[0]).toContain('the way a parent teaches it at the table');

    setHouseSettings(h.db, { kids: 'off' });
    await save(h, ALEX, { reference: 'James 1:5', text: 'If any of you lack wisdom, let him ask of God.' });
    expect(writer.calls[1]).toContain('questions for an adult about');
    expect(writer.calls[1]).not.toMatch(/child|parent/);
  });

  test('more than four usable questions keep four; fewer than two usable keep none, and a parent may ask again', async () => {
    const h = house();
    const six = [...THREE, ...THREE.map((q) => ({ prompt: `${q.prompt} Why?`, answer: q.answer }))];
    fakeWriter(six);
    const many = await save(h, ALEX);
    expect(many.body.meaning.drafts).toHaveLength(4);

    // One usable question: an empty one, a duplicate, an exercise, a two-line one are not drafted.
    const writer = fakeWriter(
      [
        THREE[0]!,
        { prompt: THREE[0]!.prompt.toUpperCase(), answer: 'again' },
        { prompt: '   ', answer: 'empty' },
        { prompt: 'Put the words of the verse in the right order', answer: 'no' },
        { prompt: 'Two\nlines', answer: 'no' },
        { prompt: 'No answer', answer: ' ' },
      ],
      THREE.slice(0, 2),
    );
    const few = await save(h, SAM, { reference: 'John 3:16', text: 'For God so loved the world, that he gave his only Son.' });
    expect(few.status).toBe(200);
    expect(few.body.meaning).toEqual({ status: 'failed', drafts: [] });
    const verseId = few.body.verse.id;
    expect(meaningDrafts(h.db, verseId)).toEqual([]);

    // A girl may not ask the writer again; a parent may, once nothing is waiting.
    expect((await h.call(MAYA, 'POST', `/study/verses/${verseId}/meaning`, {})).status).toBe(403);
    const again = await h.call(SAM, 'POST', `/study/verses/${verseId}/meaning`, {});
    expect(again.status).toBe(200);
    expect(again.body.meaning.status).toBe('ok');
    expect(again.body.meaning.drafts.map((d: any) => d.status)).toEqual(['draft', 'draft']);
    expect(writer.calls).toHaveLength(2);
    const twice = await h.call(SAM, 'POST', `/study/verses/${verseId}/meaning`, {});
    expect(twice.status).toBe(409);
    expect(twice.body.error).toBe('drafts_waiting');
    expect(writer.calls).toHaveLength(2);
  });

  test('a writer that is off or refuses drafts nothing, and the verse is still saved', async () => {
    const h = house();
    delete process.env.BURROW_ANTHROPIC_KEY;
    const off = await save(h, MAYA);
    expect(off.status).toBe(200);
    expect(off.body.meaning).toEqual({ status: 'unavailable', drafts: [] });
    fakeWriter('refuse');
    const refused = await save(h, ALEX, { reference: 'John 3:16', text: 'For God so loved the world, that he gave his only Son.' });
    expect(refused.status).toBe(200);
    expect(refused.body.meaning).toEqual({ status: 'unavailable', drafts: [] });
    expect(notesOfVerse(h.db, refused.body.verse.id).length).toBeGreaterThan(0);
  });

  test('a girl adds a verse and its drafts wait for a parent', async () => {
    const h = house();
    fakeWriter(THREE);
    const saved = await save(h, MAYA);
    expect(saved.body.meaning.drafts).toHaveLength(3);
    // She cannot see the parents' list; a parent sees every waiting draft, in verse order, the old shelf's too.
    const shelf = oldShelfDraft(h);
    expect((await h.call(MAYA, 'GET', '/study/decks/family-verses/meaning')).status).toBe(403);
    const list = await h.call(SAM, 'GET', '/study/decks/family-verses/meaning');
    expect(list.status).toBe(200);
    expect(list.body.drafts.map((d: any) => d.reference)).toEqual(['Psalm 1:1', VERSE.reference, VERSE.reference, VERSE.reference]);
    expect(list.body.drafts[0]).toMatchObject({ id: shelf.id, origin: 'burrow:note_old_1', status: 'draft' });
  });

  test('Save and Draft again may stay quiet while the writer writes', () => {
    expect(requestTimeoutSeconds('POST', '/api/m/scriptorium/study/decks/family-verses/verses')).toBe(WRITER_QUIET_SECONDS);
    expect(requestTimeoutSeconds('POST', '/api/m/scriptorium/study/verses/sverse_x/meaning')).toBe(WRITER_QUIET_SECONDS);
    expect(requestTimeoutSeconds('GET', '/api/m/scriptorium/study/decks/family-verses/verses')).toBeNull();
    expect(requestTimeoutSeconds('POST', '/api/m/scriptorium/study/decks/family-verses/notes')).toBeNull();
  });
});

describe('ISC-66 · Alex and Sam, or an agent acting as one of them, can approve a draft; everyone else is refused', () => {
  test('who can approve a draft: Alex and Sam only, an agent named as the agent', async () => {
    const h = house();
    const approve = (who: string | { token: string }, id: string) => h.call(who, 'POST', `/study/meaning/${id}/approve`, {});
    const drafts = [oldShelfDraft(h, 'Q1?', 'A1'), oldShelfDraft(h, 'Q2?', 'A2'), oldShelfDraft(h, 'Q3?', 'A3'), oldShelfDraft(h, 'Q4?', 'A4')];

    // Refused: a girl, a girl's own agent, an agent bound to Alex without the Keeper's lane (a Keeper's
    // token cannot be bound to a girl at all: minting refuses it).
    const plainAgent = h.token(ALEX, ['scriptorium:read', 'scriptorium:write']);
    const girlsAgent = h.token(MAYA, ['scriptorium:read', 'scriptorium:write']);
    expect(() => h.token(MAYA, ['scriptorium:read', 'scriptorium:write', 'scriptorium:keeper'])).toThrow();
    for (const who of [MAYA, LEO, { token: plainAgent.token }, { token: girlsAgent.token }]) {
      const r = await approve(who, drafts[0]!.id);
      expect(r.status).toBe(403);
    }
    expect(getMeaningDraft(h.db, drafts[0]!.id)!.status).toBe('draft');

    const byAlex = await approve(ALEX, drafts[0]!.id);
    expect(byAlex.status).toBe(200);
    expect(byAlex.body.draft).toMatchObject({ status: 'approved', approved_by: ALEX, approved_through: `user:${ALEX}` });
    const bySam = await approve(SAM, drafts[1]!.id);
    expect(bySam.body.draft).toMatchObject({ status: 'approved', approved_by: SAM, approved_through: `user:${SAM}` });

    // Alex's agent approves as Alex, and the record names the agent, never Alex's own hands.
    const keeper = h.token(ALEX, ['scriptorium:read', 'scriptorium:write', 'scriptorium:keeper']);
    const byAgent = await approve({ token: keeper.token }, drafts[2]!.id);
    expect(byAgent.status).toBe(200);
    expect(byAgent.body.draft.approved_by).toBe(ALEX);
    expect(byAgent.body.draft.approved_through).toBe(`agent:${keeper.id}`);
    const record = h.db
      .query<{ user_id: string; by_user: string; by_actor: string; card_id: string; detail: string }, []>(
        "SELECT user_id, by_user, by_actor, card_id, detail FROM scriptorium_actions WHERE kind = 'approve' ORDER BY id",
      )
      .all();
    expect(record.map((r) => r.by_actor)).toEqual([`user:${ALEX}`, `user:${SAM}`, `agent:${keeper.id}`]);
    expect(record.map((r) => r.user_id)).toEqual([ALEX, SAM, ALEX]);
    expect(JSON.parse(record[2]!.detail)).toEqual({ draft: drafts[2]!.id, note: byAgent.body.note.id });
    expect(record[2]!.card_id).toBe(byAgent.body.note.cards[0].id);
    // The agent lane's audit row names the token too.
    const audit = h.db
      .query<{ actor: string }, [string]>("SELECT actor FROM audit_log WHERE action = 'scriptorium.study.meaning.approve' AND target = ?")
      .get(drafts[2]!.id);
    expect(audit?.actor).toContain(keeper.id);

    // A draft approves once.
    const twice = await approve(SAM, drafts[0]!.id);
    expect(twice.status).toBe(409);
    expect(twice.body.error).toBe('already_approved');
    expect(h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM scriptorium_notes WHERE pile_kind = 'meaning'").get()!.n).toBe(3);
    expect((await approve(ALEX, 'mdraft_missing')).status).toBe(404);
  });
});

describe('ISC-67 · a parent can edit a draft\'s question and answer before approving it, and can delete it', () => {
  test('a parent edits and deletes a draft: both work', async () => {
    const h = house();
    const [one, two] = [oldShelfDraft(h, 'Who is blessed?', 'The one who walks with God.'), oldShelfDraft(h, 'Where does he not sit?', 'In the seat of scoffers.')];
    const edit = (who: string | { token: string }, id: string, body: unknown) => h.call(who, 'PATCH', `/study/meaning/${id}`, body);

    // A girl may do neither.
    expect((await edit(MAYA, one.id, { question: 'Mine?' })).status).toBe(403);
    expect((await h.call(MAYA, 'DELETE', `/study/meaning/${one.id}`)).status).toBe(403);

    const edited = await edit(SAM, one.id, { question: '  Who is the blessed man?  ', answer: 'The one who does not walk\nin the counsel of the wicked.' });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ question: 'Who is the blessed man?', answer: 'The one who does not walk\nin the counsel of the wicked.', status: 'draft', edited_by: SAM });
    expect((await edit(ALEX, one.id, { answer: 'The one who delights in the law of the Lord.' })).body).toMatchObject({
      question: 'Who is the blessed man?',
      answer: 'The one who delights in the law of the Lord.',
      edited_by: ALEX,
    });
    for (const bad of [{}, { question: '' }, { question: 'two\nlines' }, { answer: '   ' }, { question: 7 }, { question: 'x'.repeat(301) }]) {
      expect((await edit(ALEX, one.id, bad)).status).toBe(400);
    }

    // The approved card carries the edited words.
    const approved = await h.call(ALEX, 'POST', `/study/meaning/${one.id}/approve`, {});
    const note = getNote(h.db, approved.body.note.id)!;
    expect(note.fields).toEqual({ front: ['Psalm 1:1', { t: 'br' }, { t: 'br' }, 'Who is the blessed man?'], back: ['The one who delights in the law of the Lord.'] });
    expect(faceText(note.kind, note.fields as never, 0).front).toBe('Psalm 1:1\n\nWho is the blessed man?');
    // Approved: no more edits.
    expect((await edit(ALEX, one.id, { question: 'Late?' })).status).toBe(409);

    // Delete: the draft is gone from the list, cannot be approved, and the row stays as the record.
    const gone = await h.call(SAM, 'DELETE', `/study/meaning/${two.id}`);
    expect(gone.status).toBe(200);
    expect(gone.body.status).toBe('deleted');
    expect((await h.call(SAM, 'GET', '/study/decks/family-verses/meaning')).body.drafts).toEqual([]);
    expect((await h.call(ALEX, 'POST', `/study/meaning/${two.id}/approve`, {})).status).toBe(404);
    expect((await h.call(ALEX, 'DELETE', `/study/meaning/${two.id}`)).status).toBe(404);
    expect(getMeaningDraft(h.db, two.id)).toMatchObject({ status: 'deleted', note_id: null, edited_by: SAM });
  });
});

describe('ISC-68 · an approved meaning card is studied like any other card of its verse', () => {
  test('an approved meaning card reaches the queue on the normal schedule: served as new', async () => {
    const h = house();
    const draft = oldShelfDraft(h);
    const clock = () => ({ now: Date.now(), zone: tz() });
    const before = deckQueue(h.db, MAYA, h.deckId, clock()).cards.map((c) => c.cardId);
    const approved = await h.call(SAM, 'POST', `/study/meaning/${draft.id}/approve`, {});
    expect(approved.status).toBe(200);
    const note = approved.body.note;
    expect(note).toMatchObject({ kind: 'basic', pile_kind: 'meaning', verse_id: h.psalm.verseId });
    // At the end of its verse's pile.
    expect(note.place).toBe(Math.max(...notesOfVerse(h.db, h.psalm.verseId).filter((n) => n.id !== note.id).map((n) => n.place)) + 1);
    expect(getNote(h.db, note.id)!.origin).toBe(`meaning-draft:${draft.id}`);
    const [card] = cardsOfNote(h.db, note.id);

    // For every person who studies the deck: one more new card, in its verse's place, before the next verse.
    for (const person of [MAYA, LEO, ALEX]) {
      const queue = deckQueue(h.db, person, h.deckId, clock());
      const ids = queue.cards.map((c) => c.cardId);
      expect(ids).toEqual([...h.psalm.cards, card!.id, ...h.later.cards]);
      expect(queue.cards.find((c) => c.cardId === card!.id)!.kind).toBe('new');
      expect(queue.counts.new).toBe(before.length + 1);
    }
    // Scheduled as its verse's other new cards are: each button's kind and memory the same, the same
    // learning-step times (Easy's days carry each card's own fuzz, as Anki's do), the same first answer.
    const sibling = h.psalm.cards.at(-1)!;
    const shape = (cardId: string) => {
      const p = previewCard(h.db, MAYA, cardId, clock());
      return { labels: p.labels.slice(0, 3), states: Object.values(p.states).map((s) => ({ kind: s.kind, memory: s.memory })) };
    };
    expect(shape(card!.id)).toEqual(shape(sibling));
    const press = (cardId: string, n: number) => h.call(MAYA, 'POST', '/study/answer', { answer_id: `meaning-${n}-abcdef`, card_id: cardId, rating: 3 });
    const a = await press(card!.id, 1);
    const b = await press(sibling, 2);
    expect(a.status).toBe(200);
    expect(a.body.label).toBe(b.body.label);
    const state = (cardId: string) => h.db.query<{ type: number; step: number }, [string, string]>('SELECT type, step FROM scriptorium_card_state WHERE card_id = ? AND user_id = ?').get(cardId, MAYA);
    expect(state(card!.id)).toEqual(state(sibling));
    // Sam's approval is not a card she studies: nobody's schedule row was written by it.
    expect(h.db.query<{ n: number }, [string, string]>('SELECT COUNT(*) AS n FROM scriptorium_card_state WHERE card_id = ? AND user_id <> ?').get(card!.id, MAYA)!.n).toBe(0);
  });
});

describe('ISC-65 · two Draft again presses at once leave one set of drafts', () => {
  // Review of P7b (2026-11-15): both presses passed the waiting check before either writer answered.
  test('a second concurrent Draft again is refused and inserts nothing', async () => {
    const h = house();
    fakeWriter('refuse', THREE);
    const saved = await save(h, SAM);
    expect(saved.status).toBe(200);
    const verseId = saved.body.verse.id;
    expect(meaningDrafts(h.db, verseId)).toEqual([]);
    const [a, b] = await Promise.all([
      h.call(SAM, 'POST', `/study/verses/${verseId}/meaning`, {}),
      h.call(ALEX, 'POST', `/study/verses/${verseId}/meaning`, {}),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(meaningDrafts(h.db, verseId).filter((d) => d.status === 'draft')).toHaveLength(3);
  });
});
