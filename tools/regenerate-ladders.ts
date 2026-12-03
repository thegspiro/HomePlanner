import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { audit } from '../server/audit.ts';
import { defaultDbPath, openDb, type DB } from '../server/db.ts';
import { did } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  saveNote,
} from '../server/modules/scriptorium/index.ts';
import {
  templatesFor,
  type NoteMedia,
} from '../server/modules/scriptorium/content.ts';
import {
  passageIdentity,
  resolvePassage,
  type ResolvedPassage,
} from '../server/modules/scriptorium/esv.ts';
import {
  generateVerseNote,
  mergeLadder,
  type VerseExtras,
} from '../server/modules/scriptorium/generate.ts';
import { bandOf, type LadderBand } from '../server/modules/scriptorium/ladder.ts';

export type RegenerationArguments = {
  apply: boolean;
  retireTwins: boolean;
  unretireTwins: boolean;
};

export type LegacyTwin = {
  deckId: string;
  legacyNoteId: string;
  preparedTwinId: string;
  reference: string;
};

/**
 * One parked ladder: the VERSE note and the person carrying it.
 *
 * Was `[card_id, user_id]` before when a verse's schedule lived on
 * its cards. The audit trail's shape is unchanged, so an unretire written
 * against the old shape still reads — it simply names notes now.
 */
type ReviewStatePair = [noteId: string, userId: string];

export type TwinRetirementResult = {
  mode: 'DRY RUN' | 'APPLIED';
  twins: Array<LegacyTwin & { flipped: ReviewStatePair[] }>;
};

export type VerseRegenerationSummary = {
  noteId: string;
  reference: string;
  masksBefore: number;
  masksAfter: number;
  cardsBefore: number;
  cardsAfter: number;
  added: number;
  removed: number;
  bands: Record<LadderBand, number>;
  changed: boolean;
  illuminated: boolean;
  omitted: number;
};

export type RegenerationResult = {
  mode: 'DRY RUN' | 'APPLIED';
  verses: VerseRegenerationSummary[];
  totals: {
    changedNotes: number;
    cardsBefore: number;
    cardsAfter: number;
    cardsAdded: number;
    cardsRemoved: number;
    statesBefore: number;
    statesAfter: number;
    statesAdded: number;
    statesRemoved: number;
    reviewsBefore: number;
    reviewsAfter: number;
    blockedUnresolved: number;
    bands: Record<LadderBand, number>;
  };
};

type Scalar = string | number | null;
type Row = Record<string, Scalar>;

type VerseNoteRow = {
  id: string;
  deck_id: string;
  reference: string | null;
  text: string;
  prompt: string | null;
  masks: string | null;
  tags: string | null;
  media: string | null;
  extras: string | null;
  source: string | null;
  visibility: string;
  sort: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

type CardRow = {
  id: string;
  note_id: string;
  template: string;
  ord: number;
  created_at: string;
};

type PlannedVerse = {
  note: VerseNoteRow;
  passage: ResolvedPassage;
  prepared: { masks: number[][]; extras: VerseExtras };
  media: NoteMedia | null;
  oldCards: CardRow[];
  desiredTemplates: string[];
  desiredIds: string[];
  addedIds: string[];
  removedIds: string[];
  bands: Record<LadderBand, number>;
  changed: boolean;
};

type Plan = {
  verses: PlannedVerse[];
  stateRows: Row[];
  reviews: Row[];
  cardsBefore: number;
  statesBefore: number;
};

export function parseRegenerationArgs(args: string[]): RegenerationArguments {
  let apply = false;
  let retireTwins = false;
  let unretireTwins = false;
  for (const argument of args) {
    if (argument === '--apply') {
      if (apply) throw new Error('--apply may be supplied only once');
      apply = true;
    } else if (argument === '--retire-twins') {
      if (retireTwins) throw new Error('--retire-twins may be supplied only once');
      retireTwins = true;
    } else if (argument === '--unretire-twins') {
      if (unretireTwins) throw new Error('--unretire-twins may be supplied only once');
      unretireTwins = true;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return { apply, retireTwins, unretireTwins };
}

function twinKey(deckId: string, reference: string | null): string | null {
  const identity = passageIdentity(reference);
  return identity === null ? null : `${deckId}\u0000${identity}`;
}

export function identifyLegacyTwins(db: DB): LegacyTwin[] {
  const notes = db
    .query<{
      id: string;
      deck_id: string;
      reference: string | null;
      extras: string | null;
    }, []>(
      `SELECT id, deck_id, reference, extras
         FROM notes WHERE kind = 'verse' ORDER BY sort, id`,
    )
    .all();
  const preparedByKey = new Map<string, string>();
  for (const note of notes) {
    if (note.extras === null) continue;
    const key = twinKey(note.deck_id, note.reference);
    if (key !== null && !preparedByKey.has(key)) preparedByKey.set(key, note.id);
  }

  const twins: LegacyTwin[] = [];
  for (const note of notes) {
    if (note.extras !== null || note.reference === null) continue;
    const key = twinKey(note.deck_id, note.reference);
    const preparedTwinId = key === null ? undefined : preparedByKey.get(key);
    if (preparedTwinId === undefined) continue;
    twins.push({
      deckId: note.deck_id,
      legacyNoteId: note.id,
      preparedTwinId,
      reference: note.reference,
    });
  }
  return twins;
}

/**
 * Who is still carrying this twin, and therefore what retiring it flips.
 *
 * Reads `verse_state`, not `review_state`. A legacy twin is a VERSE note, and
 * since tracked issue a verse's schedule — including whether it is parked — lives
 * one row per (note, person) on the verse itself; its cards have no schedules
 * at all. So a pair here is `[note_id, user_id]` rather than
 * `[card_id, user_id]`, and retiring a twin parks the whole verse for that
 * person instead of suspending nine of its rungs one at a time.
 *
 * The shape of the audit trail is deliberately unchanged, so an unretire still
 * restores exactly the pairs a retire recorded, and a hand-parked twin is still
 * left alone by both.
 */
function unsuspendedPairs(db: DB, noteId: string): ReviewStatePair[] {
  return db
    .query<{ note_id: string; user_id: string }, [string]>(
      `SELECT note_id, user_id FROM verse_state
        WHERE note_id = ? AND suspended = 0
        ORDER BY note_id, user_id`,
    )
    .all(noteId)
    .map((row) => [row.note_id, row.user_id]);
}

const RETIRE_TWIN_ACTION = 'scriptorium.ladder.retire_twin';

const RETIREMENT_ACTOR = {
  kind: 'agent' as const,
  id: 'regenerate-ladders',
  name: 'Regenerate ladders',
  scopes: [],
};

export function retireLegacyTwins(
  db: DB,
  options: { apply: boolean } = { apply: false },
): TwinRetirementResult {
  if (!options.apply) {
    return {
      mode: 'DRY RUN',
      twins: identifyLegacyTwins(db).map((twin) => ({
        ...twin,
        flipped: unsuspendedPairs(db, twin.legacyNoteId),
      })),
    };
  }

  let twins: TwinRetirementResult['twins'] = [];
  const retire = db.transaction(() => {
    twins = identifyLegacyTwins(db).map((twin) => {
      const flipped = unsuspendedPairs(db, twin.legacyNoteId);
      if (flipped.length === 0) return { ...twin, flipped };

      const suspend = db.query(
        `UPDATE verse_state SET suspended = 1
          WHERE note_id = ? AND user_id = ? AND suspended = 0`,
      );
      for (const pair of flipped) suspend.run(...pair);
      audit(db, RETIREMENT_ACTOR, RETIRE_TWIN_ACTION, twin.legacyNoteId, {
        prepared_twin: twin.preparedTwinId,
        reference: twin.reference,
        flipped,
      });
      return { ...twin, flipped };
    });
  });
  retire.immediate();
  return { mode: 'APPLIED', twins };
}

type RetirementAuditMeta = {
  prepared_twin: string;
  reference: string;
  flipped: ReviewStatePair[];
};

type RetirementAuditRow = LegacyTwin & {
  id: number;
  flipped: ReviewStatePair[];
};

function pairKey([noteId, userId]: ReviewStatePair): string {
  return `${noteId}\u0000${userId}`;
}

function validPairs(value: unknown): value is ReviewStatePair[] {
  return (
    Array.isArray(value) &&
    value.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair.every((part) => typeof part === 'string'),
    )
  );
}

function parseRetirementAuditMeta(value: string | null): RetirementAuditMeta {
  let parsed: unknown;
  try {
    parsed = value === null ? null : JSON.parse(value);
  } catch {
    throw new Error('twin retirement audit evidence is invalid');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('twin retirement audit evidence is invalid');
  }
  const meta = parsed as Partial<RetirementAuditMeta>;
  if (
    JSON.stringify(Object.keys(parsed).sort()) !==
      JSON.stringify(['flipped', 'prepared_twin', 'reference']) ||
    typeof meta.prepared_twin !== 'string' ||
    typeof meta.reference !== 'string' ||
    !validPairs(meta.flipped)
  ) {
    throw new Error('twin retirement audit evidence is invalid');
  }
  return meta as RetirementAuditMeta;
}

function retirementAuditRows(db: DB): RetirementAuditRow[] {
  const rows = db
    .query<{
      id: number;
      target: string | null;
      meta: string | null;
    }, []>(
      `SELECT id, target, meta FROM audit_log
        WHERE action = 'scriptorium.ladder.retire_twin' ORDER BY id`,
    )
    .all();
  return rows.map((row) => {
    if (row.target === null) throw new Error('twin ladder audit evidence is invalid');
    const meta = parseRetirementAuditMeta(row.meta);
    const note = db
      .query<{ deck_id: string }, [string]>(
        "SELECT deck_id FROM notes WHERE id = ? AND kind = 'verse'",
      )
      .get(row.target);
    if (!note) throw new Error('twin retirement audit target no longer exists');
    return {
      id: row.id,
      deckId: note.deck_id,
      legacyNoteId: row.target,
      preparedTwinId: meta.prepared_twin,
      reference: meta.reference,
      flipped: meta.flipped,
    };
  });
}

function auditedRetirements(db: DB): TwinRetirementResult['twins'] {
  const rows = retirementAuditRows(db);
  if (rows.length === 0) {
    throw new Error('no twin retirement audit evidence found; retire twins first');
  }

  const byNote = new Map<
    string,
    LegacyTwin & { flippedByKey: Map<string, ReviewStatePair> }
  >();
  for (const row of rows) {
    const existing = byNote.get(row.legacyNoteId);
    if (
      existing &&
      (existing.preparedTwinId !== row.preparedTwinId ||
        existing.reference !== row.reference ||
        existing.deckId !== row.deckId)
    ) {
      throw new Error('twin retirement audit evidence conflicts');
    }
    const retirement = existing ?? {
      deckId: row.deckId,
      legacyNoteId: row.legacyNoteId,
      preparedTwinId: row.preparedTwinId,
      reference: row.reference,
      flippedByKey: new Map(),
    };
    for (const pair of row.flipped) retirement.flippedByKey.set(pairKey(pair), pair);
    byNote.set(row.legacyNoteId, retirement);
  }

  return [...byNote.values()].map(({ flippedByKey, ...twin }) => ({
    ...twin,
    flipped: [...flippedByKey.values()],
  }));
}

export function unretireLegacyTwins(
  db: DB,
  options: { apply: boolean } = { apply: false },
): TwinRetirementResult {
  if (!options.apply) {
    return { mode: 'DRY RUN', twins: auditedRetirements(db) };
  }

  let twins: TwinRetirementResult['twins'] = [];
  const unretire = db.transaction(() => {
    twins = auditedRetirements(db);
    const clear = db.query(
      `UPDATE verse_state SET suspended = 0
        WHERE note_id = ? AND user_id = ? AND suspended = 1`,
    );
    for (const twin of twins) {
      for (const pair of twin.flipped) clear.run(...pair);
    }
  });
  unretire.immediate();
  return { mode: 'APPLIED', twins };
}

function jsonArray(value: string | null, label: string): unknown[] {
  if (value === null) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) throw new Error('not an array');
    return parsed;
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
}

function mediaOf(note: VerseNoteRow): NoteMedia | null {
  if (note.media === null) return null;
  try {
    const parsed = JSON.parse(note.media) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as NoteMedia;
  } catch {
    throw new Error(`${note.id} (${note.reference ?? 'no reference'}): media is invalid`);
  }
}

function preparedFor(note: VerseNoteRow, passage: ResolvedPassage): {
  masks: number[][];
  extras: VerseExtras;
} {
  const storedMasks = jsonArray(
    note.masks,
    `${note.id} (${note.reference ?? 'no reference'}) masks`,
  ) as number[][];
  if (note.extras === null) {
    const generated = generateVerseNote(passage);
    return {
      ...generated,
      masks: mergeLadder(storedMasks, generated.masks),
    };
  }

  let prior: unknown;
  try {
    prior = JSON.parse(note.extras) as unknown;
  } catch {
    throw new Error(`${note.id} (${note.reference ?? 'no reference'}): extras are invalid`);
  }
  if (!prior || typeof prior !== 'object' || Array.isArray(prior)) {
    throw new Error(`${note.id} (${note.reference ?? 'no reference'}): extras are invalid`);
  }
  const candidate = prior as Partial<VerseExtras>;
  if (candidate.illum !== undefined && candidate.illum !== true) {
    throw new Error(`${note.id} (${note.reference ?? 'no reference'}): extras are invalid`);
  }
  if (
    candidate.omit !== undefined &&
    (!Array.isArray(candidate.omit) ||
      !candidate.omit.every((template) => typeof template === 'string'))
  ) {
    throw new Error(`${note.id} (${note.reference ?? 'no reference'}): extras are invalid`);
  }

  const generated = generateVerseNote(passage, candidate.illum === true);
  const possible = new Set([
    'ref2text',
    'text2ref',
    ...Array.from(
      { length: storedMasks.length },
      (_, index) => `cloze:${index + 1}`,
    ),
    ...generated.extras.fl.map((item) => `fl:${item.verse}`),
    ...generated.extras.chain.map((item) => `chain:${item.from}`),
    ...generated.extras.scr.map((item) => `scr:${item.verse}`),
    ...(generated.extras.illum ? ['illum'] : []),
  ]);
  const omit = [...new Set(candidate.omit ?? [])].filter((template) =>
    possible.has(template),
  );

  return {
    masks: mergeLadder(storedMasks, generated.masks),
    extras: {
      ...generated.extras,
      ...(omit.length ? { omit } : {}),
    },
  };
}

function bandCoverage(
  note: VerseNoteRow,
  masks: number[][],
  templates: string[],
): Record<LadderBand, number> {
  const bands: Record<LadderBand, number> = { 1: 0, 2: 0, 3: 0 };
  const ladderNote = {
    id: note.id,
    deck_id: note.deck_id,
    kind: 'verse' as const,
    reference: note.reference,
    text: note.text,
    masks: JSON.stringify(masks),
    passage_has_verse: true,
  };
  for (const template of templates) {
    bands[bandOf({ template }, ladderNote)]++;
  }
  return bands;
}

function allRows(db: DB, sql: string): Row[] {
  return db.query<Row, []>(sql).all();
}

/**
 * A ladder nobody has climbed.
 *
 * `level` and `read_at` are the two facts a card schedule never had: a verse
 * she has merely READ is already not pristine, because her level is 1 and the
 * rungs are numbered from there.
 */
function pristineVerseState(row: Row): boolean {
  return (
    row.level === 0 &&
    row.read_at === null &&
    row.graded_on === null &&
    pristineReviewState(row)
  );
}

function pristineReviewState(row: Row): boolean {
  // buried_on is deliberately absent: it is an ephemeral day key stamped on
  // siblings when a passage-mate is answered, never learning progress — a card
  // whose only mark is a bury stamp has nothing to lose.
  return (
    row.stability === 0 &&
    row.difficulty === 0 &&
    row.elapsed_days === 0 &&
    row.scheduled_days === 0 &&
    row.learning_steps === 0 &&
    row.reps === 0 &&
    row.lapses === 0 &&
    row.state === 0 &&
    row.last_review === null &&
    row.suspended === 0 &&
    row.leech === 0 &&
    row.leech_at === null
  );
}

function makePlan(db: DB): Plan {
  const twinNoteIds = new Set(identifyLegacyTwins(db).map((twin) => twin.legacyNoteId));
  const notes = db
    .query<VerseNoteRow, []>(
      `SELECT id, deck_id, reference, text, prompt, masks, tags, media, extras,
              source, visibility, sort, created_by, created_at, updated_at
         FROM notes WHERE kind = 'verse' ORDER BY sort, id`,
    )
    .all()
    .filter((note) => !twinNoteIds.has(note.id));
  if (notes.length === 0) throw new Error('no verse notes found; refusing an empty regeneration');

  const verses = notes.map((note): PlannedVerse => {
    const passage = resolvePassage(note.reference);
    if (passage.kind === 'error') {
      throw new Error(
        `${note.id} (${note.reference ?? 'no reference'}): reference cannot be resolved`,
      );
    }
    const corpusText = passage.verses.map((verse) => verse.text).join(' ');
    if (corpusText !== note.text) {
      throw new Error(`${note.id} (${note.reference}): stored text does not match the corpus`);
    }
    const media = mediaOf(note);
    const prepared = preparedFor(note, passage);
    const masks = JSON.stringify(prepared.masks);
    const extras = JSON.stringify(prepared.extras);
    const desiredTemplates = templatesFor({
      kind: 'verse',
      reference: note.reference,
      text: note.text,
      masks,
      media,
      extras,
    });
    const oldCards = db
      .query<CardRow, [string]>(
        'SELECT id, note_id, template, ord, created_at FROM cards WHERE note_id = ? ORDER BY ord, id',
      )
      .all(note.id);
    const oldTemplates = oldCards.map((card) => card.template);
    // Card identity is (note_id, template) — saveNote's own upsert key. Family-authored
    // notes can predate deterministic card ids, so projecting survival by recomputed id
    // wrongly marks their surviving cards as removals and trips the review guard.
    const oldByTemplate = new Map(oldCards.map((card) => [card.template, card]));
    const desiredIds = desiredTemplates.map(
      (template) => oldByTemplate.get(template)?.id ?? did('card', note.id, template),
    );
    const addedIds = desiredTemplates
      .filter((template) => !oldByTemplate.has(template))
      .map((template) => did('card', note.id, template));
    const removedIds = oldCards
      .filter((card) => !desiredTemplates.includes(card.template))
      .map((card) => card.id);
    const changed =
      note.masks !== masks ||
      note.extras !== extras ||
      JSON.stringify(oldTemplates) !== JSON.stringify(desiredTemplates);
    return {
      note,
      passage,
      prepared,
      media,
      oldCards,
      desiredTemplates,
      desiredIds,
      addedIds,
      removedIds,
      bands: bandCoverage(note, prepared.masks, desiredTemplates),
      changed,
    };
  });

  for (const verse of verses) {
    for (const cardId of verse.removedIds) {
      const reviewCount = db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM reviews WHERE card_id = ?',
        )
        .get(cardId)!.n;
      if (reviewCount > 0) {
        const template = verse.oldCards.find((card) => card.id === cardId)?.template ?? cardId;
        throw new Error(
          `${verse.note.id} (${verse.note.reference}): refusing to remove ${template}; ` +
            `it owns ${reviewCount} permanent review${reviewCount === 1 ? '' : 's'}`,
        );
      }
      const states = db
        .query<Row, [string]>('SELECT * FROM review_state WHERE card_id = ?')
        .all(cardId);
      // Since tracked issue a verse's per-person state lives on the VERSE, so the
      // per-card rows above are empty for one and this is where the protection
      // now is: a rung cannot be pulled out from under a ladder somebody has
      // climbed, because `level` indexes into that ladder and removing a rung
      // renumbers every step above it.
      const ladders = db
        .query<Row, [string]>('SELECT * FROM verse_state WHERE note_id = ?')
        .all(verse.note.id);
      if (
        states.some((state) => !pristineReviewState(state)) ||
        ladders.some((ladder) => !pristineVerseState(ladder))
      ) {
        const template = verse.oldCards.find((card) => card.id === cardId)?.template ?? cardId;
        throw new Error(
          `${verse.note.id} (${verse.note.reference}): refusing to remove ${template}; ` +
            'it owns non-pristine review state',
        );
      }
    }
  }

  const plannedCardIds = new Set(
    verses.flatMap((verse) => verse.oldCards.map((card) => card.id)),
  );
  return {
    verses,
    stateRows: allRows(
      db,
      `SELECT rs.* FROM review_state rs
         JOIN cards c ON c.id = rs.card_id
         JOIN notes n ON n.id = c.note_id
        WHERE n.kind = 'verse' ORDER BY rs.card_id, rs.user_id`,
    ).filter((row) => plannedCardIds.has(String(row.card_id))),
    reviews: allRows(db, 'SELECT * FROM reviews ORDER BY id'),
    cardsBefore: db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM cards').get()!.n,
    statesBefore: db
      .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM review_state')
      .get()!.n,
  };
}

function stateTotals(plan: Plan): { before: number; after: number; added: number; removed: number } {
  const desiredIds = new Set(plan.verses.flatMap((verse) => verse.desiredIds));
  const beforeKeys = new Set(
    plan.stateRows.map((row) => `${String(row.card_id)}\u0000${String(row.user_id)}`),
  );
  const afterKeys = new Set(
    plan.stateRows
      .filter((row) => desiredIds.has(String(row.card_id)))
      .map((row) => `${String(row.card_id)}\u0000${String(row.user_id)}`),
  );
  const added = 0;
  const removed = [...beforeKeys].filter((key) => !afterKeys.has(key)).length;
  return {
    before: plan.statesBefore,
    after: plan.statesBefore - removed,
    added,
    removed,
  };
}

function resultFor(plan: Plan, mode: RegenerationResult['mode']): RegenerationResult {
  const state = stateTotals(plan);
  const verses = plan.verses.map((verse): VerseRegenerationSummary => ({
    noteId: verse.note.id,
    reference: verse.note.reference!,
    masksBefore: jsonArray(verse.note.masks, `${verse.note.id} masks`).length,
    masksAfter: verse.prepared.masks.length,
    cardsBefore: verse.oldCards.length,
    cardsAfter: verse.desiredTemplates.length,
    added: verse.addedIds.length,
    removed: verse.removedIds.length,
    bands: verse.bands,
    changed: verse.changed,
    illuminated: verse.prepared.extras.illum === true,
    omitted: verse.prepared.extras.omit?.length ?? 0,
  }));
  const sum = (field: 'cardsBefore' | 'cardsAfter' | 'added' | 'removed'): number =>
    verses.reduce((total, verse) => total + verse[field], 0);
  const bands: Record<LadderBand, number> = { 1: 0, 2: 0, 3: 0 };
  for (const verse of verses) {
    bands[1] += verse.bands[1];
    bands[2] += verse.bands[2];
    bands[3] += verse.bands[3];
  }
  return {
    mode,
    verses,
    totals: {
      changedNotes: verses.filter((verse) => verse.changed).length,
      cardsBefore: plan.cardsBefore,
      cardsAfter: plan.cardsBefore - sum('removed') + sum('added'),
      cardsAdded: sum('added'),
      cardsRemoved: sum('removed'),
      statesBefore: state.before,
      statesAfter: state.after,
      statesAdded: state.added,
      statesRemoved: state.removed,
      reviewsBefore: plan.reviews.length,
      reviewsAfter: plan.reviews.length,
      blockedUnresolved: 0,
      bands,
    },
  };
}

function metadataRows(db: DB): Row[] {
  return allRows(
    db,
    `SELECT id, deck_id, kind, reference, text, prompt, tags, media, source,
            visibility, sort, created_by, created_at
       FROM notes WHERE kind = 'verse' ORDER BY id`,
  );
}

function survivorCards(db: DB, ids: Set<string>): Row[] {
  return allRows(
    db,
    "SELECT id, note_id, template, created_at FROM cards ORDER BY id",
  ).filter((row) => ids.has(String(row.id)));
}

function survivorStates(db: DB, ids: Set<string>): Row[] {
  return allRows(db, 'SELECT * FROM review_state ORDER BY card_id, user_id').filter(
    (row) => ids.has(String(row.card_id)),
  );
}

function sameRows(actual: Row[], expected: Row[], message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(message);
}

export function regenerateLadders(
  db: DB,
  options: { apply: boolean } = { apply: false },
): RegenerationResult {
  const plan = makePlan(db);
  const result = resultFor(plan, options.apply ? 'APPLIED' : 'DRY RUN');
  if (!options.apply) return result;

  const desired = new Set(plan.verses.flatMap((verse) => verse.desiredIds));
  const old = new Set(plan.verses.flatMap((verse) => verse.oldCards.map((card) => card.id)));
  const surviving = new Set([...old].filter((id) => desired.has(id)));
  const reviewsBefore = plan.reviews;
  const metadataBefore = metadataRows(db);
  const cardsBefore = survivorCards(db, surviving);
  const statesBefore = survivorStates(db, surviving);
  const apply = db.transaction(() => {
    for (const verse of plan.verses) {
      if (!verse.changed) continue;
      saveNote(
        db,
        verse.note.deck_id,
        {
          kind: 'verse',
          reference: verse.note.reference,
          text: verse.note.text,
          prompt: verse.note.prompt,
          tags: verse.note.tags,
          media: verse.media,
          source: verse.note.source,
          sort: verse.note.sort,
        },
        { id: verse.note.id, prepared: verse.prepared },
      );
    }
    for (const verse of plan.verses) {
      const persisted = db
        .query<{ masks: string | null }, [string]>(
          'SELECT masks FROM notes WHERE id = ?',
        )
        .get(verse.note.id);
      if (!persisted) {
        throw new Error(
          `${verse.note.id} (${verse.note.reference ?? 'no reference'}): ` +
            'note disappeared during ladder regeneration',
        );
      }
      const storedMasks = jsonArray(
        verse.note.masks,
        `${verse.note.id} (${verse.note.reference ?? 'no reference'}) stored masks`,
      );
      const persistedMasks = jsonArray(
        persisted.masks,
        `${verse.note.id} (${verse.note.reference ?? 'no reference'}) persisted masks`,
      );
      if (
        JSON.stringify(persistedMasks.slice(0, storedMasks.length)) !==
        JSON.stringify(storedMasks)
      ) {
        throw new Error(
          `${verse.note.id} (${verse.note.reference ?? 'no reference'}): ` +
            'stored mask prefix moved during ladder regeneration',
        );
      }
    }
    sameRows(
      allRows(db, 'SELECT * FROM reviews ORDER BY id'),
      reviewsBefore,
      'reviews changed during ladder regeneration',
    );
    sameRows(metadataRows(db), metadataBefore, 'verse metadata changed during regeneration');
    sameRows(
      survivorCards(db, surviving),
      cardsBefore,
      'a surviving card lost its identity during regeneration',
    );
    sameRows(
      survivorStates(db, surviving),
      statesBefore,
      'a surviving per-person schedule changed during regeneration',
    );
    const cardsAfter = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM cards').get()!.n;
    const statesAfter = db
      .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM review_state')
      .get()!.n;
    if (cardsAfter !== result.totals.cardsAfter) {
      throw new Error(
        `card projection mismatch: expected ${result.totals.cardsAfter}, found ${cardsAfter}`,
      );
    }
    if (statesAfter !== result.totals.statesAfter) {
      throw new Error(
        `review_state projection mismatch: expected ${result.totals.statesAfter}, found ${statesAfter}`,
      );
    }
    const orphanReviews = db
      .query<{ n: number }, []>(
        `SELECT COUNT(*) AS n FROM reviews r
          LEFT JOIN cards c ON c.id = r.card_id
          LEFT JOIN users u ON u.id = r.user_id
         WHERE c.id IS NULL OR u.id IS NULL`,
      )
      .get()!.n;
    if (orphanReviews > 0) {
      throw new Error(`ladder regeneration left ${orphanReviews} orphan reviews`);
    }
  });
  apply.immediate();
  return result;
}

export function formatRegeneration(result: RegenerationResult): string {
  const lines: string[] = [];
  for (const verse of result.verses) {
    lines.push(
      `${verse.reference}  L1=${verse.bands[1]} L2=${verse.bands[2]} ` +
        `L3=${verse.bands[3]}  +${verse.added} -${verse.removed}`,
    );
  }
  const totals = result.totals;
  const mode = result.mode === 'APPLIED' ? 'apply' : 'dry-run';
  lines.push(
    `TOTAL mode=${mode} verses=${result.verses.length} ` +
      `cards=${totals.cardsBefore}→${totals.cardsAfter} ` +
      `review_state=${totals.statesBefore}→${totals.statesAfter} ` +
      `reviews=${totals.reviewsBefore}→${totals.reviewsAfter} ` +
      `blocked/unresolved=${totals.blockedUnresolved}`,
  );
  return lines.join('\n');
}

function formatTwinRetirement(
  action: 'retire' | 'unretire',
  result: TwinRetirementResult,
): string {
  const lines = result.twins.map(
    (twin) =>
      `${twin.reference}  legacy=${twin.legacyNoteId} prepared=${twin.preparedTwinId} ` +
      `flipped=${twin.flipped.length}`,
  );
  lines.push(
    `TOTAL mode=${result.mode === 'APPLIED' ? 'apply' : 'dry-run'} ` +
      `action=${action} twins=${result.twins.length}`,
  );
  return lines.join('\n');
}

function main(): void {
  const args = parseRegenerationArgs(Bun.argv.slice(2));
  if (args.retireTwins && args.unretireTwins) {
    throw new Error('--retire-twins and --unretire-twins cannot be combined');
  }
  const path = defaultDbPath();
  if (!existsSync(path)) {
    throw new Error(`database does not exist: ${path}; create it with bun run seed`);
  }
  const db = args.apply
    ? openDb(path, allMigrations())
    : new Database(path, { readonly: true });
  try {
    if (args.retireTwins) {
      console.log(formatTwinRetirement('retire', retireLegacyTwins(db, args)));
    } else if (args.unretireTwins) {
      console.log(formatTwinRetirement('unretire', unretireLegacyTwins(db, args)));
    } else {
      console.log(formatRegeneration(regenerateLadders(db, args)));
    }
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Ladder regeneration failed: ${message}`);
    process.exitCode = 1;
  }
}
