// Add a verse and Anki's Add, screen halves (P8c; ISA F5). The real screens run against the
// real app through the client fixture: every request the screen's own `api` call makes reaches the
// router, its scope check, the handler and the database, signed in as one person.
//
// - ISC-58: before Save the adder deletes a card, changes the words a card hides, and adds a card;
// - ISC-59: the faces on screen at Save are the stored cards' faces, and Save waits for them;
// - ISC-60: nothing of an unsaved pile is in a deck number, and the screen says so;
// - ISC-61: the whole-verse card's painted picture is offered with Accept, Repaint and Remove;
// - ISC-56, 57: the word picker hides whole words, one run, never only a joining word;
// - ISC-64: a deck that is not a verses deck offers Anki's three stock types and adds each.
//
// The painter and the question writer are injected fakes, never a paid call. Every verse is real
// scripture; every other card text is invented.
import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { resetAiFetch, setAiFetch, type AiFetch } from '../server/ai.ts';
import { faceText } from '../server/modules/scriptorium/study/import.ts';
import { JOINING_WORDS as SERVER_JOINING } from '../server/modules/scriptorium/study/pile.ts';
import { cardsOfNote, notesOfVerse, noteMedia, type NoteRow } from '../server/modules/scriptorium/study/store.ts';
import { AddCard, AddCardView } from '../client/src/screens/remembrall/AddCard.tsx';
import { NOT_SAVED_LINE, PileEditor, PileEditorView, VerseAdder } from '../client/src/screens/remembrall/PileEditor.tsx';
import { cardsOf, JOINING_WORDS, pickProblem, toPile, wordOf, type PileCard } from '../client/src/screens/remembrall/pile-edit.ts';
import { SAM, LEO, MAYA, ALEX } from './fixtures/remembrall-routes.ts';
import { controlsOf, renderToStaticMarkup, studyHouse, textOf } from './fixtures/remembrall-client.ts';
import { makeVerse } from './fixtures/remembrall-study.ts';
import { mounted } from './fixtures/prayer-session-harness.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const KEYS = { gemini: process.env.BURROW_GEMINI_KEY, anthropic: process.env.BURROW_ANTHROPIC_KEY };

/** The painter and the question writer, faked: each painting is a different picture. */
function fakeAi(questions = 3): { paints: number; writes: number } {
  const seen = { paints: 0, writes: 0 };
  const fetch: AiFetch = async (url) => {
    if (String(url).includes('anthropic')) {
      seen.writes += 1;
      const list = Array.from({ length: questions }, (_, i) => ({ prompt: `Invented question ${i + 1}?`, answer: `Invented answer ${i + 1}.` }));
      return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ questions: list }) }] });
    }
    seen.paints += 1;
    const bytes = Buffer.concat([PNG, Buffer.from([seen.paints])]);
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: bytes.toString('base64') } }] } }] });
  };
  process.env.BURROW_GEMINI_KEY = 'fake-key-for-tests';
  process.env.BURROW_ANTHROPIC_KEY = 'fake-key-for-tests';
  setAiFetch(fetch);
  return seen;
}

const houses: Array<ReturnType<typeof studyHouse>> = [];
afterEach(() => {
  for (const h of houses.splice(0).reverse()) h.restore();
  resetAiFetch();
  for (const [name, value] of [['BURROW_GEMINI_KEY', KEYS.gemini], ['BURROW_ANTHROPIC_KEY', KEYS.anthropic]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const VERSE = {
  reference: 'Romans 15:13',
  text: 'Now the God of hope fill you with all joy and peace in believing, so that ye may abound in hope through the power of the Holy Ghost.',
};

function house() {
  const h = studyHouse();
  houses.push(h);
  const fv = h.deck('Family Verses', [ALEX, SAM, MAYA, LEO], 'verses', { newPerDay: 500 });
  makeVerse(h.db, { deckId: fv.id, reference: 'Psalm 1:1', position: 0, pile: { words: 2, whole: true } });
  const cat = h.deck('Catechism', [MAYA, LEO], 'plain');
  // Never a paid call: the painter and the writer are always the fakes.
  return { ...h, fv, cat, ai: fakeAi() };
}

/** A screen mounted in the hook harness, settled after every request it makes. */
async function mount(component: () => unknown) {
  const ui = mounted(component);
  const settle = async () => {
    ui.render();
    await ui.flush();
    for (let i = 0; i < 30; i += 1) await Bun.sleep(0);
    return ui.render() as ReactElement<any>;
  };
  await settle();
  return {
    ui,
    settle,
    view: () => ui.render() as ReactElement<any>,
    html: () => renderToStaticMarkup(ui.render() as ReactElement),
  };
}

async function adder(h: ReturnType<typeof house>, person: string, parent: boolean) {
  h.signIn(person);
  const went: string[] = [];
  const s = await mount(() => VerseAdder({ deck: { id: h.fv.id, slug: h.fv.slug, name: 'Family Verses' }, parent, go: (to) => went.push(to) }));
  const props = () => s.view().props as Parameters<typeof PileEditorView>[0];
  /** Pastes the verse and presses Build pile. */
  async function build() {
    props().onReference(VERSE.reference);
    await s.settle();
    props().onText(VERSE.text);
    await s.settle();
    props().onBuild();
    await s.settle();
  }
  return { ...s, props, build, went };
}

/** Every saved card's two faces, note by note, from the stored rows. */
function storedFaces(h: ReturnType<typeof house>, notes: NoteRow[]) {
  return notes.map((n) => cardsOfNote(h.db, n.id).map((c) => faceText(n.kind, n.fields as never, c.ord)));
}

const cardsOn = (props: Parameters<typeof PileEditorView>[0]): PileCard[] => cardsOf(props.draft!);

describe('ISC-58 · before saving, the adder can delete a card, change the words a card hides, and add a card (screen)', () => {
  test('the screen deletes, re-blanks and adds through its own controls: 3 of 3, and Save writes the result', async () => {
    const h = house();
    const s = await adder(h, ALEX, true);
    await s.build();
    const built = cardsOn(s.props());
    expect(built.length).toBeGreaterThan(8);
    // Every card offers Delete; every cloze card offers "Change what it hides".
    const controls = controlsOf(s.html());
    expect(controls.filter((c) => c.startsWith('button:Delete')).length).toBe(built.length);
    expect(controls.filter((c) => c === 'button:Change what it hides').length).toBe(built.filter((c) => c.kind === 'cloze').length);

    // Delete: the second single-word card.
    const words = built.filter((c) => c.group === 'words');
    const victim = words[1]!;
    s.props().onDelete(victim);
    await s.settle();
    expect(cardsOn(s.props()).length).toBe(built.length - 1);
    expect(textOf(s.html())).toContain('Card deleted');

    // Change: the first phrase card now hides "God of hope" (words 2 to 4), picked word by word.
    const phrase = cardsOn(s.props()).find((c) => c.group === 'phrases')!;
    s.props().onPick(phrase);
    await s.settle();
    for (const i of s.props().picking!.picks) s.props().onToggleWord(i);
    await s.settle();
    for (const i of [2, 3, 4]) {
      s.props().onToggleWord(i);
      await s.settle();
    }
    expect(textOf(s.html())).toContain('Hides God of hope');
    s.props().onPickDone();
    await s.settle();
    const changed = cardsOn(s.props()).find((c) => c.changed)!;
    expect(changed.span).toEqual({ from: 2, to: 4 });

    // Add: a card of his own hiding "joy and peace" (words 9 to 11).
    s.props().onPick(null);
    await s.settle();
    for (const i of [9, 10, 11]) {
      s.props().onToggleWord(i);
      await s.settle();
    }
    s.props().onPickDone();
    await s.settle();
    const mine = cardsOn(s.props()).filter((c) => c.added);
    expect(mine.map((c) => c.span)).toEqual([{ from: 9, to: 11 }]);
    expect(textOf(s.html())).toContain('You changed 1, deleted 1, added 1.');

    // Save writes exactly that pile.
    s.props().onSave();
    await s.settle();
    const saved = s.props().saved!;
    expect(saved.verse).toMatchObject({ reference: VERSE.reference, status: 'live' });
    const faces = storedFaces(h, notesOfVerse(h.db, saved.verse.id)).flat();
    expect(faces.length).toBe(built.length - 1 + 1);
    expect(faces.some((f) => f.front.endsWith('Now the [...] fill you with all joy and peace in believing, so that ye may abound in hope through the power of the Holy Ghost.'))).toBe(true);
    expect(faces.some((f) => f.front.includes('with all [...] in believing'))).toBe(true);
  });
});

describe('ISC-59 · the saved pile is exactly the pile the editor showed at Save (screen)', () => {
  test('the faces on screen at Save equal the stored faces, card by card; Save waits for an edit\'s faces', async () => {
    const h = house();
    const s = await adder(h, SAM, true);
    await s.build();
    // An edit whose faces never arrive: the cards say they are updating and Save is not offered.
    h.drops.push({ match: (x) => x.method === 'POST' && x.path.endsWith('/piles/build'), when: 'before', times: 1 });
    s.props().onDelete(cardsOn(s.props()).find((c) => c.kind === 'reversed')!);
    await s.settle();
    expect(s.props().faces).toBeNull();
    const saveButton = () => controlsOf(s.html()).find((c) => c === 'button:Save');
    expect(saveButton()).toBe('button:Save');
    expect(s.html()).toMatch(/<button class="ak-btn primary" type="button" disabled="">Save<\/button>/);
    expect(textOf(s.html())).toContain('That did not reach the Burrow. Try again.');
    s.props().onSave();
    await s.settle();
    expect(h.sent.filter((x) => x.path.endsWith('/verses')).length).toBe(0);
    // Try again brings the faces; Save is offered again.
    s.props().onRetry();
    await s.settle();
    expect(s.props().faces).not.toBeNull();
    expect(s.html()).toMatch(/<button class="ak-btn primary" type="button">Save<\/button>/);

    const shown = s.props().faces!.map((note) => note.map((f) => ({ ...f })));
    const sentPile = structuredClone(toPile(s.props().draft!));
    s.props().onSave();
    await s.settle();
    const save = h.sent.find((x) => x.path.endsWith('/study/decks/family-verses/verses'))!;
    expect(save.status).toBe(200);
    expect(save.body.pile).toEqual(sentPile);
    const notes = notesOfVerse(h.db, s.props().saved!.verse.id);
    expect(storedFaces(h, notes)).toEqual(shown);
  });
});

describe('ISC-60 · no card of an unsaved pile appears in a deck list number or a study queue (screen)', () => {
  test('building and editing change no number; the screen says so; Save adds the new cards', async () => {
    const h = house();
    const before = (await h.call(ALEX, 'GET', '/study/decks')).body.decks;
    const s = await adder(h, ALEX, true);
    await s.build();
    expect(textOf(s.html())).toContain(NOT_SAVED_LINE);
    expect(textOf(s.html())).toContain('not saved');
    s.props().onDelete(cardsOn(s.props())[0]!);
    await s.settle();
    expect((await h.call(ALEX, 'GET', '/study/decks')).body.decks).toEqual(before);
    s.props().onSave();
    await s.settle();
    const after = (await h.call(ALEX, 'GET', '/study/decks')).body.decks;
    const fv = (rows: any[]) => rows.find((d) => d.slug === 'family-verses').counts.new;
    expect(fv(after)).toBeGreaterThan(fv(before));
    expect(textOf(s.html())).toContain('exactly as shown');
  });
});

describe('ISC-61 · the editor shows a painted picture the adder can accept, repaint or remove (screen)', () => {
  test('a parent gets the painting with Accept, Repaint and Remove, and each one does what it says', async () => {
    const h = house();
    const ai = fakeAi();
    const s = await adder(h, ALEX, true);
    await s.build();
    expect(ai.paints).toBe(1);
    const first = s.props().picture.media!;
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    const picture = () => controlsOf(s.html()).filter((c) => ['button:Accept', 'button:✓Accepted', 'button:Accepted', 'button:Repaint', 'button:Remove'].includes(c));
    expect(picture()).toEqual(['button:Accept', 'button:Repaint', 'button:Remove']);
    expect(s.html()).toContain(`src="/api/media/${first}"`);
    expect(textOf(s.html())).toContain('Offered');

    // Accept: pressed, the word changes; nothing is painted.
    s.props().onPicture('accept');
    await s.settle();
    expect(s.html()).toMatch(/aria-pressed="true"[^>]*>Accepted<\/button>/);
    // Repaint: a new painting, the old one named for the server to forget.
    s.props().onPicture('repaint');
    await s.settle();
    expect(ai.paints).toBe(2);
    const second = s.props().picture.media!;
    expect(second).not.toBe(first);
    expect(h.sent.at(-1)!.body.replaces).toBe(first);
    expect(s.props().faces!.flat().some((f) => f.front.includes(`[img:${second}]`))).toBe(true);
    // Remove: the whole-verse card goes without, and saves without.
    s.props().onPicture('remove');
    await s.settle();
    expect(textOf(s.html())).toContain('Removed');
    expect(s.props().faces!.flat().some((f) => f.front.includes('[img:'))).toBe(false);
    s.props().onSave();
    await s.settle();
    const whole = notesOfVerse(h.db, s.props().saved!.verse.id).find((n) => n.pile_kind === 'whole')!;
    expect(noteMedia(h.db, whole.id)).toEqual([]);
  });

  test('an accepted painting is saved on the whole-verse card; a girl is told a painting is a parent\'s', async () => {
    const h = house();
    const ai = fakeAi();
    const s = await adder(h, ALEX, true);
    await s.build();
    const painted = s.props().picture.media!;
    s.props().onPicture('accept');
    s.props().onSave();
    await s.settle();
    const whole = notesOfVerse(h.db, s.props().saved!.verse.id).find((n) => n.pile_kind === 'whole')!;
    expect(noteMedia(h.db, whole.id)).toEqual([painted]);

    const g = await adder(house(), MAYA, false);
    await g.build();
    expect(ai.paints).toBe(1);
    expect(textOf(g.html())).toContain('A painted picture is a parent’s to ask for.');
    expect(g.html()).toMatch(/disabled="">Repaint<\/button>/);
  });
});

describe('ISC-56, ISC-57 · the word picker hides whole words in one run, never only a joining word', () => {
  test('a joining word alone, or words apart, cannot be added; the picker offers whole words only', async () => {
    expect(JOINING_WORDS).toEqual([...SERVER_JOINING]);
    const h = house();
    const s = await adder(h, ALEX, true);
    await s.build();
    s.props().onPick(null);
    await s.settle();
    // Every word of the verse is one button with the word alone, no punctuation (no blank can split one).
    const words = VERSE.text.split(' ').map(wordOf);
    expect(controlsOf(s.html()).filter((c) => c.startsWith('button:')).length).toBeGreaterThan(words.length);
    for (const w of words) expect(s.html()).toContain(`>${w.core}</button>`);
    // "the" alone (word 1): refused, with the word named.
    s.props().onToggleWord(1);
    await s.settle();
    expect(textOf(s.html())).toContain('A card can\'t hide only “the”. Hide a word that carries the verse too.');
    expect(s.html()).toMatch(/disabled="">Add<\/button>/);
    // "the" and "hope" (words 1 and 4): not one run.
    s.props().onToggleWord(4);
    await s.settle();
    expect(textOf(s.html())).toContain('A card hides words that sit next to each other.');
    s.props().onPickDone();
    await s.settle();
    expect(cardsOn(s.props()).some((c) => c.added)).toBe(false);
    // The rule itself, over every pair of neighbouring joining words in the verse.
    for (let i = 0; i + 1 < words.length; i += 1) {
      const only = [words[i]!, words[i + 1]!].every((w) => JOINING_WORDS.includes(w.lower));
      expect(pickProblem(words, [i, i + 1]) !== null).toBe(only);
    }
  });
});

describe('ISC-64 · adding a single card offers Anki\'s three stock types (screen)', () => {
  test('a plain deck\'s Add offers Basic, Basic (and reversed card) and Cloze, and adds each with Anki\'s cards', async () => {
    const h = house();
    h.signIn(LEO);
    const route = await mount(() => PileEditor({ slug: h.cat.slug, go: () => {} }));
    const el = route.view();
    expect(el.type).toBe(AddCard);
    const s = await mount(() => (el.type as typeof AddCard)(el.props));
    const props = () => s.view().props as Parameters<typeof AddCardView>[0];
    expect(controlsOf(s.html()).filter((c) => /^button:(✓)?(Basic|Cloze)/.test(c)).map((c) => c.replace('✓', ''))).toEqual([
      'button:Basic',
      'button:Basic (and reversed card)',
      'button:Cloze',
    ]);
    const add = async (kind: 'basic' | 'basic_reversed' | 'cloze', fields: Record<string, string>) => {
      props().onType(kind);
      await s.settle();
      for (const [k, v] of Object.entries(fields)) {
        props().onField(k, v);
        await s.settle();
      }
      props().onAdd();
      await s.settle();
      return textOf(s.html());
    };
    expect(await add('basic', { front: 'Invented front?', back: 'Invented back.' })).toContain('Added. 1 card in Catechism.');
    expect(await add('basic_reversed', { front: 'Invented word', back: 'Its invented meaning' })).toContain('Added. 2 cards in Catechism.');
    expect(await add('cloze', { text: 'An {{c1::invented}} line with {{c2::two}} blanks.', extra: 'Invented extra' })).toContain('Added. 2 cards in Catechism.');
    expect(h.sent.filter((x) => x.path.endsWith('/study/decks/catechism/notes')).map((x) => [x.body.kind, x.status])).toEqual([
      ['basic', 200],
      ['basic_reversed', 200],
      ['cloze', 200],
    ]);
    // A refusal is the server's own words, and the fields stay.
    props().onType('cloze');
    props().onField('text', 'no blank here');
    await s.settle();
    props().onAdd();
    await s.settle();
    expect(textOf(s.html())).toContain('a Cloze card needs at least one {{c1::...}} blank in Text');
    expect(props().values.text).toBe('no blank here');
  });

  test('a verses deck\'s Add is Add a verse', async () => {
    const h = house();
    h.signIn(MAYA);
    const route = await mount(() => PileEditor({ slug: h.fv.slug, go: () => {} }));
    expect(route.view().type).toBe(VerseAdder);
    expect(route.view().props.parent).toBe(false);
    h.signIn(ALEX);
    const dad = await mount(() => PileEditor({ slug: h.fv.slug, go: () => {} }));
    expect(dad.view().props.parent).toBe(true);
  });
});

describe('ISC-61 · Build pile again on the same verse keeps its painting', () => {
  // Wave 3 (2026-11-15): every Build press asked the paid painter again and replaced the picture.
  test('a second Build of the same words paints nothing; new words are painted', async () => {
    const h = house();
    const ai = fakeAi();
    const s = await adder(h, ALEX, true);
    await s.build();
    expect(ai.paints).toBe(1);
    const first = s.props().picture.media!;
    s.props().onBuild();
    await s.settle();
    expect(ai.paints).toBe(1);
    expect(s.props().picture.media).toBe(first);
    expect(s.props().faces!.flat().some((f) => f.front.includes(`[img:${first}]`))).toBe(true);
    s.props().onText(`${VERSE.text} Amen.`);
    await s.settle();
    s.props().onBuild();
    await s.settle();
    expect(ai.paints).toBe(2);
    expect(s.props().picture.media).not.toBe(first);
  });
});
