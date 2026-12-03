import type { SQLQueryBindings } from 'bun:sqlite';
import type { DB } from '../../../db.ts';
import type { ExportFile, RestorePeople } from '../../../module.ts';
import { exactKeys } from '../../../lib/restore.ts';
import { deckFiles, FIXED_FILES, STUDY_COLUMNS, STUDY_DIR, type Column, type StudyTable } from './export.ts';
import { studySwitched } from './state.ts';
import { installRecordFreeze } from './switch.ts';

/**
 * Brings the second card store back from `scriptorium/study/` (P11).
 *
 * Runs inside the scriptorium restore's one transaction, after the old record,
 * so a refusal here leaves no Remembrall row at all. An export from before the
 * switch has no study folder and restores nothing here. Every row comes back by
 * its own id; people come back by name (`person:<name>`) to the ids this
 * restore gave them, and an id that named nobody (`id:<id>`) comes back as it
 * was. The switch marker is written last: every gate and the record freeze read
 * it, so nothing is "switched" until every row it stands for is in.
 */
export function restoreStudy(db: DB, files: readonly ExportFile[], people: RestorePeople): void {
  const prefix = `${STUDY_DIR}/`;
  const study = files.filter((f) => f.path.startsWith(prefix));
  if (study.length === 0) return;

  const texts = new Map<string, string>();
  for (const f of study) {
    const name = f.path.slice(prefix.length);
    if (name.includes('/') || typeof f.content !== 'string') throw new Error(`${f.path} is not a plain file`);
    texts.set(name, f.content);
  }
  const missing = FIXED_FILES.filter((name) => !texts.has(name));
  if (missing.length) throw new Error(`${STUDY_DIR} export is incomplete: missing ${missing.join(', ')}`);

  const parse = (name: string): unknown => {
    try {
      return JSON.parse(texts.get(name)!);
    } catch {
      throw new Error(`${STUDY_DIR}/${name} must contain valid JSON`);
    }
  };
  const rowsOf = (name: string): Record<string, unknown>[] => {
    const parsed = parse(name);
    if (!Array.isArray(parsed)) throw new Error(`${STUDY_DIR}/${name} must contain an array`);
    return parsed.map((r, i) => {
      if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`${STUDY_DIR}/${name} row ${i} is malformed`);
      return r as Record<string, unknown>;
    });
  };

  const decks = rowsOf('decks.json');
  const expected = new Set<string>(FIXED_FILES);
  for (const [i, d] of decks.entries()) {
    if (typeof d.slug !== 'string' || !/^[a-z0-9-]+$/.test(d.slug) || typeof d.kind !== 'string') {
      throw new Error(`${STUDY_DIR}/decks.json row ${i} is malformed`);
    }
    for (const name of deckFiles(d.slug, d.kind)) {
      if (expected.has(name)) throw new Error(`${STUDY_DIR}/decks.json row ${i} names a deck twice`);
      expected.add(name);
    }
  }
  const absent = [...expected].filter((name) => !texts.has(name));
  if (absent.length) throw new Error(`${STUDY_DIR} export is incomplete: missing ${absent.join(', ')}`);
  const unknown = [...texts.keys()].filter((name) => !expected.has(name));
  if (unknown.length) throw new Error(`${STUDY_DIR}/${unknown[0]} is not a file this export writes`);

  const person = (v: string, where: string): string => {
    if (v.startsWith('person:')) {
      const id = people.byName(v.slice(7));
      if (!id) throw new Error(`${where} names nobody in people.md: ${JSON.stringify(v.slice(7))}`);
      return id;
    }
    if (v.startsWith('id:') && v.length > 3) return v.slice(3);
    throw new Error(`${where} has a malformed person ${JSON.stringify(v)}`);
  };
  const value = (c: Column, v: unknown, where: string): SQLQueryBindings => {
    const at = `${where} ${c.name}`;
    if (v === null) {
      if (!c.nullable) throw new Error(`${at} must not be empty`);
      return null;
    }
    switch (c.kind) {
      case 'text':
        if (typeof v !== 'string') throw new Error(`${at} must be text`);
        return v;
      case 'int':
        if (!Number.isSafeInteger(v)) throw new Error(`${at} must be a whole number`);
        return v as number;
      case 'real':
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${at} must be a number`);
        return v;
      case 'json':
        if (v === undefined) throw new Error(`${at} is missing`);
        return JSON.stringify(v);
      case 'person':
        if (typeof v !== 'string') throw new Error(`${at} must name a person`);
        return person(v, at);
      case 'actor':
        if (typeof v !== 'string' || !v) throw new Error(`${at} must name who acted`);
        return v.startsWith('user:') ? `user:${person(v.slice(5), at)}` : v;
    }
  };

  /** Checks one row's keys and values against its table, and inserts it after the implied columns. */
  const insert = (
    table: StudyTable,
    row: Record<string, unknown>,
    where: string,
    implied: Record<string, SQLQueryBindings> = {},
    nested: readonly string[] = [],
  ): void => {
    const columns = STUDY_COLUMNS[table];
    if (!exactKeys(row, [...columns.map((c) => c.name), ...nested])) throw new Error(`${where} has the wrong fields`);
    const names = [...Object.keys(implied), ...columns.map((c) => c.name)];
    const values = [...Object.values(implied), ...columns.map((c) => value(c, row[c.name], where))];
    try {
      db.query(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...values);
    } catch (error) {
      throw new Error(`${where} cannot be restored: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const object = (v: unknown, where: string): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${where} is malformed`);
    return v as Record<string, unknown>;
  };
  const array = (v: unknown, where: string): unknown[] => {
    if (!Array.isArray(v)) throw new Error(`${where} must be a list`);
    return v;
  };

  // Shared content: decks with their options, members and numbers; verses; notes, their media, their cards.
  for (const [i, d] of decks.entries()) {
    const where = `${STUDY_DIR}/decks.json row ${i}`;
    insert('scriptorium_decks', d, where, {}, ['options', 'members', 'person_limits']);
    const deckId = d.id as string;
    if (d.options !== null) insert('scriptorium_deck_options', object(d.options, `${where} options`), `${where} options`, { deck_id: deckId });
    array(d.members, `${where} members`).forEach((m, j) =>
      insert('scriptorium_deck_members', object(m, `${where} member ${j}`), `${where} member ${j}`, { deck_id: deckId }));
    array(d.person_limits, `${where} person_limits`).forEach((m, j) =>
      insert('scriptorium_person_limits', object(m, `${where} person limit ${j}`), `${where} person limit ${j}`, { deck_id: deckId }));
  }
  for (const d of decks) {
    if (d.kind !== 'verses') continue;
    const name = `${d.slug}.verses.json`;
    rowsOf(name).forEach((v, i) => insert('scriptorium_verses', v, `${STUDY_DIR}/${name} row ${i}`, { deck_id: d.id as string }));
  }
  for (const d of decks) {
    const name = `${d.slug}.notes.json`;
    rowsOf(name).forEach((n, i) => {
      const where = `${STUDY_DIR}/${name} row ${i}`;
      insert('scriptorium_notes', n, where, { deck_id: d.id as string }, ['media', 'cards']);
      const noteId = n.id as string;
      array(n.media, `${where} media`).forEach((m, j) =>
        insert('scriptorium_note_media', { media_id: m }, `${where} media ${j}`, { note_id: noteId }));
      array(n.cards, `${where} cards`).forEach((c, j) =>
        insert('scriptorium_cards', object(c, `${where} card ${j}`), `${where} card ${j}`, { note_id: noteId }));
    });
  }

  // Each person's schedules, then the permanent record: answers, actions, finished days.
  const each = (name: string, table: StudyTable) =>
    rowsOf(name).forEach((r, i) => insert(table, r, `${STUDY_DIR}/${name} row ${i}`));
  each('schedules.json', 'scriptorium_card_state');
  each('answers.json', 'scriptorium_answers');
  each('actions.json', 'scriptorium_actions');
  each('finished-days.json', 'scriptorium_finished_days');
  each('meaning-drafts.json', 'scriptorium_meaning_drafts');
  each('pile-saves.json', 'scriptorium_pile_saves');

  // Last: the marker. Triggers are schema, not export content, so a switched house's record freeze
  // is installed again here, after the whole old record is back (ISC-92).
  insert('scriptorium_switch', object(parse('switch.json'), `${STUDY_DIR}/switch.json`), `${STUDY_DIR}/switch.json`, { id: 1 });
  if (studySwitched(db)) installRecordFreeze(db);
}
