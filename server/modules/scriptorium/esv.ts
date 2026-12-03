import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from '../../db.ts';

export type EsvCorpus = Record<string, Record<string, Record<string, string>>>;

export type ReferenceFailureCode =
  | 'invalid_reference'
  | 'reference_too_long'
  | 'unknown_book'
  | 'unknown_chapter'
  | 'unknown_verse'
  | 'invalid_range'
  | 'cross_chapter';

export type ReferenceFailure = {
  kind: 'error';
  code: ReferenceFailureCode;
  message: string;
};

export type ParsedReference = {
  kind: 'ok';
  book: string;
  chapter: number;
  verses: number[];
  canonical: string;
};

export type ParseReferenceResult = ParsedReference | ReferenceFailure;

export type PassageVerse = { n: number; text: string };

export type ResolvedPassage = {
  kind: 'ok';
  book: string;
  chapter: number;
  canonical: string;
  verses: PassageVerse[];
};

export type ResolvePassageResult = ResolvedPassage | ReferenceFailure;

export type ExistingPassage = {
  note_id: string;
  reference: string;
};

const CORPUS_PATH = join(import.meta.dir, '..', '..', '..', 'data', 'esv.json');
const MAX_REFERENCE_LENGTH = 200;

const ABBREVIATIONS: Record<string, string> = {
  Gen: 'Genesis',
  Ex: 'Exodus',
  Lev: 'Leviticus',
  Num: 'Numbers',
  Deut: 'Deuteronomy',
  Josh: 'Joshua',
  Judg: 'Judges',
  Ps: 'Psalm',
  Prov: 'Proverbs',
  Eccl: 'Ecclesiastes',
  Isa: 'Isaiah',
  Jer: 'Jeremiah',
  Ezek: 'Ezekiel',
  Dan: 'Daniel',
  Matt: 'Matthew',
  Mk: 'Mark',
  Lk: 'Luke',
  Jn: 'John',
  Rom: 'Romans',
  '1 Cor': '1 Corinthians',
  '2 Cor': '2 Corinthians',
  Gal: 'Galatians',
  Eph: 'Ephesians',
  Phil: 'Philippians',
  Col: 'Colossians',
  '1 Thess': '1 Thessalonians',
  '2 Thess': '2 Thessalonians',
  '1 Tim': '1 Timothy',
  '2 Tim': '2 Timothy',
  Heb: 'Hebrews',
  Jas: 'James',
  '1 Pet': '1 Peter',
  '2 Pet': '2 Peter',
  Rev: 'Revelation',
};

let cachedCorpus: EsvCorpus | null = null;
let cachedBookAliases: Map<string, string> | null = null;

/**
 * The bundle is large enough that routes unrelated to scripture should never
 * pay to parse it. The first reference lookup reads it; every later one gets
 * this same object.
 */
const FALLBACK_PUBLIC_DOMAIN_CORPUS: EsvCorpus = {
  Genesis: {
    '1': {
      '1': 'In the beginning God created the heaven and the earth.',
    },
  },
  Joshua: {
    '1': {
      '9': 'Have not I commanded thee? Be strong and of a good courage; be not afraid, neither be thou dismayed: for the LORD thy God is with thee whithersoever thou goest.',
    },
  },
  Psalm: {
    '1': {
      '1': 'Blessed is the man that walketh not in the counsel of the ungodly, nor standeth in the way of sinners, nor sitteth in the seat of the scornful.',
      '2': 'But his delight is in the law of the LORD; and in his law doth he meditate day and night.',
    },
    '19': {
      '14': 'Let the words of my mouth, and the meditation of my heart, be acceptable in thy sight, O LORD, my strength, and my redeemer.',
    },
    '23': {
      '1': 'The LORD is my shepherd; I shall not want.',
      '2': 'He maketh me to lie down in green pastures: he leadeth me beside the still waters.',
      '3': 'He restoreth my soul: he leadeth me in the paths of righteousness for his name\'s sake.',
      '4': 'Yea, though I walk through the valley of the shadow of death, I will fear no evil: for thou art with me; thy rod and thy staff they comfort me.',
      '5': 'Thou preparest a table before me in the presence of mine enemies: thou anointest my head with oil; my cup runneth over.',
      '6': 'Surely goodness and mercy shall follow me all the days of my life: and I will dwell in the house of the LORD for ever.',
    },
    '27': {
      '1': 'The LORD is my light and my salvation; whom shall I fear? the LORD is the strength of my life; of whom shall I be afraid?',
    },
    '46': {
      '1': 'God is our refuge and strength, a very present help in trouble.',
    },
    '119': {
      '11': 'Thy word have I hid in mine heart, that I might not sin against thee.',
      '105': 'Thy word is a lamp unto my feet, and a light unto my path.',
    },
  },
  Proverbs: {
    '3': {
      '5': 'Trust in the LORD with all thine heart; and lean not unto thine own understanding.',
      '6': 'In all thy ways acknowledge him, and he shall direct thy paths.',
    },
  },
  Isaiah: {
    '40': {
      '31': 'But they that wait upon the LORD shall renew their strength; they shall mount up with wings as eagles; they shall run, and not be weary; and they shall walk, and not faint.',
    },
  },
  Micah: {
    '6': {
      '8': 'He hath shewed thee, O man, what is good; and what doth the LORD require of thee, but to do justly, and to love mercy, and to walk humbly with thy God?',
    },
  },
  Matthew: {
    '11': {
      '28': 'Come unto me, all ye that labour and are heavy laden, and I will give you rest.',
      '29': 'Take my yoke upon you, and learn of me; for I am meek and lowly in heart: and ye shall find rest unto your souls.',
      '30': 'For my yoke is easy, and my burden is light.',
    },
  },
  John: {
    '1': {
      '1': 'In the beginning was the Word, and the Word was with God, and the Word was God.',
      '12': 'But as many as received him, to them gave he power to become the sons of God, even to them that believe on his name.',
    },
    '3': {
      '16': 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.',
    },
  },
  Romans: {
    '8': {
      '1': 'There is therefore now no condemnation to them which are in Christ Jesus, who walk not after the flesh, but after the Spirit.',
      '2': 'For the law of the Spirit of life in Christ Jesus hath made me free from the law of sin and death.',
      '28': 'And we know that all things work together for good to them that love God, to them who are the called according to his purpose.',
    },
  },
  '1 Corinthians': {
    '10': {
      '31': 'Whether therefore ye eat, or drink, or whatsoever ye do, do all to the glory of God.',
    },
  },
  Ephesians: {
    '2': {
      '8': 'For by grace are ye saved through faith; and that not of yourselves: it is the gift of God:',
      '9': 'Not of works, lest any man should boast.',
    },
  },
  Philippians: {
    '4': {
      '6': 'Be careful for nothing; but in every thing by prayer and supplication with thanksgiving let your requests be made known unto God.',
      '7': 'And the peace of God, which passeth all understanding, shall keep your hearts and minds through Christ Jesus.',
      '8': 'Finally, brethren, whatsoever things are true, whatsoever things are honest, whatsoever things are just, whatsoever things are pure, whatsoever things are lovely, whatsoever things are of good report; if there be any virtue, and if there be any praise, think on these things.',
    },
  },
};

export function loadEsvCorpus(): EsvCorpus {
  if (cachedCorpus) return cachedCorpus;
  if (!existsSync(CORPUS_PATH)) {
    cachedCorpus = FALLBACK_PUBLIC_DOMAIN_CORPUS;
    return cachedCorpus;
  }
  const parsed = JSON.parse(readFileSync(CORPUS_PATH, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).length === 0) {
    throw new Error('the bundled ESV corpus is empty');
  }
  cachedCorpus = parsed as EsvCorpus;
  return cachedCorpus;
}

function normalizedBookName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function bookAliases(): Map<string, string> {
  if (cachedBookAliases) return cachedBookAliases;
  const aliases = new Map<string, string>();
  for (const book of Object.values(ABBREVIATIONS)) {
    aliases.set(normalizedBookName(book), book);
  }
  for (const book of Object.keys(loadEsvCorpus())) {
    aliases.set(normalizedBookName(book), book);
  }
  aliases.set('psalms', 'Psalm');
  for (const [abbreviation, book] of Object.entries(ABBREVIATIONS)) {
    aliases.set(normalizedBookName(abbreviation), book);
  }
  cachedBookAliases = aliases;
  return aliases;
}

/**
 * The alias table, read-only, for callers that must MATCH book names in free
 * prose rather than parse a single citation (The Margins' scripture links).
 * Keys are normalized — lowercased, whitespace-collapsed — and every key maps
 * to its canonical corpus book. Exported so nothing has to keep a second copy
 * of the abbreviations.
 */
export function esvBookAliasNames(): string[] {
  return [...bookAliases().keys()];
}

/** The canonical book a written name refers to, or null when none does. */
export function esvBookFor(written: string): string | null {
  return bookAliases().get(normalizedBookName(written)) ?? null;
}

function failure(code: ReferenceFailureCode, message: string): ReferenceFailure {
  return { kind: 'error', code, message };
}

function identityFor(book: string, chapter: number, verses: number[]): string {
  return `${book.toLowerCase()}|${chapter}|${verses.join(',')}`;
}

/**
 * The citation's SHAPE, checked as far as the book and chapter — and no
 * further. Deliberately says nothing about whether the named verses exist,
 * because a caller may want the span precisely in order to work around a
 * missing verse (The Daily Bread's `normalizeReference`, which splits a range
 * across an ESV hole). `parseReference` layers the verse checks on top, in
 * their original order.
 */
export type ReferenceParts = {
  kind: 'ok';
  book: string;
  chapter: number;
  /** null when the citation named no verse at all — a whole chapter. */
  firstVerse: number | null;
  /** The `5:` in "3:1-5:2", when one was written. */
  endChapter: number | null;
  /** null when only a single verse was written. */
  lastVerse: number | null;
};

export function referenceParts(input: unknown): ReferenceParts | ReferenceFailure {
  if (typeof input !== 'string') {
    return failure('invalid_reference', 'Enter a reference like Philippians 4:6-7.');
  }
  if (input.length > MAX_REFERENCE_LENGTH) {
    return failure('reference_too_long', 'That reference is too long.');
  }
  if (!input.trim()) {
    return failure('invalid_reference', 'Enter a reference like Philippians 4:6-7.');
  }

  const raw = input.trim();
  const match = raw.match(
    /^(.*?)\s+(\d+)(?:\s*:\s*(\d+)(?:\s*[-–]\s*(?:(\d+)\s*:\s*)?(\d+))?)?\s*$/u,
  );
  if (!match) {
    return failure('invalid_reference', 'Enter a reference like Philippians 4:6-7.');
  }

  const writtenBook = match[1]!.trim().replace(/\s+/g, ' ');
  const book = bookAliases().get(normalizedBookName(writtenBook));
  if (!book) {
    return failure('unknown_book', `I do not recognize the book "${writtenBook}".`);
  }

  const chapter = Number(match[2]);
  if (!loadEsvCorpus()[book]?.[String(chapter)]) {
    return failure('unknown_chapter', `${book} has no chapter ${chapter}.`);
  }

  return {
    kind: 'ok',
    book,
    chapter,
    firstVerse: match[3] === undefined ? null : Number(match[3]),
    endChapter: match[4] === undefined ? null : Number(match[4]),
    lastVerse: match[5] === undefined ? null : Number(match[5]),
  };
}

/**
 * Parse a human citation against the corpus itself.
 *
 * Validation lives here rather than in the route so every caller gets the
 * same closed success/failure result and malformed input never throws.
 */
export function parseReference(input: unknown): ParseReferenceResult {
  const parts = referenceParts(input);
  if (parts.kind === 'error') return parts;
  const { book, chapter } = parts;
  const chapterData = loadEsvCorpus()[book]![String(chapter)]!;

  const firstWrittenVerse = parts.firstVerse;
  if (firstWrittenVerse === null) {
    const verses = Object.keys(chapterData)
      .map(Number)
      .sort((a, b) => a - b);
    return {
      kind: 'ok',
      book,
      chapter,
      verses,
      canonical: `${book} ${chapter}`,
    };
  }

  const firstVerse = firstWrittenVerse;
  if (!chapterData[String(firstVerse)]) {
    return failure('unknown_verse', `${book} ${chapter} has no verse ${firstVerse}.`);
  }

  if (parts.endChapter !== null && parts.endChapter !== chapter) {
    return failure('cross_chapter', 'Choose verses from one chapter at a time.');
  }

  const lastVerse = parts.lastVerse === null ? firstVerse : parts.lastVerse;
  if (lastVerse < firstVerse) {
    return failure(
      'invalid_range',
      'The first verse in the range must come before the last verse.',
    );
  }
  if (!chapterData[String(lastVerse)]) {
    return failure('unknown_verse', `${book} ${chapter} has no verse ${lastVerse}.`);
  }

  const verses = Array.from(
    { length: lastVerse - firstVerse + 1 },
    (_, index) => firstVerse + index,
  );
  const missing = verses.find((verse) => !chapterData[String(verse)]);
  if (missing !== undefined) {
    return failure('unknown_verse', `${book} ${chapter} has no verse ${missing}.`);
  }

  return {
    kind: 'ok',
    book,
    chapter,
    verses,
    canonical:
      firstVerse === lastVerse
        ? `${book} ${chapter}:${firstVerse}`
        : `${book} ${chapter}:${firstVerse}-${lastVerse}`,
  };
}

/**
 * A stable passage key, independent of how the citation was written.
 *
 * Parsing expands a whole chapter to its exact verse inventory, so `Psalm 23`
 * and `Ps 23:1-6` deliberately become the same identity.
 */
export function passageIdentity(input: unknown): string | null {
  const parsed = parseReference(input);
  return parsed.kind === 'ok'
    ? identityFor(parsed.book, parsed.chapter, parsed.verses)
    : null;
}

export function resolvePassage(input: unknown): ResolvePassageResult {
  const parsed = parseReference(input);
  if (parsed.kind === 'error') return parsed;
  const chapter = loadEsvCorpus()[parsed.book]![String(parsed.chapter)]!;
  return {
    kind: 'ok',
    book: parsed.book,
    chapter: parsed.chapter,
    canonical: parsed.canonical,
    verses: parsed.verses.map((n) => ({ n, text: chapter[String(n)]! })),
  };
}

/**
 * This is intentionally the same normalization used when the family verse
 * list is built: verse numbers and punctuation may differ while words may not.
 */
export function normalizeVerseText(value: string): string {
  return value
    .replace(/\b\d+\b/g, ' ')
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();
}

/**
 * Find the already-shared note for a passage, if one exists.
 *
 * Rows are ordered for deterministic ties. Reference identity is collected
 * separately and wins over a text-only match even when that text row sorts
 * first.
 */
export function findExistingPassage(
  db: DB,
  passage: ResolvedPassage,
): ExistingPassage | null {
  const rows = db
    .query<
      { note_id: string; reference: string; text: string },
      []
    >(
      `SELECT id AS note_id, COALESCE(reference, '') AS reference, text
         FROM notes
        WHERE kind = 'verse'
        ORDER BY id`,
    )
    .all();
  const wantedIdentity = identityFor(
    passage.book,
    passage.chapter,
    passage.verses.map((verse) => verse.n),
  );
  const wantedText = normalizeVerseText(
    passage.verses.map((verse) => verse.text).join(' '),
  );
  let referenceMatch: ExistingPassage | null = null;
  let textMatch: ExistingPassage | null = null;

  for (const row of rows) {
    const existing = { note_id: row.note_id, reference: row.reference };
    if (
      !referenceMatch &&
      row.reference &&
      passageIdentity(row.reference) === wantedIdentity
    ) {
      referenceMatch = existing;
    }
    if (
      !textMatch &&
      wantedText &&
      normalizeVerseText(row.text) === wantedText
    ) {
      textMatch = existing;
    }
  }

  return referenceMatch ?? textMatch;
}
