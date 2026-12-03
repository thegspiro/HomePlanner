import type { DB } from '../../../db.ts';
import type { ExportFile } from '../../../module.ts';
import { TextNormalization } from '../../../lib/text.ts';
import { studySwitched } from './state.ts';

/**
 * The second card store in the nightly export (P11).
 *
 * Written only once the switch marker exists, so before the switch the export
 * is byte for byte what it always was. Everything goes under
 * `scriptorium/study/`, as JSON a restore reads back by each row's own id,
 * plus one markdown page per deck for a person to read. The undo stack and the
 * fitted weights stay out (`NOT_IN_THE_EXPORT`): today-only and derived.
 *
 * People are written by name, because a restore gives every person its own id
 * (`did('user', slug)`), never the one the live house had:
 *   - a person column holds `person:<name>` for someone in the house, or
 *     `id:<id>` for an id that names nobody now (an answer outlives a person);
 *   - an actor column (`by_actor`) holds `user:` and the same person form,
 *     or an agent's or anonymous ref exactly as it was stored.
 * JSON columns go out parsed, and come back through `JSON.stringify`, which is
 * how the store wrote them, so the stored text is the same.
 */

export const STUDY_DIR = 'scriptorium/study';

export type Kind = 'text' | 'int' | 'real' | 'json' | 'person' | 'actor';
export type Column = { name: string; kind: Kind; nullable: boolean };

const spec = (...cols: string[]): Column[] =>
  cols.map((c) => {
    const [name, kind] = c.split(':') as [string, string];
    return { name, kind: kind.replace('?', '') as Kind, nullable: kind.endsWith('?') };
  });

/**
 * Each durable table's columns as the export writes them, in table order. A
 * column a row's file implies (a deck's notes file names the deck) is left out
 * here and named in `IMPLIED`. `test/remembrall-export-restore.test.ts` checks
 * that these two cover every column of every table the export carries.
 */
export const STUDY_COLUMNS = {
  scriptorium_switch: spec('switched_at:text', 'switched_by:person', 'code_commit:text', 'snapshot_sha256:text', 'counts:json'),
  scriptorium_decks: spec('id:text', 'slug:text', 'name:text', 'kind:text', 'sort:int', 'created_by:person?', 'created_at:text'),
  scriptorium_deck_options: spec(
    'preset_name:text', 'new_per_day:int', 'reviews_per_day:int', 'learning_steps:json', 'relearning_steps:json',
    'leech_threshold:int', 'leech_action:text', 'desired_retention:real', 'bury_new:int', 'bury_reviews:int',
    'bury_interday:int', 'max_interval_days:int', 'weights:json?', 'updated_by:person?', 'updated_at:text',
  ),
  scriptorium_deck_members: spec('user_id:person', 'added_by:person?', 'added_at:text'),
  scriptorium_person_limits: spec('user_id:person', 'new_per_day:int', 'set_by:person?', 'set_at:text'),
  scriptorium_verses: spec(
    'id:text', 'reference:text', 'reference_key:text', 'text:text', 'position:int', 'status:text', 'source:text?',
    'created_by:person?', 'created_at:text',
  ),
  scriptorium_notes: spec(
    'id:text', 'verse_id:text?', 'kind:text', 'fields:json', 'pile_kind:text?', 'place:int', 'origin:text',
    'created_by:person?', 'created_at:text', 'updated_by:person?', 'updated_at:text',
  ),
  scriptorium_note_media: spec('media_id:text'),
  scriptorium_cards: spec('id:text', 'ord:int', 'empty:int', 'created_at:text'),
  scriptorium_card_state: spec(
    'card_id:text', 'user_id:person', 'type:int', 'due_at:text?', 'due_day:text?', 'interval_days:int', 'stability:real?',
    'difficulty:real?', 'step:int', 'reps:int', 'lapses:int', 'last_review_at:text?', 'last_review_day:text?',
    'suspended:int', 'buried_on:text?', 'buried_kind:text?', 'leech:int',
  ),
  scriptorium_answers: spec(
    'id:int', 'answer_id:text', 'card_id:text', 'user_id:person', 'by_user:person', 'by_actor:actor', 'rating:int',
    'type_before:int', 'type_after:int', 'interval_before:int', 'interval_after:int', 'stability_after:real',
    'difficulty_after:real', 'due_after:text', 'answered_at:text', 'day:text', 'duration_ms:int?', 'undone_at:text?',
    'params_id:text?',
  ),
  scriptorium_actions: spec(
    'id:int', 'user_id:person', 'card_id:text?', 'deck_id:text?', 'kind:text', 'by_user:person', 'by_actor:actor',
    'day:text', 'at:text', 'detail:json?', 'undone_at:text?',
  ),
  scriptorium_finished_days: spec('user_id:person', 'day:text', 'kind:text', 'answer_row:int?', 'at:text'),
  scriptorium_meaning_drafts: spec(
    'id:text', 'verse_id:text', 'question:text', 'answer:text', 'status:text', 'origin:text', 'drafted_at:text',
    'edited_by:person?', 'approved_by:person?', 'approved_at:text?', 'note_id:text?',
  ),
  scriptorium_pile_saves: spec('id:int', 'verse_id:text', 'built:json', 'saved:json', 'by_user:person', 'at:text'),
} as const satisfies Record<string, Column[]>;

export type StudyTable = keyof typeof STUDY_COLUMNS;

/** The columns a row's place in the export implies rather than writes. */
export const IMPLIED: Partial<Record<StudyTable, readonly string[]>> = {
  scriptorium_switch: ['id'],
  scriptorium_deck_options: ['deck_id'],
  scriptorium_deck_members: ['deck_id'],
  scriptorium_person_limits: ['deck_id'],
  scriptorium_verses: ['deck_id'],
  scriptorium_notes: ['deck_id'],
  scriptorium_note_media: ['note_id'],
  scriptorium_cards: ['note_id'],
};

/** The files every study export holds, beside one set per deck. */
export const FIXED_FILES = [
  'actions.json',
  'answers.json',
  'decks.json',
  'finished-days.json',
  'meaning-drafts.json',
  'pile-saves.json',
  'schedules.json',
  'switch.json',
] as const;

/** A deck's own files: its notes and cards, its verses (a verses deck), and its page. */
export function deckFiles(slug: string, kind: string): string[] {
  return kind === 'verses' ? [`${slug}.md`, `${slug}.notes.json`, `${slug}.verses.json`] : [`${slug}.md`, `${slug}.notes.json`];
}

type Row = Record<string, unknown>;

/** Encodes a stored row by its spec: people by name, JSON parsed. */
function encoder(db: DB, text: TextNormalization) {
  const names = new Map(
    db
      // guests: export/restore/migration: family data, people preserved by display name.
      .query<{ id: string; name: string }, []>('SELECT id, name FROM users')
      .all()
      .map((u) => [u.id, text.line(u.name, `users:${u.id}:name`)]),
  );
  const person = (id: string): string => (names.has(id) ? `person:${names.get(id)}` : `id:${id}`);
  const value = (c: Column, v: unknown): unknown => {
    if (v === null || v === undefined) return null;
    switch (c.kind) {
      case 'person':
        return person(String(v));
      case 'actor':
        return String(v).startsWith('user:') ? `user:${person(String(v).slice(5))}` : v;
      case 'json':
        return JSON.parse(String(v));
      default:
        return v;
    }
  };
  const row = (table: StudyTable, stored: Row): Row =>
    Object.fromEntries(STUDY_COLUMNS[table].map((c) => [c.name, value(c, stored[c.name])]));
  return { row, person };
}

const json = (path: string, data: unknown): ExportFile => ({
  path: `${STUDY_DIR}/${path}`,
  content: JSON.stringify(data, null, 2) + '\n',
});

/** Sorts rows by the text of the named fields, so an order never rests on a person's id. */
function byText<T extends Row>(rows: T[], ...fields: string[]): T[] {
  const key = (r: T) => JSON.stringify(fields.map((f) => r[f]));
  return rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Every study file, or none before the switch. Runs inside the scriptorium export's one read transaction. */
export function exportStudy(db: DB, text = new TextNormalization()): ExportFile[] {
  if (!studySwitched(db)) return [];
  const { row } = encoder(db, text);
  const all = (sql: string, ...params: string[]) => db.query<Row, string[]>(sql).all(...params);
  const files: ExportFile[] = [];

  files.push(json('switch.json', row('scriptorium_switch', all('SELECT * FROM scriptorium_switch WHERE id = 1')[0]!)));

  const decks = all('SELECT * FROM scriptorium_decks ORDER BY sort, slug, id');
  files.push(
    json(
      'decks.json',
      decks.map((d) => {
        const options = all('SELECT * FROM scriptorium_deck_options WHERE deck_id = ?', String(d.id))[0];
        return {
          ...row('scriptorium_decks', d),
          options: options ? row('scriptorium_deck_options', options) : null,
          members: byText(
            all('SELECT * FROM scriptorium_deck_members WHERE deck_id = ?', String(d.id)).map((m) => row('scriptorium_deck_members', m)),
            'user_id',
          ),
          person_limits: byText(
            all('SELECT * FROM scriptorium_person_limits WHERE deck_id = ?', String(d.id)).map((m) => row('scriptorium_person_limits', m)),
            'user_id',
          ),
        };
      }),
    ),
  );

  for (const d of decks) {
    const slug = String(d.slug);
    const verses = all('SELECT * FROM scriptorium_verses WHERE deck_id = ? ORDER BY position, id', String(d.id));
    const notes = all(
      `SELECT n.* FROM scriptorium_notes n LEFT JOIN scriptorium_verses v ON v.id = n.verse_id
        WHERE n.deck_id = ? ORDER BY v.position, n.place, n.id`,
      String(d.id),
    ).map((n) => ({
      ...row('scriptorium_notes', n),
      media: all('SELECT media_id FROM scriptorium_note_media WHERE note_id = ? ORDER BY media_id', String(n.id)).map((m) => m.media_id),
      cards: all('SELECT * FROM scriptorium_cards WHERE note_id = ? ORDER BY ord, id', String(n.id)).map((c) => row('scriptorium_cards', c)),
    }));
    files.push({ path: `${STUDY_DIR}/${slug}.md`, content: deckPage(d, verses, notes) });
    files.push(json(`${slug}.notes.json`, notes));
    if (d.kind === 'verses') files.push(json(`${slug}.verses.json`, verses.map((v) => row('scriptorium_verses', v))));
  }

  files.push(
    json(
      'schedules.json',
      byText(all('SELECT * FROM scriptorium_card_state').map((s) => row('scriptorium_card_state', s)), 'card_id', 'user_id'),
    ),
  );
  files.push(json('answers.json', all('SELECT * FROM scriptorium_answers ORDER BY id').map((a) => row('scriptorium_answers', a))));
  files.push(json('actions.json', all('SELECT * FROM scriptorium_actions ORDER BY id').map((a) => row('scriptorium_actions', a))));
  files.push(
    json(
      'finished-days.json',
      byText(all('SELECT * FROM scriptorium_finished_days').map((f) => row('scriptorium_finished_days', f)), 'user_id', 'day'),
    ),
  );
  files.push(
    json('meaning-drafts.json', all('SELECT * FROM scriptorium_meaning_drafts ORDER BY id').map((m) => row('scriptorium_meaning_drafts', m))),
  );
  files.push(json('pile-saves.json', all('SELECT * FROM scriptorium_pile_saves ORDER BY id').map((p) => row('scriptorium_pile_saves', p))));
  return files;
}

// ── the page a person reads ──────────────────────────────────────────────────

/** One line of a note's fields: their words, pictures and recordings named, every break a space. */
function words(value: unknown): string {
  const parts: string[] = [];
  const walk = (v: unknown, key?: string): void => {
    if (key === 'img' || key === 'image') parts.push(' [picture] ');
    else if (key === 'sound' || key === 'audio') parts.push(' [recording] ');
    else if (key === 'br') parts.push(' ');
    else if (typeof v === 'string') parts.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(value);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function fieldsLine(fields: unknown): string {
  if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
    return Object.entries(fields)
      .map(([name, value]) => `${name}: ${words(value)}`)
      .join(' · ');
  }
  return words(fields);
}

const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

function deckPage(deck: Row, verses: Row[], notes: (Row & { cards: Row[] })[]): string {
  const noteLine = (n: Row & { cards: Row[] }) => {
    const shown = n.cards.filter((c) => c.empty === 0).length;
    const label = [n.pile_kind, n.kind].filter(Boolean).join(', ');
    return `- ${label} (${shown} card${shown === 1 ? '' : 's'}): ${fieldsLine(n.fields)}\n`;
  };
  let page =
    `# ${oneLine(deck.name)}\n\n` +
    `The Remembrall deck as a person reads it. A restore reads the JSON files beside this page, not this page.\n\n`;
  if (deck.kind === 'verses') {
    for (const v of verses) {
      page += `## ${oneLine(v.reference)}${v.status === 'waiting' ? ' (waiting in Add a verse)' : ''}\n\n${oneLine(v.text)}\n\n`;
      const own = notes.filter((n) => n.verse_id === v.id);
      page += own.map(noteLine).join('') + (own.length ? '\n' : '');
    }
    const loose = notes.filter((n) => !verses.some((v) => v.id === n.verse_id));
    if (loose.length) page += `## Other cards\n\n${loose.map(noteLine).join('')}\n`;
  } else {
    page += notes.map(noteLine).join('') + (notes.length ? '\n' : '');
  }
  return page;
}
