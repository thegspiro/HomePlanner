import type { GuidedRecords } from './guided/records.ts';
import { did } from '../../lib/ids.ts';

type NoteIdentity = { id: string; reference: string; note_ord: number };
export type NotePlacement = { reference: string; ordinal: number; fallback: string };

function noteKey(reference: string, ordinal: number): string {
  return JSON.stringify([reference, ordinal]);
}

function validNoteId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id) && !id.startsWith('retired_');
}

/** Complete modern identities, or the partial identities carried by legacy guided records. */
export function restoreNoteIdentities(text: string | undefined, guided: GuidedRecords | null) {
  const envelope = text === undefined ? null : JSON.parse(text);
  if (text !== undefined && (envelope?.version !== 1 || !Array.isArray(envelope.notes))) {
    throw new Error('scriptorium/identities.json: invalid identity envelope');
  }
  const identities = new Map<string, string>();
  const owners = new Map<string, string>();
  const add = (rows: NoteIdentity[], complete: boolean) => {
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row || !validNoteId(row.id) || typeof row.reference !== 'string' ||
          !Number.isSafeInteger(row.note_ord) || row.note_ord < 1) {
        throw new Error('scriptorium: malformed note identity');
      }
      const key = noteKey(row.reference, row.note_ord);
      if (seen.has(key) || (owners.has(row.id) && owners.get(row.id) !== key) ||
          (identities.has(key) && identities.get(key) !== row.id) ||
          (!complete && envelope !== null && !identities.has(key))) {
        throw new Error('scriptorium: duplicate or conflicting note identity');
      }
      seen.add(key);
      identities.set(key, row.id);
      owners.set(row.id, key);
    }
  };
  if (envelope !== null) add(envelope.notes, true);
  if (guided) add(guided.notes.filter((row): row is NoteIdentity => 'reference' in row), false);
  return (placements: NotePlacement[]): string[] => {
    const consumed = new Set<string>();
    const used = new Set<string>();
    const ids = placements.map(({ reference, ordinal, fallback }) => {
      const key = noteKey(reference, ordinal);
      const identity = identities.get(key);
      if (envelope !== null && identity === undefined) throw new Error('scriptorium: missing note identity');
      let id = identity ?? fallback;
      // Legacy exports can place a surviving seeded twin at an earlier ordinal.
      // Preserve its supplied ID and give unmapped notes a deterministic free ID.
      if (identity === undefined) {
        let attempt = 0;
        while (used.has(id) || owners.has(id)) id = did('note', 'legacy-restore', key, fallback, String(++attempt));
      }
      if (used.has(id) || (owners.has(id) && owners.get(id) !== key)) {
        throw new Error('scriptorium: duplicate or conflicting note identity');
      }
      used.add(id);
      if (identity !== undefined) consumed.add(key);
      return id;
    });
    if (consumed.size !== identities.size) throw new Error('scriptorium: unresolved note identity');
    return ids;
  };
}

/** Reserve every supplied review ID before allocating any legacy missing IDs. */
export function restoreReviewIdentities(text: string | undefined, guided: GuidedRecords | null, times: string[]): number[] {
  const envelope = text === undefined ? null : JSON.parse(text);
  if (envelope !== null && !Array.isArray(envelope.reviews)) throw new Error('scriptorium: missing review identities');
  const identities = new Map<number, number>();
  const reserved = new Set<number>();
  const add = (rows: { id: number; review_ord: number }[], complete: boolean) => {
    const seen = new Set<number>();
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.id) || row.id < 1 ||
          !Number.isSafeInteger(row.review_ord) || row.review_ord < 1 || row.review_ord > times.length) {
        throw new Error('scriptorium: malformed or unresolved review identity');
      }
      const prior = identities.get(row.review_ord);
      if (seen.has(row.review_ord) || (prior !== undefined && prior !== row.id) ||
          (prior === undefined && reserved.has(row.id)) ||
          (!complete && envelope !== null && prior === undefined)) {
        throw new Error('scriptorium: duplicate or conflicting review identity');
      }
      seen.add(row.review_ord);
      reserved.add(row.id);
      identities.set(row.review_ord, row.id);
    }
  };
  if (envelope !== null) {
    add(envelope.reviews, true);
    if (identities.size !== times.length) throw new Error('scriptorium: missing review identity');
  }
  if (guided) add(guided.reviews, false);
  const result: number[] = [];
  // File order is the tie-breaker for legacy rows. Known IDs must respect it.
  const groups = new Map<string, number[]>();
  times.forEach((time, index) => {
    const group = groups.get(time);
    if (group) group.push(index);
    else groups.set(time, [index]);
  });
  const gaps: { indexes: number[]; lower: number; upper: number }[] = [];
  for (const group of groups.values()) {
    let previous = 0;
    let missing: number[] = [];
    for (const index of group) {
      const id = identities.get(index + 1);
      if (id === undefined) {
        missing.push(index);
        continue;
      }
      if (id <= previous) throw new Error('scriptorium: conflicting review identity order');
      gaps.push({ indexes: missing, lower: previous, upper: id });
      missing = [];
      previous = id;
      result[index] = id;
    }
    gaps.push({ indexes: missing, lower: previous, upper: Infinity });
  }
  // Fill bounded gaps first. An unrelated timestamp must not consume the only
  // free ID before a known tied answer (e.g. missing, then known ID 2).
  const successors = new Map<number, number>();
  const nextFree = (start: number): number => {
    let candidate = start;
    const path: number[] = [];
    while (reserved.has(candidate)) {
      path.push(candidate);
      candidate = successors.get(candidate) ?? candidate + 1;
    }
    for (const occupied of path) successors.set(occupied, candidate);
    return candidate;
  };
  for (const gap of gaps.sort((a, b) => a.upper - b.upper)) {
    let id = gap.lower + 1;
    for (const index of gap.indexes) {
      id = nextFree(id);
      if (!Number.isSafeInteger(id) || id >= gap.upper) throw new Error('scriptorium: conflicting review identity order');
      result[index] = id;
      reserved.add(id++);
    }
  }
  return result;
}
