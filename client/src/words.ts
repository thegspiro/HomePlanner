import { lexicon, type LexiconInput, type Words } from '../../shared/lexicon.ts';

/**
 * The house's words on this screen (see shared/lexicon.ts). `/api/session` and
 * `/api/panel` carry the branding; `api.ts` hands it here as each one lands.
 * Until then, and in any test that never sets it, the words are the shipped
 * defaults, so a first paint and a bare render read exactly as before.
 *
 * Read `words()` at render or display time, never at module load. The shell
 * repaints when the session lands (App's setBranding) and the wall when its
 * panel payload does, both after api.ts has called `setWords`.
 */

let current: Words = lexicon();
let currentKey = keyOf({});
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

export function setWords(input: LexiconInput & { kids?: 'on' | 'off' | null }): void {
  setKids(input.kids);
  const key = keyOf(input);
  if (key === currentKey) return;
  currentKey = key;
  current = lexicon(input);
  // index.html ships the default name; the tab follows the house once it is known.
  if (typeof document !== 'undefined') document.title = current.house.name;
}
