/**
 * No glyph on the wall's task screens (run ISA wall-kit F8, ISC-70, ISC-120; the polish run).
 *
 * The kitchen wall's Pi draws with one typeface, P052, and has no emoji or symbol font behind it: every character
 * P052 lacks is an empty box there. So nothing the wall's task screens and the Zone Mode scoreboard draw may print
 * such a character, nor a person's `glyph` field (an emoji the family chose): a person is drawn by TaskPersonMark (her
 * chosen face, or her letter in a gold ring), a task by its painted kit picture, a state by a word and a drawn shape.
 *
 * Three sweeps, each of which first proves it found something to look at:
 *   1. the source of every file drawn only on the wall: each string and JSX text, and no `.glyph` printed as a child;
 *   2. the shared screens rendered as the wall draws them (fixtures holding emoji glyphs and pictures): every
 *      character of the rendered text is one P052 draws, and no glyph appears anywhere in the markup;
 *   3. the CSS those screens load: every `content` string of a rule the wall can match.
 *
 * P052 is the set of characters all four P052 faces map (Roman, Italic, Bold, BoldItalic of the URW base 35, as the
 * wall's fonts directory holds them), read from their cmap tables on 2026-11-23 and written down here as ranges,
 * less the private-use area. Every name here is made up.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TaskItem, TasksBoard, TasksKeeperPayload, TasksRecordPayload, TasksToday, ZoneModeView } from '../client/src/api.ts';
import { zoneWallScreen, type ZoneLock, type ZoneSession } from '../client/src/zone-mode.ts';
import { ZoneWall, type ZoneWallFoot } from '../client/src/screens/ZoneWall.tsx';
import { ZoneDoneButton } from '../client/src/screens/ZoneMode.tsx';
import { TaskRow } from '../client/src/screens/TaskList.tsx';
import { TaskParent } from '../client/src/screens/TaskParent.tsx';
import { TaskEditor } from '../client/src/screens/TaskEditor.tsx';
import { TaskRecord } from '../client/src/screens/TaskRecord.tsx';
import { TasksBoardView } from '../client/src/screens/TasksBoard.tsx';
import { TaskPin } from '../client/src/screens/TaskPin.tsx';
import { TasksWallList } from '../client/src/screens/TasksWallList.tsx';
import { OpenWallList } from '../client/src/screens/TasksWall.tsx';

const ROOT = join(import.meta.dir, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const NOOP = () => {};

// ── what P052 draws ─────────────────────────────────────────────────────────

const P052_RANGES = '20-7e a0-17f 192 1fa-1ff 218-21b 2c6-2c7 2c9 2d8-2dd 384-38a 38c 38e-3a1 3a3-3ce 3d1 3d5-3d6 400-45f 462-463 472-475 490-493 496-49d 4a0-4a3 4aa-4ab 4ae-4b3 4b6-4bb 4c0 4cb-4cc 4cf 4d8-4d9 4e2-4e3 4e8-4e9 4ee-4ef 1e80-1e85 1ef2-1ef3 2002 2013-2015 2017-201e 2020-2022 2026 2030 2032-2033 2039-203a 203c 203e 2044 2070 2074-2079 207f 20a3-20a4 20a7 20ac 20af 20dd 2105 210f 2111-2113 2116 2118 211c 211e 2120 2122 2126 2128 212d-212f 2135-2137 215b-215e 2190-2199 21a8 21b5 21c4 21c6 21d0-21d5 2200 2202-2203 2205-2209 220b 220d 220f 2211-2213 2215 2217 2219-221a 221d-2220 2223 2225 2227-222b 222e 2234-2235 2237 2245 2248 2260-2262 2264-2265 226a-226b 2282-2287 2295-2299 22a2-22a5 22bb 2302 2310 2320-2321 2329-232a 2500 2502 250c 2510 2514 2518 251c 2524 252c 2534 253c 2550-2570 2580 2584 2588 258c 2590-2593 25a0-25a1 25aa-25ac 25b2 25b5 25b9-25ba 25bc 25bf 25c3-25c4 25c6-25c7 25ca-25cb 25cf 25d8-25d9 25e6 263a-263c 2640 2642 2660 2663 2665-2666 266a-266b 301a-301b fb00-fb04';
const P052 = new Set<number>(P052_RANGES.split(' ').flatMap((range) => {
  const [a, b = a] = range.split('-').map((hex) => parseInt(hex!, 16));
  return Array.from({ length: b! - a! + 1 }, (_, i) => a! + i);
}));
/** Whitespace a layout collapses or wraps on: never drawn as a glyph. */
const SPACE = new Set([0x09, 0x0a, 0x0d]);
/** The characters in `text` P052 does not draw, each once, as "★ U+2605". */
function offThePi(text: string): string[] {
  const odd = new Set<string>();
  for (const ch of text) { const c = ch.codePointAt(0)!; if (!P052.has(c) && !SPACE.has(c)) odd.add(`${ch} U+${c.toString(16)}`); }
  return [...odd];
}

describe('the set itself', () => {
  test('holds what the wall writes with and none of what it must never print', () => {
    expect(P052.size).toBeGreaterThan(800);
    expect(offThePi('Tap your face, then your PIN · it’s “done” … – — × ‹ › ← é')).toEqual([]);
    expect(offThePi('★✓✗↩🔒🔓🔥🦊👩👤▸️‍')).toEqual(['★ U+2605', '✓ U+2713', '✗ U+2717', '↩ U+21a9', '🔒 U+1f512', '🔓 U+1f513', '🔥 U+1f525', '🦊 U+1f98a', '👩 U+1f469', '👤 U+1f464', '▸ U+25b8', '️ U+fe0f', '‍ U+200d']);
  });
});

// ── 1. the source of the files drawn only on the wall ──────────────────────

/**
 * Files whose every string may reach the wall's screen: the task screens' wall-only files and what they alone draw
 * there. The shared screens (TaskList, TaskParent, TaskEditor, ZoneMode, zone-mode.ts) keep the phone's own glyphs
 * on the phone, so they are swept rendered as the wall draws them (2), never by their source.
 */
const WALL_FILES = [
  'client/src/screens/TasksWall.tsx', 'client/src/screens/TasksBoard.tsx', 'client/src/screens/ZoneWall.tsx',
  'client/src/screens/TasksWallList.tsx', 'client/src/screens/TaskMarks.tsx', 'client/src/screens/TaskPin.tsx',
  'client/src/screens/TasksKeeper.tsx', 'client/src/screens/TaskRecord.tsx', 'client/src/screens/TaskTodayControls.tsx',
  'client/src/screens/TaskRepeat.tsx', 'client/src/screens/ZoneSettings.tsx', 'shared/tasks-words.ts',
  'client/src/wall/koin/KoinShop.tsx', 'client/src/wall/koin/KoinStory.tsx', 'client/src/wall/koin/koin-wall.ts',
  'client/src/wall/kit/NumberPad.tsx', 'client/src/wall/kit/KitPicture.tsx',
];

type SourceFinding = { line: number; what: string };
/** Every string, template piece and JSX text in `source` that holds a character P052 lacks; every `.glyph` printed. */
function sweepSource(name: string, source: string): { texts: number; findings: SourceFinding[] } {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const findings: SourceFinding[] = [];
  let texts = 0;
  const line = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  /** A `.glyph` read anywhere in a JSX child expression, outside an attribute and outside an object literal's data. A JSX
   *  element inside it is left to its own children's expressions, so each print is found once. */
  const printsGlyph = (node: ts.Node): ts.Node | null => {
    if (ts.isJsxAttribute(node) || ts.isObjectLiteralExpression(node) || ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return null;
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'glyph') return node;
    if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text === 'glyph') return node;
    return ts.forEachChild(node, printsGlyph) ?? null;
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
      const text = (node as ts.LiteralLikeNode).text;
      if (text.trim()) texts++;
      const odd = offThePi(text);
      if (odd.length) findings.push({ line: line(node), what: odd.join(', ') });
    }
    if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      const glyph = printsGlyph(node.expression);
      if (glyph) findings.push({ line: line(glyph), what: `prints ${glyph.getText(file)}` });
    }
    if (ts.isJsxAttribute(node) && node.name.getText(file) === 'glyph') findings.push({ line: line(node), what: 'hands a glyph to a component to draw' });
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { texts, findings };
}

describe('1. the wall-only files print no glyph and no character P052 lacks', () => {
  test('the sweep catches what it is for', () => {
    const planted = sweepSource('planted.tsx', `const a = <p>Done ★ {g.glyph}{list.map(p => <i>{p.glyph}</i>)}<b>{wall ? x : person['glyph']}</b><Avatar glyph={g.glyph}/></p>;
      const ok = <button onClick={() => onFace({ id: g.id, glyph: g.glyph })}>{g.name} · it’s done</button>; const s = 'fine';`);
    expect(planted.texts).toBe(4);
    expect(planted.findings.map((f) => f.what)).toEqual(['★ U+2605', 'prints g.glyph', 'prints p.glyph', "prints person['glyph']", 'hands a glyph to a component to draw']);
  });

  test('every wall file is read, each holds text, and none holds a finding', () => {
    let texts = 0;
    const found: string[] = [];
    for (const path of WALL_FILES) {
      const swept = sweepSource(path, read(path));
      expect(swept.texts, `${path} holds no text: the sweep is looking at nothing`).toBeGreaterThan(0);
      texts += swept.texts;
      for (const f of swept.findings) found.push(`${path}:${f.line} ${f.what}`);
    }
    expect(texts).toBeGreaterThan(400);
    expect(found).toEqual([]);
  });
});

// ── 2. the shared screens, rendered as the wall draws them ─────────────────

/** Every emoji a fixture holds as a person's glyph or a task's stored picture: none may reach the markup. */
const PLANTED = ['🦊', '🦡', '🐝', '🦉', '👩', '👤', '🐶', '🛏️', '🎹', '🦄', '📖'];
const GIRLS = [
  { id: 'p-alma', name: 'Alma', glyph: '🦊' }, { id: 'p-beatrix', name: 'Beatrix', glyph: '🦡' },
  { id: 'p-cora', name: 'Cora', glyph: '🐝' }, { id: 'p-delia', name: 'Delia', glyph: '🦉' },
];
const MAMA = { id: 'p-mama', name: 'Mama', glyph: '👩' };
const DAY = '2026-11-22';
const item = (id: string, name: string, picture: string, part: TaskItem['part'], done = false, extra: Partial<TaskItem> = {}): TaskItem =>
  ({ id, name, picture, part, day: DAY, done, state: done ? 'done' : 'to_do', steps: [], note: null, habit: false, streak: null, your_turn: false, repeat: 'every day', ...extra });
const ITEMS: TaskItem[] = [
  item('a1', 'Feed the dogs', '🐶', 'afternoon', true, { pays: 2, steps: [{ id: 's1', name: 'Fill the bowl', done: true }, { id: 's2', name: 'Fresh water', done: false }] }),
  item('a2', 'Practice piano', '🎹', 'afternoon', false, { pays: 5, your_turn: true }),
  item('a3', 'Her own thing', '🦄', 'afternoon', false, { state: 'sent_back', note: 'once more' }),
  item('m1', 'Make your bed', '🛏️', 'morning', true),
  item('t1', 'Read a chapter', '📖', 'anytime', false, { habit: true, streak: 4 }),
  item('t2', 'Verses', 'book', 'anytime', true, { href: '/remembrall' } as Partial<TaskItem>),
];
const today = (items: TaskItem[], read_aloud = false): TasksToday => ({ day: DAY, current_part: 'afternoon', user_id: 'p-cora', read_aloud, items });
const textOf = (html: string) => html.replace(/<[^>]*>/g, ' ');

/** The markup's drawn text holds only what P052 draws, and no planted glyph appears anywhere in it. */
function expectDrawable(name: string, html: string) {
  expect(textOf(html).replace(/\s+/g, '').length, `${name} drew no text: the sweep is looking at nothing`).toBeGreaterThan(20);
  expect(offThePi(textOf(html)), name).toEqual([]);
  for (const glyph of PLANTED) expect(html.includes(glyph), `${name} holds ${glyph}`).toBe(false);
}

describe('2. the shared screens, as the wall draws them', () => {
  test('the sweep catches what it is for', () => {
    expect(() => expectDrawable('planted', '<p>Done for today, every one of them ✓</p>')).toThrow();
    expect(() => expectDrawable('planted', '<p aria-label="🦊">Done for today, every one of them</p>')).toThrow();
    expect(() => expectDrawable('planted', '<p></p>')).toThrow();
  });

  test('her rows on the wall\'s own Tasks page: a drawn tick, the streak in words, "Have another look" in words', () => {
    const html = ITEMS.map((entry) => renderToStaticMarkup(createElement(TaskRow, { item: entry, readAloud: true, actions: { onMark: NOOP, onHear: NOOP }, links: false }))).join('');
    expectDrawable('TaskRow', html);
    expect(html.match(/<span class="tasks-box" data-tick="" aria-hidden="true"><\/span>/g)?.length).toBeGreaterThanOrEqual(3);
    expect(html).toContain('<span class="tasks-flame" aria-hidden="true">streak</span> <b>4</b>');
    expect(html).toContain('Have another look: once more');
  });

  test('her open list, her card and the youngest\'s tiles, on a day half done and a day all done', () => {
    const koin = { balance: 43, waiting: 0, newest: null };
    const list = (t: TasksToday) => renderToStaticMarkup(createElement(TasksWallList, { person: GIRLS[2]!, today: t, koin, saving: () => false, onMark: NOOP, onHear: NOOP, onShop: NOOP }));
    const allDone = ITEMS.map((entry) => ({ ...entry, done: true, state: 'done' as const }));
    for (const [name, html] of [['older', list(today(ITEMS))], ['older all done', list(today(allDone))], ['young', list(today(ITEMS, true))], ['young all done', list(today(allDone, true))]] as const) expectDrawable(name, html);
    const session = { token: 't', parent: true, user: 'p-cora' };
    for (const paged of [false, true]) expectDrawable(`OpenWallList ${paged}`, renderToStaticMarkup(createElement(OpenWallList, { session, person: GIRLS[2]!, request: async () => { throw new Error('no reads here'); }, left: 52, onClose: NOOP, onEdit: NOOP, onZoneStart: NOOP, paged, koin })));
  });

  test('FAMILY\'s board and the PIN pad, girl and parent', () => {
    const board: TasksBoard = { day: DAY, current_part: 'afternoon', lists: GIRLS.map((g) => ({ ...g, items: ITEMS.map((entry) => ({ ...entry, flame: entry.habit })) })) };
    for (const compact of [false, true]) expectDrawable(`board ${compact}`, renderToStaticMarkup(createElement(TasksBoardView, { board, compact, fit: !compact, clock: '2:30 PM', onFace: NOOP, onParent: NOOP })));
    expectDrawable('pin', renderToStaticMarkup(createElement(TaskPin, { person: GIRLS[0]!, onOpened: NOOP, onBack: NOOP })));
    expectDrawable('parent pin', renderToStaticMarkup(createElement(TaskPin, { person: GIRLS[0]!, parentEntry: MAMA, onOpened: NOOP, onBack: NOOP })));
  });

  test('the parents\' area at the wall: the faces, the day, the editor and the two weeks', () => {
    const people = [...GIRLS, MAMA];
    const week = Array.from({ length: 7 }, (_, i) => ({ day: `2026-11-${22 + i}`, items: i ? ITEMS.slice(0, 2) : ITEMS }));
    const saved = { id: 'a1', name: 'Feed the dogs', picture: '🐶', who: ['p-cora'], archived_at: null, parts: 2, rule: { freq: 'daily', interval: 1 }, mode: 'each', steps: [{ id: 's1', name: 'Fill the bowl' }], habit: false };
    const payload = { people, user_id: 'p-cora', today: today(ITEMS), week, tasks: [saved, { ...saved, id: 'x9', name: 'Fold the towels', picture: '🧺' }], read_aloud: false, pin_set: true } as unknown as TasksKeeperPayload;
    const parent = renderToStaticMarkup(createElement(TaskParent, { payload, selectedDay: DAY, busy: false, onPick: NOOP, onDay: NOOP, onEdit: NOOP, onAdd: NOOP, onRecord: NOOP, onSendBack: NOOP, onPin: async () => {}, onRead: NOOP, wall: true }));
    expectDrawable('TaskParent', parent);
    for (const g of GIRLS) expect(parent).toContain(`<span class="tasks-person-mark" data-person="${g.id}" data-size="48" role="img" aria-label="${g.name}"><i>${g.name[0]}</i></span><span aria-hidden="true">${g.name}</span>`);
    expect(parent).toContain('Sent back: once more');
    const editor = renderToStaticMarkup(createElement(TaskEditor, { person: GIRLS[2]!, people, saved: saved as never, readAloud: false, busy: false, onSave: async () => {}, onBack: NOOP, todayItems: [ITEMS[0]!], onMark: NOOP, onSendBack: NOOP, wall: true }));
    expectDrawable('TaskEditor', editor);
    expect(editor).toContain('data-size="40" role="img" aria-label="Mama"><i>M</i></span><span aria-hidden="true">Mama</span>');
    const cell = (day: string, state: TasksRecordPayload['tasks'][number]['cells'][number]['state']) => ({ day, state, parts: state === 'done' ? [{ part: 'afternoon', done: true, sent_back: false }] : [], pardon: state === 'pardoned' ? { by_person: 'p-mama', at: `${day}T20:00:00Z` } : null });
    const states = ['done', 'not_done', 'pardoned', 'sent_back', 'not_due'] as const;
    const record = { user_id: 'p-cora', days: states.map((_, i) => `2026-11-1${i}`), tasks: [{ id: 't1', name: 'Read a chapter', picture: '📖', habit: true, streak: 4, cells: states.map((s, i) => cell(`2026-11-1${i}`, s)) }] } as unknown as TasksRecordPayload;
    const history = renderToStaticMarkup(createElement(TaskRecord, { record, person: GIRLS[2]!, people, busy: false, onPardon: NOOP, onSendBack: NOOP, onBack: NOOP }));
    expectDrawable('TaskRecord', history);
    expect(history).toContain('<span class="tasks-tick-mark" aria-hidden="true"></span>');
    expect(history).toContain('4-day streak');
  });

  // The scoreboard: a running session (every house state, a call banner, a finished girl), the lock, and both endings.
  const MIN = 60_000, T0 = Date.parse('2026-11-22T20:00:00.000Z');
  const iso = (ms: number) => new Date(ms).toISOString();
  const session = (house: ZoneSession['house']): ZoneSession => ({
    id: 'zone_1', part: 'evening', minutes: 30, started_at: iso(T0), ends_at: iso(T0 + 30 * MIN), now: iso(T0 + 15 * MIN + 5_000),
    seconds_left: 15 * 60 - 5, started_by_name: 'Mama', via: 'wall', house,
    girls: GIRLS.map((g, i) => ({ user_id: g.id, name: g.name, glyph: g.glyph, finished_at: i === 0 ? iso(T0 + 9 * MIN) : null,
      open: i === 0 ? [] : [{ task_id: `z${i}`, name: 'Front Porch zone' }], done_count: i === 0 ? 2 : 1, total: 2 })),
  });
  const LOCK: ZoneLock = { state: 'locked', since: iso(T0), lifted_at: null, reason: null, lifted_by_name: null, house: 'ok',
    open: GIRLS.slice(1).map((g) => ({ user_id: g.id, name: g.name, glyph: g.glyph, zones: ['Front Porch'] })) };
  const ended = (outcome: 'swept' | 'buzzer', lock?: ZoneLock): ZoneModeView => ({ active: false, session: null, can_control: true, ...(lock ? { lock } : {}),
    last: { id: 'zone_1', ended_at: iso(T0 + 30 * MIN), ends_at: iso(T0 + 30 * MIN), outcome, ended_by_name: null,
      girls: GIRLS.map((g, i) => ({ name: g.name, glyph: g.glyph, finished_at: outcome === 'swept' || i === 0 ? iso(T0 + 9 * MIN) : null, open: outcome === 'swept' || i === 0 ? [] : [{ task_id: `z${i}`, name: 'Front Porch zone' }] })) } } as ZoneModeView);
  const OUT: ZoneWallFoot = { parent: null, controls: [], busy: false, problem: 'Zone mode did not answer.', onAct: NOOP, onParent: NOOP };
  const IN: ZoneWallFoot = { parent: { name: 'Mama', left: 52 }, controls: ['extend', 'restart', 'stop'], busy: false, problem: '', onAct: NOOP, onParent: NOOP, canDone: true, onDone: NOOP, canUnlock: true, onUnlock: NOOP };
  const draw = (view: ZoneModeView, serverNow: number, foot: ZoneWallFoot) => {
    const screen = zoneWallScreen(view, serverNow);
    if (screen.kind === 'normal') throw new Error('expected a zone screen');
    return renderToStaticMarkup(createElement(ZoneWall, { screen, serverNow, onFace: NOOP, foot }));
  };

  test('the Zone Mode scoreboard: girls as marks and names, the parents as marks and names, every mark drawn', () => {
    const now = T0 + 15 * MIN + 5_000;
    const screens: [string, string][] = [];
    for (const house of [{ lights: 'ok', voice: 'failed', music: 'pending' }, { lights: 'off', voice: 'ok', music: 'off' }] as ZoneSession['house'][])
      for (const foot of [OUT, IN]) screens.push([`running ${house.lights} ${foot.parent ? 'in' : 'out'}`, draw({ active: true, session: session(house), last: null, can_control: true }, now, foot)]);
    screens.push(['locked out', draw({ active: false, session: null, last: null, can_control: true, lock: LOCK } as ZoneModeView, T0 + 40 * MIN, OUT)]);
    screens.push(['locked in', draw({ active: false, session: null, last: null, can_control: true, lock: LOCK } as ZoneModeView, T0 + 40 * MIN, IN)]);
    screens.push(['swept', draw(ended('swept'), T0 + 30 * MIN + 10_000, OUT)]);
    screens.push(['buzzer locked', draw(ended('buzzer', LOCK), T0 + 30 * MIN + 10_000, IN)]);
    for (const [name, html] of screens) expectDrawable(name, html);
    const [, running] = screens[0]!;
    // Every girl is her mark (letter in a ring) and her name, on the pips and on her card.
    for (const g of GIRLS) expect(running.match(new RegExp(`data-person="${g.id}"`, 'g'))?.length).toBeGreaterThanOrEqual(2);
    // The parents' doors read "Mommy" and "Daddy" (drawn and spoken); their ids stay mum and dad.
    expect(running).toContain('<button class="zw-face" type="button" aria-label="Open with Mommy’s PIN"><span class="tasks-person-mark" data-person="mum" data-size="56" role="img" aria-label="Mommy"><i>M</i></span><span class="zw-face-name">Mommy</span></button>');
    expect(running).toContain('<button class="zw-face" type="button" aria-label="Open with Daddy’s PIN"><span class="tasks-person-mark" data-person="dad" data-size="56" role="img" aria-label="Daddy"><i>D</i></span><span class="zw-face-name">Daddy</span></button>');
    expect(running).not.toMatch(/>(Mum|Dad)</);
    expect(running).toContain('<span class="zw-star" aria-hidden="true"></span>Halftime · 15 minutes left<span class="zw-star" aria-hidden="true"></span>');
    // The house: a drawn tick and cross beside the words; the waiting and off states keep "…" and "–", which P052 draws.
    expect(running).toContain('<svg class="i zw-house-i"');
    const [, locked] = screens[5]!;
    expect(locked).toContain('<svg class="i zw-lock-i"');
    expect(locked).toMatch(/<button class="zbtn ground" type="button"><svg class="i"[^>]*>.*?<\/svg>Unlock<\/button>/);
    // A parent's Done on the wall is the word and a drawn tick; the phone keeps its own.
    expect(renderToStaticMarkup(createElement(ZoneDoneButton, { name: 'Alma', onDone: NOOP, wall: true }))).toMatch(/^<button class="zbtn quiet zone-done" type="button" aria-label="[^"]+">Done<svg class="i"/);
  });
});

// ── 3. the CSS the wall's task screens load ────────────────────────────────

/** Each innermost rule's selector and its `content` strings, in a stylesheet. */
function contents(css: string): { selector: string; value: string }[] {
  const out: { selector: string; value: string }[] = [];
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const m of rule[2]!.matchAll(/content:\s*(['"])((?:\\.|(?!\1).)*)\1/g)) {
      // CSS escapes (\2713) are the characters they name.
      const value = m[2]!.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
      out.push({ selector: rule[1]!.trim(), value });
    }
  }
  return out;
}
/** The rules of a shared sheet the wall's task screens can match: by a wall class in their selector. */
const WALL_SELECTOR = /\.(zw\b|zw-|twl|tasks-|koin-|wall-)/;

describe('3. the CSS draws no character P052 lacks', () => {
  test('the sweep catches what it is for, escapes included', () => {
    expect(contents(".a::before { content: '\\2713 '; } @media (x) { .zw-flag::before { content: \"★\"; } }").map((c) => offThePi(c.value))).toEqual([['✓ U+2713'], ['★ U+2605']]);
  });

  test('every content string the wall\'s task screens can draw', () => {
    const sheets: [string, (selector: string) => boolean][] = [
      ['client/src/tasks.css', () => true], ['client/src/screens/tasks-wall-list.css', () => true], ['client/src/wall/koin/koin-wall.css', () => true], ['client/src/wall/kit/wall-kit.css', () => true],
      ['client/src/zone.css', (selector) => /\.zw\b|\.zw-/.test(selector)],
    ];
    let seen = 0;
    const found: string[] = [];
    for (const [path, wall] of sheets) {
      const sheet = read(path), all = contents(sheet);
      expect(sheet.match(/\{[^{}]*\}/g)?.length ?? 0, `${path}: no rule found, the sweep is looking at nothing`).toBeGreaterThan(20);
      for (const c of all.filter((each) => wall(each.selector) && WALL_SELECTOR.test(each.selector))) {
        seen++;
        const odd = offThePi(c.value);
        if (odd.length) found.push(`${path} ${c.selector}: ${odd.join(', ')}`);
      }
    }
    expect(seen).toBeGreaterThan(10);
    expect(found).toEqual([]);
  });

  test('app.css draws every page\'s details marker as a character the Pi lacks; inside the wall\'s overlay tasks.css replaces it with a shape', () => {
    const app = contents(read('client/src/app.css')).filter((c) => c.selector.includes('.tasks-overlay'));
    expect(app.length).toBeGreaterThan(0);
    const tasks = read('client/src/tasks.css');
    expect(tasks).toMatch(/\.tasks-overlay summary::marker \{ content: ''; \}/);
    expect(tasks).toMatch(/\.tasks-overlay summary::before \{ content: ''; [^}]*clip-path: polygon/);
  });
});

