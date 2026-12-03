import type { DB } from '../../../db.ts';
import { did, slugify } from '../../../lib/ids.ts';

/** Version the stored JSON shapes as well as the envelope and its references. */
export const GUIDED_FORMAT_VERSION = 1;
export const GUIDED_COLUMNS = {
  guided_sessions: ['user_id', 'revision', 'last_answer_revision', 'attempt_ordinal', 'last_attempt_json', 'current_json', 'finished'],
  guided_passages: ['user_id', 'note_id', 'word_sequence', 'progress_json'],
  guided_days: ['user_id', 'day', 'spent_ms', 'recall_ms', 'new_passages_json'],
  guided_events: ['id', 'user_id', 'note_id', 'idempotency_key', 'kind', 'undo_of', 'answered_at', 'spent_ms', 'review_id', 'delta_json', 'receipt_json'],
  guided_barriers: ['user_id', 'note_id', 'through_event_id', 'content_through_event_id'],
} as const;
export type GuidedTable = keyof typeof GUIDED_COLUMNS;
export const GUIDED_TABLES = Object.keys(GUIDED_COLUMNS) as GuidedTable[];
type Row = Record<string, string | number | null>;
type NoteReference = { id: string; reference: string; note_ord: number } | { id: string; orphan: true };
type PersonReference = { id: string; person: string } | { id: string; orphan: true };
export type GuidedRecords = {
  version: typeof GUIDED_FORMAT_VERSION;
  notes: NoteReference[];
  people: PersonReference[];
  reviews: { id: number; review_ord: number }[];
  tables: Record<GuidedTable, Row[]>;
};
type References = {
  note: (id: string) => string;
  user: (id: string) => string;
  review: (id: number) => number;
};

/** Logical refs must never later attach themselves to a newly created note/person. */
export function retiredGuidedId(kind: 'note' | 'user', id: string): string {
  const prefix = `retired_${kind}`;
  return id.startsWith(`${prefix}_`) ? id : did(prefix, id);
}

export function retiredCardId(id: string): string {
  return id.startsWith('retired_') ? id : did('retired', id);
}

/**
 * Only identity fields are translated. Target keys, word sequences, client
 * idempotency keys, revisions and timestamps are opaque data, never ids.
 * `passages` is the sparse navigation before-image keyed by note id.
 */
function mapJson(value: unknown, refs: References, field = ''): unknown {
  if (value === null) return null;
  if (['passageId', 'note_id'].includes(field)) {
    if (typeof value !== 'string') throw new Error(`guided ${field} must be a note id`);
    return refs.note(value);
  }
  if (['userId', 'user_id'].includes(field)) {
    if (typeof value !== 'string') throw new Error(`guided ${field} must be a person id`);
    return refs.user(value);
  }
  if (['reviewId', 'review_id'].includes(field)) {
    if (!Number.isSafeInteger(value)) throw new Error(`guided ${field} must be a review id`);
    return refs.review(value as number);
  }
  if (field === 'newPassages') {
    if (!Array.isArray(value)) throw new Error('guided newPassages must be an array');
    return value.map(id => mapJson(id, refs, 'passageId'));
  }
  if (Array.isArray(value)) return value.map(item => mapJson(item, refs));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [field === 'passages' ? refs.note(key) : key, mapJson(item, refs, key)]));
  }
  return value;
}

export function translateGuidedRow(table: GuidedTable, row: Row, refs: References): Row {
  return Object.fromEntries(Object.entries(row).map(([column, value]) => {
    if (column === 'user_id') return [column, refs.user(value as string)];
    if (column === 'note_id') return [column, refs.note(value as string)];
    if (column === 'review_id' && value !== null) return [column, refs.review(value as number)];
    if (column.endsWith('_json') && value !== null) {
      return [column, JSON.stringify(mapJson(JSON.parse(value as string), refs,
        column === 'new_passages_json' ? 'newPassages' : ''))];
    }
    return [column, value];
  }));
}

export function guidedRows(db: DB, table: GuidedTable): Row[] {
  return db.query<Row, []>(`SELECT ${GUIDED_COLUMNS[table].join(', ')} FROM ${table} ORDER BY rowid`).all();
}

/** The caller supplies the SAME keyed-note CTE used by progress and reviews. */
export function exportGuided(db: DB, keyedNotes: string): GuidedRecords {
  const notes = new Map(db.query<{ id: string; reference: string; note_ord: number }, []>(
    `${keyedNotes} SELECT note_id AS id, mirror_key AS reference, note_ord FROM keyed`,
  ).all().map(row => [row.id, row]));
  // guests: export/restore/migration: household backup identities, never an API response.
  const people = new Map(db.query<{ id: string; person: string }, []>('SELECT id, name AS person FROM users')
    .all().map(row => [row.id, row]));
  // Exactly reviews.json's order and population, including retired cards.
  // guests: export/restore/migration: backup review order includes every exported person.
  const reviews = new Map(db.query<{ id: number }, []>(
    'SELECT r.id FROM reviews r JOIN users u ON u.id = r.user_id ORDER BY r.reviewed_at, r.id',
  ).all().map((row, i) => [row.id, { id: row.id, review_ord: i + 1 }]));
  const usedNotes = new Map<string, NoteReference>();
  const usedPeople = new Map<string, PersonReference>();
  const usedReviews = new Map<number, { id: number; review_ord: number }>();
  const tables = {} as GuidedRecords['tables'];
  const refs: References = {
    note: id => {
      const row = notes.get(id);
      const exported = row?.id ?? retiredGuidedId('note', id);
      usedNotes.set(exported, row ?? { id: exported, orphan: true });
      return exported;
    },
    user: id => {
      const row = people.get(id);
      // Account restoration already derives identities from names. Encode the
      // same reference here without changing the account's stored identity.
      const exported = row ? did('user', slugify(row.person)) : retiredGuidedId('user', id);
      usedPeople.set(exported, row ? { ...row, id: exported } : { id: exported, orphan: true });
      return exported;
    },
    review: id => {
      const row = reviews.get(id);
      if (!row) throw new Error(`guided export names review ${id} absent from reviews.json`);
      usedReviews.set(id, row);
      return id;
    },
  };
  for (const table of GUIDED_TABLES) {
    tables[table] = guidedRows(db, table).map(row => translateGuidedRow(table, row, refs));
  }
  return { version: GUIDED_FORMAT_VERSION, notes: [...usedNotes.values()], people: [...usedPeople.values()],
    reviews: [...usedReviews.values()], tables };
}

/** A present but incomplete envelope is corruption, never a legacy export. */
export function parseGuidedRecords(value: unknown): GuidedRecords {
  const data = value as GuidedRecords | null;
  if (!data || data.version !== GUIDED_FORMAT_VERSION) {
    throw new Error(`scriptorium/guided.json: unsupported guided format version (expected ${GUIDED_FORMAT_VERSION})`);
  }
  if (!Array.isArray(data.notes) || !Array.isArray(data.people) || !Array.isArray(data.reviews) ||
      !data.tables || Object.keys(data.tables).length !== GUIDED_TABLES.length) {
    throw new Error('scriptorium/guided.json: incomplete guided records');
  }
  for (const table of GUIDED_TABLES) {
    if (!Array.isArray(data.tables[table])) throw new Error(`scriptorium/guided.json: missing ${table}`);
    for (const row of data.tables[table]) {
      const columns: readonly string[] = GUIDED_COLUMNS[table];
      if (!row || typeof row !== 'object' || Object.keys(row).length !== columns.length ||
          Object.keys(row).some(key => !columns.includes(key)) ||
          Object.values(row).some(value => value !== null && typeof value !== 'string' && typeof value !== 'number')) {
        throw new Error(`scriptorium/guided.json: malformed ${table} row`);
      }
    }
  }
  return data;
}

export function restoreGuided(
  db: DB,
  data: GuidedRecords,
  noteAt: (reference: string, ordinal: number) => string | undefined,
  personNamed: (name: string) => string | undefined,
  reviewIds: ReadonlyMap<number, number>,
): void {
  const notes = new Map<string, string>();
  const people = new Map<string, string>();
  const reviews = new Map<number, number>();
  for (const row of data.notes) {
    const id = 'orphan' in row && row.orphan === true ? retiredGuidedId('note', row.id)
      : 'reference' in row && Number.isSafeInteger(row.note_ord) && row.note_ord >= 1
        ? noteAt(row.reference, row.note_ord) : undefined;
    if (typeof row.id !== 'string' || !id || notes.has(row.id)) throw new Error('guided restore: unresolved or duplicate note reference');
    notes.set(row.id, id);
  }
  for (const row of data.people) {
    const id = 'orphan' in row && row.orphan === true ? retiredGuidedId('user', row.id)
      : 'person' in row ? personNamed(row.person) : undefined;
    if (typeof row.id !== 'string' || !id || people.has(row.id)) throw new Error('guided restore: unresolved or duplicate person reference');
    people.set(row.id, id);
  }
  for (const row of data.reviews) {
    const id = reviewIds.get(row.review_ord);
    if (!Number.isSafeInteger(row.id) || !id || reviews.has(row.id)) throw new Error('guided restore: unresolved or duplicate review reference');
    reviews.set(row.id, id);
  }
  const lookup = <T>(map: ReadonlyMap<T, T>, id: T, kind: string): T => {
    const value = map.get(id);
    if (value === undefined) throw new Error(`guided restore: unmapped ${kind} reference ${id}`);
    return value;
  };
  const refs: References = {
    note: id => lookup(notes, id, 'note'),
    user: id => lookup(people, id, 'person'),
    review: id => lookup(reviews, id, 'review'),
  };
  db.transaction(() => {
    for (const table of GUIDED_TABLES) {
      const columns = GUIDED_COLUMNS[table];
      // Event ids remain ledger sequence numbers: undo links and high-water
      // barriers (including a boundary on another passage) keep their meaning.
      const rows = table === 'guided_events' ? data.tables[table].toSorted((a, b) => Number(a.id) - Number(b.id)) : data.tables[table];
      for (const row of rows) {
        const translated = translateGuidedRow(table, row, refs);
        db.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
          .run(...columns.map(column => translated[column]!));
      }
    }
  }).immediate();
}
