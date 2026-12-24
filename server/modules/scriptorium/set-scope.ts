import type { DB } from '../../db.ts';

/** A database from before migration 015 (a rehearsal, an old export's drill) has no sets, and every deck is in use. */
export function setsInstalled(db: DB): boolean {
  return db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_sets'").get() != null;
}

/** SQL that is true for a deck of a set in use. Trusted code names the column; no request input enters it. */
export function deckInUseSql(db: DB, deckColumn: string): string {
  return setsInstalled(db)
    ? `${deckColumn} IN (SELECT ind.id FROM decks ind JOIN memory_sets ins ON ins.id = ind.set_id WHERE ins.active = 1)`
    : '1';
}

/** The same for a note, where the query does not already hold its deck. */
export function noteInUseSql(db: DB, noteColumn: string): string {
  return setsInstalled(db)
    ? `${noteColumn} IN (SELECT inn.id FROM notes inn WHERE ${deckInUseSql(db, 'inn.deck_id')})`
    : '1';
}
