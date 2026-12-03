// Burrow Koin's parents' phone pages (run ISA wall-kit F9: ISC-76,
// ISC-85, ISC-88, ISC-139; approved mockup beats-9-parents.html screens 3 and 4).
// Every name of a task and every reason here is made up.
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PayView } from '../client/src/screens/wall-settings/koin/PaySection.tsx';
import { EarnersView } from '../client/src/screens/wall-settings/koin/EarnersSection.tsx';
import { GiveView, type GiveDraft } from '../client/src/screens/wall-settings/koin/GiveSection.tsx';
import { entryWords, handCheck, koinWords, payWords, stepPay, tasksOf, type KoinFamily } from '../client/src/screens/wall-settings/koin/koin-client.ts';
import { WALL_SETTINGS_PATH, WALL_SETTINGS_SECTIONS, wallSettingsPage } from '../client/src/screens/wall-settings/sections.ts';

const FAMILY: KoinFamily = {
  people: [
    { id: 'u-cora', name: 'Cora', glyph: 'C', earns: true, balance: 16, history: [
      { seq: 3, kind: 'give', amount: 4, at: '2026-11-22T15:00:00.000Z', day: null, task_name: null, reason: 'Helped a made-up neighbour' },
      { seq: 2, kind: 'take_back', amount: -2, at: '2026-11-22T14:00:00.000Z', day: '2026-11-22', task_name: 'Water the made-up fern', reason: null },
      { seq: 1, kind: 'earn', amount: 2, at: '2026-11-22T13:00:00.000Z', day: '2026-11-22', task_name: 'Water the made-up fern', reason: null },
    ] },
    { id: 'u-dot', name: 'Dot', glyph: 'D', earns: true, balance: -3, history: [] },
    { id: 'u-fen', name: 'Fen', glyph: 'F', earns: false, balance: 0, history: [] },
  ],
  tasks: [
    { id: 't1', name: 'Water the made-up fern', picture: 'fern', who: ['u-cora'], mode: 'each', parts: ['anytime'], pays: 2, needs_setting: false },
    { id: 't2', name: 'Made-up Pantry zone', picture: 'broom', who: ['u-cora', 'u-dot'], mode: 'each', parts: ['morning', 'evening'], pays: null, needs_setting: false },
    { id: 't3', name: 'Feed the made-up goldfish', picture: 'fish', who: ['u-dot'], mode: 'each', parts: ['anytime'], pays: null, needs_setting: true },
  ],
  shop: [
    { id: 'i1', name: 'A made-up treat', picture: 'cupcake', price: 6 },
    { id: 'i2', name: 'A made-up campfire', picture: 'campfire', price: 80 },
  ],
  asks: {
    waiting: [{ seq: 41, user_id: 'u-cora', name: 'Cora', item_name: 'A made-up treat', price: 6, at: '2026-11-22T22:12:00.000Z', balance: 10 }],
    answered_today: [
      { seq: 40, user_id: 'u-dot', name: 'Dot', item_name: 'A made-up kite', price: 4, outcome: 'yes', by: 'Sam', at: '2026-11-22T21:50:00.000Z' },
      { seq: 39, user_id: 'u-dot', name: 'Dot', item_name: 'A made-up late night', price: 20, outcome: 'no', by: 'Alex', at: '2026-11-22T21:40:00.000Z' },
    ],
  },
};
const noop = () => {};
const render = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node);

describe('the words', () => {
  test('a balance, a debt said whole, what a task pays, and a step held to 0 to 500 (ISC-88)', () => {
    expect([koinWords(16), koinWords(0), koinWords(-3)]).toEqual(['16 Koin', '0 Koin', 'owes 3']);
    expect([payWords(FAMILY.tasks[0]!), payWords(FAMILY.tasks[1]!), payWords(FAMILY.tasks[2]!)]).toEqual(['Pays 2 Koin', 'Pays nothing', 'Not a whole number: set it again']);
    expect([stepPay(null, 1), stepPay(0, -1), stepPay(500, 1), stepPay(7, -1)]).toEqual([1, 0, 500, 6]);
    expect(tasksOf(FAMILY, 'u-dot').map((t) => t.id)).toEqual(['t2', 't3']);
  });

  test('a hand entry is checked before it is sent: a reason, a whole number, a girl who earns, and no take below zero', () => {
    const [cora, dot, fen] = FAMILY.people as [typeof FAMILY.people[0], typeof FAMILY.people[0], typeof FAMILY.people[0]];
    expect(handCheck(cora, true, 5, 'A made-up reason')).toEqual({ ok: true, label: 'Give Cora 5', after: 21 });
    expect(handCheck(cora, false, 16, 'A made-up reason')).toEqual({ ok: true, label: 'Take 16 from Cora', after: 0 });
    expect(handCheck(cora, false, 17, 'A made-up reason')).toMatchObject({ ok: false, why: expect.stringContaining("can't put her below zero") });
    expect(handCheck(dot, false, 1, 'A made-up reason')).toMatchObject({ ok: false, why: 'Dot has none to take.' });
    expect(handCheck(fen, true, 1, 'A made-up reason')).toMatchObject({ ok: false, why: expect.stringContaining('not earning') });
    expect(handCheck(cora, true, 5, '   ')).toMatchObject({ ok: false });
    expect(handCheck(cora, true, 2.5, 'x')).toMatchObject({ ok: false });
    expect(handCheck(cora, true, 5, 'x'.repeat(141))).toMatchObject({ ok: false });
    expect(entryWords(cora.history[0]!)).toBe('+4 by hand: Helped a made-up neighbour');
    expect(entryWords(cora.history[1]!)).toBe('-2, Water the made-up fern unticked or sent back');
  });
});

describe('the pages', () => {
  test('what jobs pay: her switch in words, each of her tasks with Less and More, and no Save step', () => {
    const html = render(createElement(PayView, { family: FAMILY, picked: 'u-dot', saving: null, message: '', actions: { onPick: noop, onEarns: noop, onPay: noop } }));
    expect(html).toContain('Dot earns Koin');
    expect(html).toMatch(/aria-pressed="true"[^>]*><span>Dot earns Koin<\/span><b class="koin-switch-word">On<\/b>/);
    expect(html).toContain('data-koin-task="t2"');
    expect(html).toContain('data-koin-task="t3"');
    expect(html).not.toContain('data-koin-task="t1"');
    expect(html).toContain('Pays nothing · the same for everyone who does it');
    expect(html).toContain('Not a whole number: set it again');
    expect(html).toContain('aria-label="Pay more for Made-up Pantry zone"');
    expect(html).toMatch(/aria-label="Pay less for Made-up Pantry zone" disabled=""/);
    expect(html).toContain('<span class="koin-zone">Zone</span>');
    expect(html).toContain('A change pays from their next tick on.');
    expect(html).not.toMatch(/\bSave\b/);
    // The picked girl is said in words, not by colour alone.
    expect(html).toMatch(/data-koin-girl="u-dot"[^]*?<span class="koin-picked">picked<\/span>/);
    expect(html).toContain('not earning');
  });

  test('who earns: each girl On or Off in words, with what she has', () => {
    const html = render(createElement(EarnersView, { family: FAMILY, saving: null, message: '', onEarns: noop }));
    expect(html.match(/class="koin-switch-word">(On|Off)</g)).toEqual(['class="koin-switch-word">On<', 'class="koin-switch-word">On<', 'class="koin-switch-word">Off<']);
    expect(html).toContain('owes 3');
    expect(html).toContain('Parents never earn.');
  });

  test('give or take: her balance before and after, a one-tap send that names what it does, and her newest Koin', () => {
    const draft: GiveDraft = { girl: 'u-cora', give: true, amount: 5, reason: 'A made-up reason' };
    const html = render(createElement(GiveView, { family: FAMILY, draft, saving: false, message: '', actions: { onDraft: noop, onSend: noop } }));
    expect(html).toContain('Cora: 16 Koin, then 21 Koin');
    expect(html).toMatch(/<button type="button" class="btn koin-send">Give Cora 5<\/button>/);
    expect(html).toContain('+4 by hand: Helped a made-up neighbour');
    expect(html).toContain('owes 3');
    const take = render(createElement(GiveView, { family: FAMILY, draft: { ...draft, give: false, amount: 20 }, saving: false, message: '', actions: { onDraft: noop, onSend: noop } }));
    expect(take).toMatch(/class="btn koin-send" disabled="">Take<\/button>/);
    expect(take).toContain('Cora has 16. Taking can&#x27;t put her below zero.');
  });

  // Restated for release G4 (2026-11-22): the shop and the asks are on now.
  test('the five Koin pages are on in the parents\' hub, for a parent only', () => {
    // Lane G's own sections, exactly; the other lanes' sections are pinned by test/wall-beats-places.test.ts.
    expect(WALL_SETTINGS_SECTIONS.filter((s) => s.lane === 'G').map((s) => s.id)).toEqual(['asks', 'give', 'pay', 'shop', 'earners']);
    expect(WALL_SETTINGS_SECTIONS.filter((s) => s.lane === 'G' && s.ready).map((s) => s.id)).toEqual(['asks', 'give', 'pay', 'shop', 'earners']);
    for (const id of ['asks', 'give', 'pay', 'shop', 'earners']) expect(wallSettingsPage(`/wall-settings/${id}`, 'admin')).toBe(id);
    for (const role of ['member', 'guest'] as const) expect(wallSettingsPage('/wall-settings/give', role)).toBeNull();
    expect(readFileSync(join(import.meta.dir, '../client/src/screens/wall-settings/koin/KoinParts.tsx'), 'utf8')).toContain(`const WALL_SETTINGS_PATH = '${WALL_SETTINGS_PATH}';`);
  });

  test('the pages call only the parents\' phone routes', () => {
    const client = readFileSync(join(import.meta.dir, '../client/src/screens/wall-settings/koin/koin-client.ts'), 'utf8');
    const addresses = [...client.matchAll(/`?['`](\/api\/[^'`$]+)/g)].map((m) => m[1]);
    expect(addresses.length).toBeGreaterThanOrEqual(4);
    for (const address of addresses) expect(address!.startsWith('/api/m/tasks/koin/'), address).toBe(true);
  });
});

describe('when a send fails, the page says whether it knows', () => {
  // The Koin review's note: the give page said "That was not saved" when the answer was lost, and it
  // may have been saved. Only an answer from the house refusing it is a definite no.
  const SECTIONS = ['GiveSection', 'PaySection', 'EarnersSection'];
  test('a refusal the house answered is a definite no; a lost answer is "not sure", never "not saved"', async () => {
    const words = (await import('../client/src/screens/wall-settings/koin/koin-client.ts') as Record<string, unknown>).sendFailureWords as (error: unknown, retry: string) => string;
    expect(typeof words).toBe('function');
    const refused = Object.assign(new Error('switch her on to earn Koin first'), { status: 400 });
    expect(words(refused, 'Tap again.')).toBe('switch her on to earn Koin first That was not saved.');
    for (const lost of [new TypeError('Failed to fetch'), new SyntaxError('Unexpected end of JSON input'), Object.assign(new Error('something went wrong'), { status: 502 }), 'gone']) {
      const said = words(lost, 'Tap again: it will not give twice.');
      expect(said, String(lost)).toContain('not sure');
      expect(said, String(lost)).not.toContain('not saved');
      expect(said, String(lost)).toContain('Tap again: it will not give twice.');
    }
  });
  test('each of the three pages says it through those words', () => {
    for (const section of SECTIONS) {
      const source = readFileSync(join(import.meta.dir, `../client/src/screens/wall-settings/koin/${section}.tsx`), 'utf8');
      expect(source, section).toContain('sendFailureWords(');
      expect(source, section).not.toContain('not saved');
    }
  });
});

describe('her own list says what a task pays (ISC-121)', () => {
  // Restated for release G3 (2026-11-22): the wall's list now shows it too, beside the box (test/koin-wall-client.test.tsx).
  test('her phone list shows the pay beside the task, and earned once done; the wall\'s list shows it beside the box', async () => {
    const { TaskRow } = await import('../client/src/screens/TaskList.tsx');
    const item = { id: 't1', name: 'Water the made-up fern', picture: 'fern', part: 'anytime', day: '2026-11-22', done: false, state: 'to_do', steps: [], note: null, habit: false, streak: null, your_turn: false, repeat: 'every day', pays: 3 } as never;
    const actions = { onMark: noop, onHear: noop };
    expect(render(createElement(TaskRow, { item, readAloud: false, actions }))).toContain('Any time today · pays 3 Koin');
    expect(render(createElement(TaskRow, { item: { ...(item as object), done: true, state: 'done' } as never, readAloud: false, actions }))).toContain('Any time today · earned 3 Koin');
    const wall = render(createElement(TaskRow, { item, readAloud: false, actions, links: false }));
    expect(wall).not.toContain('Any time today · pays');
    expect(wall).toContain('class="tasks-pays"');
    expect(render(createElement(TaskRow, { item: { ...(item as object), pays: null } as never, readAloud: false, actions }))).not.toContain('Koin');
  });
});
