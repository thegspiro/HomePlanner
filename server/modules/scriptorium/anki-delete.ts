import type { DB } from '../../db.ts';
import type { Actor } from '../../auth.ts';
import { getUser } from '../../actor.ts';
import { audit } from '../../audit.ts';
import { forbidden, notFound } from '../../lib/http.ts';
import { now } from '../../lib/ids.ts';
import { userId } from '../../seed.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUIDED_COLUMNS } from './guided/records.ts';

/** Only the identity fields in Guided's durable record vocabulary are scrubbed;
 * words, target keys, counters, receipts and other verses' evidence stay intact. */
function withoutVerse(value: any, noteId: string, field = ''): any {
  if (value === null || typeof value !== 'object') return value;
  if (field === 'newPassages') return value.filter((id: string) => id !== noteId);
  if (Array.isArray(value)) return value.map(item => withoutVerse(item,noteId));
  if (value.passageId === noteId || value.note_id === noteId) return null;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => field !== 'passages' || key !== noteId)
    .map(([key,item]) => [key,withoutVerse(item,noteId,key)]));
}

export function anyoneInAnki(db: DB): boolean {
  return !!db.query("SELECT 1 FROM anki_switch WHERE state <> 'off' LIMIT 1").get();
}
export function isAnkiOwner(db: DB, actor: Actor): boolean {
  if (actor.kind !== 'user' || actor.via) return false;
  const person = getUser(db, actor.user.id);
  return !!person && !person.disabled_at && person.role === 'admin'
    && (!process.env.BURROW_ANKI_OWNER_ID || person.id === process.env.BURROW_ANKI_OWNER_ID);
}

/** The only scoped bypass; owns its immediate transaction, rechecks live
 * authority, and restores closed guards before commit or on rollback. */
export function deleteAnkiVerse(db: DB, actor: Actor, noteId: string): void {
  if (db.inTransaction) throw new Error('owner verse deletion must own its transaction');
  db.transaction(() => {
    if (!isAnkiOwner(db, actor)) throw forbidden('only the signed-in Anki owner can delete a verse');
    const note = db.query<{ kind: string; reference: string | null; deck_id: string }, [string]>('SELECT kind,reference,deck_id FROM notes WHERE id=?').get(noteId);
    if (!note) throw notFound('no such note');
    if (note.kind !== 'verse' || !anyoneInAnki(db)) throw forbidden('this exception is only for a switched verse');
    const scopes = new Map<string, string>();
    const deletes = [
      ['reviews', 'card_id IN (SELECT id FROM cards WHERE note_id=?)'],
      ['review_state', 'card_id IN (SELECT id FROM cards WHERE note_id=?)'],
      ['verse_state', 'note_id=?'], ['guided_passages', 'note_id=?'],
      ['guided_events', 'note_id=?'], ['guided_barriers', 'note_id=?'],
    ] as const;
    let historyRows = 0;
    for (const [table, where] of deletes) {
      const rows = db.query<{ deletion_rowid: number }, [string]>(`SELECT rowid AS deletion_rowid FROM ${table} WHERE ${where}`).all(noteId);
      historyRows += rows.length;
      scopes.set(table + ':delete', rows.length ? 'OLD.rowid IN (' + rows.map(row => row.deletion_rowid).join(',') + ')' : '0');
    }
    const updates: { table: string; rowid: number; columns: string[]; values: any[] }[] = [];
    for (const row of db.query<Record<string, any>, []>('SELECT rowid,* FROM guided_sessions').all()) {
      let current = row.current_json, last = row.last_attempt_json;
      if (current) {
        const task = withoutVerse(JSON.parse(current),noteId);
        const cleaned = task === null ? null : JSON.stringify(task);
        if (cleaned !== JSON.stringify(JSON.parse(current))) current = cleaned;
      }
      if (last && JSON.parse(last).passageId === noteId) last = null;
      if (current !== row.current_json || last !== row.last_attempt_json) {
        const columns = ['user_id','revision','last_answer_revision','attempt_ordinal','last_attempt_json','current_json','finished'];
        const updated: Record<string, any> = { ...row, current_json: current, last_attempt_json: last, last_answer_revision: last !== row.last_attempt_json && last === null ? null : row.last_answer_revision, revision: row.revision + 1 };
        updates.push({ table: 'guided_sessions', rowid: row.rowid, columns, values: columns.map(c => updated[c]) });
      }
    }
    for (const row of db.query<Record<string,any>,[string]>('SELECT rowid AS deletion_rowid,* FROM guided_events WHERE note_id <> ?').all(noteId)) {
      const updated={...row};
      for (const column of ['delta_json','receipt_json']) {
        const original=JSON.parse(row[column]);
        const cleaned=withoutVerse(original,noteId);
        if (JSON.stringify(cleaned)!==JSON.stringify(original)) updated[column]=JSON.stringify(cleaned);
      }
      if (updated.delta_json===row.delta_json && updated.receipt_json===row.receipt_json) continue;
      const columns=[...GUIDED_COLUMNS.guided_events];
      updates.push({table:'guided_events',rowid:row.deletion_rowid,columns,values:columns.map(column=>updated[column])});
    }
    for (const row of db.query<Record<string, any>, []>('SELECT rowid,* FROM guided_days').all()) {
      const passages = JSON.parse(row.new_passages_json) as string[];
      if (!passages.includes(noteId)) continue;
      const columns = ['user_id','day','spent_ms','recall_ms','new_passages_json'];
      const updated: Record<string, any> = { ...row, new_passages_json: JSON.stringify(passages.filter(id => id !== noteId)) };
      updates.push({ table: 'guided_days', rowid: row.rowid, columns, values: columns.map(c => updated[c]) });
    }
    const literal = (value: unknown) => value === null ? 'NULL' : typeof value === 'number' ? String(value) : "'" + String(value).replaceAll("'", "''") + "'";
    for (const update of updates) {
      const key = update.table + ':update';
      const exact = '(OLD.rowid=' + update.rowid + ' AND ' + update.columns.map((c,i) => 'NEW.' + c + ' IS ' + literal(update.values[i])).join(' AND ') + ')';
      scopes.set(key, scopes.has(key) ? scopes.get(key) + ' OR ' + exact : exact);
    }
    const sql = readFileSync(join(import.meta.dir, 'anki-freeze.sql'), 'utf8');
    const guards = sql.match(/CREATE TRIGGER[\s\S]+?END;/g) ?? [];
    if (guards.length !== 29) throw new Error('owner deletion guard corpus is incomplete');
    const replaceGuards = (scoped: boolean) => {
      for (const guard of guards) {
        if (!guard.includes('/* owner-delete:')) continue;
        const name = /CREATE TRIGGER IF NOT EXISTS (\w+)/.exec(guard)![1];
        db.exec('DROP TRIGGER IF EXISTS ' + name);
        db.exec(scoped ? guard.replace(/\/\* owner-delete:([\w:]+) \*\/ 0/g, (_, key: string) => scopes.get(key) ?? '0') : guard);
      }
    };
    // Transactional DDL: other connections cannot see these guards or write
    // under our IMMEDIATE lock. No other request can interleave synchronously.
    replaceGuards(true);
    try {
      for (const update of updates) db.query(`UPDATE ${update.table} SET ${update.columns.map(c => `${c}=?`).join(',')} WHERE rowid=?`).run(...update.values, update.rowid);
      // Logical history is removed explicitly before the FK cascade. Undo rows
      // reference answers; deferred FK checking permits both to leave together.
      db.exec('PRAGMA defer_foreign_keys=ON');
      for (const [table, where] of deletes) db.query(`DELETE FROM ${table} WHERE ${where}`).run(noteId);
      db.query('INSERT INTO anki_deleted_notes(note_id,deleted_at) VALUES(?,?)').run(noteId, now());
      db.query('DELETE FROM notes WHERE id=?').run(noteId);
      audit(db, actor, 'scriptorium.note.delete', noteId, { deck: note.deck_id, reference: note.reference, history_rows: historyRows, reference_rows: updates.length });
    } finally { replaceGuards(false); }
  }).immediate();
}
