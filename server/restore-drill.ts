import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { openDb, defaultDbPath, type DB, type Migration } from './db.ts';
import type { ExportFile } from './module.ts';
import { collectExport } from './export.ts';
import { allMigrations, MODULES } from './modules/index.ts';
import { exportDifferences } from './lib/export-differences.ts';
import { did, now, slugify } from './lib/ids.ts';
import { peopleInDb, restorePeople } from './lib/restore.ts';
import { HOUSE_EXPORT_PATH, restoreHouseSettings } from './house-settings.ts';
import { parseSections } from './seed.ts';
import { normalizeLine, TextNormalization } from './lib/text.ts';
import { GUIDED_COLUMNS, GUIDED_TABLES, guidedRows, retiredGuidedId, translateGuidedRow, type GuidedTable } from './modules/scriptorium/guided/records.ts';
import { MEDIA_DIR, restoreMediaFrom } from './media.ts';
import { precheckExport } from './restore-precheck.ts';
import { FAMILY_ONLY_MODULES, familyGrants, listGrants, setGrants, type Role } from './auth.ts';
import { fillParentWords, PERSON_WORDS_MARKER } from './lib/person-words.ts';
import { PRINT_NOTES_EXPORT_PATH, restorePrintNotes } from './printer/notes.ts';
import { restoreWeatherPlace, WEATHER_PLACE_EXPORT_PATH } from './weather-place.ts';
import { AI_HELPER_EXPORT_PATH, restoreAiHelper } from './ai-helper.ts';
import { PRINTER_EXPORT_PATH, restorePrinter } from './printer/store.ts';

/**
 * Rebuild The Burrow from nothing but its export, and prove the numbers match.
 *
 * The content comes back out of the MARKDOWN, not a machine sidecar — that is
 * the point of the durability claim. If the markdown were not sufficient to
 * reconstruct the library, "readable in 2036" would be a decoration rather than
 * a guarantee. Only scheduling state, which is genuinely machine data, is read
 * from JSON.
 *
 * Secrets are deliberately NOT in the export and therefore not restored.
 */

type Counts = Record<string, number>;

/**
 * Tables that deliberately do not round-trip, each with the reason it doesn't.
 *
 * The POLARITY of this list is the whole point. The previous version named the
 * five tables it knew about and counted only those, so anything a new module
 * added was invisible: measured, a drill with forty prayer requests in the live
 * database printed every row ✓, said RESTORE DRILL PASSED, and exited 0 having
 * restored none of them. Counting everything unless it is named here means a
 * module written next year is covered the day it lands, and a gap has to be
 * argued for in writing rather than arrived at by forgetting.
 */
export const NOT_IN_THE_EXPORT: Record<string, string> = {
  tasks_pins: 'secret PIN hashes; a restore requires parents to set new wall PINs',
  tasks_wall_sessions: 'secret short-lived wall sessions; never export or restore a login',
  tasks_pin_attempts: 'transient ten-second wrong-PIN wait state',
  anki_publication: 'transient retry cursor; boot enqueues a full reconcile from durable notes and deck_members',
  music_recents: 'Transient last 30 Burrow-started plays per person, not a listening history.',
  music_last_room: 'Transient last destination; the durable home speaker survives restore.',
  music_play_records: 'Transient attribution of a currently playing house queue; stale after restart.',
  pensieve_sync:
    "the last good on-this-day set and people list read from the house Immich; Immich is the record, and the next poll rebuilds both within minutes of a restart",
  pensieve_cache:
    'index of the bounded disk cache of thumbnails, previews and faces; the images are copies of what Immich holds, outside the export, and re-read on demand',
  _migrations: 'schema ledger — openDb rebuilds it',
  print_jobs: 'transient print queue: each sheet is built from the day\'s data when claimed, and jobs are swept after two days',
  print_summaries: 'transient: the newest morning summary per person, written again each day from that day\'s calendar and tasks',
  sessions: 'secret — a restore must never resurrect a login',
  agent_tokens: 'secret',
  connection_secrets: 'encrypted connection keys; a restore asks a parent to enter them again',
  login_attempts: 'transient rate-limit state, minutes old',
  bell_seen:
    'transient read-position state, not family content — same class as login_attempts',
  audit_log: 'a record of the running system, not family content',
  scheduler_params: 'derived — refit from the review log with `bun run optimize`',
  scriptorium_params:
    "derived — the Remembrall's fitted weights per person and deck, refit from the answers in scriptorium_answers given after the switch; the switch leaves it empty (ISC-107)",
  scriptorium_undo:
    "the Remembrall's today-only undo stack, swept at the family day turn-over; a restore starts with nothing to undo, as Anki does on reopening (ISC-106)",
  scriptorium_undo_state:
    "today-only undo before-images of card schedules, swept at the day turn-over with scriptorium_undo; a restore starts with nothing to undo, as Anki does on reopening",
  scriptorium_undo_options:
    "today-only undo before-images of deck options, swept at the day turn-over with scriptorium_undo; a restore starts with nothing to undo, as Anki does on reopening",
  wellness_daily:
    'derived telemetry — refreshed from its source, not durable family content',
  calendar_feeds:
    'transient mirror state — the credentials live in the environment and the two rows are rebuilt from it at every start',
  calendar_sources:
    "the calendars chosen on the Connections page; a restore signs in to Google and chooses again, and Google's ids for them are often people's email addresses",
  calendar_source_people:
    'whose each chosen calendar is; chosen again with calendar_sources',
  calendar_events:
    "a read-only copy of Google's calendars, re-synced within one tick of a restart — and private work titles must never land in a durable export that gets committed and kept",
  calendar_wall_writes:
    "transient bookkeeping for the last two hours of wall writes (the hourly cap, Pat's Undo window, the sync's reconcile rule); it holds no person and no event detail, and a dated record of when the wall was used must not be committed nightly",
};

/** Rows deliberately withheld from the export, and why. Applied to BOTH sides. */
export const EXPORT_SCOPE: Record<string, string> = {
  // people.md omits family-only grants even if an obsolete/manual row exists.
  // Keep countOf aligned with familyGrants rather than duplicating module ids.
  module_grants: FAMILY_ONLY_MODULES.size
    ? `module_id NOT IN (${[...FAMILY_ONLY_MODULES].map(id => `'${id.replace(/'/g, "''")}'`).join(', ')})`
    : '1 = 1',
};

/** Every table the export is expected to bring back, asked of the database. */
export function countOf(db: DB): Counts {
  const tables = db
    .query<{ name: string }, []>(
      `SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name`,
    )
    .all()
    .map((r) => r.name)
    .filter((t) => !(t in NOT_IN_THE_EXPORT));

  const out: Counts = {};
  for (const t of tables) {
    const where = EXPORT_SCOPE[t];
    out[t] =
      db
        .query<{ n: number }, []>(
          `SELECT COUNT(*) AS n FROM "${t}"${where ? ` WHERE ${where}` : ''}`,
        )
        .get()?.n ?? 0;
  }
  return out;
}

function parsePeople(md: string, normalization: TextNormalization) {
  // Old exports allowed any bare prose after the known fields. Only the new
  // format reserves glyph/auth_kind, so old blurbs beginning with them survive.
  const hasIdentityFields = md.split(/^## /m, 1)[0]!.split('\n').includes('<!-- people-fields:1 -->');
  const heading = /^(## )([\s\S]*?)(?=\n\n- role:)/gm;
  const originals = new Map<string, string[]>();
  for (const match of md.matchAll(heading)) {
    const name = match[2].trim();
    const key = normalizeLine(name).trim();
    originals.set(key, [...(originals.get(key) ?? []), name]);
  }
  md = normalization.headings(md, heading, 'people');
  return parseSections(md).map((s) => {
    const field = (k: string) => s.body.match(new RegExp(`^- ${k}: (.+)$`, 'm'))?.[1]?.trim() ?? null;
    const encodedBlurb = field('blurb');
    const reserved = `role|username|birthday|standing|access|disabled${hasIdentityFields ? '|glyph|auth_kind' : ''}`;
    let blurb = s.body.match(new RegExp(`^- (?!(?:${reserved}): )(.+)$`, 'm'))?.[1] ?? null;
    if (encodedBlurb !== null) {
      // Before the JSON field existed, "blurb: ..." could itself be bare prose.
      try {
        const parsed: unknown = JSON.parse(encodedBlurb);
        if (typeof parsed === 'string') blurb = parsed;
      } catch { /* Keep the legacy bare line. */ }
    }
    const birthday = field('birthday');
    const access = field('access');
    // Comments are invisible to pre-deploy readers. Keep reading the earlier
    // marked bullet format too, for exports made while rehearsing this slice.
    const identityField = (k: string) => hasIdentityFields
      ? s.body.match(new RegExp(`^<!-- ${k}: (.+) -->$`, 'm'))?.[1] ?? field(k)
      : null;
    const encodedGlyph = identityField('glyph');
    const glyph: unknown = encodedGlyph === null ? '·' : JSON.parse(encodedGlyph);
    if (typeof glyph !== 'string') throw new Error(`people.md: invalid glyph for ${s.heading}`);
    const authKind = identityField('auth_kind') ?? 'password';
    if (authKind !== 'password' && authKind !== 'pin') throw new Error(`people.md: invalid auth_kind for ${s.heading}`);
    // Phase 48: absent in every export before it, so absent means the default.
    const pronoun = identityField('pronoun') ?? 'her';
    if (pronoun !== 'her' && pronoun !== 'him') throw new Error(`people.md: invalid pronoun for ${s.heading}`);
    const encodedCalled = identityField('called');
    const called: unknown = encodedCalled === null ? null : JSON.parse(encodedCalled);
    if (called !== null && (typeof called !== 'string' || !called.trim())) throw new Error(`people.md: invalid called word for ${s.heading}`);
    return {
      name: s.heading,
      originalName: originals.get(s.heading)?.shift() ?? s.heading,
      blurb,
      role: (field('standing') === 'guest' ? 'guest' : field('role') ?? 'member') as Role,
      username: field('username'),
      glyph,
      auth_kind: authKind,
      pronoun: pronoun as 'her' | 'him',
      called: called as string | null,
      birthday: birthday === '—' ? null : birthday,
      disabled_at: field('disabled'),
      grants:
        !access || access === '—'
          ? []
          : access.split(',').map((moduleId) => moduleId.trim()).filter(Boolean),
    };
  });
}

export function assertPeopleSetEqual(live: DB, restored: DB): void {
  const people = (db: DB) =>
    db
      .query<
        {
          id: string;
          name: string;
          role: string;
          username: string | null;
          disabled_at: string | null;
        },
        []
      >(
        'SELECT id, name, role, username, disabled_at FROM users',
      )
      .all()
      .map((person) =>
        JSON.stringify([
          person.name,
          person.role,
          person.username,
          person.disabled_at,
          person.role === 'guest' ? familyGrants(listGrants(db, person.id)) : [],
        ]),
      );
  const before = people(live);
  if (before.length === 0) {
    throw new Error('users identity comparison corpus is empty');
  }

  const liveSet = new Set(before);
  const restoredSet = new Set(people(restored));
  const liveOnly = [...liveSet].filter((person) => !restoredSet.has(person)).sort();
  const restoredOnly = [...restoredSet].filter((person) => !liveSet.has(person)).sort();
  if (
    liveSet.size !== restoredSet.size ||
    liveOnly.length > 0 ||
    restoredOnly.length > 0
  ) {
    throw new Error(
      `users identity mismatch: live only ${liveOnly.join(', ') || 'none'}; restored only ${restoredOnly.join(', ') || 'none'}`,
    );
  }
}

/** Counts alone cannot catch a lost teaching rule. Compare every deck by slug. */
export function assertDeckLearnInOrderEqual(live: DB, restored: DB): void {
  const settings = (db: DB) => db.query<{ slug: string; learn_in_order: number }, []>(
    'SELECT slug, learn_in_order FROM decks ORDER BY slug',
  ).all();
  const before = settings(live);
  if (before.length === 0) throw new Error('deck learn_in_order comparison corpus is empty');
  const after = new Map(settings(restored).map(deck => [deck.slug, deck.learn_in_order]));
  for (const deck of before) {
    if (after.get(deck.slug) !== deck.learn_in_order) {
      throw new Error(`deck learn_in_order mismatch for ${deck.slug}: live ${deck.learn_in_order}, restored ${after.get(deck.slug) ?? 'missing'}`);
    }
    after.delete(deck.slug);
  }
  if (after.size) throw new Error(`deck learn_in_order mismatch: restored-only ${[...after.keys()].join(', ')}`);
}

// ── Content, not only counts (ISC-4, ISC-55) ─────────────────────────────────
//
// Counts alone passed an export in which a verse's words had changed, and then
// one in which every child's ladders were suspended. What follows compares, row
// by row, every column the export carries for scriptorium and people: decks,
// notes, people, reviews, and each person's schedules (verse_state,
// review_state), dials (scheduler_prefs), prepared drafts (draft_sets), and AI settings.
// Everything else is still checked by count only.

/**
 * Columns a restore fills with the time it ran, because the export does not
 * carry them. The comparison reads this list and leaves these out; carrying
 * them through would be an export-format change, not a drill change. Every
 * entry is checked against its table, including tables only compared by count.
 */
export const RESTORE_TIME_COLUMNS: Record<string, readonly string[]> = {
  users: ['created_at'],
  decks: ['created_at'],
  notes: ['created_at', 'updated_at'],
  cards: ['created_at'],
  deck_members: ['added_at'],
  module_grants: ['created_at'],
  scheduler_prefs: ['updated_at'],
  media: ['created_at'],
  _migrations: ['applied_at'],
};

/**
 * The other columns of a compared table the comparison leaves out, each with
 * its reason: an id (a row is named by what it stands for instead), or a
 * column the export does not carry, so a restore writes its own value there.
 * Every column not named here or above must be classified as carried below.
 * A schema addition fails even when the new column has the same default on
 * both sides; leaving one out has to be argued for in writing.
 */
export const NOT_COMPARED_COLUMNS: Record<string, Record<string, string>> = {
  users: {
    id: 'an id; a person is named by their name',
    slug: 'derived from the name on restore; people.md writes no slug',
    secret_hash: 'a secret; never exported',
    sort: 'people.md carries the order of people, not the number',
  },
  // Faces (wall beats Skylight F1): pensieve/faces.json names each row by its person.
  pensieve_faces: { user_id: 'an id; the row is named by its person' },
  // The AI helper: one row for the house, always id 1, which ai-helper.json does not write.
  ai_helper: { id: 'always 1: the house has one AI helper' },
  weather_place: { id: 'always 1: the house is in one place' },
  print_people: { user_id: 'an id; the row is named by its person (username in printer.md)' },
  print_notes: {
    user_id: 'an id; the row is named by its person (username in printer-notes.json)',
    sender: 'an id; printer-notes.json names the writer by username',
    job_id: 'the queued slip that carries it; the queue does not travel, so a note waits for the next slip',
  },
  // The night hours (wall beats Skylight F5): one row for the house, always id 1, which pensieve/front.json does not write.
  pensieve_front: { id: 'always 1: the house has one pair of night hours' },
  // Immich servers: the id-sequence row, always id 1, which pensieve/servers.json does not write (it writes `last`).
  pensieve_server_seq: { id: 'always 1: the house has one server-id sequence' },
  decks: {
    id: 'an id; a deck is named by its slug',
    visibility: 'family on every deck in v1 (ISC-29); the deck markdown does not write it',
    created_by: 'who made the deck; the deck markdown does not write it',
  },
  notes: {
    id: 'an id; a note is named by its deck and its place in it',
    deck_id: 'an id; a note is named by its deck and its place in it',
    source: 'a restore writes restore:<file> in place of where the text came from',
    visibility: 'family on every note (ISC-29); the deck markdown does not write it',
    sort: 'the deck markdown carries the order of notes, not the number',
    created_by: 'who wrote the note; the deck markdown does not write it',
  },
  reviews: {
    id: 'an id; the file keeps the order, not the number',
    card_id: "an id; a placed review is named by its deck, note and template, a card-less one by its answer (a restore may rename its card to retired_…)",
    user_id: 'an id; a review is named by its person',
    params_id: 'the fitted parameter set; scheduler_params is not exported (refit with `bun run optimize`)',
  },
  review_state: {
    card_id: 'an id; a schedule is named by its person, deck, note and template',
    user_id: 'an id; a schedule is named by its person',
  },
  verse_state: {
    note_id: 'an id; a ladder is named by its person, deck and note',
    user_id: 'an id; a ladder is named by its person',
    session_day: "means 'in this sitting'; verses.json leaves it out on purpose",
    climbs: "means 'in this sitting'; verses.json leaves it out on purpose",
    shows: "means 'in this sitting'; verses.json leaves it out on purpose",
    pending: "means 'in this sitting'; verses.json leaves it out on purpose",
  },
  anki_switch: { user_id: 'an id; the switch is named by its person' },
  scheduler_prefs: {
    user_id: 'an id; the dials are named by their person',
    params_id: 'the fitted parameter set; scheduler_params is not exported (refit with `bun run optimize`)',
  },
};

/**
 * The new Remembrall's durable tables : every column is carried by
 * `scriptorium/study/*.json`, a few of them implied by the file a row sits in
 * (a deck's notes file names the deck). Each table is compared column by
 * column below, rows named by their primary key, people by name.
 */
const STUDY_CARRIED: Record<string, readonly string[]> = {
  scriptorium_switch: ['id', 'switched_at', 'switched_by', 'code_commit', 'snapshot_sha256', 'counts'],
  scriptorium_decks: ['id', 'slug', 'name', 'kind', 'sort', 'created_by', 'created_at'],
  scriptorium_deck_options: ['deck_id', 'preset_name', 'new_per_day', 'reviews_per_day', 'learning_steps', 'relearning_steps', 'leech_threshold',
    'leech_action', 'desired_retention', 'bury_new', 'bury_reviews', 'bury_interday', 'max_interval_days', 'weights', 'updated_by', 'updated_at'],
  scriptorium_deck_members: ['deck_id', 'user_id', 'added_by', 'added_at'],
  scriptorium_person_limits: ['deck_id', 'user_id', 'new_per_day', 'set_by', 'set_at'],
  scriptorium_verses: ['id', 'deck_id', 'reference', 'reference_key', 'text', 'position', 'status', 'source', 'created_by', 'created_at'],
  scriptorium_notes: ['id', 'deck_id', 'verse_id', 'kind', 'fields', 'pile_kind', 'place', 'origin', 'created_by', 'created_at', 'updated_by', 'updated_at'],
  scriptorium_note_media: ['note_id', 'media_id'],
  scriptorium_cards: ['id', 'note_id', 'ord', 'empty', 'created_at'],
  scriptorium_card_state: ['card_id', 'user_id', 'type', 'due_at', 'due_day', 'interval_days', 'stability', 'difficulty', 'step', 'reps', 'lapses',
    'last_review_at', 'last_review_day', 'suspended', 'buried_on', 'buried_kind', 'leech'],
  scriptorium_answers: ['id', 'answer_id', 'card_id', 'user_id', 'by_user', 'by_actor', 'rating', 'type_before', 'type_after', 'interval_before',
    'interval_after', 'stability_after', 'difficulty_after', 'due_after', 'answered_at', 'day', 'duration_ms', 'undone_at', 'params_id'],
  scriptorium_actions: ['id', 'user_id', 'card_id', 'deck_id', 'kind', 'by_user', 'by_actor', 'day', 'at', 'detail', 'undone_at'],
  scriptorium_finished_days: ['user_id', 'day', 'kind', 'answer_row', 'at'],
  scriptorium_meaning_drafts: ['id', 'verse_id', 'question', 'answer', 'status', 'origin', 'drafted_at', 'edited_by', 'approved_by', 'approved_at', 'note_id'],
  scriptorium_pile_saves: ['id', 'verse_id', 'built', 'saved', 'by_user', 'at'],
};

const hasTable = (db: DB, table: string) =>
  db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) != null;

/** The wall's own events (wall beats F7), compared like the study tables: by primary key, people by name. */
const CALENDAR_WALL_CARRIED: Record<string, readonly string[]> = {
  calendar_wall_events: ['google_id', 'added_by', 'via', 'state'],
  calendar_wall_setting: ['id', 'allow_adds'],
};

/** Columns that hold a person's id, compared by her name, since a restore gives everyone a new id. */
const STUDY_PERSON_COLUMNS = new Set(['user_id', 'by_user', 'added_by', 'set_by', 'created_by', 'updated_by', 'edited_by', 'approved_by', 'switched_by']);

/**
 * One study table's rows, every column the export carries, named by the
 * table's own primary key. A person's id is read as her name (or `missing:`
 * when it names nobody), an actor `user:<id>` likewise. Read straight from the
 * database, never through the module's export or restore.
 */
function studyRowsOf(db: DB, table: string, columns: string[]): Map<string, Fields> {
  const people = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users').all().map((p) => [p.id, p.name]));
  const name = (id: string) => (people.has(id) ? `person:${people.get(id)}` : `missing:${id}`);
  const key = db
    .query<{ name: string; pk: number }, [string]>('SELECT name, pk FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk')
    .all(table)
    .map((c) => c.name);
  if (key.length === 0) throw new Error(`${table} has no primary key to name its rows by`);
  const rows = db.query<Row, []>(`SELECT ${selected('t', [...new Set([...key, ...columns])])} FROM "${table}" t`).all().map((source) => {
    const row: Row = { ...source };
    for (const column of Object.keys(row)) {
      const v = row[column];
      if (typeof v !== 'string') continue;
      if (STUDY_PERSON_COLUMNS.has(column)) row[column] = name(v);
      else if (column === 'by_actor' && v.startsWith('user:')) row[column] = `user:${name(v.slice(5))}`;
    }
    return row;
  });
  return keyed(
    rows.map((row) => ({ ...Object.fromEntries(columns.map((c) => [c, row[c] ?? null])), '@key': JSON.stringify(key.map((c) => row[c] ?? null)) })),
    (row) => String(row['@key']),
  );
}

/** The family's note board (owlery/note.json, run ISA wall-kit F6): every column is carried, and no column names a person. */
const NOTE_CARRIED: Record<string, readonly string[]> = {
  owlery_note_sheets: ['id', 'state', 'rev', 'started_at', 'updated_at', 'cleared_at', 'clear_op'],
  owlery_note_strokes: ['id', 'sheet', 'seq', 'stroke', 'drawn_at'],
};

/**
 * Exported columns of the content-compared tables. Row identities can travel
 * by name instead of id; those ids are accounted for above. This inventory is
 * deliberately explicit: SELECTing a new default-valued column from both
 * databases does not prove the exporter carries it.
 */
const CARRIED_COLUMNS: Record<string, readonly string[]> = {
  tasks_tasks: ['id','name','picture','parts','rule','anchor','mode','who','steps','habit','worth','turn_anchor','turn_offset','archived_at','created_at'],
  tasks_versions: ['seq','task_id','day','definition'],
  tasks_events: ['seq','task_id','version_seq','user_id','day','part','kind','step_id','done','note','by_person','actor','at'],
  tasks_pardons: ['task_id','user_id','day','by_person','at'],
  tasks_people: ['user_id','read_aloud'],
  tasks_meta: ['key','value'],
  // Burrow Koin (wall beats Skylight F9): tasks/koin.json carries every column of the three tables, people by name.
  tasks_koin: ['seq','user_id','kind','amount','task_id','day','part','round','event_seq','item_id','item_name','request_key','decides','reason','by_person','actor','via','at'],
  tasks_koin_people: ['user_id','earns','set_by','set_at'],
  tasks_koin_items: ['id','name','picture','price','archived_at','created_at','updated_at'],
  // Each adult's Vikunja connection: tasks/vikunja.json carries every column but the token, which a restore asks for again; people by name.
  tasks_vikunja: ['user_id','url','server','account_id','account','new_project','set_by','set_at'],
  tasks_vikunja_links: ['server','vikunja_id','project_id','task_id','user_id','state','agreed','due_at','local_at','changed_at'],
  tasks_vikunja_projects: ['user_id','project_id','title','created'],
  // One-tap reactions to letters: owlery/reactions.json carries every column, people by username.
  owlery_reactions: ['letter_id','user_id','reaction','reacted_at','seen_at'],
  ...GUIDED_COLUMNS,
  users: ['name', 'role', 'auth_kind', 'glyph', 'birthday', 'blurb', 'username', 'disabled_at', 'pronoun', 'called'],
  decks: ['slug', 'name', 'description', 'learn_in_order', 'set_id'],
  notes: ['kind', 'reference', 'text', 'prompt', 'masks', 'tags', 'media', 'extras'],
  reviews: ['rating', 'state_before', 'due_before', 'due_after', 'reviewed_at', 'duration_ms', 'undone_at', 'level_before', 'guided_recall'],
  review_state: ['due', 'stability', 'difficulty', 'elapsed_days', 'scheduled_days', 'learning_steps', 'reps', 'lapses', 'state', 'last_review', 'suspended', 'buried_on', 'leech', 'leech_at'],
  verse_state: ['level', 'due', 'stability', 'difficulty', 'elapsed_days', 'scheduled_days', 'learning_steps', 'reps', 'lapses', 'state', 'last_review', 'read_at', 'graded_on', 'suspended', 'buried_on', 'leech', 'leech_at'],
  anki_switch: ['state', 'updated_at'],
  anki_deleted_notes: ['note_id', 'deleted_at'],
  scheduler_prefs: ['desired_retention', 'new_per_day', 'max_reviews_per_day', 'easy_days', 'leech_threshold', 'gate_days', 'new_verses_per_day', 'guided_learning', 'guided_minutes', 'guided_activated_at'],
  draft_sets: ['id', 'reference', 'payload', 'status', 'created_by', 'created_at', 'updated_at'],
  ai_settings: ['key', 'value'],
  house_settings: ['key', 'value'],
  memory_sets: ['id', 'name', 'one', 'sort', 'active', 'paused_at', 'stocked'],
  ai_helper: ['provider', 'url', 'model', 'questions', 'summary', 'set_at'],
  weather_place: ['name', 'latitude', 'longitude', 'unit', 'set_at'],
  print_people: ['enabled', 'fallback_time', 'ha_entity', 'sections'],
  print_notes: ['id', 'send_id', 'words', 'ink', 'sent_at', 'printed_at'],
  // Dinner, one line a day (wall beats Skylight F10): grocery/dinner.md carries every column, the setter by name.
  grocery_dinners: ['day', 'dish', 'via', 'set_by', 'set_at'],
  // Faces (wall beats Skylight F1): pensieve/faces.json carries the chosen face's server and id and the listed names.
  pensieve_faces: ['person_id', 'names', 'server'],
  // The night hours (wall beats Skylight F5): pensieve/front.json carries both times, the setter by username and when.
  pensieve_front: ['rest_from', 'wake_at', 'set_by', 'set_at'],
  // Wall photo sources: pensieve/wall.json carries, per server, the mode, the setter by username and when, and every pick.
  pensieve_wall_mode: ['server', 'mode', 'set_by', 'set_at'],
  pensieve_wall_sources: ['server', 'kind', 'role', 'immich_id', 'immich_name'],
  // Immich servers: pensieve/servers.json carries every row (never its key, which a restore asks for again), the setter by username, and the last id issued.
  pensieve_servers: ['id', 'name', 'url', 'position', 'set_by', 'set_at'],
  pensieve_server_seq: ['last'],
  // Countdowns (wall beats Skylight F4): calendar/countdowns.json carries every column, its people by username.
  calendar_countdowns: ['id', 'kind', 'event_id', 'name', 'day', 'added_by', 'via'],
  calendar_countdown_hidden: ['kind', 'person_id', 'day', 'hidden_by'],
  // The wall's own events and the adding switch (wall beats F7): every column is in calendar/wall-events.json.
  ...CALENDAR_WALL_CARRIED,
  ...STUDY_CARRIED,
  ...NOTE_CARRIED,
};

/** How the two databases a comparison reads are named in what it reports. */
export type Sides = { a: string; b: string; maker: string };
export const LIVE_AND_RESTORED: Sides = { a: 'live', b: 'restored', maker: 'the restore' };
export const TWO_GENERATIONS: Sides = { a: 'generation 1', b: 'generation 2', maker: 'generation 2' };

type Fields = Record<string, string | number | null>;
type Row = Fields;

/** The columns of `table` the comparison reads: every one not named in the two lists above. */
function comparedColumns(db: DB, table: string): string[] {
  const columns = db
    .query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)')
    .all(table)
    .map(({ name }) => name);
  const left = [...(RESTORE_TIME_COLUMNS[table] ?? []), ...Object.keys(NOT_COMPARED_COLUMNS[table] ?? {})];
  // A name that is no column means the table changed under the lists: stop
  // rather than compare less than the lists claim.
  const carried = CARRIED_COLUMNS[table] ?? [];
  const stale = [...left, ...carried].filter((name) => !columns.includes(name));
  if (stale.length) {
    throw new Error(`${stale.map((name) => `${table}.${name}`).join(', ')} is classified for the comparison but is not a column`);
  }
  if (CARRIED_COLUMNS[table]) {
    const unclassified = columns.filter((name) => !left.includes(name) && !carried.includes(name));
    if (unclassified.length) throw new Error(`${unclassified.map((name) => `${table}.${name}`).join(', ')} is not classified: carry it in the export or document its exclusion`);
  }
  return columns.filter((name) => !left.includes(name));
}
const selected = (alias: string, columns: string[]) => columns.map((name) => `${alias}."${name}"`).join(', ');

/** Each note's deck slug and place in it, in the order the deck markdown writes them. */
const NOTE_PLACES = `WITH places AS (
  SELECT n.id AS note_id, d.slug,
         ROW_NUMBER() OVER (PARTITION BY n.deck_id ORDER BY n.sort, n.id) AS ordinal
    FROM notes n JOIN decks d ON d.id = n.deck_id
)`;

/** Rows keyed by `name`; columns aliased `@…` name a row and are not compared. */
function keyed(rows: Row[], name: (row: Row) => string): Map<string, Fields> {
  const out = new Map<string, Fields>();
  for (const row of rows) {
    let key = name(row);
    for (let n = 2; out.has(key); n++) key = `${name(row)} (${n})`;
    out.set(key, Object.fromEntries(Object.entries(row).filter(([column]) => !column.startsWith('@'))));
  }
  return out;
}
const who = (row: Row) => JSON.stringify(row['@person']);

/** Where two values differ, short enough to read on one line. */
function difference(a: unknown, b: unknown, sides: Sides): string {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return `${sides.a} ${JSON.stringify(a)}, ${sides.b} ${JSON.stringify(b)}`;
  }
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  const from = Math.max(0, at - 30);
  const near = (s: string) => `${from ? '…' : ''}${s.slice(from, at + 40)}${s.length > at + 40 ? '…' : ''}`;
  return `differs at character ${at + 1}: ${sides.a} ${JSON.stringify(near(a))}, ${sides.b} ${JSON.stringify(near(b))}`;
}

/** What the house memorizes, every column; a deck's set is compared with its deck. */
function memorySetsOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT s.id AS "@id", ${selected('s', columns)} FROM memory_sets s ORDER BY s.id`).all(),
    (row) => String(row['@id']),
  );
}

/** Rows by identity: a key on one side only, or any field that differs, is named. */
function keyedDifferences(
  table: string,
  a: Map<string, Fields>,
  b: Map<string, Fields>,
  sides: Sides,
  mustHaveRows: boolean,
): string[] {
  // Audit the audit: a comparison that read nothing must never read as a
  // match. A house always has decks, notes and people; it may have no
  // schedules, dials or drafts yet.
  if (mustHaveRows && a.size === 0) throw new Error(`${table} content comparison corpus is empty`);
  const out: string[] = [];
  for (const [key, row] of a) {
    const other = b.get(key);
    if (!other) {
      out.push(`${table} ${key}: ${sides.a} only`);
      continue;
    }
    for (const [field, value] of Object.entries(row)) {
      if (value !== other[field]) out.push(`${table} ${key}: ${field} ${difference(value, other[field], sides)}`);
    }
  }
  for (const key of b.keys()) if (!a.has(key)) out.push(`${table} ${key}: ${sides.b} only`);
  return out.length > 10 ? [...out.slice(0, 10), `${table}: and ${out.length - 10} more differences`] : out;
}

/** The rows `a` holds beyond `b`, compared whole (never by id), as JSON. */
function beyond(a: Fields[], b: Fields[]): string[] {
  const left = new Map<string, number>();
  for (const row of b) left.set(JSON.stringify(row), (left.get(JSON.stringify(row)) ?? 0) + 1);
  return a.map((row) => JSON.stringify(row)).filter((row) => {
    const n = left.get(row) ?? 0;
    left.set(row, n - 1);
    return n <= 0;
  });
}
const firstFive = (rows: string[]) =>
  rows.slice(0, 5).join('; ') + (rows.length > 5 ? `; and ${rows.length - 5} more` : '');

function decksOf(db: DB, columns: string[]): Map<string, Fields> {
  const decks = keyed(
    db.query<Row, []>(`SELECT d.slug AS "@slug", ${selected('d', columns)} FROM decks d ORDER BY d.slug`).all(),
    (row) => String(row['@slug']),
  );
  // A NULL description exports as '' (F13), and the export trims outer
  // whitespace on purpose (ISC-2), so both are compared that way.
  for (const deck of decks.values()) deck.description = String(deck.description ?? '').trim();
  return decks;
}

function notesOf(db: DB, columns: string[]): Map<string, Fields> {
  const notes = keyed(
    db.query<Row, []>(
      `${NOTE_PLACES}
       SELECT p.slug AS "@slug", p.ordinal AS "@ordinal", ${selected('n', columns)}
         FROM notes n JOIN places p ON p.note_id = n.id
        ORDER BY p.slug, p.ordinal`,
    ).all(),
    (row) => `${row['@slug']} #${row['@ordinal']}`,
  );
  for (const note of notes.values()) {
    // The export trims a note's outer whitespace on purpose (ISC-2), and writes
    // masks only for a verse: a cloze's are derived from its text on restore.
    note.text = String(note.text).trim();
    if (note.kind !== 'verse') delete note.masks;
  }
  return notes;
}

function peopleOf(db: DB, columns: string[]): Map<string, Fields> {
  const rows = db
    .query<Row, []>(`SELECT u.id AS "@id", u.name AS "@person", ${selected('u', columns)} FROM users u ORDER BY u.sort, u.name`)
    .all();
  const people = keyed(rows, who);
  [...people.values()].forEach((person, i) => {
    person.blurb = person.blurb ?? '';
    // people.md writes `access:` for a guest only, as assertPeopleSetEqual reads it.
    person.grants = person.role === 'guest' ? familyGrants(listGrants(db, String(rows[i]!['@id']))).join(', ') : '';
  });
  return people;
}

/**
 * Every review as its exported fields. A placed one is named by its person,
 * deck, note (its place in the deck) and template; a card-less one (its card
 * retired live) has only its answer, because a restore may rename its card id
 * to `retired_…` (reviews-placement C1).
 */
function reviewsOf(db: DB, columns: string[]): { placed: Fields[]; cardless: Fields[] } {
  const reviews = db
    .query<Row, []>(
      `${NOTE_PLACES}
       SELECT c.id IS NULL AS "@cardless", u.name AS "@person", p.slug AS "@deck", p.ordinal AS "@note",
              c.template AS "@template", ${selected('r', columns)}
         FROM reviews r
         LEFT JOIN users u ON u.id = r.user_id
         LEFT JOIN cards c ON c.id = r.card_id
         LEFT JOIN places p ON p.note_id = c.note_id
        ORDER BY r.reviewed_at, r.id`,
    )
    .all();
  const placed: Fields[] = [];
  const cardless: Fields[] = [];
  for (const row of reviews) {
    const answer = Object.fromEntries(Object.entries(row).filter(([column]) => !column.startsWith('@')));
    if (row['@cardless']) cardless.push({ person: row['@person']!, ...answer });
    else placed.push({ person: row['@person']!, deck: row['@deck']!, note: row['@note']!, template: row['@template']!, ...answer });
  }
  return { placed, cardless };
}

/** Each person's verse ladders, by (person, deck, note). */
function verseStatesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(
      `${NOTE_PLACES}
       SELECT u.name AS "@person", p.slug AS "@deck", p.ordinal AS "@note", ${selected('v', columns)}
         FROM verse_state v
         LEFT JOIN users u ON u.id = v.user_id
         LEFT JOIN places p ON p.note_id = v.note_id
        ORDER BY u.name, p.slug, p.ordinal`,
    ).all(),
    (row) => `${who(row)} ${row['@deck']} #${row['@note']}`,
  );
}

/** Each person's card schedules, by (person, deck, note, template). */
function reviewStatesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(
      `${NOTE_PLACES}
       SELECT u.name AS "@person", p.slug AS "@deck", p.ordinal AS "@note", c.template AS "@template",
              ${selected('s', columns)}
         FROM review_state s
         LEFT JOIN users u ON u.id = s.user_id
         LEFT JOIN cards c ON c.id = s.card_id
         LEFT JOIN places p ON p.note_id = c.note_id
        ORDER BY u.name, p.slug, p.ordinal, c.template`,
    ).all(),
    (row) => `${who(row)} ${row['@deck']} #${row['@note']} ${row['@template']}`,
  );
}

/** Each person's dials, by person. */
function marksOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(db.query<Row, []>(`SELECT u.name AS "@person", ${selected('s', columns)} FROM anki_switch s LEFT JOIN users u ON u.id=s.user_id ORDER BY u.name`).all(), who);
}
/** Tombstones retain their original note identity even after the note is gone. */
function deletedNotesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(db.query<Row, []>(`SELECT s.note_id AS "@id", ${selected('s', columns)} FROM anki_deleted_notes s ORDER BY s.note_id`).all(), row => String(row['@id']));
}
function prefsOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(
      `SELECT u.name AS "@person", ${selected('s', columns)}
         FROM scheduler_prefs s LEFT JOIN users u ON u.id = s.user_id ORDER BY u.name`,
    ).all(),
    who,
  );
}

/** Prepared Illuminator drafts, by the id the export writes. */
function draftSetsOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT d.id AS "@id", ${selected('d', columns)} FROM draft_sets d ORDER BY d.id`).all(),
    (row) => String(row['@id']),
  );
}

/** The daily printout's people (core migration 014), by username: ids are re-made on restore. */
function printPeopleOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT u.username AS "@who", ${selected('p', columns)} FROM print_people p JOIN users u ON u.id = p.user_id ORDER BY u.username`).all(),
    (row) => String(row['@who']),
  );
}

/** Notes sent to a slip (core migration 016), by person and the id the export writes. */
function printNotesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT u.username AS "@who", w.username AS "@from", n.id AS "@id", ${selected('n', columns)} FROM print_notes n JOIN users u ON u.id = n.user_id LEFT JOIN users w ON w.id = n.sender ORDER BY n.id`).all(),
    (row) => `${String(row['@from'] ?? 'the wall')} to ${String(row['@who'])} ${String(row['@id'])}`,
  );
}

/** House-wide settings (core migration 013), by key. */
function houseSettingsOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT s.key AS "@key", ${selected('s', columns)} FROM house_settings s ORDER BY s.key`).all(),
    (row) => String(row['@key']),
  );
}

/** The AI helper (core migration 019): the house's one row. */
function aiHelperOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(db.query<Row, []>(`SELECT ${selected('h', columns)} FROM ai_helper h`).all(), () => 'the house');
}

/** Where the weather is read for (core migration 022): the house's one row. */
function weatherPlaceOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(db.query<Row, []>(`SELECT ${selected('w', columns)} FROM weather_place w`).all(), () => 'the house');
}

function aiSettingsOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT s.key AS "@key", ${selected('s', columns)} FROM ai_settings s ORDER BY s.key`).all(),
    (row) => String(row['@key']),
  );
}

/** Dinner lines (wall beats Skylight F10), one per house day; the setter is compared by name. */
function dinnersOf(db: DB, columns: string[]): Map<string, Fields> {
  const names = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users').all().map((row) => [row.id, row.name]));
  return keyed(
    db.query<Row, []>(`SELECT d.day AS "@day", ${selected('d', columns)} FROM grocery_dinners d ORDER BY d.day`).all()
      .map((row) => ({ ...row, set_by: names.get(String(row.set_by)) ?? row.set_by })),
    (row) => String(row['@day']),
  );
}

/** Each person's chosen face and listed names (wall beats Skylight F1), one row per person, named by them. */
function facesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT u.name AS "@person", ${selected('f', columns)} FROM pensieve_faces f LEFT JOIN users u ON u.id = f.user_id ORDER BY u.name`).all(),
    who,
  );
}

/** The wall's photo mode, one row per Immich server named by its id, the setter by name. */
function wallModeOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(namedPeople(db, db.query<Row, []>(`SELECT w.server AS "@row", ${selected('w', columns)} FROM pensieve_wall_mode w`).all(), ['set_by']), (row) => String(row['@row']));
}

/** The wall's picks, each named by its kind, role and Immich id. */
function wallSourcesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    db.query<Row, []>(`SELECT w.server || ':' || w.kind || ':' || w.role || ':' || w.immich_id AS "@row", ${selected('w', columns)} FROM pensieve_wall_sources w`).all(),
    (row) => String(row['@row']),
  );
}

/** The page-added Immich servers, each named by its id, the setter by name. */
function serversOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    namedPeople(db, db.query<Row, []>(`SELECT s.id AS "@row", ${selected('s', columns)} FROM pensieve_servers s ORDER BY s.id`).all(), ['set_by']),
    (row) => String(row['@row']),
  );
}

/** The server-id sequence: its one row, the last id issued. */
function serverSeqOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(db.query<Row, []>(`SELECT 'seq' AS "@row", ${selected('q', columns)} FROM pensieve_server_seq q`).all(), () => 'seq');
}

/** The house's night hours (wall beats Skylight F5), its one row, the setter by name. */
function frontOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(namedPeople(db, db.query<Row, []>(`SELECT 'night' AS "@row", ${selected('f', columns)} FROM pensieve_front f`).all(), ['set_by']), () => 'night');
}

/** Each person id in `columns` of a row read as her name (`missing:<id>` when it names nobody). */
function namedPeople(db: DB, rows: Row[], columns: readonly string[]): Row[] {
  const names = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users').all().map((row) => [row.id, row.name]));
  return rows.map((row) => {
    const out: Row = { ...row };
    for (const column of columns) {
      const id = out[column];
      if (typeof id === 'string') out[column] = names.get(id) ?? `missing:${id}`;
    }
    return out;
  });
}

/** The countdowns a parent or Pat added (wall beats Skylight F4), named by their own id; the adder by name. */
function countdownsOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    namedPeople(db, db.query<Row, []>(`SELECT c.id AS "@id", ${selected('c', columns)} FROM calendar_countdowns c ORDER BY c.id`).all(), ['added_by']),
    (row) => String(row['@id']),
  );
}

/** The hides of countdowns that come by themselves (wall beats Skylight F4), named by what they hide and the day; people by name. */
function countdownHidesOf(db: DB, columns: string[]): Map<string, Fields> {
  return keyed(
    namedPeople(db, db.query<Row, []>(`SELECT ${selected('h', columns)} FROM calendar_countdown_hidden h ORDER BY h.day, h.kind`).all(), ['person_id', 'hidden_by']),
    (row) => JSON.stringify([row.kind, row.person_id, row.day]),
  );
}

/** Canonical identities, independently read from the rebuilt content. */
function guidedOf(db: DB, table: GuidedTable, columns: string[]): Map<string, Fields> {
  const notes = new Map(db.query<{ note_id: string; slug: string; ordinal: number }, []>(
    `${NOTE_PLACES} SELECT * FROM places`,
  ).all().map(row => [row.note_id, JSON.stringify(['note', row.slug, row.ordinal])]));
  const people = new Map(db.query<{ id: string; name: string }, []>('SELECT id, name FROM users')
    .all().map(row => [row.id, JSON.stringify(['person', row.name])]));
  const reviews = new Map(db.query<{ id: number }, []>(
    'SELECT r.id FROM reviews r JOIN users u ON u.id = r.user_id ORDER BY r.reviewed_at, r.id',
  ).all().map((row, index) => [row.id, index + 1]));
  const rows = guidedRows(db, table).map(row => translateGuidedRow(table, row, {
    note: id => notes.get(id) ?? retiredGuidedId('note', id),
    user: id => people.get(id) ?? retiredGuidedId('user', id),
    review: id => {
      const ordinal = reviews.get(id);
      if (ordinal === undefined) throw new Error(`guided comparison names missing review ${id}`);
      return ordinal;
    },
  }));
  return keyed(rows.map(row => ({ ...Object.fromEntries(columns.map(column => [column, row[column]!])),
    '@key': table === 'guided_events' ? String(row.id)
      : JSON.stringify([row.user_id, row.note_id ?? row.day ?? null]),
  })), row => String(row['@key']));
}

function placedReviewDifferences(a: Fields[], b: Fields[], sides: Sides): string[] {
  const reviews = (n: number) => `${n} placed review${n === 1 ? '' : 's'}`;
  const missing = beyond(a, b);
  const extra = beyond(b, a);
  return [
    ...(missing.length ? [`reviews: ${sides.a} has ${reviews(missing.length)} ${sides.maker} does not: ${firstFive(missing)}`] : []),
    ...(extra.length ? [`reviews: ${sides.maker} has ${reviews(extra.length)} ${sides.a} does not: ${firstFive(extra)}`] : []),
  ];
}

function cardlessDifferences(a: Fields[], b: Fields[], sides: Sides): string[] {
  // One beyond `a` is a restore-made orphan (its answer matches a placed row of
  // `a`'s, not a card-less one); one short is a dropped orphan. `a`'s own
  // card-less reviews, restored card-less, are neither.
  const made = beyond(b, a);
  const dropped = beyond(a, b);
  return [
    ...(made.length ? [`card-less reviews: ${sides.maker} made ${made.length} that ${sides.a} does not have: ${firstFive(made)}`] : []),
    ...(dropped.length ? [`card-less reviews: ${sides.maker} dropped ${dropped.length} that ${sides.a} has: ${firstFive(dropped)}`] : []),
  ];
}

/** Card-less reviews of two databases, as a multiset of their exported answer fields. */
export function cardlessReviewDifferences(a: DB, b: DB, sides: Sides = LIVE_AND_RESTORED): string[] {
  const columns = comparedColumns(a, 'reviews');
  return cardlessDifferences(reviewsOf(a, columns).cardless, reviewsOf(b, columns).cardless, sides);
}

/** Independent database comparison, not the module's export or restore reader. */
function taskRowsOf(db:DB,table:string,columns:string[]):Map<string,Fields> {
  const people=new Map(db.query<{id:string;name:string},[]>('SELECT id,name FROM users').all().map(p=>[p.id,p.name]));
  const name=(id:string)=>people.get(id)??`missing:${id}`;
  const rows=db.query<Row,[]>(`SELECT ${columns.map(c=>`"${c}"`).join(',')} FROM "${table}"`).all().map(source=>{
    const row={...source};
    for(const key of ['user_id','by_person','set_by'])if(typeof row[key]==='string')row[key]=name(row[key]);
    if(typeof row.actor==='string'&&row.actor.startsWith('user:'))row.actor=`person:${name(row.actor.slice(5))}`;
    if(typeof row.who==='string')row.who=JSON.stringify(JSON.parse(row.who).map(name));
    if(typeof row.agreed==='string'){
      const agreed=JSON.parse(row.agreed);agreed.who=agreed.who.map(name);row.agreed=JSON.stringify(agreed);
    }
    if(typeof row.definition==='string'){
      const definition=JSON.parse(row.definition);definition.who=definition.who.map(name);row.definition=JSON.stringify(definition);
    }
    return row;
  });
  return keyed(rows,row=>table==='tasks_tasks'||table==='tasks_koin_items'?String(row.id):table==='tasks_meta'?String(row.key):table==='tasks_people'||table==='tasks_koin_people'||table==='tasks_vikunja'?String(row.user_id):table==='tasks_vikunja_links'?JSON.stringify([row.server,row.vikunja_id]):table==='tasks_vikunja_projects'?JSON.stringify([row.user_id,row.project_id]):table==='tasks_pardons'?JSON.stringify([row.task_id,row.user_id,row.day]):String(row.seq));
}

/** Decks, notes, people, reviews and each person's schedules, compared by every column the export carries. */
export function contentDifferences(a: DB, b: DB, sides: Sides = LIVE_AND_RESTORED): string[] {
  for (const db of [a, b]) {
    for (const table of new Set([...Object.keys(RESTORE_TIME_COLUMNS), ...Object.keys(NOT_COMPARED_COLUMNS), ...Object.keys(CARRIED_COLUMNS)])) {
      if ((table in STUDY_CARRIED || table in NOTE_CARRIED || table in CALENDAR_WALL_CARRIED) && !hasTable(db, table)) continue;
      comparedColumns(db, table);
    }
  }
  // One column list per table, read from `a`, so both sides' rows have the same shape.
  const both = (table: string, read: (db: DB, columns: string[]) => Map<string, Fields>, mustHaveRows = false) => {
    const columns = comparedColumns(a, table);
    return keyedDifferences(table, read(a, columns), read(b, columns), sides, mustHaveRows);
  };
  const reviewColumns = comparedColumns(a, 'reviews');
  const [reviewsA, reviewsB] = [reviewsOf(a, reviewColumns), reviewsOf(b, reviewColumns)];
  return [
    ...both('decks', decksOf, true),
    ...both('notes', notesOf, true),
    ...both('users', peopleOf, true),
    ...placedReviewDifferences(reviewsA.placed, reviewsB.placed, sides),
    ...cardlessDifferences(reviewsA.cardless, reviewsB.cardless, sides),
    ...both('verse_state', verseStatesOf),
    ...both('review_state', reviewStatesOf),
    ...both('scheduler_prefs', prefsOf),
    ...both('anki_switch', marksOf),
    ...both('anki_deleted_notes', deletedNotesOf),
    ...both('draft_sets', draftSetsOf),
    ...both('ai_settings', aiSettingsOf),
    ...both('ai_helper', aiHelperOf),
    ...both('weather_place', weatherPlaceOf),
    ...both('house_settings', houseSettingsOf),
    ...both('memory_sets', memorySetsOf),
    ...both('print_people', printPeopleOf),
    ...both('print_notes', printNotesOf),
    ...both('grocery_dinners', dinnersOf),
    ...(hasTable(a, 'pensieve_faces') && hasTable(b, 'pensieve_faces') ? both('pensieve_faces', facesOf) : []),
    ...(hasTable(a, 'pensieve_front') && hasTable(b, 'pensieve_front') ? both('pensieve_front', frontOf) : []),
    ...(hasTable(a, 'pensieve_wall_mode') && hasTable(b, 'pensieve_wall_mode') ? both('pensieve_wall_mode', wallModeOf) : []),
    ...(hasTable(a, 'pensieve_wall_sources') && hasTable(b, 'pensieve_wall_sources') ? both('pensieve_wall_sources', wallSourcesOf) : []),
    ...(hasTable(a, 'pensieve_servers') && hasTable(b, 'pensieve_servers') ? both('pensieve_servers', serversOf) : []),
    ...(hasTable(a, 'pensieve_server_seq') && hasTable(b, 'pensieve_server_seq') ? both('pensieve_server_seq', serverSeqOf) : []),
    ...both('calendar_countdowns', countdownsOf),
    ...both('calendar_countdown_hidden', countdownHidesOf),
    ...GUIDED_TABLES.flatMap(table => both(table, (db, columns) => guidedOf(db, table, columns))),
    ...['tasks_tasks','tasks_versions','tasks_events','tasks_pardons','tasks_people','tasks_meta','tasks_koin','tasks_koin_people','tasks_koin_items','tasks_vikunja','tasks_vikunja_projects','tasks_vikunja_links'].flatMap(table=>both(table,(db,columns)=>taskRowsOf(db,table,columns))),
    // The new Remembrall's tables, column by column (P10a). Before
    // the switch both sides hold none of their rows; a database older than
    // migration 014 has none of the tables, and is compared on the rest.
    ...Object.keys(STUDY_CARRIED)
      .filter((table) => hasTable(a, table) && hasTable(b, table))
      .flatMap((table) => both(table, (db, columns) => studyRowsOf(db, table, columns))),
    // The family's note board, every column, rows named by their own id (run ISA wall-kit F6).
    ...Object.keys(NOTE_CARRIED)
      .filter((table) => hasTable(a, table) && hasTable(b, table))
      .flatMap((table) => both(table, (db, columns) => studyRowsOf(db, table, columns))),
    // The wall's own events and the adding switch (wall beats F7), by primary key, people by name.
    ...Object.keys(CALENDAR_WALL_CARRIED)
      .filter((table) => hasTable(a, table) && hasTable(b, table))
      .flatMap((table) => both(table, (db, columns) => studyRowsOf(db, table, columns))),
  ];
}

/** Every counted table, the union of both sides: a table on one side only is a difference. */
export function countDifferences(a: Counts, b: Counts, sides: Sides = TWO_GENERATIONS): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort()
    .filter((table) => a[table] !== b[table])
    .map((table) => `table ${table}: ${sides.a} ${a[table] ?? '—'}, ${sides.b} ${b[table] ?? '—'}`);
}

/** The drill's comparison of its two generations: every count, and the content above. */
export function generationDifferences(a: DB, b: DB): { counts: string[]; content: string[] } {
  return { counts: countDifferences(countOf(a), countOf(b)), content: contentDifferences(a, b, TWO_GENERATIONS) };
}

/**
 * Every file under `<id>/` in the export folder, media excluded: what a
 * module's `restore` receives (`server/module.ts`). Text in `content` (the
 * precheck has already proved every .md and .json is valid UTF-8); anything
 * that is not a plain file (a link, a device) is listed with no content, so
 * a reader that requires plain files still refuses it. A `<id>/` folder that
 * is there but completely empty is a truncated export and is refused here,
 * for every module (#113 decision 10); one holding only `media/` is not empty.
 */
export function moduleFiles(exportDir: string, id: string): ExportFile[] {
  const root = join(exportDir, id);
  if (!existsSync(root)) return [];
  if (readdirSync(root).length === 0) throw new Error(`${id} export is incomplete: found nothing`);
  const files: ExportFile[] = [];
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (path !== `${id}/media`) walk(join(dir, entry.name), path);
      } else if (entry.isFile()) {
        files.push({ path, content: readFileSync(join(dir, entry.name), 'utf8') });
      } else {
        files.push({ path });
      }
    }
  };
  walk(root, id);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * One moved module's restore, from an export folder on disk, with the people
 * already in `db`: what the drill's kept per-module entry points
 * (`restoreTelly(db, exportDir)` and the like) delegate to once that module
 * owns its restore.
 */
export function restoreModuleFrom(db: DB, exportDir: string, id: string): void {
  const owner = MODULES.find((m) => m.id === id);
  if (!owner?.restore) throw new Error(`${id} has no restore of its own`);
  owner.restore(db, moduleFiles(exportDir, id), peopleInDb(db), new TextNormalization());
}

export type RestoreOptions = { allowPreAnkiExport?: boolean };
export function restore(exportDir: string, targetDbPath: string, mediaDir?: string, migrations: Migration[] = allMigrations(), options: RestoreOptions = {}): Counts {
  // The ubuntu disaster-restore shell does not inherit burrow.service's env.
  // Presence is enough: never parse credentials or treat unreadable config as
  // permission to reopen the old scheduler. --anki-config adds a custom path;
  // it cannot turn off the standard installed-config guard.
  const configFlag = process.argv.indexOf('--anki-config');
  const customConfig = configFlag >= 0 ? process.argv[configFlag + 1] : undefined;
  if (configFlag >= 0 && (!customConfig || customConfig.startsWith('--'))) throw Error('--anki-config requires a path');
  const ankiConfigured = existsSync('/etc/burrow-anki/config.json') || (!!customConfig && existsSync(customConfig))
    || Object.entries(process.env).some(([key, value]) => key.startsWith('BURROW_ANKI_') && !!value?.trim());
  if (!options.allowPreAnkiExport && ankiConfigured) {
    const path = join(exportDir, 'scriptorium', 'anki-switch.json');
    const marks: unknown = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
    if (!Array.isArray(marks) || !marks.some(mark => mark?.state === 'on' || mark?.state === 'switching')) {
      throw Error('Anki is configured but this export has no switch marks. Restoring it could reopen the old scheduler while Anki holds history. Use the explicit --allow-pre-anki-export override (allowPreAnkiExport) only after reconciling that history.');
    }
  }
  // Before the target exists: text that would come back damaged, or two deck
  // files that would merge, refuse the whole export, naming the file.
  precheckExport(exportDir);
  // Migration rehearsals rebuild the preceding schema in a disposable database.
  const db = openDb(targetDbPath, migrations);
  const normalization = new TextNormalization();

  // The pictures first, so a note that names one finds it already there.
  // Default the destination next to the restored database rather than the live
  // media directory — a drill must not write into the running app.
  // A module's own media folder (`<id>/media`, the Owlery's voice letters)
  // comes in here too, so a module's restore receives only its text files.
  const restoredMedia = mediaDir ?? `${targetDbPath}-media`;
  restoreMediaFrom(db, join(exportDir, 'media'), restoredMedia);
  for (const m of MODULES) restoreMediaFrom(db, join(exportDir, m.id, 'media'), restoredMedia);

  const peopleMd = readFileSync(join(exportDir, 'people.md'), 'utf8');
  const people = parsePeople(peopleMd, normalization);
  people.forEach((p, i) => {
    db.query(
      `INSERT INTO users (id, slug, username, name, role, auth_kind, secret_hash, glyph, birthday, blurb, sort, created_at, disabled_at, pronoun, called)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    ).run(
      did('user', slugify(p.name)),
      slugify(p.name),
      p.username,
      p.name,
      p.role,
      p.auth_kind,
      p.glyph,
      p.birthday,
      p.blurb,
      i,
      now(),
      p.disabled_at,
      p.pronoun,
      p.called,
    );
  });
  // An export from before Phase 48 has no person-words marker, so its people
  // never had the chance to carry a pronoun or a called word.
  if (!peopleMd.split(/^## /m, 1)[0]!.split('\n').includes(PERSON_WORDS_MARKER)) fillParentWords(db);
  for (const p of people) {
    if (p.role === 'guest') {
      setGrants(db, did('user', slugify(p.name)), familyGrants(p.grants));
    }
  }

  // House settings travel in house.md only when one was changed (server/house-settings.ts).
  const housePath = join(exportDir, HOUSE_EXPORT_PATH);
  if (existsSync(housePath)) restoreHouseSettings(db, readFileSync(housePath, 'utf8'));
  const helperPath = join(exportDir, AI_HELPER_EXPORT_PATH);
  if (existsSync(helperPath)) restoreAiHelper(db, readFileSync(helperPath, 'utf8'));
  const placePath = join(exportDir, WEATHER_PLACE_EXPORT_PATH);
  if (existsSync(placePath)) restoreWeatherPlace(db, readFileSync(placePath, 'utf8'));
  // The daily printout's people, by username, once the people are in (server/printer/store.ts).
  const printerPath = join(exportDir, PRINTER_EXPORT_PATH);
  if (existsSync(printerPath)) restorePrinter(db, readFileSync(printerPath, 'utf8'));
  const printNotesPath = join(exportDir, PRINT_NOTES_EXPORT_PATH);
  if (existsSync(printNotesPath)) restorePrintNotes(db, readFileSync(printNotesPath, 'utf8'));

  // Every module in registry order, through its own restore: the drill holds
  // no module's reader (#131). A module with no restore exports nothing (its
  // type says so). People and media are already in, so every row finds the
  // person and picture it names.
  const restoredPeople = restorePeople(db, people.map((p) => ({
    id: did('user', slugify(p.name)), name: p.name, originalName: p.originalName, username: p.username, role: p.role,
  })));
  for (const m of MODULES) m.restore?.(db, moduleFiles(exportDir, m.id), restoredPeople, normalization);

  const counts = countOf(db);
  db.close();
  normalization.report('restore');
  return counts;
}

/** The argument that makes this file the drill's second generation. Only the drill passes it. */
const SECOND_GENERATION = '--second-generation';

/**
 * Export generation 1 and restore that as generation 2, in a process of its
 * own (C10). Owlery's exporter reads voice-letter bytes through `getMedia`,
 * from `MEDIA_DIR`, which is fixed when `media.ts` loads; only a process
 * started with `BURROW_MEDIA` at generation 1's media folder exports
 * generation 1's files, and it never reads the live media folder. It refuses
 * to run with any other.
 */
function secondGeneration(generation1: string, exportDir: string, dir: string): void {
  if (resolve(MEDIA_DIR) !== resolve(`${generation1}-media`)) {
    throw new Error(`the second generation needs BURROW_MEDIA=${generation1}-media, not ${MEDIA_DIR}`);
  }
  const db = openDb(generation1, allMigrations());
  let files: ReturnType<typeof collectExport>;
  try {
    // collectExport re-adopts a media file from the drilled export when
    // generation 1's media folder lacks it (export.ts), so generation 2 cannot
    // see a media byte generation 1 lost. Accepted (final plan check, finding 4).
    files = collectExport(db, MODULES, exportDir);
  } finally {
    db.close();
  }
  const out = join(dir, 'export');
  for (const file of files) {
    const path = join(out, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content ?? '');
  }
  restore(out, join(dir, 'generation-2.sqlite'), join(dir, 'generation-2.sqlite-media'), allMigrations(), { allowPreAnkiExport: process.argv.includes('--allow-pre-anki-export') });
}

/** The argument that makes this file the export of generation 2. Only the drill passes it. */
const SECOND_EXPORT = '--second-export';

/**
 * Export generation 2 into `out`, in a process started with `BURROW_MEDIA` at
 * its own media folder (as in `secondGeneration`), and with no prior export to
 * re-adopt media from: every byte must have come back through the restore.
 */
function secondExport(generation2: string, out: string): void {
  if (resolve(MEDIA_DIR) !== resolve(`${generation2}-media`)) {
    throw new Error(`the second export needs BURROW_MEDIA=${generation2}-media, not ${MEDIA_DIR}`);
  }
  const db = openDb(generation2, allMigrations());
  let files: ReturnType<typeof collectExport>;
  try {
    files = collectExport(db, MODULES);
  } finally {
    db.close();
  }
  for (const file of files) {
    const path = join(out, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.bytes ?? file.content ?? '');
  }
}

if (import.meta.main && process.argv[2] === SECOND_GENERATION) {
  const [generation1, exportDir, dir] = process.argv.slice(3);
  secondGeneration(generation1!, exportDir!, dir!);
} else if (import.meta.main && process.argv[2] === SECOND_EXPORT) {
  const [generation2, out] = process.argv.slice(3);
  secondExport(generation2!, out!);
} else if (import.meta.main) {
  const exportDir = process.argv[2] ?? join(import.meta.dir, '..', 'export');
  const liveDbPath = defaultDbPath();
  const target = join(dirname(liveDbPath), `restore-drill-${Date.now()}.sqlite`);
  const generation2 = `${target}-generation-2`;

  const live = openDb(liveDbPath, allMigrations());
  const before = countOf(live);
  let after: Counts;
  try {
    after = restore(exportDir, target, undefined, allMigrations(), { allowPreAnkiExport: process.argv.includes('--allow-pre-anki-export') });
  } catch (error) {
    // A restore that throws must still say where its copy is (or that it
    // wrote none): the copy holds the family's recordings.
    live.close();
    console.error(`generation 1         ✗ the restore threw: ${error instanceof Error ? error.message : String(error)}`);
    console.log(
      existsSync(target)
        ? `kept generation 1 for a look: ${target} (media in ${target}-media)`
        : `no copy written: the restore stopped before creating ${target}`,
    );
    console.log('RESTORE DRILL FAILED');
    process.exit(1);
  }
  const restored = openDb(target, allMigrations());
  let peopleOk = true;
  let deckOrderOk = true;
  let contentOk = true;
  try {
    assertDeckLearnInOrderEqual(live, restored);
    console.log('deck learn_in_order  live and restored settings match ✓');
  } catch (error) {
    deckOrderOk = false;
    console.error(`deck learn_in_order  ✗ ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    assertPeopleSetEqual(live, restored);
    console.log('users identity       live and restored sets match ✓');
  } catch (error) {
    peopleOk = false;
    console.error(
      `users identity       ✗ ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    const problems = contentDifferences(live, restored);
    for (const problem of problems) console.error(`content              ✗ ${problem}`);
    contentOk = problems.length === 0;
    if (contentOk) console.log('content              decks, notes, people, reviews and schedules match ✓');
  } catch (error) {
    contentOk = false;
    console.error(`content              ✗ ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    restored.close();
    live.close();
  }

  // Union, not `Object.keys(before)` — a table present in only one of the two
  // is exactly the asymmetry worth failing on.
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  let countsOk = true;
  console.log('table                live   restored');
  for (const k of keys) {
    const match = before[k] === after[k];
    if (!match) countsOk = false;
    const l = before[k] === undefined ? '—' : String(before[k]);
    const r = after[k] === undefined ? '—' : String(after[k]);
    console.log(`${k.padEnd(20)} ${l.padStart(4)}   ${r.padStart(4)}  ${match ? '✓' : '✗'}`);
  }

  // Say out loud what was not checked. An exclusion nobody can see is how a
  // hardcoded list becomes a blind spot in the first place.
  console.log('\nnot expected in the export:');
  for (const [t, why] of Object.entries(NOT_IN_THE_EXPORT)) console.log(`  ${t.padEnd(18)} ${why}`);

  // Generation 2: generation 1 exported and restored again, which must change
  // nothing. It runs in a child process; see `secondGeneration`. Then the
  // idempotence check (#113): generation 2 exported once more, in a third
  // process (`secondExport`), must be generation 1's export byte for byte, the
  // manifest's timestamp aside. That catches what both databases agree on and
  // an export still moves (row order tied to ids a restore remints, a value
  // that drifts on every pass). It compares generation 1's export, not the
  // drilled one, on purpose: whether an export survives a restore unchanged is
  // `bun run roundtrip`'s job, on the golden export. A first restore may
  // rightly rename (a card-less review becomes `retired_…`), and the drilled
  // export may come from an older build.
  let secondRan = false;
  let secondCounts: string[] = [];
  let secondContent: string[] = [];
  let secondExports: string[] = [];
  try {
    const child = Bun.spawnSync(
      [process.execPath, import.meta.path, SECOND_GENERATION, target, exportDir, generation2,
        ...(process.argv.includes('--allow-pre-anki-export') ? ['--allow-pre-anki-export'] : []),
        ...(process.argv.includes('--anki-config') ? ['--anki-config', process.argv[process.argv.indexOf('--anki-config') + 1]!] : [])],
      { env: { ...process.env, BURROW_MEDIA: `${target}-media`, BURROW_ANKI_MANIFEST: '' }, stdout: 'inherit', stderr: 'inherit' },
    );
    if (child.exitCode !== 0) {
      secondContent = [`its export or restore failed (exit ${child.exitCode}); the output is above`];
    } else {
      secondRan = true;
      const exported = Bun.spawnSync(
        [process.execPath, import.meta.path, SECOND_EXPORT, join(generation2, 'generation-2.sqlite'), join(generation2, 'export-2')],
        { env: { ...process.env, BURROW_MEDIA: join(generation2, 'generation-2.sqlite-media'), BURROW_ANKI_MANIFEST: '' }, stdout: 'inherit', stderr: 'inherit' },
      );
      secondExports = exported.exitCode === 0
        ? exportDifferences(join(generation2, 'export'), join(generation2, 'export-2'))
        : [`its second export failed (exit ${exported.exitCode}); the output is above`];
      const first = openDb(target, allMigrations());
      const second = openDb(join(generation2, 'generation-2.sqlite'), allMigrations());
      try {
        ({ counts: secondCounts, content: secondContent } = generationDifferences(first, second));
      } catch (error) {
        secondContent = [error instanceof Error ? error.message : String(error)];
      } finally {
        first.close();
        second.close();
      }
    }
  } finally {
    rmSync(generation2, { recursive: true, force: true });
  }
  for (const problem of [...secondCounts, ...secondContent, ...secondExports]) {
    console.error(`generation 2         ✗ ${problem}`);
  }

  const mark = (good: boolean) => (good ? '✓' : '✗');
  const firstContentOk = contentOk && peopleOk && deckOrderOk;
  const secondCountsOk = secondRan && secondCounts.length === 0;
  const secondContentOk = secondRan && secondContent.length === 0;
  const secondExportOk = secondRan && secondExports.length === 0;
  console.log(`\ngeneration 1         live → export → restore: counts ${mark(countsOk)} content ${mark(firstContentOk)}`);
  console.log(`generation 2         generation 1 → export → restore: counts ${mark(secondCountsOk)} content ${mark(secondContentOk)}`);
  console.log(`generation 2 export  generation 1 → generation 2 exports byte-identical (manifest exported_at ignored) ${mark(secondExportOk)}`);

  const ok = countsOk && firstContentOk && secondCountsOk && secondContentOk && secondExportOk;
  if (ok) {
    for (const path of [target, `${target}-wal`, `${target}-shm`, `${target}-media`]) {
      rmSync(path, { recursive: true, force: true });
    }
    console.log(`removed generation 1 (${target}, its -wal, -shm and -media) and generation 2`);
  } else {
    console.log(`kept generation 1 for a look: ${target} (media in ${target}-media); removed generation 2`);
  }
  console.log(ok ? 'RESTORE DRILL PASSED' : 'RESTORE DRILL FAILED');
  process.exit(ok ? 0 : 1);
}
