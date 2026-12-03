// Add a verse's editor, server half (P7a): before Save the adder can delete a card, change
// the words a card hides and add a card (ISC-58); Save writes exactly the pile the editor showed
// (ISC-59); no card of an unsaved pile is counted or served (ISC-60); the whole-verse card is offered a
// painted picture the adder can accept, repaint or remove (ISC-61). The painter is the injected fake,
// never a paid call.
import { afterEach, describe, expect, test } from 'bun:test';
import { resetAiFetch, setAiFetch, type AiFetch } from '../server/ai.ts';
import { SAM, MAYA, ALEX, routeHouse, studyRowCounts } from './fixtures/remembrall-routes.ts';
import { faceText } from '../server/modules/scriptorium/study/import.ts';
import { buildPile, pileFaces, type ClozeItem, type Pile } from '../server/modules/scriptorium/study/pile.ts';
import { cardsOfNote, insertCard, insertNote, insertVerse, notesOfVerse, noteMedia, pileSaves, type NoteRow } from '../server/modules/scriptorium/study/store.ts';
import { makeDeck, makeVerse } from './fixtures/remembrall-study.ts';
import { deckQueue } from '../server/modules/scriptorium/study/queue.ts';
import { tz } from '../server/modules/calendar/time.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const KEY = process.env.BURROW_GEMINI_KEY;

/** The painter, faked: each call paints a different picture (the PNG with one more byte after it). */
function fakePainter(): { calls: number } {
  const seen = { calls: 0 };
  const fetch: AiFetch = async () => {
    seen.calls += 1;
    const bytes = Buffer.concat([PNG, Buffer.from([seen.calls])]);
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: bytes.toString('base64') } }] } }] });
  };
  process.env.BURROW_GEMINI_KEY = 'fake-key-for-tests';
  setAiFetch(fetch);
  return seen;
}

afterEach(() => {
  resetAiFetch();
  if (KEY === undefined) delete process.env.BURROW_GEMINI_KEY;
  else process.env.BURROW_GEMINI_KEY = KEY;
});

const VERSE = {
  reference: 'Romans 15:13',
  text: 'Now the God of hope fill you with all joy and peace in believing, so that ye may abound in hope through the power of the Holy Ghost.',
};

function house() {
  const h = routeHouse();
  const deckId = makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: [MAYA, ALEX], options: { newPerDay: 500 } });
  makeVerse(h.db, { deckId, reference: 'Psalm 1:1', position: 0, pile: { words: 2, whole: true } });
  return { ...h, deckId };
}

/** Each saved card's two faces, note by note in pile order, from the stored rows. */
function storedFaces(notes: NoteRow[]): Array<Array<{ front: string; back: string }>> {
  return notes.map((n) => cardsOfNote(h0!.db, n.id).map((c) => faceText(n.kind, n.fields as never, c.ord)));
}
let h0: ReturnType<typeof house> | null = null;

/** The editor's three edits on a built pile: a card deleted, a blank's words changed, cards added. */
function edited(pile: Pile): Pile {
  const out = structuredClone(pile);
  const words = out[0] as ClozeItem;
  words.blanks.splice(1, 1); // delete one card of the words note
  const phrases = out[1] as ClozeItem;
  phrases.blanks[0] = { from: 2, to: 3 }; // change the words a card hides: "God of", where it hid "Now the God"
  words.blanks.push({ from: 0, to: 0 }); // add a card: "Now"
  out.splice(2, 0, { pile: 'phrases', blanks: [{ from: 0, to: 6 }] }); // add a whole note of one card
  const lastReversed = out.map((i) => i.pile).lastIndexOf('reversed');
  out.splice(lastReversed, 1); // delete a reversed card
  return out;
}

describe('ISC-58 · before saving, the adder can delete a card, change the words a card hides, and add a card', () => {
  test('editor can delete, re-blank and add: 3 of 3', async () => {
    const h = (h0 = house());
    const built = (await h.call(ALEX, 'POST', '/study/piles/build', VERSE)).body;
    const pile = edited(built.pile);
    // The editor shows the edited pile's cards through the same route.
    const shown = await h.call(ALEX, 'POST', '/study/piles/build', { ...VERSE, pile });
    expect(shown.status).toBe(200);
    expect(shown.body.pile).toEqual(pile);
    const builtCards = (built.faces as unknown[][]).flat().length;
    const save = await h.call(ALEX, 'POST', '/study/decks/family-verses/verses', { ...VERSE, pile });
    expect(save.status).toBe(200);
    const notes = notesOfVerse(h.db, save.body.verse.id);
    const faces = storedFaces(notes);
    // Deleted: one words card and one reversed card. Re-blanked: the first phrase hides "God of".
    // Added: one words card ("Now") and a note of one card ("Now the God of hope fill you").
    expect(faces.flat().length).toBe(builtCards - 2 + 2);
    expect(faces[0]!.length).toBe((built.pile[0].blanks as unknown[]).length);
    expect(faces[0]!.at(-1)!.front).toContain('[...] the God of hope');
    expect(faces[1]![0]!.front).toContain('Now the [...] hope fill you');
    expect(faces[2]![0]!.front).toContain(`${VERSE.reference}\n\n[...] with all joy`);
    expect(notes.filter((n) => n.pile_kind === 'reversed').length).toBe(built.pile.filter((i: { pile: string }) => i.pile === 'reversed').length - 1);
  });
});

describe('ISC-59 · the saved pile is exactly the pile the editor showed at Save', () => {
  test('saved pile equals the editor\'s pile: every card\'s faces, its notes in order, and the record of both', async () => {
    const h = (h0 = house());
    const built = (await h.call(ALEX, 'POST', '/study/piles/build', VERSE)).body;
    const pile = edited(built.pile);
    const shown = (await h.call(ALEX, 'POST', '/study/piles/build', { ...VERSE, pile })).body;
    const save = await h.call(ALEX, 'POST', '/study/decks/family-verses/verses', { ...VERSE, pile });
    expect(save.status).toBe(200);
    const notes = notesOfVerse(h.db, save.body.verse.id);
    // Card by card, the stored faces are the faces the editor showed.
    expect(storedFaces(notes)).toEqual(shown.faces);
    expect(storedFaces(notes)).toEqual(pileFaces(VERSE.reference, VERSE.text, pile));
    // Note by note: its pile kind, its place in the pile, one card per blank.
    expect(notes.map((n) => [n.pile_kind, n.place])).toEqual(pile.map((item, place) => [item.pile, place]));
    expect(notes.map((n) => n.origin)).toEqual(pile.map(() => 'built'));
    // The record keeps what the builder proposed and what was saved (ISC-62, ISC-63 read it).
    const [record] = pileSaves(h.db, save.body.verse.id);
    expect(record!.saved).toEqual(pile);
    expect(record!.built).toEqual(buildPile(VERSE.reference, VERSE.text).pile);
    expect(record!.by_user).toBe(ALEX);
    expect(save.body.verse).toMatchObject({ reference: VERSE.reference, text: VERSE.text, status: 'live', position: 1 });
  });

  test('a pile the editor could not have shown is refused and nothing is written', async () => {
    const h = (h0 = house());
    const built = buildPile(VERSE.reference, VERSE.text).pile;
    makeDeck(h.db, { name: 'Catechism', members: [MAYA] });
    const before = studyRowCounts(h.db);
    const bad: Array<[unknown, string]> = [
      [[...built].reverse(), 'a pile runs words, phrases, whole, reversed'],
      [[{ pile: 'words', blanks: [{ from: 0, to: 99 }] }], 'runs outside the verse'],
      [[{ pile: 'words', blanks: [{ from: 0, to: 1 }, { from: 1, to: 1 }] }], 'two blanks over the same word'],
      [[{ pile: 'meaning', blanks: [] }], 'not a words, phrases, whole or reversed card'],
      [[{ pile: 'whole', picture: 'not-a-picture', reverse: true }], 'not a stored picture'],
      [[{ pile: 'whole', picture: 'a'.repeat(64), reverse: true }], 'not a picture the Burrow has'],
      [[{ pile: 'reversed', shows: { from: 0, to: 2 }, extra: 1 }], 'fields other than pile and shows'],
      [[], 'the pile has no cards'],
    ];
    for (const [pile, message] of bad) {
      const reply = await h.call(ALEX, 'POST', '/study/decks/family-verses/verses', { ...VERSE, pile });
      expect(reply.status, message).toBe(400);
      expect(reply.body.message, message).toContain(message);
    }
    // A verse the deck already holds live, and a plain deck, are refused too.
    expect((await h.call(ALEX, 'POST', '/study/decks/family-verses/verses', { reference: 'Psalms 1:1', text: VERSE.text, pile: built })).status).toBe(409);
    expect((await h.call(ALEX, 'POST', '/study/decks/catechism/verses', { ...VERSE, pile: built })).status).toBe(400);
    expect(studyRowCounts(h.db)).toEqual(before);
  });
});

describe('ISC-60 · no card of an unsaved pile appears in a deck list number or a study queue', () => {
  test('unsaved pile cards in counts or queues: 0', async () => {
    const h = (h0 = house());
    const numbers = async () => (await h.call(MAYA, 'GET', '/study/decks')).body.decks[0].counts;
    // Every card the study queue holds for her today, in the order it would serve them.
    const served = () => deckQueue(h.db, MAYA, h.deckId, { now: Date.now(), zone: tz() }).cards.map((c) => c.cardId);
    const start = await numbers();
    expect(start.new).toBe(3);
    const queue = served();
    expect(queue.length).toBe(3);

    // A proposal writes no card: the numbers and the queue are as they were.
    await h.call(ALEX, 'POST', '/study/piles/build', VERSE);
    expect(await numbers()).toEqual(start);
    expect(served()).toEqual(queue);

    // A verse waiting in Add a verse, even one holding cards, is neither counted nor served.
    const waiting = insertVerse(h.db, { deckId: h.deckId, reference: 'John 1:12', text: 'But as many as received him, to them gave he power to become the sons of God, even to them that believe on his name.', position: 2, status: 'waiting', source: 'test', createdBy: null, at: new Date().toISOString() });
    const ghost = insertNote(h.db, { deckId: h.deckId, verseId: waiting.id, kind: 'cloze', fields: { text: ['x'], extra: [] }, pileKind: 'words', place: 0, origin: 'built', createdBy: null, at: new Date().toISOString() });
    const ghostCard = insertCard(h.db, { noteId: ghost.id, ord: 0, at: new Date().toISOString() }).id;
    expect(served()).toEqual(queue);
    expect(served()).not.toContain(ghostCard);
    expect(await numbers()).toEqual(start);
    const next = (await h.call(MAYA, 'GET', '/study/decks/family-verses/next')).body;
    expect(next.card.id).not.toBe(ghostCard);
    expect((await h.call(MAYA, 'POST', '/study/answer', { answer_id: 'pile-ghost-1', card_id: ghostCard, rating: 3 })).body.error).toBe('not_studied');

    // Saved, a new verse's cards arrive: every one of them new for her, after the deck's own.
    const built = buildPile(VERSE.reference, VERSE.text).pile;
    const save = await h.call(ALEX, 'POST', '/study/decks/family-verses/verses', { ...VERSE, pile: built });
    const cards = save.body.notes.reduce((n: number, note: { cards: unknown[] }) => n + note.cards.length, 0);
    expect(cards).toBe(pileFaces(VERSE.reference, VERSE.text, built).flat().length);
    expect((await numbers()).new).toBe(start.new + cards);
  });

  test('a verse waiting for a parent turns live only on a parent\'s Save', async () => {
    const h = (h0 = house());
    const text = 'There is therefore now no condemnation to them which are in Christ Jesus.';
    const waiting = insertVerse(h.db, { deckId: h.deckId, reference: 'Romans 8:1', text, position: 7, status: 'waiting', source: 'burrow', createdBy: null, at: new Date().toISOString() });
    const pile = buildPile('Romans 8:1', text).pile;
    const start = (await h.call(MAYA, 'GET', '/study/decks')).body.decks[0].counts;
    const girl = await h.call(MAYA, 'POST', '/study/decks/family-verses/verses', { reference: 'Romans 8:1', text, pile });
    expect(girl.status).toBe(403);
    expect(girl.body.error).toBe('parents_only');
    expect(notesOfVerse(h.db, waiting.id)).toEqual([]);
    const mom = await h.call(SAM, 'POST', '/study/decks/family-verses/verses', { reference: 'Romans 8:1', text, pile });
    expect(mom.status).toBe(200);
    // Saved in its own place in the verse order, now live.
    expect(mom.body.verse).toMatchObject({ id: waiting.id, position: 7, status: 'live' });
    expect((await h.call(MAYA, 'GET', '/study/decks')).body.decks[0].counts.new).toBeGreaterThan(start.new);
    // Saved once: a second Save of the same verse is refused.
    expect((await h.call(SAM, 'POST', '/study/decks/family-verses/verses', { reference: 'Romans 8:1', text, pile })).status).toBe(409);
  });

  test('anyone who may write adds a new verse: a girl\'s added verse goes live at the end of the order', async () => {
    const h = (h0 = house());
    const reply = await h.call(MAYA, 'POST', '/study/decks/family-verses/verses', { ...VERSE, pile: buildPile(VERSE.reference, VERSE.text).pile });
    expect(reply.status).toBe(200);
    expect(reply.body.verse).toMatchObject({ status: 'live', position: 1 });
  });
});

describe('ISC-61 · the editor offers a painted picture for the whole-verse card: accept, repaint or remove', () => {
  test('picture offered with accept, repaint, remove: 3 choices', async () => {
    const h = (h0 = house());
    const painter = fakePainter();
    const first = (await h.call(ALEX, 'POST', '/study/piles/build', { ...VERSE, paint: true })).body;
    expect(painter.calls).toBe(1);
    expect(first.picture.status).toBe('ok');
    expect(first.picture.choices).toEqual(['accept', 'repaint', 'remove']);
    const picture = first.picture.media_id as string;
    expect(picture).toMatch(/^[0-9a-f]{64}$/);
    const whole = first.pile.findIndex((i: { pile: string }) => i.pile === 'whole');
    expect(first.pile[whole].picture).toBe(picture);
    expect(first.faces[whole][0].front).toBe(`${VERSE.reference}\n\n[img:${picture}]`);

    // Repaint: another picture for the same pile; the first, used by nothing and his own, is forgotten.
    const edits = edited(first.pile);
    const second = (await h.call(ALEX, 'POST', '/study/piles/build', { ...VERSE, pile: edits, paint: true, replaces: picture })).body;
    expect(painter.calls).toBe(2);
    const repainted = second.picture.media_id as string;
    expect(repainted).not.toBe(picture);
    expect(second.pile).toEqual(edits.map((i) => (i.pile === 'whole' ? { ...i, picture: repainted } : i)));
    expect(h.db.query('SELECT 1 FROM media WHERE id = ?').get(picture)).toBeNull();

    // Accept: the picture is on the saved whole-verse card and in the note's media list.
    const accepted = await h.call(ALEX, 'POST', '/study/decks/family-verses/verses', { ...VERSE, pile: second.pile });
    expect(accepted.status).toBe(200);
    const wholeNote = notesOfVerse(h.db, accepted.body.verse.id).find((n) => n.pile_kind === 'whole')!;
    expect((wholeNote.fields as { front: unknown[] }).front).toEqual([VERSE.reference, { t: 'br' }, { t: 'br' }, { t: 'img', m: repainted }]);
    expect(noteMedia(h.db, wholeNote.id)).toEqual([repainted]);

    // Remove: the same verse in another deck, saved without its picture.
    makeDeck(h.db, { name: 'Sam Verses', kind: 'verses', members: [SAM] });
    const removed = second.pile.map((i: { pile: string }) => (i.pile === 'whole' ? { ...i, picture: null } : i));
    const plain = await h.call(ALEX, 'POST', '/study/decks/sam-verses/verses', { ...VERSE, pile: removed });
    const bare = notesOfVerse(h.db, plain.body.verse.id).find((n) => n.pile_kind === 'whole')!;
    expect((bare.fields as { front: unknown[] }).front).toEqual([VERSE.reference]);
    expect(noteMedia(h.db, bare.id)).toEqual([]);
  });

  test('painting is a parent\'s, under the house\'s daily cap; a girl\'s pile comes without one and the painter is not called', async () => {
    const h = (h0 = house());
    const painter = fakePainter();
    const girl = (await h.call(MAYA, 'POST', '/study/piles/build', { ...VERSE, paint: true })).body;
    expect(girl.picture).toEqual({ status: 'parents_only', media_id: null, choices: ['accept', 'repaint', 'remove'] });
    expect(painter.calls).toBe(0);
    h.db.query("INSERT INTO ai_settings (key, value) VALUES ('image_daily_cap', '0') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const capped = (await h.call(SAM, 'POST', '/study/piles/build', { ...VERSE, paint: true })).body;
    expect(capped.picture.status).toBe('cap');
    expect(painter.calls).toBe(0);
    expect(capped.pile.find((i: { pile: string }) => i.pile === 'whole').picture).toBeNull();
  });
});
