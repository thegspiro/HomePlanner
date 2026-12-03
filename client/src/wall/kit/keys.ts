/**
 * What the wall's own keyboard and number pad do with a tap (run ISA
 * wall-kit ISC-61, ISC-119): pure rules, so the screens that
 * draw them (Keyboard.tsx, NumberPad.tsx) hold no logic of their own and these
 * can be proved without a browser. The wall is a touch screen with no keyboard
 * attached; these are the only way to type on it.
 */

// ---------------------------------------------------------------- the keyboard

export type KeyLayer = 'letters' | 'symbols';

/** The three rows of each layer, as the approved mockup lays them (beats-5-add-event, the "What" step). */
export const KEY_ROWS: Readonly<Record<KeyLayer, readonly (readonly string[])[]>> = {
  letters: [
    ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
    ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
    ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
  ],
  symbols: [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['-', '/', ':', '(', ')', '&', '@', '"', '#'],
    ['?', '!', ';', '+', '=', '%', '*'],
  ],
};

/** The keys on the bottom row beside the space bar, the same in both layers. */
export const KEY_EXTRAS = [',', "'", '.'] as const;

/** What a key is called aloud, for a key that is a mark rather than a letter. */
export const KEY_NAMES: Readonly<Record<string, string>> = {
  ',': 'comma', "'": 'apostrophe', '.': 'dot', '-': 'dash', '/': 'slash', ':': 'colon', '(': 'open bracket', ')': 'close bracket',
  '&': 'and sign', '@': 'at sign', '"': 'quote', '#': 'number sign', '?': 'question mark', '!': 'exclamation mark', ';': 'semicolon',
  '+': 'plus', '=': 'equals', '%': 'percent', '*': 'star',
};

/** The most an event's title may hold, in letters: the mockup's limit. */
export const TYPE_MAX = 60;

export type KeyPress =
  | { kind: 'char'; char: string }
  | { kind: 'space' }
  | { kind: 'delete' }
  | { kind: 'shift' }
  | { kind: 'layer' };

/**
 * Shift as the keyboard holds it: `null` follows the text (a capital to start
 * and after a sentence ends), `true` or `false` is a tap on Shift that lasts
 * one letter.
 */
export type ShiftChoice = boolean | null;

export type KeyboardState = { value: string; shift: ShiftChoice; layer: KeyLayer };

/** How many letters the text holds, counting a character made of two code units once. */
export const letterCount = (value: string): number => Array.from(value).length;

/** A capital is due at the start and after a sentence ends with a space. */
export function capitalDue(value: string): boolean {
  return value === '' || /[.!?]\s$/.test(value);
}

/** Whether the next letter is a capital: a tap on Shift wins, otherwise the text decides. */
export function shiftOn(state: Pick<KeyboardState, 'value' | 'shift'>): boolean {
  return state.shift ?? capitalDue(state.value);
}

/** True once the text holds `max` letters: every key that adds a letter stops and says so. */
export const keyboardFull = (value: string, max = TYPE_MAX): boolean => letterCount(value) >= max;

/**
 * One tap. A letter takes Shift's capital and Shift goes back to following the
 * text; the space bar never starts the text or doubles a space; Delete takes
 * the last character whole; nothing is added once the text is full.
 */
export function pressKey(state: KeyboardState, key: KeyPress, max = TYPE_MAX): KeyboardState {
  const { value, layer } = state;
  switch (key.kind) {
    case 'shift': {
      const next = !shiftOn(state);
      return { value, layer, shift: next === capitalDue(value) ? null : next };
    }
    case 'layer':
      return { value, shift: state.shift, layer: layer === 'letters' ? 'symbols' : 'letters' };
    case 'delete':
      return { value: Array.from(value).slice(0, -1).join(''), layer, shift: null };
    case 'space':
      if (value === '' || /\s$/.test(value) || keyboardFull(value, max)) return state;
      return { value: `${value} `, layer, shift: state.shift === true ? true : null };
    case 'char': {
      if (keyboardFull(value, max) || key.char === '') return state;
      const isLetter = key.char.toLowerCase() !== key.char.toUpperCase();
      const char = layer === 'letters' && shiftOn(state) ? key.char.toUpperCase() : key.char;
      return { value: value + char, layer, shift: !isLetter && state.shift === true ? true : null };
    }
  }
}

// ---------------------------------------------------------------- the number pad

/** A PIN shows dots and is complete at its length; a number shows its digits and has no leading zero. */
export type PadKind = 'pin' | 'number';
export type PadKey = { kind: 'digit'; digit: string } | { kind: 'clear' } | { kind: 'back' };
export type PadRule = { kind: PadKind; length: number; max?: number };
/** Why a digit was not taken: the pad holds all it may, or the number would pass its most. */
export type PadRefusal = 'full' | 'over' | null;

/** A family PIN is four digits (the Tasks PIN pad's rule). */
export const PIN_LENGTH = 4;

/** The pad's keys, in the mockup's order: three rows of digits, then Clear, 0, Back. */
export const PAD_KEYS: readonly PadKey[] = [
  ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => ({ kind: 'digit', digit }) as const),
  { kind: 'clear' }, { kind: 'digit', digit: '0' }, { kind: 'back' },
];

export function pressPad(value: string, key: PadKey, rule: PadRule): { value: string; refused: PadRefusal } {
  if (key.kind === 'clear') return { value: '', refused: null };
  if (key.kind === 'back') return { value: value.slice(0, -1), refused: null };
  if (!/^\d$/.test(key.digit)) return { value, refused: null };
  if (value.length >= rule.length) return { value, refused: 'full' };
  const next = rule.kind === 'number' && value === '0' ? key.digit : value + key.digit;
  if (rule.kind === 'number' && rule.max !== undefined && Number(next) > rule.max) return { value, refused: 'over' };
  return { value: next, refused: null };
}

/** A PIN is complete at its length; a number never completes by itself (its screen has its own button). */
export const padComplete = (value: string, rule: PadRule): boolean => rule.kind === 'pin' && value.length === rule.length;

/** The refusal said in words, so a tap that did nothing never looks like a broken key. */
export function padRefusalWords(refused: PadRefusal, rule: PadRule): string | null {
  if (refused === 'over') return `The most is ${rule.max}.`;
  if (refused === 'full') return rule.kind === 'pin' ? `A PIN is ${rule.length} digits.` : `${rule.length} digits is the most.`;
  return null;
}

/** "2 of 4 digits": what the PIN's dots say in words. */
export const pinWords = (value: string, length: number): string => `${value.length} of ${length} digits`;
