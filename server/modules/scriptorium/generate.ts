import type { ResolvedPassage } from './esv.ts';

export type FirstLettersExtra = {
  label: string;
  letters: string;
  verse: number;
};

export type ChainExtra = {
  from: number;
  to: number;
  tail: string;
};

export type ScrambleExtra = {
  verse: number;
  slips: string[];
};

export type VerseExtras = {
  fl: FirstLettersExtra[];
  chain: ChainExtra[];
  scr: ScrambleExtra[];
  illum?: true;
  /**
   * Templates deliberately set aside at the Illuminator desk.
   *
   * Keeping the omission beside the prepared payload lets one shared verse
   * note still produce the approved subset of cards. It also preserves stable
   * cloze ordinals: removing rung 2 from the masks array would silently rename
   * every later card and destroy the identity the review state hangs from.
   */
  omit?: string[];
};

export type GeneratedVerseNote = {
  kind: 'verse';
  reference: string;
  text: string;
  masks: number[][];
  extras: VerseExtras;
};

function indexSetKey(rung: number[]): string {
  return [...new Set(rung)].sort((a, b) => a - b).join(',');
}

/** Preserve every stored rung while appending only genuinely new index sets. */
export function mergeLadder(
  stored: number[][],
  generated: number[][],
): number[][] {
  const represented = new Set(stored.map(indexSetKey));
  return [
    ...stored,
    ...generated.filter((rung) => {
      const key = indexSetKey(rung);
      if (represented.has(key)) return false;
      represented.add(key);
      return true;
    }),
  ];
}

const tokenWords = (text: string): string[] => text.split(/\s+/).filter(Boolean);

/** Words too common to make a useful first-choice blank. */
const STOP = new Set(
  ('a an and are as at be been but by did do for from had has have he her him his i if in is it its ' +
    'let me my no not o of on or our shall she so than that the their them then there these they this ' +
    'those to us was we were what when which who will with you your yours us am been being')
    .split(' '),
);

const lexicalWord = (token: string): string =>
  token.replace(/[^\p{L}\p{N}'-]/gu, '').toLowerCase();

/**
 * The original auto-cloze eligibility rule, exported so old and new callers
 * share one definition without a module cycle.
 */
export function legacyMaskEligibleWordIndices(text: string): number[] {
  const eligible: number[] = [];
  tokenWords(text).forEach((token, index) => {
    const normalized = lexicalWord(token);
    if (normalized.length >= 4 && !STOP.has(normalized)) eligible.push(index);
  });
  return eligible;
}

/** Every lexical position a designed ladder may eventually hide. */
export function progressiveMaskEligibleWordIndices(text: string): number[] {
  const tokens = tokenWords(text);
  return tokens.flatMap((token, index) =>
    lexicalWord(token).length > 0 ? [index] : [],
  );
}

/**
 * A deterministic order whose prefixes stay spread across the verse.
 *
 * Each next position is the one furthest from every position already chosen.
 * Ties go left, making every rung reproducible without consulting any ambient
 * clock or random source.
 */
function spreadOrder(length: number): number[] {
  if (length === 0) return [];
  const chosen = [Math.floor((length - 1) / 2)];
  while (chosen.length < length) {
    let best = -1;
    let bestDistance = -1;
    for (let candidate = 0; candidate < length; candidate++) {
      if (chosen.includes(candidate)) continue;
      const distance = Math.min(
        ...chosen.map((position) => Math.abs(candidate - position)),
      );
      if (distance > bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
    }
    chosen.push(best);
  }
  return chosen;
}

function spread(indices: number[]): number[] {
  return spreadOrder(indices.length).map((position) => indices[position]!);
}

/**
 * Content words lead the ladder; function words join only as the masks grow.
 * Each group is spread independently so every prefix remains deterministic.
 */
function maskPriority(text: string, eligible: number[]): number[] {
  const preferred = new Set(legacyMaskEligibleWordIndices(text));
  return [
    ...spread(eligible.filter((index) => preferred.has(index))),
    ...spread(eligible.filter((index) => !preferred.has(index))),
  ];
}

function trim<T>(list: T[], budget: number): T[] {
  if (list.length <= budget) return list;
  if (budget <= 2) return [list[0]!, list.at(-1)!];

  const middle = list.slice(1, -1);
  return [
    list[0]!,
    ...Array.from(
      { length: budget - 2 },
      (_, index) => middle[Math.floor((index * middle.length) / (budget - 2))]!,
    ),
    list.at(-1)!,
  ];
}

function ladder(text: string, globalOffset: number): number[][] {
  const wordCount = tokenWords(text).length;
  const eligible = progressiveMaskEligibleWordIndices(text);
  if (eligible.length < 2) return [];

  const cap = Math.min(4, eligible.length, wordCount - 1);
  const counted = Array.from({ length: cap }, (_, index) => index + 1);
  const chunks = [0.25, 0.5, 0.8]
    .map((fraction) => Math.round(wordCount * fraction))
    .map((size) => Math.min(wordCount - 1, Math.max(1, size)))
    .filter((size) => size > cap);
  const chunkSizes = [...new Set(chunks)].sort((a, b) => a - b);
  const budget = Math.min(8, Math.max(2, Math.ceil(wordCount / 3)));
  let sizes = trim([...counted, ...chunkSizes], budget);
  if (sizes.length < 2 && eligible.length >= 2) sizes = [1, eligible.length];

  const priority = maskPriority(text, eligible);
  const seen = new Set<string>();
  return sizes.flatMap((size) => {
    const local =
      size <= cap
        ? priority.slice(0, size)
        : Array.from({ length: size }, (_, index) => wordCount - size + index);
    const rung = [...new Set(local)]
      .map((position) => position + globalOffset)
      .sort((a, b) => a - b);
    const key = rung.join(',');
    if (rung.length === 0 || seen.has(key)) return [];
    seen.add(key);
    return [rung];
  });
}

function firstLetter(token: string): string {
  const initial = token.match(/[\p{L}\p{N}]/u)?.[0];
  if (!initial) return token;
  const leading = token.match(/^[^\p{L}\p{N}]+/u)?.[0] ?? '';
  const trailing = token.match(/[^\p{L}\p{N}'-]+$/u)?.[0] ?? '';
  return `${leading}${initial}${trailing}`;
}

function firstLetters(text: string): string {
  return tokenWords(text).map(firstLetter).join(' ');
}

function phrases(text: string): string[] {
  // Keep every delimiter in one of the slips. These are scripture fragments,
  // not labels: a conjunction or comma dropped during preparation is lost
  // source text even if the answer still happens to contain the full verse.
  const conjunctions = new Set(['and', 'but', 'or', 'nor', 'for', 'so', 'yet']);
  const slips: string[] = [];
  let current: string[] = [];

  for (const token of tokenWords(text)) {
    if (current.length > 0 && conjunctions.has(lexicalWord(token))) {
      slips.push(current.join(' '));
      current = [];
    }
    current.push(token);

    // A comma inside a number (44,760) is not a phrase boundary. Only a comma
    // or semicolon followed by closing punctuation and then the token edge is.
    if (/[,;](?=[^\p{L}\p{N}]*$)/u.test(token)) {
      slips.push(current.join(' '));
      current = [];
    }
  }
  if (current.length) slips.push(current.join(' '));
  return slips;
}

function shuffled(slips: string[]): string[] | null {
  const ordered = [...slips].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (JSON.stringify(ordered) !== JSON.stringify(slips)) return ordered;

  const rotated = [...ordered.slice(1), ordered[0]!];
  return JSON.stringify(rotated) === JSON.stringify(slips) ? null : rotated;
}

/**
 * Build the complete deterministic verse note for an Illuminator draft.
 *
 * Scripture only ever comes from `ResolvedPassage`; this function transforms
 * it into learning aids but never writes or rewrites its words.
 */
export function generateVerseNote(
  passage: ResolvedPassage,
  illuminated = false,
): GeneratedVerseNote {
  const verseMasks: number[][] = [];
  let globalOffset = 0;
  for (const verse of passage.verses) {
    verseMasks.push(...ladder(verse.text, globalOffset));
    globalOffset += tokenWords(verse.text).length;
  }
  const masks = trim(verseMasks, 9);

  const extras: VerseExtras = {
    fl: passage.verses.map((verse) => ({
      label: `v${verse.n}`,
      letters: firstLetters(verse.text),
      verse: verse.n,
    })),
    chain: passage.verses.slice(0, -1).map((verse, index) => ({
      from: verse.n,
      to: passage.verses[index + 1]!.n,
      tail: tokenWords(verse.text).slice(-8).join(' '),
    })),
    scr: passage.verses.flatMap((verse) => {
      const original = phrases(verse.text);
      if (original.length < 3) return [];
      const slips = shuffled(original);
      return slips ? [{ verse: verse.n, slips }] : [];
    }),
  };
  if (illuminated) extras.illum = true;

  return {
    kind: 'verse',
    reference: passage.canonical,
    text: passage.verses.map((verse) => verse.text).join(' '),
    masks,
    extras,
  };
}
