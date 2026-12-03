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

function keyOf(input: LexiconInput): string {
  const b = input.branding ?? {};
  return JSON.stringify([input.theme ?? null, b.houseName ?? null, b.dailyTitle ?? null, b.coinName ?? null]);
}

export function words(): Words {
  return current;
}

export function setWords(input: LexiconInput): void {
  const key = keyOf(input);
  if (key === currentKey) return;
  currentKey = key;
  current = lexicon(input);
  // index.html ships the default name; the tab follows the house once it is known.
  if (typeof document !== 'undefined') document.title = current.house.name;
}
