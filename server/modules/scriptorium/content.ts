/**
 * Turning one shared note into the cards a person actually sees.
 *
 * The family already does progressive cloze blanking by hand in Anki — the same
 * passage masked at several different points. The extracted deck showed 128
 * cloze notes over 42 references, so this generates the same shape from the
 * verse text instead of asking anyone to author it twice.
 */
import { resolvePassage, type ResolvedPassage } from './esv.ts';
import {
  generateVerseNote,
  legacyMaskEligibleWordIndices as currentMaskEligibleWordIndices,
  mergeLadder,
  type VerseExtras,
} from './generate.ts';
import { legacyMaskEligibleWordIndices } from './generate-v1.ts';

/**
 * The note types the family can author.
 *
 * Validation lives here rather than in a SQL CHECK, because a CHECK on `kind`
 * costs a whole table rebuild every time a type is added — the constraint
 * belongs next to the code that knows what a type means.
 */
export const NOTE_KINDS = ['basic', 'basic_reversed', 'cloze', 'verse'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export function isNoteKind(s: unknown): s is NoteKind {
  return typeof s === 'string' && (NOTE_KINDS as readonly string[]).includes(s);
}

export type MediaSlot = { image?: string; audio?: string };
export type NoteMedia = { front?: MediaSlot; back?: MediaSlot };

export type NoteRow = {
  id: string;
  deck_id: string;
  kind: NoteKind;
  reference: string | null;
  text: string;
  prompt: string | null;
  masks: string | null; // JSON: number[][] for verse, number[] of ordinals for cloze
  tags?: string | null;
  media?: string | null; // JSON NoteMedia
  extras?: string | null; // JSON VerseExtras prepared by the Illuminator
  source: string | null;
  sort: number;
};

/** Four em dashes — reads as a ruled blank on a printed card. */
const BLANK = '————';

// ── authored cloze: real Anki syntax ─────────────────────────────────────────

/** `{{c1::hidden}}` or `{{c1::hidden::hint}}` — Anki's own notation. */
const CLOZE_RE = /\{\{c(\d+)::(.*?)(?:::(.*?))?\}\}/g;

export type ClozeDeletion = { ordinal: number; answer: string; hint?: string };

export function parseCloze(text: string): ClozeDeletion[] {
  const out: ClozeDeletion[] = [];
  for (const m of text.matchAll(CLOZE_RE)) {
    out.push({ ordinal: Number(m[1]), answer: m[2] ?? '', hint: m[3] || undefined });
  }
  return out;
}

/**
 * The distinct ordinals in a cloze note, sorted.
 *
 * One ordinal may legitimately appear several times — `{{c1::Peter}}` twice in
 * the same sentence is one card that hides both — so this deduplicates rather
 * than counting occurrences.
 */
export function clozeOrdinals(text: string): number[] {
  return [...new Set(parseCloze(text).map((c) => c.ordinal))].sort((a, b) => a - b);
}

/** Render a cloze note for one ordinal: that one hidden, the rest revealed. */
export function renderClozeText(
  text: string,
  hideOrdinal: number,
): { shown: string; hidden: string[] } {
  const hidden: string[] = [];
  const shown = text.replace(CLOZE_RE, (_all, ord: string, answer: string, hint?: string) => {
    if (Number(ord) !== hideOrdinal) return answer;
    hidden.push(answer);
    return hint ? `${BLANK} (${hint})` : BLANK;
  });
  return { shown, hidden };
}

/** Every deletion revealed — what the person sees after they turn the card. */
export function revealCloze(text: string): string {
  return text.replace(CLOZE_RE, (_a, _o, answer: string) => answer);
}

/**
 * Word indices eligible for meaningful verse blanks.
 *
 * Kept as the one eligibility seam for both the original mask picker and the
 * Illuminator's progressive ladders, so their definition of a content word
 * cannot drift apart.
 */
export const maskEligibleWordIndices = currentMaskEligibleWordIndices;

export function parseVerseMasks(
  value: string | null | undefined,
): number[][] {
  if (value === null || value === undefined) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('verse masks are invalid');
  }
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (mask) =>
        Array.isArray(mask) &&
        mask.every(
          (index) => Number.isInteger(index) && index >= 0,
        ),
    )
  ) {
    throw new Error('verse masks are invalid');
  }
  return parsed as number[][];
}

/**
 * Pick which words to blank. Deterministic: the same text always yields the
 * same masks, so re-seeding does not shuffle a child's cards underneath them.
 */
export function chooseMasks(text: string): number[][] {
  return mergeLadder(
    [],
    generateVerseNote({
      kind: 'ok',
      book: '',
      chapter: 0,
      canonical: '',
      verses: [{ n: 1, text }],
    }).masks,
  );
}

/** Restore codec for exports written before masks became durable data. */
export function chooseMasksV1(text: string): number[][] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 12) return [];

  const eligible = legacyMaskEligibleWordIndices(text);
  if (eligible.length < 3) return [];

  // Calibrated against the family's own deck: 128 cloze notes over 42
  // references is ~3 masks per passage, so aim there rather than at a number
  // I made up. Two is the floor — one blank is not "progressive" anything.
  const k = Math.min(5, Math.max(2, Math.ceil(eligible.length / 3)));
  const masks: number[][] = [];
  for (let n = 0; n < k; n++) {
    // Evenly spaced through the eligible words, biased off the very first word.
    const pos = Math.floor(((n + 0.5) / k) * eligible.length);
    masks.push([eligible[Math.min(pos, eligible.length - 1)]!]);
  }
  return masks;
}

/**
 * Which cards one note produces.
 *
 * This is the function that makes editing safe: it is recomputed on every save
 * and reconciled against what exists, so removing a `{{c3::…}}` drops exactly
 * that card and leaves c1 and c2 — and everybody's review state on them —
 * completely alone. (ISC-76)
 */
export function parseVerseExtras(
  value: unknown,
  passage: ResolvedPassage,
  storedMaskCount: number,
): VerseExtras | null {
  let parsed: unknown = value;
  try {
    if (typeof value === 'string') parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const candidate = parsed as Partial<VerseExtras>;
  if (
    !Array.isArray(candidate.fl) ||
    !candidate.fl.every(
      (item) =>
        item &&
        typeof item.label === 'string' &&
        item.label === `v${item.verse}` &&
        typeof item.letters === 'string' &&
        item.letters.length > 0 &&
        Number.isInteger(item.verse) &&
        item.verse > 0,
    ) ||
    new Set(candidate.fl.map((item) => item.verse)).size !== candidate.fl.length ||
    !Array.isArray(candidate.chain) ||
    !candidate.chain.every(
      (item) =>
        item &&
        Number.isInteger(item.from) &&
        item.from > 0 &&
        Number.isInteger(item.to) &&
        item.to > item.from &&
        typeof item.tail === 'string' &&
        item.tail.length > 0,
    ) ||
    new Set(candidate.chain.map((item) => item.from)).size !== candidate.chain.length ||
    !Array.isArray(candidate.scr) ||
    !candidate.scr.every(
      (item) =>
        item &&
        Number.isInteger(item.verse) &&
        item.verse > 0 &&
        Array.isArray(item.slips) &&
        item.slips.length >= 3 &&
        item.slips.every((slip) => typeof slip === 'string' && slip.length > 0),
    ) ||
    new Set(candidate.scr.map((item) => item.verse)).size !== candidate.scr.length ||
    (candidate.illum !== undefined && candidate.illum !== true) ||
    (candidate.omit !== undefined &&
      (!Array.isArray(candidate.omit) ||
        !candidate.omit.every((template) => typeof template === 'string') ||
        new Set(candidate.omit).size !== candidate.omit.length))
  ) {
    return null;
  }

  const generated = generateVerseNote(passage);
  if (!Number.isInteger(storedMaskCount) || storedMaskCount < 0) return null;
  const canonical = generated.extras;
  const canonicalFl = new Map(canonical.fl.map((item) => [item.verse, item]));
  const canonicalChain = new Map(
    canonical.chain.map((item) => [item.from, item]),
  );
  const canonicalScr = new Map(canonical.scr.map((item) => [item.verse, item]));
  const allowedTemplates = new Set([
    'ref2text',
    'text2ref',
    ...Array.from(
      { length: storedMaskCount },
      (_, index) => `cloze:${index + 1}`,
    ),
    ...canonical.fl.map((item) => `fl:${item.verse}`),
    ...canonical.chain.map((item) => `chain:${item.from}`),
    ...canonical.scr.map((item) => `scr:${item.verse}`),
    ...(candidate.illum ? ['illum'] : []),
  ]);
  if (
    !candidate.fl.every((item) => {
      const expected = canonicalFl.get(item.verse);
      return (
        expected?.label === item.label &&
        expected.letters === item.letters
      );
    }) ||
    !candidate.chain.every((item) => {
      const expected = canonicalChain.get(item.from);
      return (
        expected?.to === item.to &&
        expected.tail === item.tail
      );
    }) ||
    !candidate.scr.every((item) => {
      const expected = canonicalScr.get(item.verse);
      return (
        expected !== undefined &&
        expected.slips.length === item.slips.length &&
        expected.slips.every((slip, index) => slip === item.slips[index])
      );
    }) ||
    (candidate.omit?.some((template) => !allowedTemplates.has(template)) ?? false)
  ) {
    return null;
  }
  return candidate as VerseExtras;
}

type TemplateNote = Pick<NoteRow, 'kind' | 'masks' | 'text' | 'extras'> &
  {
    reference?: string | null;
    media?: string | NoteMedia | null;
  };

export function templatesFor(
  note: TemplateNote,
): string[] {
  switch (note.kind) {
    case 'basic':
      return ['basic'];
    case 'basic_reversed':
      return ['basic', 'basic_rev'];
    case 'cloze':
      return clozeOrdinals(note.text).map((n) => `cloze:${n}`);
    case 'verse': {
      const masks = parseVerseMasks(note.masks);
      const legacy = ['ref2text', 'text2ref', ...masks.map((_, i) => `cloze:${i + 1}`)];
      if (note.extras === null || note.extras === undefined) return legacy;
      const passage = exactPassage(note);
      if (!passage) return legacy;
      const extras = parseVerseExtras(note.extras, passage, masks.length);
      if (!extras) return legacy;
      const prepared = [
        ...legacy,
        ...extras.fl.map((item) => `fl:${item.verse}`),
        ...extras.chain.map((item) => `chain:${item.from}`),
        ...extras.scr.map((item) => `scr:${item.verse}`),
        ...(extras.illum && hasFrontImage(note.media) ? ['illum'] : []),
      ];
      const omitted = new Set(extras.omit ?? []);
      return prepared.filter((template) => !omitted.has(template));
    }
    default:
      return ['basic'];
  }
}

export type RenderedCard = {
  /** What the person is shown before they reveal. */
  prompt: string;
  /** The full truth, shown on reveal. */
  answer: string;
  /** Label above the prompt, e.g. the reference. */
  caption: string;
  /** For cloze: the words that were hidden, so the reveal can mark them. */
  hidden: string[];
  /**
   * `read` is the verse ladder's bottom rung and the only mode that asks
   * nothing: the passage whole, with one button. It is a MODE rather than a
   * card because no card exists for it — see `ladder-order.ts` — and because
   * the difference is what the screen must show: four grade buttons under a
   * question, one "Ready" under a reading.
   */
  mode: 'recall' | 'name' | 'cloze' | 'basic' | 'scramble' | 'read';
  /** Shuffled phrase occurrences, preserved exactly as generated. */
  slips?: string[];
  /** Shuffled indices listed in canonical verse order. */
  order?: number[];
  /** Attachments to show with the prompt and with the answer. */
  media: NoteMedia;
};

function mediaOf(note: NoteRow, flip = false): NoteMedia {
  let m: NoteMedia = {};
  try {
    m = note.media ? (JSON.parse(note.media) as NoteMedia) : {};
  } catch {
    m = {};
  }
  return flip ? { front: m.back, back: m.front } : m;
}

function exactPassage(
  note: Pick<NoteRow, 'kind' | 'text'> & { reference?: string | null },
): ResolvedPassage | null {
  if (note.kind !== 'verse' || !note.reference) return null;
  const passage = resolvePassage(note.reference);
  if (passage.kind === 'error') return null;
  return passage.verses.map((verse) => verse.text).join(' ') === note.text
    ? passage
    : null;
}

function hasFrontImage(
  media: string | NoteMedia | null | undefined,
): boolean {
  try {
    if (!media) return false;
    const parsed = typeof media === 'string'
      ? (JSON.parse(media) as NoteMedia)
      : media;
    return typeof parsed.front?.image === 'string' && parsed.front.image.length > 0;
  } catch {
    return false;
  }
}

function extrasForRender(
  note: NoteRow,
  passage: ResolvedPassage,
): VerseExtras | null {
  // queue.ts is deliberately on the byte wall and omits `extras` from its
  // selected NoteRow. Only that omission earns canonical reconstruction; a
  // present-but-invalid payload is rejected rather than silently blessed.
  if (note.extras === undefined) {
    return generateVerseNote(passage, hasFrontImage(note.media)).extras;
  }
  return parseVerseExtras(
    note.extras,
    passage,
    parseVerseMasks(note.masks).length,
  );
}

function missingExtra(note: NoteRow): RenderedCard {
  return {
    prompt: note.reference ?? '',
    answer: note.text,
    caption: note.reference ?? '',
    hidden: [],
    mode: 'recall',
    media: mediaOf(note),
  };
}

function disabledScramble(
  note: NoteRow,
  verse?: number,
  answer = note.text,
): RenderedCard {
  return {
    prompt: 'This scramble is unavailable.',
    answer,
    caption:
      typeof verse === 'number' && Number.isInteger(verse) && verse > 0
        ? `${note.reference ?? ''} · v${verse}`
        : note.reference ?? '',
    hidden: [],
    mode: 'scramble',
    media: mediaOf(note),
    slips: [],
    order: [],
  };
}

/**
 * Match phrase occurrences to their shuffled indices without using phrase text
 * as identity. Repeated phrases therefore keep two distinct positions.
 */
function canonicalScrambleOrder(
  source: string,
  slips: string[],
): number[] | null {
  const search = (
    cursor: number,
    remaining: number[],
    ordered: number[],
  ): number[] | null => {
    if (remaining.length === 0) {
      return cursor === source.length ? ordered : null;
    }
    for (const [position, slipIndex] of remaining.entries()) {
      const slip = slips[slipIndex];
      if (!slip || !source.startsWith(slip, cursor)) continue;
      const edge = cursor + slip.length;
      if (edge < source.length && source[edge] !== ' ') continue;
      const found = search(
        edge < source.length ? edge + 1 : edge,
        [
          ...remaining.slice(0, position),
          ...remaining.slice(position + 1),
        ],
        [...ordered, slipIndex],
      );
      if (found) return found;
    }
    return null;
  };

  return search(0, slips.map((_, index) => index), []);
}

/** The read-through: the passage whole, nothing hidden, nothing asked. */
export const READ_TEMPLATE = 'read';

export function renderCard(note: NoteRow, template: string): RenderedCard {
  if (template === READ_TEMPLATE) {
    return {
      prompt: note.text,
      answer: note.text,
      caption: note.reference ?? '',
      hidden: [],
      mode: 'read',
      media: mediaOf(note),
    };
  }

  if (template === 'basic') {
    return {
      prompt: note.prompt ?? '',
      answer: note.text,
      caption: note.reference ?? '',
      hidden: [],
      mode: 'basic',
      media: mediaOf(note),
    };
  }

  // The reverse of a basic card swaps the fields — and must swap the media with
  // them, or the picture that belongs to the answer appears on the prompt and
  // gives it away.
  if (template === 'basic_rev') {
    return {
      prompt: note.text,
      answer: note.prompt ?? '',
      caption: note.reference ?? '',
      hidden: [],
      mode: 'basic',
      media: mediaOf(note, true),
    };
  }

  if (note.kind === 'cloze' && template.startsWith('cloze:')) {
    const ordinal = Number(template.split(':')[1]);
    const { shown, hidden } = renderClozeText(note.text, ordinal);
    return {
      prompt: shown,
      answer: revealCloze(note.text),
      caption: note.reference ?? '',
      hidden,
      mode: 'cloze',
      media: mediaOf(note),
    };
  }

  if (template === 'ref2text') {
    return {
      prompt: note.reference ?? '',
      answer: note.text,
      caption: note.reference ?? '',
      hidden: [],
      mode: 'recall',
      media: mediaOf(note),
    };
  }
  if (template === 'text2ref') {
    return {
      prompt: note.text,
      answer: note.reference ?? '',
      caption: 'which passage is this?',
      hidden: [],
      mode: 'name',
      media: mediaOf(note, true),
    };
  }

  if (template === 'illum') {
    const passage = exactPassage(note);
    if (!passage) return missingExtra(note);
    const extras = extrasForRender(note, passage);
    if (!extras?.illum || !hasFrontImage(note.media)) return missingExtra(note);
    return {
      prompt: 'Look at the picture — recite the verse.',
      answer: note.text,
      caption: note.reference ?? '',
      hidden: [],
      mode: 'recall',
      media: mediaOf(note),
    };
  }

  if (template.startsWith('scr:')) {
    const verseText = template.slice(4);
    const verse = Number(verseText);
    const passage = exactPassage(note);
    if (
      !/^\d+$/.test(verseText) ||
      !passage ||
      !Number.isInteger(verse) ||
      verse < 1
    ) {
      return disabledScramble(note, verse);
    }
    const source = passage.verses.find((candidate) => candidate.n === verse);
    if (!source) return disabledScramble(note, verse);
    const extras = extrasForRender(note, passage);
    const item = extras?.scr.find((candidate) => candidate.verse === verse);
    if (!item) return disabledScramble(note, verse, source.text);
    const order = canonicalScrambleOrder(source.text, item.slips);
    if (!order) return disabledScramble(note, verse, source.text);
    return {
      prompt: 'Put the slips in order.',
      answer: source.text,
      caption: `${note.reference ?? ''} · v${item.verse}`,
      hidden: [],
      mode: 'scramble',
      media: mediaOf(note),
      slips: [...item.slips],
      order,
    };
  }

  const extraKind = template.split(':')[0];
  if (extraKind === 'fl' || extraKind === 'chain') {
    const verse = Number(template.split(':')[1]);
    const passage = exactPassage(note);
    if (!passage || !Number.isInteger(verse)) return missingExtra(note);
    const extras = extrasForRender(note, passage);
    if (!extras) return missingExtra(note);

    if (extraKind === 'fl') {
      const item = extras.fl.find((candidate) => candidate.verse === verse);
      const source = passage.verses.find((candidate) => candidate.n === verse);
      if (!item || !source) return missingExtra(note);
      return {
        prompt: item.letters,
        answer: source.text,
        caption: `${note.reference ?? ''} · ${item.label}`,
        hidden: [],
        mode: 'cloze',
        media: mediaOf(note),
      };
    }

    if (extraKind === 'chain') {
      const item = extras.chain.find((candidate) => candidate.from === verse);
      const target = passage.verses.find((candidate) => candidate.n === item?.to);
      if (!item || !target) return missingExtra(note);
      return {
        prompt: `${item.tail}\nSay the next verse.`,
        answer: target.text,
        caption: `${note.reference ?? ''} · v${item.from} → v${item.to}`,
        hidden: [],
        mode: 'basic',
        media: mediaOf(note),
      };
    }
  }

  const n = Number(template.split(':')[1]);
  const masks: number[][] = note.masks ? JSON.parse(note.masks) : [];
  const mask = masks[n - 1] ?? [];
  const words = note.text.split(/\s+/);
  const gaps = note.text.match(/\s+/g) ?? [];
  const hidden: string[] = [];
  const blanked = words.map((w, i) => {
    if (!mask.includes(i)) return w;
    hidden.push(w);
    // Keep trailing punctuation visible so the sentence still scans.
    const tail = w.match(/[^\p{L}\p{N}'-]+$/u)?.[0] ?? '';
    return BLANK + tail;
  });

  return {
    // The stored mask indexes belong to `words`, including an empty first
    // element after leading whitespace. Rejoin with the original gaps only
    // after those indexes have been applied.
    prompt: blanked.map((word, index) => (index ? gaps[index - 1] : '') + word).join(''),
    answer: note.text,
    caption: note.reference ?? '',
    hidden,
    mode: 'cloze',
    media: mediaOf(note),
  };
}
