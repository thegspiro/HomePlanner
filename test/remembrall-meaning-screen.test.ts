// Meaning cards, screen halves (P8c; ISA F6). Add a verse's Save drafts two to four meaning
// questions and the screen says where they wait (ISC-65); Waiting for a parent shows each draft marked
// Draft, and only a parent sees or approves one (ISC-66); a parent edits a draft's question and answer,
// or deletes it after one question (ISC-67). The real screens run against the real app through the
// client fixture. The writer and the painter are injected fakes; every question text is invented.
import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { resetAiFetch, setAiFetch, type AiFetch } from '../server/ai.ts';
import { getMeaningDraft } from '../server/modules/scriptorium/study/store.ts';
import { DELETE_QUESTION, GIRL_LINE, MeaningApproval, MeaningView, ruleLine } from '../client/src/screens/remembrall/MeaningApproval.tsx';
import { PileEditorView, VerseAdder } from '../client/src/screens/remembrall/PileEditor.tsx';
import { SAM, LEO, MAYA, ALEX } from './fixtures/remembrall-routes.ts';
import { controlsOf, renderToStaticMarkup, studyHouse, textOf } from './fixtures/remembrall-client.ts';
import { makeVerse } from './fixtures/remembrall-study.ts';
import { mounted } from './fixtures/prayer-session-harness.ts';

const KEYS = { gemini: process.env.BURROW_GEMINI_KEY, anthropic: process.env.BURROW_ANTHROPIC_KEY };

/** The writer, faked: call n answers with `counts[n]` invented questions (the last count after that). The painter declines. */
function fakeAi(...counts: number[]): { writes: number } {
  const seen = { writes: 0 };
  const fetch: AiFetch = async (url) => {
    if (!String(url).includes('anthropic')) return new Response('no', { status: 500 });
    const n = counts[Math.min(seen.writes, counts.length - 1)] ?? 3;
    seen.writes += 1;
    const questions = Array.from({ length: n }, (_, i) => ({ prompt: `Invented question ${seen.writes}.${i + 1}?`, answer: `Invented answer ${seen.writes}.${i + 1}.` }));
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ questions }) }] });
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

function house(...counts: number[]) {
  const h = studyHouse();
  houses.push(h);
  const ai = fakeAi(...(counts.length ? counts : [3]));
  const fv = h.deck('Family Verses', [ALEX, SAM, MAYA, LEO], 'verses', { newPerDay: 500 });
  makeVerse(h.db, { deckId: fv.id, reference: 'Psalm 1:1', position: 0, pile: { words: 2, whole: true } });
  return { ...h, fv, ai };
}

async function mount(component: () => unknown) {
  const ui = mounted(component);
  const settle = async () => {
    ui.render();
    await ui.flush();
    for (let i = 0; i < 30; i += 1) await Bun.sleep(0);
    return ui.render() as ReactElement<any>;
  };
  await settle();
  return { ui, settle, view: () => ui.render() as ReactElement<any>, html: () => renderToStaticMarkup(ui.render() as ReactElement) };
}

/** Alex adds Romans 15:13 through the screen and saves the pile as built. */
async function addVerse(h: ReturnType<typeof house>, person = ALEX, parent = true) {
  h.signIn(person);
  const went: string[] = [];
  const s = await mount(() => VerseAdder({ deck: { id: h.fv.id, slug: h.fv.slug, name: 'Family Verses' }, parent, go: (to) => went.push(to) }));
  const props = () => s.view().props as Parameters<typeof PileEditorView>[0];
  props().onReference(VERSE.reference);
  await s.settle();
  props().onText(VERSE.text);
  await s.settle();
  props().onBuild();
  await s.settle();
  props().onSave();
  await s.settle();
  return { ...s, props, went };
}

async function waiting(h: ReturnType<typeof house>, person: string) {
  h.signIn(person);
  const s = await mount(() => MeaningApproval({ slug: h.fv.slug, go: () => {} }));
  const props = () => s.view().props as Parameters<typeof MeaningView>[0];
  return { ...s, props };
}

describe('ISC-65 · adding a verse produces two to four drafted meaning questions, marked as drafts (screen)', () => {
  test('Save says how many were drafted and where they wait; Waiting for a parent shows each one marked Draft', async () => {
    const h = house(3);
    const s = await addVerse(h);
    expect(textOf(s.html())).toContain('Meaning: 3 questions are drafted for Romans 15:13. They wait for a parent to approve, and are not in this pile.');
    expect(controlsOf(s.html())).toContain('a:Waiting for a parent');
    expect(s.html()).toContain('href="/remembrall/decks/family-verses/waiting"');

    const w = await waiting(h, SAM);
    expect(w.props().drafts.length).toBe(3);
    const html = w.html();
    expect(textOf(html)).toContain(ruleLine());
    expect(textOf(html)).toContain('Romans 15:13 · 3 waiting');
    expect(html.match(/<span class="ak-tag draft">Draft<\/span>/g)!.length).toBe(3);
    for (let i = 1; i <= 3; i += 1) {
      expect(textOf(html)).toContain(`Invented question 1.${i}?`);
      expect(textOf(html)).toContain(`Invented answer 1.${i}.`);
    }
    expect(controlsOf(html).filter((c) => c === 'button:Approve').length).toBe(3);
  });

  test('when nothing usable is drafted the screen says so, and a parent can Draft again', async () => {
    const h = house(1, 2);
    const s = await addVerse(h);
    expect(textOf(s.html())).toContain('Meaning: no questions were drafted for Romans 15:13.');
    expect(controlsOf(s.html())).toContain('button:Draft again');
    s.props().onDraftAgain();
    await s.settle();
    expect(h.ai.writes).toBe(2);
    expect(textOf(s.html())).toContain('Meaning: 2 questions are drafted for Romans 15:13.');
    // A girl's Save drafts too; she is not offered Draft again.
    const g = house(0);
    const girl = await addVerse(g, MAYA, false);
    expect(textOf(girl.html())).toContain('Daddy or Mommy can ask for them again.');
    expect(controlsOf(girl.html())).not.toContain('button:Draft again');
  });
});

describe('ISC-66 · Alex and Sam can approve a draft; everyone else is refused (screen)', () => {
  test('a girl sees no question, no answer and no Approve, and the screen never asks for the drafts', async () => {
    const h = house(3);
    await addVerse(h);
    const before = h.sent.length;
    const w = await waiting(h, MAYA);
    const text = textOf(w.html());
    expect(text).toContain(GIRL_LINE);
    expect(text).not.toContain('Invented');
    expect(controlsOf(w.html()).some((c) => /Approve|Edit|Delete/.test(c))).toBe(false);
    expect(h.sent.slice(before).map((x) => x.path)).toEqual(['/api/m/scriptorium/study/browse']);
  });

  test('Sam approves a draft: it leaves the waiting list, shows Approved, and the record names her', async () => {
    const h = house(3);
    await addVerse(h);
    const w = await waiting(h, SAM);
    const first = w.props().drafts[0]!;
    w.props().onApprove(first.id);
    await w.settle();
    expect(w.props().drafts.map((d) => d.id)).not.toContain(first.id);
    expect(w.props().drafts.length).toBe(2);
    expect(textOf(w.html())).toContain(`Approved · 1 Approved ${first.question} Now a New card in Romans 15:13’s pile`);
    expect(getMeaningDraft(h.db, first.id)).toMatchObject({ status: 'approved', approved_by: SAM });
    // Alex, on his own screen, sees the two still waiting.
    const c = await waiting(h, ALEX);
    expect(c.props().drafts.length).toBe(2);
  });
});

describe('ISC-67 · a parent can edit a draft\'s question and answer before approving it, and can delete it (screen)', () => {
  test('Edit changes both sides on the server; a refusal keeps the form open with the server\'s words', async () => {
    const h = house(3);
    await addVerse(h);
    const w = await waiting(h, ALEX);
    const d = w.props().drafts[1]!;
    w.props().onEdit(d);
    await w.settle();
    expect(controlsOf(w.html())).toEqual(expect.arrayContaining(['textarea:' + d.question, 'textarea:' + d.answer, 'button:Save', 'button:Cancel']));
    // A question is one line: the server says so and the editor stays.
    w.props().onEditing({ id: d.id, question: 'Two\nlines?', answer: d.answer });
    await w.settle();
    w.props().onSaveEdit();
    await w.settle();
    expect(textOf(w.html())).toContain('a question is one line');
    expect(w.props().editing?.id).toBe(d.id);
    w.props().onEditing({ id: d.id, question: 'What does an invented word mean?', answer: 'An invented answer,\nin two lines.' });
    await w.settle();
    w.props().onSaveEdit();
    await w.settle();
    expect(w.props().editing).toBeNull();
    expect(getMeaningDraft(h.db, d.id)).toMatchObject({ question: 'What does an invented word mean?', answer: 'An invented answer,\nin two lines.', edited_by: ALEX, status: 'draft' });
    expect(w.html()).toContain('An invented answer,<br/>in two lines.');
    expect(textOf(w.html())).toContain('Changed by a parent');
  });

  test('Delete asks once; Keep it keeps the draft, Delete deletes it', async () => {
    const h = house(3);
    await addVerse(h);
    const w = await waiting(h, SAM);
    const d = w.props().drafts[2]!;
    w.props().onDelete(d.id);
    await w.settle();
    expect(textOf(w.html())).toContain(DELETE_QUESTION);
    w.props().onKeep();
    await w.settle();
    expect(textOf(w.html())).not.toContain(DELETE_QUESTION);
    expect(getMeaningDraft(h.db, d.id)!.status).toBe('draft');
    w.props().onDelete(d.id);
    await w.settle();
    w.props().onConfirmDelete(d.id);
    await w.settle();
    expect(w.props().drafts.map((x) => x.id)).not.toContain(d.id);
    expect(getMeaningDraft(h.db, d.id)!.status).toBe('deleted');
  });
});
