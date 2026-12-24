/** The screens' side of the sets: the words, the wall card, the Keeper's Desk setting and the editors. */
import { afterEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { withHouseWords, type Person } from '../client/src/api.ts';
import { groupNavigation } from '../client/src/nav.ts';
import { IlluminatorView, loadIlluminatorDraft } from '../client/src/screens/Illuminator.tsx';
import { labelSample, MemorySetFields, setNote } from '../client/src/screens/MemorySets.tsx';
import { NoteEditor } from '../client/src/screens/NoteEditor.tsx';
import { GrowingPassages } from '../client/src/screens/Shelf.tsx';
import { Dock } from '../client/src/wall/home/Dock.tsx';
import { VerseCard } from '../client/src/wall/home/VerseCard.tsx';
import { inMemoryWords, setMemory } from '../client/src/words.ts';
import type { MemoryWords } from '../shared/memory.ts';

const POEMS: MemoryWords = { set: 'poems', one: 'line', many: 'lines', menu: 'Poems & memory' };
const sam: Person = { id: 'sam', name: 'Sam', username: 'sam', glyph: '🌿', role: 'admin', auth_kind: 'password' };
const noop = () => {};
afterEach(() => setMemory(null));

describe('the words', () => {
  test('are the shipped ones until an answer says otherwise, and again once it stops', () => {
    expect(inMemoryWords('Your verses')).toBe('Your verses');
    const house = { theme: 'wizarding', kids: 'on', pin: 'on' } as const;
    withHouseWords({ house, memory: POEMS });
    expect(['Your verses', 'Verses known', 'No verse set', 'tasks · verses'].map((label) => inMemoryWords(label)))
      .toEqual(['Your lines', 'Lines known', 'No line set', 'tasks · lines']);
    withHouseWords({ house });
    expect(inMemoryWords('Your verses')).toBe('Your verses');
  });

  test('reach the menu, the shelf and the dock', () => {
    const nav = [{ id: 'scriptorium', href: '/remembrall', label: 'Remembrall', order: 1 }] as any;
    const growing = <GrowingPassages passages={[{ passage_key: 'k', reference: 'If—', level: 1, max_level: 4, started: true }]} />;
    expect(groupNavigation(nav).groups[0]!.title).toBe('Scripture & memory');
    expect(renderToStaticMarkup(growing)).toContain('Verses growing now');
    setMemory(POEMS);
    expect(groupNavigation(nav).groups[0]!.title).toBe('Poems & memory');
    expect(renderToStaticMarkup(growing)).toContain('Lines growing now');
    expect(renderToStaticMarkup(<Dock {...({ onOpen: noop, onPat: noop, phase: 'idle' } as any)} />)).toContain('tasks · lines');
  });
});

describe('This week on the wall', () => {
  test('a verse keeps its reference in the heading', () => {
    const html = renderToStaticMarkup(<VerseCard verse={{ reference: 'Psalm 46:1', text: 'God is our refuge' }} bread={null} />);
    expect(html).toContain('<em>Psalm 46:1</em>');
    expect(html).not.toContain('wall-by');
  });
  test('a poem is signed under its words', () => {
    const html = renderToStaticMarkup(<VerseCard verse={{ reference: 'If— · Rudyard Kipling', text: 'If you can\nkeep', set: 'poems' }} bread={null} />);
    expect(html).toContain('<p class="wall-by">Rudyard Kipling, <cite>If—</cite></p>');
    expect(html).not.toContain('<em>');
    expect(html).toContain('If you can\nkeep');
  });
});

describe('the setting', () => {
  const view = { using: 'poems', sets: [{ id: 'verses', name: 'Bible verses', one: 'verse', pieces: 12, cards: 10 }, { id: 'poems', name: 'Poems and famous lines', one: 'line', pieces: 12, cards: 0 }] };
  const draw = (adding: boolean) => renderToStaticMarkup(<MemorySetFields view={view} disabled={false} adding={adding} name="Speeches" one="speech"
    onChoose={noop} onAdd={noop} onName={noop} onOne={noop} onSave={noop} />);
  test('offers every set and all of them, with the one in use chosen', () => {
    const html = draw(false);
    for (const said of ['What we memorize', 'Bible verses', '12 passages and 10 cards', 'Poems and famous lines', '12 pieces', 'All sets, taking turns', 'Add a set']) expect(html).toContain(said);
    expect(html.match(/<input[^>]*checked[^>]*>/g)).toHaveLength(1);
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="poems"|<input[^>]*value="poems"[^>]*checked=""/);
  });
  test('Add a set shows where the word will turn up', () => {
    expect(draw(true)).toContain('Save, then add the first speech');
    expect(labelSample('speech')).toBe('Used in the labels: “Your speeches”, “Speeches known”.');
    expect(setNote({ id: 'x', name: 'x', one: 'x', pieces: 0, cards: 0 })).toBe('Nothing in it yet');
  });
});

describe('writing a piece', () => {
  const editor = (memory?: MemoryWords) => renderToStaticMarkup(<NoteEditor slug="d" note={null} me={sam} memory={memory} onDone={noop} onCancel={noop} />);
  test('the editor of a poems deck starts on a line, with a title and author', () => {
    expect(editor(POEMS)).toContain('Title and author');
    expect(editor(POEMS)).toContain('The line');
    expect(editor(POEMS)).not.toContain('scripture');
    expect(editor()).toContain('scripture — reference');
    expect(editor()).not.toContain('Title and author');
  });
  test('the Illuminator takes pasted words for one, and never looks it up', async () => {
    const asked: unknown[] = [];
    const draft = { id: 'd', payload: { passage: { canonical: 'If—', verses: [{ n: 1, text: 'If you can' }] } } };
    const client = { passage: async () => { throw new Error('looked up'); }, generateIlluminatorSet: async (...args: unknown[]) => { asked.push(args); return draft; } };
    const result = await loadIlluminatorDraft(client as any, ' If— ', noop, { text: 'If you can', deck: 'poems' });
    expect(asked).toEqual([['If—', { text: 'If you can', deck: 'poems' }]]);
    expect(result.passage.existing).toBeNull();
    const props = { reference: '', passage: null, draft: null, phase: 'idle', problem: '', editingId: null, editPrompt: '', editAnswer: '', paintPrompt: '',
      onReference: noop, onGenerate: noop, onRegenerate: noop, onEdit: noop, onEditPrompt: noop, onEditAnswer: noop, onSaveEdit: noop, onCancelEdit: noop,
      onToggleAside: noop, onPaintPrompt: noop, onRepaint: noop, onToggleLearner: noop, onApprove: noop } as const;
    expect(renderToStaticMarkup(<IlluminatorView {...props} pasted={{ text: '', onText: noop }} />)).toContain('The words');
    expect(renderToStaticMarkup(<IlluminatorView {...props} />)).not.toContain('The words');
  });
});
