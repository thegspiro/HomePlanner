import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { DB } from '../../db.ts';
import { badRequest, HttpError, notFound } from '../../lib/http.ts';
import { rid } from '../../lib/ids.ts';
import { singleLine } from '../../lib/text.ts';
import { pluralOf, SHIPPED_MEMORY, type MemoryWords } from '../../../shared/memory.ts';
import { oldSchedulerSql } from './anki-state.ts';
import { invalidateGuidedTask } from './guided/lifecycle.ts';
import { setsInstalled } from './set-scope.ts';
import { studySwitched } from './study/state.ts';

/**
 * What the house memorizes: every deck belongs to a set, and only the decks of a
 * set in use reach practice, the wall, the daily task and the counts
 * (docs/superpowers/specs/2026-12-24-memory-sets-design.md).
 *
 * Nothing about a deck changes while its set is away: its notes, members and
 * schedules stay, and its due dates move on by the time away when it comes back.
 */

export const VERSES_SET = 'verses';
export const POEMS_SET = 'poems';
/** Every set at once, wherever one set's id is asked for. */
export const ALL_SETS = 'all';

const POEMS_FILE = join(resolve(import.meta.dir, '..', '..', '..'), 'data', 'poems.md');
export const POEMS_DECK = 'Poems & famous lines';
const MAX_NAME = 40;
const MAX_WORD = 20;
const MAX_SETS = 20;

export type MemorySet = {
  id: string;
  name: string;
  one: string;
  sort: number;
  active: number;
  paused_at: string | null;
  stocked: number;
};

export function memorySets(db: DB): MemorySet[] {
  if (!setsInstalled(db)) return [];
  return db.query<MemorySet, []>('SELECT id, name, one, sort, active, paused_at, stocked FROM memory_sets ORDER BY sort, id').all();
}

/** The one set in use, or `all`. */
export function setInUse(db: DB): string {
  const active = memorySets(db).filter((set) => set.active === 1);
  if (active.length > 1) return ALL_SETS;
  return active[0]?.id ?? VERSES_SET;
}

/** The words every screen uses for what is memorized now. */
export function memoryWords(db: DB): MemoryWords {
  const using = setInUse(db);
  if (using === VERSES_SET || studySwitched(db)) return SHIPPED_MEMORY;
  if (using === ALL_SETS) return { set: ALL_SETS, one: 'passage', many: 'passages', menu: 'Memory' };
  return wordsOfSet(db, using);
}

/** One set's own words, whichever set is in use. */
export function wordsOfSet(db: DB, id: string): MemoryWords {
  const set = memorySets(db).find((s) => s.id === id);
  if (!set || set.id === VERSES_SET) return SHIPPED_MEMORY;
  return { set: set.id, one: set.one, many: pluralOf(set.one), menu: set.id === POEMS_SET ? 'Poems & memory' : 'Memory' };
}

/** The same for a payload: nothing at all while the house is on Bible verses, so those answers stay as they were. */
export function memoryField(db: DB): { memory?: MemoryWords } {
  const memory = memoryWords(db);
  return memory.set === VERSES_SET ? {} : { memory };
}

export type MemoryView = {
  using: string;
  /** `pieces` are learned by heart; `cards` are the rest, such as questions. */
  sets: { id: string; name: string; one: string; pieces: number; cards: number }[];
};

/** The Keeper's Desk's view. The poems not yet written are counted from their file, so the choice says what it brings. */
export function memoryView(db: DB): MemoryView {
  return {
    using: setInUse(db),
    sets: memorySets(db).map((set) => {
      const held = db
        .query<{ pieces: number; cards: number }, [string]>(
          `SELECT COALESCE(SUM(n.kind = 'verse'), 0) AS pieces, COALESCE(SUM(n.kind <> 'verse'), 0) AS cards
             FROM notes n JOIN decks d ON d.id = n.deck_id WHERE d.set_id = ?`,
        )
        .get(set.id)!;
      const waiting = set.id === POEMS_SET && set.stocked === 0 ? poems().length : 0;
      return { id: set.id, name: set.name, one: set.one, pieces: held.pieces + waiting, cards: held.cards };
    }),
  };
}

/** The set a new deck joins: the one asked for, else the one in use. */
export function setForNewDeck(db: DB, asked: unknown): string {
  if (asked === undefined || asked === null || asked === '') {
    const using = setInUse(db);
    return using === ALL_SETS ? VERSES_SET : using;
  }
  if (typeof asked !== 'string' || !memorySets(db).some((set) => set.id === asked)) throw badRequest('no such set');
  return asked;
}

export function setOfDeck(db: DB, deckId: string): string {
  if (!setsInstalled(db)) return VERSES_SET;
  return db.query<{ set_id: string }, [string]>('SELECT set_id FROM decks WHERE id = ?').get(deckId)?.set_id ?? VERSES_SET;
}

export function putDeckInSet(db: DB, deckId: string, setId: string): void {
  db.query('UPDATE decks SET set_id = ? WHERE id = ?').run(setId, deckId);
}

/** Those who study something already, else (nobody does) everyone in the house who is not a guest. */
export function learners(db: DB): string[] {
  // guests: already filters guests: ids only, everyone in the house who is not one
  const everyone = db
    .query<{ id: string; studies: number }, []>(
      `SELECT id, id IN (SELECT user_id FROM deck_members) AS studies FROM users
        WHERE role <> 'guest' AND disabled_at IS NULL ORDER BY sort, id`,
    )
    .all();
  const studying = everyone.filter((person) => person.studies === 1);
  return (studying.length ? studying : everyone).map((person) => person.id);
}

export type Poem = { reference: string; text: string };

/** data/poems.md, line breaks kept. A file that is there and reads as nothing is an error, never an empty deck. */
export function poems(): Poem[] {
  const out = readFileSync(POEMS_FILE, 'utf8')
    .split(/^## /m)
    .slice(1)
    .map((part) => {
      const end = part.indexOf('\n');
      return { reference: part.slice(0, end).trim(), text: part.slice(end).trim() };
    });
  if (out.length === 0 || out.some((poem) => !poem.reference || !poem.text)) throw new Error(`${POEMS_FILE} holds no poems, or an empty one`);
  return out;
}

function refuseAfterSwitch(db: DB): void {
  if (studySwitched(db)) throw new HttpError(409, 'the new Remembrall keeps its own decks, so there are no sets to choose', 'switched');
}

/**
 * Put one set in use, or all of them. `stock` writes the poems' deck the first
 * time they are chosen (index.ts, which owns note saving). One transaction: a
 * house is never left with no set in use.
 */
export function chooseSet(db: DB, id: unknown, at: Date, stock: (setId: string) => void): MemoryView {
  refuseAfterSwitch(db);
  if (typeof id !== 'string') throw badRequest('say which set');
  const run = db.transaction(() => {
    const sets = memorySets(db);
    if (id !== ALL_SETS && !sets.some((set) => set.id === id)) throw notFound('no such set');
    for (const set of sets) {
      const wanted = id === ALL_SETS || set.id === id;
      if (wanted === (set.active === 1)) continue;
      if (wanted) {
        if (set.stocked === 0) stock(set.id);
        if (set.paused_at !== null) moveDueDates(db, set.id, at.getTime() - new Date(set.paused_at).getTime());
        db.query('UPDATE memory_sets SET active = 1, paused_at = NULL, stocked = 1 WHERE id = ?').run(set.id);
      } else {
        db.query('UPDATE memory_sets SET active = 0, paused_at = ? WHERE id = ?').run(at.toISOString(), set.id);
        // A guided part already dealt from this set must not be asked again.
        for (const note of db.query<{ id: string }, [string]>('SELECT n.id FROM notes n JOIN decks d ON d.id = n.deck_id WHERE d.set_id = ?').all(set.id)) {
          invalidateGuidedTask(db, note.id);
        }
      }
    }
  });
  run.immediate();
  return memoryView(db);
}

/** Every schedule of a set moves on by the time it was away. A person whose cards are in Anki is left alone: those rows are frozen. */
function moveDueDates(db: DB, setId: string, away: number): void {
  if (away <= 0) return;
  const later = `+${(away / 1000).toFixed(3)} seconds`;
  const moved = (table: string) => `UPDATE ${table} SET due = strftime('%Y-%m-%dT%H:%M:%fZ', due, ?1)
    WHERE ${oldSchedulerSql(db, `${table}.user_id`)} AND `;
  db.query(`${moved('verse_state')} note_id IN (SELECT n.id FROM notes n JOIN decks d ON d.id = n.deck_id WHERE d.set_id = ?2)`).run(later, setId);
  db.query(`${moved('review_state')} card_id IN (SELECT c.id FROM cards c JOIN notes n ON n.id = c.note_id JOIN decks d ON d.id = n.deck_id WHERE d.set_id = ?2)`).run(later, setId);
}

/**
 * A set of the house's own, with its first deck. It waits out of use until it is
 * chosen, or joins at once while all sets are in use. `makeDeck` refuses a name
 * another deck has.
 */
export function addSet(db: DB, input: { name?: unknown; one?: unknown }, makeDeck: (name: string, setId: string) => string): { id: string; deck: string } {
  refuseAfterSwitch(db);
  if (typeof input.name !== 'string' || !input.name.trim()) throw badRequest('a set needs a name');
  if (typeof input.one !== 'string' || !input.one.trim()) throw badRequest('say what one is called, such as line');
  const name = singleLine(input.name, 'name');
  const one = singleLine(input.one, 'what one is called').toLowerCase();
  if (name.length > MAX_NAME) throw badRequest(`keep the name under ${MAX_NAME + 1} characters`);
  if (one.length > MAX_WORD || !/^\p{L}[\p{L} '-]*$/u.test(one)) throw badRequest(`what one is called must be a word of at most ${MAX_WORD} letters`);
  return db.transaction(() => {
    const sets = memorySets(db);
    if (sets.length >= MAX_SETS) throw badRequest(`the house keeps up to ${MAX_SETS} sets`);
    if (sets.some((set) => set.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, `There's already a set called ${name}.`, 'conflict');
    const id = rid('set');
    const inUse = setInUse(db) === ALL_SETS ? 1 : 0;
    db.query('INSERT INTO memory_sets (id, name, one, sort, active, paused_at, stocked) VALUES (?, ?, ?, ?, ?, NULL, 1)')
      .run(id, name, one, Math.max(...sets.map((set) => set.sort)) + 1, inUse);
    return { id, deck: makeDeck(name, id) };
  })();
}

export type WeeklyPiece = { reference: string; text: string; set?: string };

/**
 * The wall's piece for a week, from the sets in use: each week the next set with
 * something to show, and the next piece within it. With one set that is simply
 * the next piece each week. A piece that is not scripture carries its set.
 */
export function pieceForWeek(candidates: readonly { reference: string | null; text: string; set_id: string }[], week: number): WeeklyPiece | null {
  const bySet = [...Map.groupBy(candidates, (piece) => piece.set_id).entries()];
  if (bySet.length === 0) return null;
  const [set, pieces] = bySet[week % bySet.length]!;
  const pick = pieces[Math.floor(week / bySet.length) % pieces.length]!;
  return { reference: pick.reference ?? '', text: pick.text, ...(set === VERSES_SET ? {} : { set }) };
}

// ── export and restore ───────────────────────────────────────────────────────

export const SETS_EXPORT = 'scriptorium/sets.json';

/** The sets and each deck's set, or null while both are as shipped, so a house that never chose exports what it always did. */
export function exportSets(db: DB): string | null {
  const sets = memorySets(db);
  const decks = setsInstalled(db)
    ? db.query<{ deck: string; set: string }, [string]>('SELECT slug AS deck, set_id AS "set" FROM decks WHERE set_id <> ? ORDER BY slug').all(VERSES_SET)
    : [];
  const shipped = decks.length === 0 && sets.every((set) =>
    set.paused_at === null && ((set.id === VERSES_SET && set.active === 1) || (set.id === POEMS_SET && set.active === 0 && set.stocked === 0)));
  return shipped ? null : `${JSON.stringify({ version: 1, sets, decks }, null, 2)}\n`;
}

/** Restore exactly what `exportSets` writes; `deckFor` finds a restored deck by the slug it was exported under. */
export function restoreSets(db: DB, content: string, deckFor: (slug: string) => string | undefined): void {
  const bad = (why: string) => new Error(`${SETS_EXPORT}: ${why}`);
  const file = JSON.parse(content) as { version?: unknown; sets?: unknown; decks?: unknown };
  if (file?.version !== 1 || !Array.isArray(file.sets) || !Array.isArray(file.decks)) throw bad('expected version 1 with sets and decks');
  const isFlag = (value: unknown) => value === 0 || value === 1;
  const ids = new Set<string>();
  for (const value of file.sets) {
    const set = value as MemorySet;
    if (
      !set || typeof set !== 'object' || Object.keys(set).sort().join(',') !== 'active,id,name,one,paused_at,sort,stocked' ||
      typeof set.id !== 'string' || set.id === ALL_SETS || !/^[a-z0-9_]+$/.test(set.id) || typeof set.name !== 'string' || !set.name ||
      typeof set.one !== 'string' || !set.one || !Number.isInteger(set.sort) || !isFlag(set.active) || !isFlag(set.stocked) ||
      (set.paused_at !== null && (typeof set.paused_at !== 'string' || Number.isNaN(Date.parse(set.paused_at))))
    ) throw bad(`cannot read set ${JSON.stringify(value)}`);
    if (ids.has(set.id)) throw bad(`set ${set.id} appears twice`);
    ids.add(set.id);
    db.query(
      `INSERT INTO memory_sets (id, name, one, sort, active, paused_at, stocked) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, one = excluded.one, sort = excluded.sort,
         active = excluded.active, paused_at = excluded.paused_at, stocked = excluded.stocked`,
    ).run(set.id, set.name, set.one, set.sort, set.active, set.paused_at, set.stocked);
  }
  if (!ids.has(VERSES_SET) || !ids.has(POEMS_SET)) throw bad('the shipped sets are missing');
  if (!memorySets(db).some((set) => set.active === 1)) throw bad('no set is in use');
  for (const value of file.decks) {
    const row = value as { deck?: unknown; set?: unknown };
    const deck = typeof row?.deck === 'string' ? deckFor(row.deck) : undefined;
    if (!deck) throw bad(`names deck ${JSON.stringify(row?.deck)}, which this export does not hold`);
    if (typeof row.set !== 'string' || !ids.has(row.set)) throw bad(`deck ${JSON.stringify(row.deck)} names an unknown set`);
    putDeckInSet(db, deck, row.set);
  }
}
