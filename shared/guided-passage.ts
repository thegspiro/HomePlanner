/** Browser-safe, deterministic curriculum. No storage, clocks or server imports. */
export type PassageToken = { text: string; word: number | null };
export type GuidedTarget = {
  key: string;
  kind: 'word' | 'phrase';
  chunk: number;
  /** Half-open WORD positions, never character offsets or token-array positions. */
  start: number;
  end: number;
};
export type GuidedChunk = { index: number; start: number; end: number };
export type PassagePlan = {
  version: 1;
  /** Collision-free identity; punctuation and letter case are not identity. */
  wordSequence: string;
  /** FNV-1a 64-bit over the UTF-8 word sequence; compare wordSequence for identity. */
  digest: string;
  tokens: PassageToken[];
  words: string[];
  chunks: GuidedChunk[];
  targets: GuidedTarget[];
};

const STOP = new Set((
  'a an and are as at be been being but by did do for from had has have he her him his i if in is it its ' +
  'let me my no not o of on or our shall she so than that the their them then there these they this ' +
  'those to us was we were what when which who will with you your yours am'
).split(' '));

// Apostrophes and hyphens inside a word belong to that word; adjacent quotes,
// clause punctuation, dashes and all whitespace are separate literal tokens.
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
const normalize = (word: string) => word.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');

function wordDigest(sequence: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(sequence)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}

export function buildPassagePlan(text: string): PassagePlan {
  const tokens: PassageToken[] = [];
  const words: string[] = [];
  const clauseEnds: number[] = [];
  let offset = 0;
  for (const match of text.matchAll(WORD)) {
    const literal = text.slice(offset, match.index);
    if (literal) tokens.push({ text: literal, word: null });
    if (words.length && /[,;:.!?—–]|--/u.test(literal)) clauseEnds.push(words.length);
    tokens.push({ text: match[0], word: words.length });
    words.push(normalize(match[0]));
    offset = match.index! + match[0].length;
  }
  if (offset < text.length) tokens.push({ text: text.slice(offset), word: null });
  const wordSequence = JSON.stringify(words);
  const digest = wordDigest(wordSequence);

  // Start at clauses, merge singleton stubs before splitting long runs. A tail
  // of eight splits 6+2 rather than 7+1. Only an entire one-word passage gets 1.
  const runs: { start: number; end: number }[] = [];
  let start = 0;
  for (const end of [...clauseEnds, words.length]) {
    if (end > start) runs.push({ start, end });
    start = end;
  }
  for (let i = 0; i < runs.length && runs.length > 1;) {
    if (runs[i].end - runs[i].start !== 1) { i++; continue; }
    if (i > 0) {
      runs[i - 1].end = runs[i].end;
      runs.splice(i, 1);
    } else {
      runs[1].start = runs[0].start;
      runs.splice(0, 1);
    }
  }
  const chunks: GuidedChunk[] = [];
  for (const run of runs) {
    for (let pos = run.start; pos < run.end;) {
      const remaining = run.end - pos;
      const length = remaining === 8 ? 6 : Math.min(7, remaining);
      chunks.push({ index: chunks.length, start: pos, end: pos + length });
      pos += length;
    }
  }

  const targets: GuidedTarget[] = [];
  const occurrences = new Map<string, number>();
  const add = (chunk: number, kind: GuidedTarget['kind'], start: number, end: number) => {
    // Identity belongs to this target's words, never its passage or position.
    // Repeated identical spans remain separate pieces of practice.
    const span = JSON.stringify([kind, words.slice(start, end)]);
    const occurrence = occurrences.get(span) ?? 0;
    occurrences.set(span, occurrence + 1);
    targets.push({ key: `g2:${kind}:${wordDigest(span)}:${occurrence}`, kind, chunk, start, end });
  };
  for (const chunk of chunks) {
    const length = chunk.end - chunk.start;
    if (length >= 3) {
      const ranked = Array.from({ length }, (_, i) => chunk.start + i).sort((a, b) =>
        Number(STOP.has(words[a])) - Number(STOP.has(words[b])) ||
        [...words[b]].length - [...words[a]].length || a - b);
      // Two single-word targets before the phrase; only one is open at a time.
      for (const index of ranked.slice(0, 2)) add(chunk.index, 'word', index, index + 1);
    }
    add(chunk.index, 'phrase', chunk.start, chunk.end);
  }
  return { version: 1, wordSequence, digest, tokens, words, chunks, targets };
}

/** Replace lexical words only. Surrounding punctuation and spacing stay literal. */
export function renderTarget(c: PassagePlan, key: string, mode: 'blank' | 'letters' | 'answer'): string {
  const target = c.targets.find(t => t.key === key);
  if (!target) throw new Error('unknown guided target');
  return c.tokens.map(token => {
    if (mode === 'answer' || token.word === null || token.word < target.start || token.word >= target.end) return token.text;
    return mode === 'letters' ? `${[...token.text][0]}____` : '____';
  }).join('');
}
