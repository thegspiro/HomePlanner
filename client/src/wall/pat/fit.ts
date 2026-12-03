/**
 * Her answer on the card (ISC-54, ISC-55): the mockup's 48 px when it fits,
 * stepping down to a 30 px floor, and past that cut at a word with an
 * ellipsis (inside the first word when that alone is too long, ISC-166).
 * Only the words on the screen are cut; she speaks all of it.
 *
 * `fits` is the real measure in the browser (the card's hidden twin of the
 * answer box) and a fake one in tests.
 */
export const PAT_ANSWER_SIZES = [48, 46, 44, 42, 40, 38, 36, 34, 32, 30] as const;
export const PAT_ANSWER_FLOOR = 30;
export const PAT_ELLIPSIS = '…';

export interface PatAnswerFit {
  size: number;
  text: string;
}

export function fitAnswer(text: string, fits: (size: number, text: string) => boolean): PatAnswerFit {
  for (const size of PAT_ANSWER_SIZES) {
    if (fits(size, text)) return { size, text };
  }
  const fitsFloor = (candidate: string) => fits(PAT_ANSWER_FLOOR, candidate);
  const words = text.split(' ').filter(Boolean);
  // The longest run of whole words that fits at the floor with the ellipsis after it; a first word
  // too long for the box alone is cut inside itself, between characters, so the ellipsis is on the card.
  const first = Array.from(words[0] ?? '');
  const best =
    longest(words.length, (n) => trimEnd(words.slice(0, n).join(' ')) + PAT_ELLIPSIS, fitsFloor) ??
    longest(first.length, (n) => trimEnd(first.slice(0, n).join('')) + PAT_ELLIPSIS, fitsFloor) ??
    PAT_ELLIPSIS;
  return { size: PAT_ANSWER_FLOOR, text: best };
}

/** The candidate for the largest n in 1..count that fits, or null when none does. */
function longest(count: number, candidate: (n: number) => string, ok: (text: string) => boolean): string | null {
  let lo = 1;
  let hi = count;
  let best: string | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const text = candidate(mid);
    if (ok(text)) {
      best = text;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function trimEnd(s: string): string {
  return s.replace(/[\s,;:.!?—–-]+$/u, '');
}
