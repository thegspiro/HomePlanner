/**
 * The wall beats Skylight, foundation A-R2b: the wall's own keyboard, number
 * pad, day picker and time picker (run ISA `wall-kit`
 * ISC-61, ISC-119; build plan section 2; approved mockup beats-5-add-event).
 *
 * These read the pieces' rules, their markup and their stylesheet. What a
 * browser does with them (the fit at 1920x1080 on both faces, a real finger)
 * is measured in real Chrome by the lead and recorded in the run ISA.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DAY_PICKER_BOX, DayPickerView } from '../client/src/wall/kit/DayPicker.tsx';
import { KEYBOARD_BOX, KeyboardView } from '../client/src/wall/kit/Keyboard.tsx';
import {
  capitalDue, keyboardFull, padComplete, padRefusalWords, pinWords, PIN_LENGTH, pressKey, pressPad, shiftOn, TYPE_MAX,
  type KeyboardState, type KeyPress, type PadRule,
} from '../client/src/wall/kit/keys.ts';
import { NUMBER_PAD_BOX, NumberPadView } from '../client/src/wall/kit/NumberPad.tsx';
import {
  dayPage, daysBetween, DEFAULT_TIME, handAngles, hourSpot, lengthWords, pageOf, timeParts, timeWords, weekStart, withHalf, withHour, withMinute,
  type WallTime,
} from '../client/src/wall/kit/pickers.ts';
import { HOUR_RADIUS, TIME_PICKER_BOX, TimePicker } from '../client/src/wall/kit/TimePicker.tsx';

const ROOT = join(import.meta.dir, '..');
const KIT = 'client/src/wall/kit';
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const noop = () => {};
const count = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].length;

// ---------------------------------------------------------------- the keyboard

/** Type a run of taps from a state: a letter or mark is itself, and `␣ ⌫ ⇧ #` are space, delete, shift and the layer key. */
function type(taps: string, from: KeyboardState = { value: '', shift: null, layer: 'letters' }, max = TYPE_MAX): KeyboardState {
  const named: Record<string, KeyPress> = { '␣': { kind: 'space' }, '⌫': { kind: 'delete' }, '⇧': { kind: 'shift' }, '#': { kind: 'layer' } };
  return Array.from(taps).reduce((state, tap) => pressKey(state, named[tap] ?? { kind: 'char', char: tap }, max), from);
}

describe('the keyboard types the way a title is written (ISC-119)', () => {
  test('a capital to start and after a sentence ends, small letters between', () => {
    expect(type("nora's␣piano␣recital").value).toBe("Nora's piano recital");
    expect(type('hi.␣bring␣chairs!␣ok').value).toBe('Hi. Bring chairs! Ok');
    expect(capitalDue('')).toBe(true);
    expect(capitalDue('Swim. ')).toBe(true);
    expect(capitalDue('Swim.')).toBe(false);
  });

  test('Shift lasts one letter, and a tap on it when a capital is due turns the capital off', () => {
    expect(type('piano␣⇧ab').value).toBe('Piano Ab');
    expect(type('⇧ab').value).toBe('ab');
    const shifted = type('piano␣⇧');
    expect(shiftOn(shifted)).toBe(true);
    expect(shiftOn(type('a', shifted))).toBe(false);
  });

  test('ISC-4: explicit Shift persists across space, digits, and punctuation until a letter, delete, or Shift tap; multiline sentence auto-cap works', () => {
    expect(capitalDue('Hi.\n')).toBe(true);
    expect(capitalDue('Hi!\n')).toBe(true);
    expect(capitalDue('Hi?\n')).toBe(true);
    const afterSpace = type('piano⇧␣');
    expect(afterSpace).toMatchObject({ value: 'Piano ', shift: true });
    const afterNonLetters = type('12-a', afterSpace);
    expect(afterNonLetters).toMatchObject({ value: 'Piano 12-A', shift: null });
    const afterSymbols = type('piano⇧#5:#ab');
    expect(afterSymbols).toMatchObject({ value: 'Piano5:Ab', shift: null });
    const cancelledByShift = type('piano␣⇧⇧');
    expect(cancelledByShift.shift).toBeNull();
    expect(shiftOn(cancelledByShift)).toBe(false);
    const cancelledByDelete = type('piano␣⇧⌫');
    expect(cancelledByDelete.shift).toBeNull();
  });

  test('the numbers layer types marks as they are and stays until the layer key is tapped again', () => {
    const marks = type('#5:30#pm');
    expect(marks.value).toBe('5:30pm');
    expect(marks.layer).toBe('letters');
    expect(type('#a').value).toBe('a');
  });

  test('the space bar never starts the text or doubles a space; Delete takes a whole character', () => {
    expect(type('␣␣a␣␣b').value).toBe('A b');
    expect(type('⌫', { value: 'Swim\u{1D538}', shift: null, layer: 'letters' }).value).toBe('Swim');
    expect(type('⌫⌫⌫').value).toBe('');
  });

  test('a full title takes nothing more and says so; Delete still works', () => {
    const full = type('aaaaa', undefined, 5);
    expect(full.value).toBe('Aaaaa');
    expect(keyboardFull(full.value, 5)).toBe(true);
    expect(type('b␣', full, 5).value).toBe('Aaaaa');
    expect(type('⌫b', full, 5).value).toBe('Aaaab');
    expect(TYPE_MAX).toBe(60);
  });
});

const keyboard = (value: string, more: Partial<Parameters<typeof KeyboardView>[0]> = {}) =>
  renderToStaticMarkup(createElement(KeyboardView, { value, shift: false, layer: 'letters', max: TYPE_MAX, label: 'Keyboard', onPress: noop, ...more }));

describe('the keyboard\'s keys, as drawn', () => {
  test('four rows: ten, nine, Shift with seven and Delete, then 123, a comma, the space bar, an apostrophe and a dot', () => {
    const html = keyboard('');
    expect(count(html, /<button type="button"/g)).toBe(10 + 9 + 9 + 5);
    const keys = [...html.matchAll(/data-key="([^"]*)"/g)].map((m) => m[1]);
    expect(keys.slice(0, 10).join('')).toBe('qwertyuiop');
    expect(keys.slice(10, 19).join('')).toBe('asdfghjkl');
    expect(keys.slice(19, 28)).toEqual(['shift', ...'zxcvbnm', 'delete']);
    expect(keys.slice(28)).toEqual(['layer', ',', 'space', '&#x27;', '.']);
    expect(html).toContain('class="wall-kit-key is-indent" data-key="a"');
  });

  test('Shift on is the word ON, a pressed key and capitals; off is the word shift', () => {
    const on = keyboard('', { shift: true });
    expect(on).toMatch(/class="wall-kit-key is-word is-wide is-on" data-key="shift" aria-pressed="true"[^>]*>.*?<span>ON<\/span>/);
    expect(on).toContain('data-key="q">Q</button>');
    const off = keyboard('Piano', { shift: false });
    expect(off).toMatch(/data-key="shift" aria-pressed="false"[^>]*>.*?<span>shift<\/span>/);
    expect(off).toContain('data-key="q">q</button>');
  });

  test('the numbers layer shows its marks, says ABC to go back, and Shift is off there', () => {
    const html = keyboard('', { layer: 'symbols', shift: true });
    expect(html).toContain('data-key="1">1</button>');
    expect(html).toContain('aria-label="Letters">ABC</button>');
    expect(html).toMatch(/data-key="shift"[^>]*disabled=""/);
    expect(html).toContain('<span>shift</span>');
  });

  test('a full title disables every key that adds and says "full" on the space bar', () => {
    const html = keyboard('x'.repeat(TYPE_MAX));
    expect(html).toContain(`full · ${TYPE_MAX} letters`);
    expect(html).toMatch(/data-key="q"[^>]*disabled=""/);
    expect(html).not.toMatch(/data-key="delete"[^>]*disabled=""/);
  });
});

// ---------------------------------------------------------------- the number pad

const PIN: PadRule = { kind: 'pin', length: PIN_LENGTH };
const MINUTES: PadRule = { kind: 'number', length: 3, max: 180 };
const digits = (taps: string, rule: PadRule, from = '') =>
  Array.from(taps).reduce((at, tap) => pressPad(at.value, tap === 'C' ? { kind: 'clear' } : tap === '<' ? { kind: 'back' } : { kind: 'digit', digit: tap }, rule), { value: from, refused: null as ReturnType<typeof pressPad>['refused'] });

describe('the number pad collects a PIN or a number (ISC-119)', () => {
  test('a PIN takes four digits, completes at the fourth, and says why a fifth is refused', () => {
    expect(digits('0071', PIN)).toEqual({ value: '0071', refused: null });
    expect(padComplete('0071', PIN)).toBe(true);
    expect(padComplete('007', PIN)).toBe(false);
    expect(digits('00719', PIN)).toEqual({ value: '0071', refused: 'full' });
    expect(padRefusalWords('full', PIN)).toBe('A PIN is 4 digits.');
    expect(digits('12<3', PIN).value).toBe('13');
    expect(digits('12C', PIN).value).toBe('');
    expect(pinWords('12', 4)).toBe('2 of 4 digits');
  });

  test('a number drops a leading zero, never passes its most, and says the most in words', () => {
    expect(digits('045', MINUTES).value).toBe('45');
    expect(digits('19', MINUTES)).toEqual({ value: '19', refused: null });
    expect(digits('190', MINUTES)).toEqual({ value: '19', refused: 'over' });
    expect(padRefusalWords('over', MINUTES)).toBe('The most is 180.');
    expect(padComplete('120', MINUTES)).toBe(false);
  });
});

const pad = (value: string, rule: PadRule, more: Partial<Parameters<typeof NumberPadView>[0]> = {}) =>
  renderToStaticMarkup(createElement(NumberPadView, { value, rule, refused: null, heading: 'Cora, your PIN', note: 'After 5 wrong PINs the pad rests.', onPress: noop, ...more }));

describe('the number pad, as drawn', () => {
  test('a PIN shows its dots filled and open, and the count in words; twelve keys in the mockup\'s order', () => {
    const html = pad('12', PIN);
    expect(html).toContain('<h2 class="wall-kit-pad-head">Cora, your PIN</h2>');
    expect(html).toContain('aria-label="2 of 4 digits"');
    expect(count(html, /<i class="is-on"><\/i>/g)).toBe(2);
    expect(count(html, /<i><\/i>/g)).toBe(2);
    expect([...html.matchAll(/data-key="([^"]*)"/g)].map((m) => m[1])).toEqual([...'123456789', 'clear', '0', 'back']);
    expect(html).toContain('After 5 wrong PINs the pad rests.');
    expect(html).not.toContain('12</b>');
  });

  test('a number shows its digits and its unit; a refusal\'s words take the note\'s place', () => {
    const html = pad('19', MINUTES, { unit: 'minutes', refused: 'over' });
    expect(html).toContain('<b>19</b><span>minutes</span>');
    expect(html).toContain('The most is 180.');
    expect(html).not.toContain('After 5 wrong PINs');
    expect(pad('', MINUTES)).toContain('<b>0</b>');
  });

  test('disabled turns every key off; the holder\'s heading says why', () => {
    const html = pad('', PIN, { disabled: true, heading: 'Tap your face first' });
    expect(count(html, /disabled=""/g)).toBe(12);
    expect(html).toContain('Tap your face first');
  });
});

// ---------------------------------------------------------------- the day picker

describe('the day picker shows two weeks from this one (ISC-61, ISC-119)', () => {
  test('from a Wednesday: Sunday first, the days gone by shut and saying so, today and tomorrow in words', () => {
    const page = dayPage('2026-11-25', 0);
    expect(page.tiles.map((tile) => tile.day)[0]).toBe('2026-11-22');
    expect(page.tiles).toHaveLength(14);
    expect(page.tiles.slice(0, 3).map((tile) => tile.shut)).toEqual(['past', 'past', 'past']);
    expect(page.tiles[3]).toMatchObject({ day: '2026-11-25', top: 'TODAY', shut: null, words: 'Today, Wednesday 25 November' });
    expect(page.tiles[4]).toMatchObject({ top: 'TOMORROW', words: 'Tomorrow, Thursday 26 November' });
    expect(page.tiles[0]!.top).toBe('NOV');
    expect(page.tiles[9]).toMatchObject({ day: '2026-12-01', top: 'DEC' });
    expect(page.range).toBe('22 November to 5 December');
    expect([page.earlier, page.later]).toEqual([false, true]);
  });

  test('Later and Earlier move by two weeks, and a page holding the chosen day opens on it', () => {
    expect(dayPage('2026-11-25', 1).range).toBe('6 December to 19 December');
    expect(dayPage('2026-11-25', 1).earlier).toBe(true);
    expect(pageOf('2026-11-25', '2026-12-05')).toBe(0);
    expect(pageOf('2026-11-25', '2026-12-06')).toBe(1);
    expect(pageOf('2026-11-25', '2026-11-01')).toBe(0);
    expect(weekStart('2026-11-22')).toBe('2026-11-22');
  });

  test('a last day shuts the tiles after it, ends Later there, and holds a page asked past it', () => {
    const page = dayPage('2026-11-25', 0, '2026-12-01');
    expect(page.tiles.filter((tile) => tile.shut === 'too far').map((tile) => tile.day)[0]).toBe('2026-12-02');
    expect(page.later).toBe(false);
    expect(dayPage('2026-11-25', 9, '2026-12-01').page).toBe(0);
    expect(dayPage('2026-11-25', 40).page).toBe(26);
  });

  test('a page across either clock change of 2027 is fourteen days in a row', () => {
    for (const today of ['2027-03-10', '2027-11-03']) {
      const days = dayPage(today, 0).tiles.map((tile) => tile.day);
      expect(days.every((day, index) => index === 0 || daysBetween(days[index - 1]!, day) === 1)).toBe(true);
      expect(new Set(days).size).toBe(14);
    }
  });
});

const days = (more: Partial<Parameters<typeof DayPickerView>[0]> = {}) =>
  renderToStaticMarkup(createElement(DayPickerView, { today: '2026-11-25', value: null, page: 0, question: 'Which day?', onPick: noop, onPage: noop, ...more }));

describe('the day picker, as drawn', () => {
  test('the picked day says PICKED with a tick and is pressed; no other tile is', () => {
    const html = days({ value: '2026-11-28' });
    expect(count(html, /aria-pressed="true"/g)).toBe(1);
    expect(html).toMatch(/class="wall-kit-day is-picked" data-day="2026-11-28" aria-pressed="true" aria-label="Saturday 28 November, picked"><i class="wall-kit-picked"><svg[^>]*>.*?<\/svg>PICKED<\/i>/);
  });

  test('a day gone by is shut and says "past"; what the holder says about a day shows on its tile', () => {
    const html = days({ about: (day) => (day === '2026-11-26' ? { words: 'Thanksgiving', foot: createElement('em', null, '52 high') } : { words: '1 thing on' }) });
    expect(html).toMatch(/data-day="2026-11-22"[^>]*disabled=""[^>]*>.*?<span class="wall-kit-day-words">past<\/span>/);
    expect(html).toMatch(/data-day="2026-11-26"[^>]*>.*?Thanksgiving<\/span><span class="wall-kit-day-foot"><em>52 high<\/em>/);
    expect(count(html, /1 thing on/g)).toBe(10);
    expect(html).toContain('TODAY</small>');
  });

  test('Today is pressed while today is chosen; Earlier shows only past the first page, Later only before the last', () => {
    const today = days({ value: '2026-11-25' });
    expect(today).toMatch(/aria-pressed="true"><span>Today<\/span>/);
    expect(today).not.toContain('Two weeks earlier');
    expect(today).toContain('Two weeks later');
    const second = days({ page: 1, last: '2026-12-10' });
    expect(second).toContain('Two weeks earlier');
    expect(second).not.toContain('Two weeks later');
  });
});

// ---------------------------------------------------------------- the time picker

describe('the time picker holds a start, a length or all day (ISC-61, ISC-119)', () => {
  test('the clock face reads twelve as midnight in the morning and noon in the afternoon', () => {
    expect(timeParts(0)).toEqual({ hour: 12, minute: 0, half: 'AM' });
    expect(timeParts(12 * 60)).toEqual({ hour: 12, minute: 0, half: 'PM' });
    expect(timeParts(DEFAULT_TIME.start)).toEqual({ hour: 6, minute: 30, half: 'PM' });
    const at: WallTime = { allDay: false, start: 18 * 60 + 30, length: 60 };
    expect(withHour(at, 12).start).toBe(12 * 60 + 30);
    expect(withHalf(withHour(at, 12), 'AM').start).toBe(30);
    expect(withMinute(at, 45).start).toBe(18 * 60 + 45);
    expect(withHalf(at, 'AM').start).toBe(6 * 60 + 30);
  });

  test('the time in words, as the event card writes it', () => {
    expect(timeWords(DEFAULT_TIME)).toBe('6:30 – 7:30 PM');
    expect(timeWords({ allDay: false, start: 10 * 60 + 30, length: 90 })).toBe('10:30 AM – 12:00 PM');
    expect(timeWords({ allDay: false, start: 23 * 60 + 30, length: 60 })).toBe('11:30 PM – 12:30 AM the next day');
    expect(timeWords({ ...DEFAULT_TIME, allDay: true })).toBe('all day');
    expect([30, 60, 90, 120, 180, 135].map(lengthWords)).toEqual(['30 min', '1 hour', '1½ hours', '2 hours', '3 hours', '2 hours 15 min']);
  });

  test('the hands point at the time and the hours sit round the face, twelve at the top', () => {
    expect(handAngles(18 * 60 + 30)).toEqual({ hour: 195, minute: 180 });
    expect(hourSpot(12, HOUR_RADIUS)).toEqual({ x: 0, y: -HOUR_RADIUS });
    expect(hourSpot(3, HOUR_RADIUS)).toEqual({ x: HOUR_RADIUS, y: 0 });
    expect(hourSpot(6, HOUR_RADIUS)).toEqual({ x: 0, y: HOUR_RADIUS });
  });
});

const time = (value: WallTime, more: Partial<Parameters<typeof TimePicker>[0]> = {}) =>
  renderToStaticMarkup(createElement(TimePicker, { value, onChange: noop, ...more }));

describe('the time picker, as drawn', () => {
  test('twelve hour buttons, the chosen one pressed; a tick on the chosen minute, half and length; the time in words', () => {
    const html = time(DEFAULT_TIME);
    expect(count(html, /class="wall-kit-hour/g)).toBe(12);
    expect(html).toMatch(/class="wall-kit-hour is-on"[^>]*data-hour="6" aria-pressed="true"/);
    expect(count(html, /data-hour="\d+" aria-pressed="true"/g)).toBe(1);
    expect(html).toMatch(/data-minute="30" aria-pressed="true"><svg[^>]*>.*?<\/svg><span>:30<\/span>/);
    expect(html).toMatch(/data-half="PM" aria-pressed="true"><svg[^>]*>.*?<\/svg><span>PM<small>afternoon, evening<\/small>/);
    expect(html).toMatch(/data-length="60" aria-pressed="true"><svg[^>]*>.*?<\/svg><span>1 hour<\/span>/);
    expect(html).toContain('6:30 – 7:30 PM · 1 hour');
    expect(html).toContain('style="rotate:195deg"');
  });

  test('all day sets the clock aside: its controls are off and it says so in words', () => {
    const html = time({ ...DEFAULT_TIME, allDay: true });
    expect(html).toContain('All day: the clock is not needed.');
    expect(count(html, /class="wall-kit-hour[^"]*"[^>]*disabled=""/g)).toBe(12);
    expect(html).toMatch(/class="wall-kit-all-day is-on" aria-pressed="true"/);
    expect(html).not.toMatch(/class="wall-kit-all-day[^"]*"[^>]*disabled/);
  });

  test('a holder can leave out How long or All day', () => {
    const html = time(DEFAULT_TIME, { lengths: [], allDay: false });
    expect(html).not.toContain('How long');
    expect(html).not.toContain('wall-kit-all-day');
    expect(html).toContain('Starts 6:30 PM');
  });

  test('ISC-5: allDay={false} never disables clock controls even if value.allDay is true, and invalid start marks nothing pressed', () => {
    const enabled = time({ ...DEFAULT_TIME, allDay: true }, { allDay: false });
    expect(enabled).not.toContain('disabled=""');
    expect(enabled).not.toContain('is-all-day');
    expect(enabled).toContain('6:30 – 7:30 PM · 1 hour');
    const invalid = time({ allDay: false, start: Number.NaN, length: 60 });
    expect(count(invalid, /data-hour="\d+" aria-pressed="true"/g)).toBe(0);
    expect(count(invalid, /data-minute="\d+" aria-pressed="true"/g)).toBe(0);
    expect(count(invalid, /data-half="(?:AM|PM)" aria-pressed="true"/g)).toBe(0);
  });
});

// ---------------------------------------------------------------- the wall's rules, in the kit's own files

const CSS = source(`${KIT}/wall-kit.css`).replace(/\/\*[\s\S]*?\*\//g, '');
const RULES = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim().replace(/\s+/g, ' '), body: m[2]! }));
/** A px value a rule sets, read from the stylesheet: the numbers the pieces are drawn at. */
function px(selector: string, property: string): number {
  const rule = RULES.find((one) => one.selector === selector);
  expect(rule, selector).toBeDefined();
  const found = new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`).exec(rule!.body);
  expect(found, `${selector} { ${property} }`).not.toBeNull();
  return Number(found![1]);
}

describe('the kit keeps the wall\'s rules', () => {
  test('every control is at least 64 by 64 px, from the stylesheet\'s own numbers', () => {
    const columns = (px('.wall-kit-keyboard', 'width') - 19 * px('.wall-kit-keyboard', 'column-gap')) / 20;
    const keyWidth = 2 * columns + px('.wall-kit-keyboard', 'column-gap');
    const tileWidth = (px('.wall-kit-days', 'width') - 6 * 14) / 7;
    const sizes: [string, number, number][] = [
      ['keyboard key', keyWidth, px('.wall-kit-key', 'height')],
      ['pad key', 200, px('.wall-kit-pad-key', 'height')],
      ['bar button', px('.wall-kit-bar-btn', 'min-width'), px('.wall-kit-bar-btn', 'height')],
      ['day tile', tileWidth, 246],
      ['hour', px('.wall-kit-hour', 'width'), px('.wall-kit-hour', 'height')],
      ['length', px('.wall-kit-chip', 'min-width'), px('.wall-kit-chip', 'height')],
      ['quarter hour', 236, px('.wall-kit-chip.is-big', 'height')],
      ['all day', 562, px('.wall-kit-all-day', 'height')],
    ];
    for (const [name, width, height] of sizes) {
      expect(width, `${name} width`).toBeGreaterThanOrEqual(64);
      expect(height, `${name} height`).toBeGreaterThanOrEqual(64);
    }
    expect(CSS).toContain('grid-template-columns: repeat(3, 200px)');
    expect(CSS).toContain('grid-auto-rows: 246px; gap: 22px 14px');
    expect(CSS).toContain('grid-template-columns: repeat(2, 236px)');
    expect(px('.wall-kit-key', 'height')).toBe(116);
  });

  test('each piece keeps to the box it names, so none can cover the field above it', () => {
    expect([px('.wall-kit-keyboard', 'width'), px('.wall-kit-keyboard', 'height')]).toEqual([KEYBOARD_BOX.width, KEYBOARD_BOX.height]);
    expect(KEYBOARD_BOX.height).toBe(4 * px('.wall-kit-key', 'height') + 3 * px('.wall-kit-keyboard', 'row-gap'));
    expect([px('.wall-kit-pad', 'width'), px('.wall-kit-pad', 'height')]).toEqual([NUMBER_PAD_BOX.width, NUMBER_PAD_BOX.height]);
    expect([px('.wall-kit-days', 'width'), px('.wall-kit-days', 'height')]).toEqual([DAY_PICKER_BOX.width, DAY_PICKER_BOX.height]);
    expect([px('.wall-kit-time', 'width'), px('.wall-kit-time', 'height')]).toEqual([TIME_PICKER_BOX.width, TIME_PICKER_BOX.height]);
    // The day picker's rows and the clock face fit their boxes.
    expect(px('.wall-kit-days-head', 'height') + 12 + 34 + 26 + 2 * 246 + 22).toBeLessThanOrEqual(DAY_PICKER_BOX.height);
    expect(px('.wall-kit-dial', 'top') + px('.wall-kit-dial', 'height')).toBeLessThanOrEqual(TIME_PICKER_BOX.height);
    expect(HOUR_RADIUS + px('.wall-kit-hour', 'width') / 2).toBeLessThanOrEqual(px('.wall-kit-dial', 'width') / 2 - px('.wall-kit-dial', 'padding'));
    // None is a layer: nothing fixed, and a stacking order only inside the clock face.
    expect(CSS).not.toMatch(/position\s*:\s*fixed/);
    for (const block of ['.wall-kit-keyboard', '.wall-kit-pad', '.wall-kit-days', '.wall-kit-time']) expect(RULES.find((one) => one.selector === block)!.body).toMatch(/position: relative/);
    expect(RULES.filter((one) => /z-index/.test(one.body)).map((one) => one.selector)).toEqual(['.wall-kit-hour', '.wall-kit-hand', '.wall-kit-cap']);
  });

  test('touch only: nothing reacts to a hover, and no press moves a control', () => {
    expect(RULES.length, 'the kit stylesheet was read').toBeGreaterThan(40);
    expect(CSS).not.toMatch(/:hover/);
    expect(CSS).not.toMatch(/:active/);
  });

  test('the kit\'s files: one picture file, every mark drawn as a hidden line picture, and words the privacy guard allows', () => {
    const files = readdirSync(join(ROOT, KIT)).filter((name) => /\.(ts|tsx|css)$/.test(name));
    expect(files.sort()).toEqual(['DayPicker.tsx', 'KitIcon.tsx', 'KitPicture.tsx', 'Keyboard.tsx', 'NumberPad.tsx', 'TimePicker.tsx', 'keys.ts', 'kit.ts', 'pickers.ts', 'wall-kit.css'].sort());
    for (const name of files) {
      const text = source(`${KIT}/${name}`);
      // KitPicture.tsx is the one place a painted kit picture is drawn (test/wall-memories.test.tsx names it);
      // the keyboard, the pickers and their marks draw none.
      if (name === 'KitPicture.tsx') expect(text.match(/<img\b/g), name).toHaveLength(1);
      else expect(text, `${name} draws an <img>`).not.toMatch(/<img\b/);
      // test/cycle-client.test.ts fails the eagerly loaded build on these; a lane that mounts the kit eagerly must not trip it.
      expect(text, `${name} holds a guarded word`).not.toMatch(name.endsWith('.css') ? /cycle|period|pms/i : /Luteal|Follicular|PMS|Ovulation|period week|\bcycle\b/i);
    }
    expect(source(`${KIT}/KitIcon.tsx`)).toContain('aria-hidden="true"');
    expect(source(`${KIT}/KitIcon.tsx`)).toContain('focusable="false"');
    expect(CSS).toMatch(/\.wall-kit-icon \{[^}]*pointer-events: none/);
  });
});
