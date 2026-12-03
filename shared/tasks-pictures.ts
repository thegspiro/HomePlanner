/**
 * A task's picture (run ISA wall-kit F8: ISC-70, ISC-71, ISC-72, ISC-120).
 *
 * A task stores one key of the wall's painted task set (`client/public/wall/kit/task/<key>.svg`,
 * named in `client/src/wall/kit/kit.ts`), never a glyph: the Pi that draws the kitchen wall has no
 * emoji font. `any` is the painted fallback, "a list with ticks and a star".
 *
 * Before the painted set a task stored a glyph from the list below (`was`). Those rows are not
 * rewritten: what a stored value draws is decided here, on every read, by `taskPicture`:
 *   - a key of the set draws itself;
 *   - a glyph of the old set draws its key (the old generic glyph, and an empty value, draw the
 *     keyword pick of the task's name, as a new task would);
 *   - anything else (a parent once typed her own emoji) draws the painted fallback, `any`.
 * A write stores a key, always (`taskPictureToStore`): a key as it is, an old glyph as its key,
 * anything else as the keyword pick of the name.
 *
 * The words are generic house words, matched in order, first match wins. They hold no one's name and
 * no family's own task text. `test/tasks-pictures.test.ts` holds this list to the kit's task group.
 */

/** Every key of the painted task set, in the kit's order; `any` is the fallback. */
export const TASK_PICTURE_KEYS = [
  'bed', 'teeth', 'kitchen', 'dishes', 'bathroom', 'laundry', 'book', 'piano', 'plants', 'toys', 'shoes', 'broom',
  'dogs', 'dressed', 'hair', 'school', 'table', 'fold', 'bath', 'wipe', 'trash', 'any',
] as const;
export type TaskPictureKey = (typeof TASK_PICTURE_KEYS)[number];
export const TASK_PICTURE_FALLBACK: TaskPictureKey = 'any';

type TaskPictureWords = { key: Exclude<TaskPictureKey, 'any'>; words: RegExp; was?: string };

/** The keyword pick, in the order it is tried. `was`: the glyph this key stood for before the painted set. */
export const TASK_PICTURES: readonly TaskPictureWords[] = [
  { key: 'dogs', words: /\b(dogs?|pupp(y|ies)|pets?|cats?|kitten)\b/i },
  { key: 'teeth', words: /teeth|tooth|floss/i, was: '🪥' },
  { key: 'hair', words: /\bhair\b|\bcomb\b/i },
  { key: 'bathroom', words: /bathroom|toilet|restroom|potty/i, was: '🚽' },
  { key: 'bath', words: /\bbath(e|s|time)?\b|shower/i },
  { key: 'fold', words: /\bfold/i },
  { key: 'dressed', words: /\bdress(ed)?\b|get ready|pajamas?|pyjamas?/i },
  { key: 'laundry', words: /laundry|clothes|towels?|hamper/i, was: '🧺' },
  { key: 'bed', words: /\bbeds?\b|bedrooms?/i, was: '🛏️' },
  { key: 'piano', words: /piano|music|violin|guitar|instrument|\bsing/i, was: '🎹' },
  { key: 'school', words: /school|homework|\bmath|spelling|lessons?|study|worksheet/i },
  { key: 'book', words: /\bread|books?|library|bible|scripture/i, was: '📖' },
  { key: 'table', words: /table|dining/i },
  { key: 'dishes', words: /dish|plates?|wash up/i, was: '🍽️' },
  { key: 'kitchen', words: /kitchen|\bcook|pantry|counters?/i, was: '🍳' },
  { key: 'wipe', words: /\bwipe|spray|\bdust|windows?|mirrors?/i },
  { key: 'trash', words: /trash|rubbish|garbage|\bbins?\b/i },
  { key: 'plants', words: /plants?|garden|yard|flowers?|\bweed/i, was: '🪴' },
  { key: 'toys', words: /\btoys?\b|lego|blocks|playroom|\btidy/i, was: '🧸' },
  { key: 'shoes', words: /shoes?|boots|coats?/i, was: '👟' },
  { key: 'broom', words: /zones?\b|sweep|broom|vacuum|\bmop|\bhall|porch|stairs|floors?|rooms?\b/i, was: '🧹' },
];

/** The old set's generic glyph: it stood for "no picture matched", so it draws the keyword pick of the name. */
const WAS_GENERIC = '📝';
/** A glyph compared without its emoji presentation selector, so "🛏" and "🛏️" are one glyph. */
const bare = (glyph: string) => glyph.replace(/️/g, '');

export function isTaskPicture(value: unknown): value is TaskPictureKey {
  return typeof value === 'string' && (TASK_PICTURE_KEYS as readonly string[]).includes(value);
}

/** The keyword pick for a task's name: the first key whose words it holds, else the painted fallback. */
export function pictureFor(name: string): TaskPictureKey {
  return TASK_PICTURES.find((p) => p.words.test(name))?.key ?? TASK_PICTURE_FALLBACK;
}

/** The key an old glyph stood for, if it was one of the old set's. */
function wasKey(stored: string): TaskPictureKey | null {
  const glyph = bare(stored);
  return TASK_PICTURES.find((p) => p.was !== undefined && bare(p.was) === glyph)?.key ?? null;
}

/** The picture a task's stored value draws (see the head of this file). */
export function taskPicture(stored: string | null | undefined, name = ''): TaskPictureKey {
  if (isTaskPicture(stored)) return stored;
  const value = (stored ?? '').trim();
  if (value === '' || bare(value) === bare(WAS_GENERIC)) return pictureFor(name);
  return wasKey(value) ?? TASK_PICTURE_FALLBACK;
}

/** What a write stores: always a key of the set. */
export function taskPictureToStore(input: string | null | undefined, name: string): TaskPictureKey {
  if (isTaskPicture(input)) return input;
  const value = (input ?? '').trim();
  return (value && wasKey(value)) || pictureFor(name);
}
