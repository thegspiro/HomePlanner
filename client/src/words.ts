import { DEFAULT_THEME, lexicon, type LexiconInput, type ThemeId, type Words } from '../../shared/lexicon.ts';
import { SHIPPED_MEMORY, type MemoryWords } from '../../shared/memory.ts';

/**
 * The house's words on this screen (see shared/lexicon.ts). `/api/session` and
 * `/api/panel` carry the branding; `api.ts` hands it here as each one lands.
 * Until then the words are the stamped theme's defaults, and in any test that
 * never sets them, the shipped ones.
 *
 * Read `words()` at render or display time, never at module load. The shell
 * repaints when the session lands (App's setBranding) and the wall when its
 * panel payload does, both after api.ts has called `setWords`.
 */

/**
 * The theme the server stamped on the document, for the words before any answer lands (the sign-in page, and a first
 * paint): the Shire is only ever worn by the Middle-earth theme. A name the household chose arrives with the session.
 */
export function stampedTheme(word: string | undefined): ThemeId {
  return word?.startsWith('shire-') ? 'middle-earth' : DEFAULT_THEME;
}

const firstTheme = stampedTheme(typeof document === 'undefined' ? undefined : document.documentElement?.dataset?.theme);
let current: Words = lexicon({ theme: firstTheme });
let currentKey = keyOf({ theme: firstTheme });
if (firstTheme !== DEFAULT_THEME) document.title = current.house.name;
let withoutKids = false;

function keyOf(input: LexiconInput): string {
  const b = input.branding ?? {};
  return JSON.stringify([input.theme ?? null, b.houseName ?? null, b.dailyTitle ?? null, b.coinName ?? null]);
}

export function words(): Words {
  return current;
}

/** Whether the house's kids switch is off, from the same session and panel reads. */
export function kidsOff(): boolean {
  return withoutKids;
}

/** What a screen says with children in the house, and what it says while the kids switch is off. */
export function byKids(withKids: string, without: string): string {
  return withoutKids ? without : withKids;
}

/** The switch alone, from a read that carries no branding: the wall's, where nobody is signed in. */
export function setKids(kids: 'on' | 'off' | null | undefined): void {
  withoutKids = kids === 'off';
}

let memory: MemoryWords = SHIPPED_MEMORY;

/** What the house memorizes now (shared/memory.ts), from the same reads. An answer that says nothing means Bible verses. */
export function memoryWords(): MemoryWords {
  return memory;
}

export function setMemory(words: MemoryWords | null | undefined): void {
  memory = words ?? SHIPPED_MEMORY;
}

/** A label written for verses, said for what is memorized: "Your verses" is "Your lines". For fixed labels only, never for text somebody wrote. */
export function inMemoryWords(label: string, as: MemoryWords = memory): string {
  if (as.set === SHIPPED_MEMORY.set) return label;
  return label.replace(/\b(verses?)\b/gi, (found) => {
    const word = /s$/i.test(found) ? as.many : as.one;
    return found[0] === 'V' ? word[0]!.toUpperCase() + word.slice(1) : word;
  });
}

export function setWords(input: LexiconInput & { kids?: 'on' | 'off' | null }): void {
  setKids(input.kids);
  const key = keyOf(input);
  if (key === currentKey) return;
  currentKey = key;
  current = lexicon(input);
  // index.html ships the default name; the tab follows the house once it is known.
  if (typeof document !== 'undefined') document.title = current.house.name;
}
