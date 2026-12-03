import { lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { DB } from '../../../db.ts';
import { did } from '../../../lib/ids.ts';
import { dayOf, tz } from '../../calendar/time.ts';
import {
  DeckFileError,
  importDeckFile,
  importedNoteId,
  readPinnedDeckFile,
  writeDeckMedia,
  type DeckFile,
  type DeckMedia,
  type ImportResult,
  type VerseMap,
} from './import.ts';
import { buildPile, PileError } from './pile.ts';
import { sanitizeField, type CardNode } from './sanitize.ts';
import { FAMILY_VERSES_WEIGHTS } from './sched.ts';
import { studySwitched } from './state.ts';
import {
  addDeckMember,
  insertCard,
  insertDeck,
  insertMeaningDraft,
  insertNote,
  insertVerse,
  referenceKey,
  setDeckOptions,
  type DeckOptions,
  type DeckRow,
} from './store.ts';

/**
 * THE SWITCH: the one explicit step that brings the family's cards into the new card store and
 * turns the new Remembrall on (P10a; ISA remembrall-study ISC-5, 6, 41, 51,
 * 52, 53, 92, 103, 104, 105, 109, 119, 120, 127, 129).
 *
 * `runSwitch(db, input)` runs once. Before its transaction it refuses, changing nothing, when:
 *   - the marker row already exists (a second run is a no-op that says so, ISC-120);
 *   - on the live Burrow, there is no passing rehearsal record for the snapshot verified today, on
 *     this code (ISC-119);
 *   - a deck file is not the one the note-to-verse table pins (sha256);
 *   - the new store already holds rows, or the members list names someone the Burrow does not have;
 *   - a dormant October collection folder cannot be read (its hash is ISC-109's baseline).
 * Then it writes the deck files' pictures and recordings to the media folder (content-addressed, so
 * a failure afterwards leaves only unreferenced files the media sweep removes).
 *
 * Inside one BEGIN IMMEDIATE transaction, in this order (plan, "The switch"):
 *   1. the three study decks with their launch options (ISC-41, ISC-127);
 *   2. Family Verses from the Family Verses deck file through the table (ISC-47, 50, 128);
 *   3. every family verse the Burrow holds that the file lacks, as a verse waiting in Add a verse
 *      with no cards (ISC-51); retired copies are skipped (ISC-105) and each reference is one entry
 *      (ISC-104);
 *   4. the Burrow-written question notes as meaning drafts waiting for a parent (ISC-91);
 *   5. the Catechism from its deck file only (ISC-49, ISC-127);
 *   6. Recitation: the old deck's parts as plain cards in their order (ISC-52);
 *   7. the deck members exactly as Alex's list (ISC-129); no person numbers (ISC-103) and no
 *      schedules (ISC-53);
 *   8. the record freeze over the fifteen old tables (`record-freeze.sql`, ISC-92);
 *   9. the marker row with the counts.
 * Any throw rolls everything back: the old Remembrall keeps working, because every new gate reads
 * the marker, and the marker was not written.
 *
 * It reads `users`, `decks`, `notes` and `anki_deleted_notes` and writes none of the old tables.
 */

// ── what the switch is given ────────────────────────────────────────────────

/** The three decks the switch creates, in deck-list order. Japanese Animals is left out (Alex, 14:20). */
export const SWITCH_DECKS = [
  { name: 'Family Verses', kind: 'verses', sort: 0 },
  { name: 'Catechism', kind: 'plain', sort: 1 },
  { name: 'Recitation', kind: 'plain', sort: 2 },
] as const;

/**
 * Every deck's options on day one: 5 new a day, 200 reviews, learning steps 1m 10m, relearning 10m,
 * leech at 8 tag only, retention 0.90, burying off, Anki's maximum interval (Alex 2026-11-14 14:00,
 * ISC-41, ISC-127), and the Family Verses deck file's own weights filled to 21 (Alex 17:45, ISC-133).
 */
export const LAUNCH_OPTIONS: Omit<DeckOptions, 'updatedBy' | 'updatedAt'> = Object.freeze({
  presetName: 'Default',
  newPerDay: 5,
  reviewsPerDay: 200,
  learningSteps: [1, 10],
  relearningSteps: [10],
  leechThreshold: 8,
  leechAction: 'tag',
  desiredRetention: 0.9,
  buryNew: false,
  buryReviews: false,
  buryInterday: false,
  maxIntervalDays: 36500,
  weights: [...FAMILY_VERSES_WEIGHTS],
}) as Omit<DeckOptions, 'updatedBy' | 'updatedAt'>;

/** The fifteen old tables `record-freeze.sql` freezes (plan, "The switch", step 8). */
export const FROZEN_TABLES = [
  'decks',
  'deck_members',
  'notes',
  'cards',
  'review_state',
  'reviews',
  'verse_state',
  'scheduler_prefs',
  'scheduler_params',
  'guided_sessions',
  'guided_passages',
  'guided_days',
  'guided_events',
  'guided_barriers',
  'draft_sets',
] as const;

/** `data/remembrall/members.json`: who studies each deck, by username. */
export type MembersFile = { decks: Record<string, string[]> };

/** What `tools/remembrall-switch.ts rehearse` writes for a snapshot, and `run` requires. */
export type RehearsalRecord = {
  version: 1;
  snapshot_sha256: string;
  /** The family day the rehearsal ran on. */
  day: string;
  rehearsed_at: string;
  code_commit: string;
  passed: boolean;
  checks: { name: string; isc: string[]; passed: boolean; detail: string }[];
};

/** How the dormant October collection folders hashed (ISC-109). */
export type FolderHash = { sha256: string; files: number; bytes: number; folders: string[] };

export type SwitchInput = {
  /** The instant of the switch (ISO). The family day is read from it in `zone`. */
  at: string;
  zone?: string;
  /** The username of the parent who runs it. */
  by: string;
  codeCommit: string;
  /** sha256 of the snapshot `bun run snapshot` verified today. */
  snapshotSha256: string;
  deckFiles: { verses: Uint8Array; catechism: Uint8Array };
  map: VerseMap;
  members: MembersFile;
  mediaDir: string;
  /** The dormant October collection folders, hashed before the transaction (ISC-109). */
  dormantFolders: string[];
  /**
   * `live`: the rehearsal record for this snapshot must exist, pass, be from today and from this
   * code. `rehearsal`: the switch runs on a temporary copy inside the rehearsal itself, which is
   * what makes that record.
   */
  mode: { kind: 'live'; rehearsal: RehearsalRecord | null } | { kind: 'rehearsal' };
  /** Test seam (ISC-120): throw after this step (1 to 9), inside the transaction. */
  failAfterStep?: number;
};

export type DeckCounts = { notes: number; cards: number; verses?: number; waiting?: number; members: string[] };

export type SwitchCounts = {
  decks: Record<string, DeckCounts>;
  media: number;
  meaning_drafts: number;
  retired_copies: { twins_skipped: string[]; tombstones: number };
  deck_files: Record<string, string>;
  dormant: FolderHash;
  person_numbers: number;
  schedules: number;
  frozen_tables: number;
};

export type SwitchResult = { counts: SwitchCounts; day: string };

/** A refusal before anything was written. `code` says which. */
export class SwitchRefused extends Error {
  constructor(
    readonly code:
      | 'already_switched'
      | 'no_rehearsal'
      | 'rehearsal_failed'
      | 'rehearsal_other_snapshot'
      | 'rehearsal_not_today'
      | 'rehearsal_other_code'
      | 'deck_file'
      | 'store_not_empty'
      | 'members'
      | 'by'
      | 'dormant'
      | 'old_record',
    message: string,
  ) {
    super(message);
  }
}

/** A forced failure from `failAfterStep` (test seam). */
export class ForcedSwitchFailure extends Error {}

// ── the record freeze ───────────────────────────────────────────────────────

export const RECORD_FREEZE_SQL = readFileSync(join(import.meta.dir, 'record-freeze.sql'), 'utf8');

/** Installs the freeze triggers (idempotent). They raise only while the marker row exists. */
export function installRecordFreeze(db: DB): void {
  db.exec(RECORD_FREEZE_SQL);
}

/** The freeze triggers present in the database, by name. */
export function freezeTriggers(db: DB): string[] {
  return db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'scriptorium\\_freeze\\_%' ESCAPE '\\' ORDER BY name")
    .all()
    .map((r) => r.name);
}

// ── the dormant collections' hash (ISC-109) ─────────────────────────────────

/**
 * One sha256 over every file under the folders: each folder's name, then every entry's path
 * relative to it, its kind, size and content hash (a symlink's target, never followed), in sorted
 * order. The same folders with the same bytes always hash the same. A folder that is missing or
 * cannot be read throws.
 */
export function hashFolders(folders: readonly string[]): FolderHash {
  const total = new Bun.CryptoHasher('sha256');
  let files = 0;
  let bytes = 0;
  for (const folder of folders) {
    // The named folder itself may be a link to the real one; nothing under it is followed.
    const top = statSync(folder);
    if (!top.isDirectory()) throw new Error(`${folder} is not a folder`);
    total.update(`folder\0${folder}\0`);
    const walk = (dir: string) => {
      for (const name of readdirSync(dir).sort()) {
        const path = join(dir, name);
        const rel = relative(folder, path);
        const st = lstatSync(path);
        if (st.isSymbolicLink()) total.update(`link\0${rel}\0${readlinkSync(path)}\0`);
        else if (st.isDirectory()) {
          total.update(`dir\0${rel}\0`);
          walk(path);
        } else if (st.isFile()) {
          const content = new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex');
          total.update(`file\0${rel}\0${st.size}\0${content}\0`);
          files += 1;
          bytes += st.size;
        } else total.update(`other\0${rel}\0`);
      }
    };
    walk(folder);
  }
  return { sha256: total.digest('hex'), files, bytes, folders: [...folders] };
}

// ── the old record, read ────────────────────────────────────────────────────

type OldNote = {
  id: string;
  kind: string;
  reference: string | null;
  text: string;
  prompt: string | null;
  extras: string | null;
  sort: number;
  created_at: string;
};

function oldDeckId(db: DB, slug: string): string | null {
  return db.query<{ id: string }, [string]>('SELECT id FROM decks WHERE slug = ?').get(slug)?.id ?? null;
}

function oldNotes(db: DB, deckId: string): OldNote[] {
  return db
    .query<OldNote, [string]>(
      `SELECT id, kind, reference, text, prompt, extras, sort, created_at
         FROM notes WHERE deck_id = ? ORDER BY sort, id`,
    )
    .all(deckId);
}

/**
 * The retired copies of the family's verses (ISC-105): a plain verse note (no Illuminator extras)
 * whose reference the same deck also holds as a prepared note. These are the legacy twins retired
 * on 2026-08-24 by suspending every card for everyone (`verse-derive.ts`); on the live Burrow they
 * were deleted from every Anki on 2026-10-11 and remain only as tombstones in `anki_deleted_notes`.
 * A twin is never an entry of its own and never a card.
 */
export function retiredTwins(notes: readonly OldNote[]): Set<string> {
  const prepared = new Set(
    notes.filter((n) => n.kind === 'verse' && n.extras !== null && n.reference).map((n) => referenceKey(n.reference!)),
  );
  return new Set(
    notes
      .filter((n) => n.kind === 'verse' && n.extras === null && n.reference && prepared.has(referenceKey(n.reference)))
      .map((n) => n.id),
  );
}

/** Tombstones of notes deleted from every Anki, if the table exists. */
export function tombstones(db: DB): string[] {
  const has = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'anki_deleted_notes'").get();
  if (!has) return [];
  return db.query<{ note_id: string }, []>('SELECT note_id FROM anki_deleted_notes ORDER BY note_id').all().map((r) => r.note_id);
}

// ── text as card fields ─────────────────────────────────────────────────────

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');
}

/** Plain text (line breaks kept) as a card field: text and line breaks only, no markup. */
function textField(s: string): CardNode[] {
  const read = sanitizeField(escapeText(s.normalize('NFC')), () => null);
  if (read.missing.length) throw new Error('plain text named a picture or recording');
  return read.nodes;
}

// ── the checks before the transaction ───────────────────────────────────────

const STORE_TABLES = [
  'scriptorium_decks',
  'scriptorium_deck_options',
  'scriptorium_deck_members',
  'scriptorium_person_limits',
  'scriptorium_verses',
  'scriptorium_notes',
  'scriptorium_note_media',
  'scriptorium_cards',
  'scriptorium_card_state',
  'scriptorium_answers',
  'scriptorium_actions',
  'scriptorium_finished_days',
  'scriptorium_meaning_drafts',
  'scriptorium_pile_saves',
] as const;

function checkRehearsal(input: SwitchInput, day: string): void {
  if (input.mode.kind !== 'live') return;
  const r = input.mode.rehearsal;
  if (!r) {
    throw new SwitchRefused('no_rehearsal', `no rehearsal record for snapshot ${input.snapshotSha256}: run \`bun tools/remembrall-switch.ts rehearse\` on today's verified snapshot first`);
  }
  if (r.snapshot_sha256 !== input.snapshotSha256) {
    throw new SwitchRefused('rehearsal_other_snapshot', `the rehearsal record is for snapshot ${r.snapshot_sha256}, not ${input.snapshotSha256}`);
  }
  if (r.passed !== true || !Array.isArray(r.checks) || r.checks.length === 0 || r.checks.some((c) => c.passed !== true)) {
    const failed = (r.checks ?? []).filter((c) => c.passed !== true).map((c) => c.name);
    throw new SwitchRefused('rehearsal_failed', `the rehearsal of snapshot ${input.snapshotSha256} did not pass${failed.length ? `: ${failed.join(', ')}` : ''}`);
  }
  if (r.day !== day) {
    throw new SwitchRefused('rehearsal_not_today', `the rehearsal ran on ${r.day}; the switch runs on ${day}, on a snapshot verified and rehearsed today`);
  }
  if (r.code_commit !== input.codeCommit) {
    throw new SwitchRefused('rehearsal_other_code', `the rehearsal ran on code ${r.code_commit}, not ${input.codeCommit}`);
  }
}

function resolveMembers(db: DB, members: MembersFile): Map<string, string[]> {
  const want = SWITCH_DECKS.map((d) => d.name).sort();
  const got = Object.keys(members?.decks ?? {}).sort();
  if (want.join('|') !== got.join('|')) {
    throw new SwitchRefused('members', `the members list names decks ${got.join(', ') || 'none'}; the switch makes ${want.join(', ')}`);
  }
  const out = new Map<string, string[]>();
  for (const deck of SWITCH_DECKS) {
    const usernames = members.decks[deck.name]!;
    if (!Array.isArray(usernames) || new Set(usernames).size !== usernames.length) {
      throw new SwitchRefused('members', `${deck.name}'s members are a list of distinct usernames`);
    }
    out.set(
      deck.name,
      usernames.map((u) => {
        // guests: export/restore/migration: the one switch step resolves members.json usernames; no name leaves it
        const row = db
          .query<{ id: string; disabled_at: string | null }, [string]>('SELECT id, disabled_at FROM users WHERE username = ?')
          .get(u);
        if (!row) throw new SwitchRefused('members', `${deck.name}: the Burrow has nobody called ${u}`);
        if (row.disabled_at) throw new SwitchRefused('members', `${deck.name}: ${u} is turned off`);
        return row.id;
      }),
    );
  }
  return out;
}

function readDeckFile(map: VerseMap, which: string, bytes: Uint8Array): DeckFile {
  try {
    return readPinnedDeckFile(map, which, bytes);
  } catch (e) {
    if (e instanceof DeckFileError) throw new SwitchRefused('deck_file', e.message);
    throw e;
  }
}

function checkCounts(map: VerseMap, which: string, got: ImportResult): void {
  const pin = map.deck_files[which]!;
  if (got.notes !== pin.notes || got.cards !== pin.cards) {
    throw new DeckFileError(`${pin.file} gave ${got.notes} notes and ${got.cards} cards; the table pins ${pin.notes} and ${pin.cards}`);
  }
}

// ── the switch ──────────────────────────────────────────────────────────────

export function runSwitch(db: DB, input: SwitchInput): SwitchResult {
  const zone = input.zone ?? tz();
  const atMs = Date.parse(input.at);
  if (!Number.isFinite(atMs)) throw new Error(`the switch instant ${input.at} is not a time`);
  const day = dayOf(atMs, zone);

  // ── before the transaction: refusals that change nothing ──
  if (studySwitched(db)) {
    throw new SwitchRefused('already_switched', 'the Remembrall is already switched: the switch runs once, and this run changed nothing');
  }
  checkRehearsal(input, day);
  // guests: export/restore/migration: the one switch step checks who runs it is a parent; no name leaves it
  const by = db
    .query<{ id: string; role: string }, [string]>('SELECT id, role FROM users WHERE username = ? AND disabled_at IS NULL')
    .get(input.by);
  if (!by || by.role !== 'admin') throw new SwitchRefused('by', `the switch is run by a parent; ${input.by} is not one`);
  for (const table of STORE_TABLES) {
    const n = db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
    if (n > 0) throw new SwitchRefused('store_not_empty', `${table} already holds ${n} rows; the switch starts from an empty new store`);
  }
  const verses = readDeckFile(input.map, 'family-verses', input.deckFiles.verses);
  const catechism = readDeckFile(input.map, 'catechism', input.deckFiles.catechism);
  const members = resolveMembers(db, input.members);
  const familyOld = oldDeckId(db, 'family-verses');
  const recitationOld = oldDeckId(db, 'recitation');
  if (!familyOld) throw new SwitchRefused('old_record', 'the Burrow has no Family Verses deck to bring in');
  if (!recitationOld) throw new SwitchRefused('old_record', 'the Burrow has no Recitation deck to bring in');
  if (input.dormantFolders.length === 0) {
    throw new SwitchRefused('dormant', 'name the dormant October collection folders, so the switch can prove it left them alone (ISC-109)');
  }
  let dormant: FolderHash;
  try {
    dormant = hashFolders(input.dormantFolders);
  } catch (e) {
    throw new SwitchRefused('dormant', `a dormant collection folder could not be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Pictures and recordings, before the transaction: content-addressed files only.
  const media: { verses: DeckMedia; catechism: DeckMedia } = {
    verses: writeDeckMedia(verses, input.mediaDir),
    catechism: writeDeckMedia(catechism, input.mediaDir),
  };

  const step = (n: number) => {
    if (input.failAfterStep === n) throw new ForcedSwitchFailure(`forced failure after step ${n}`);
  };
  const at = input.at;

  const run = db.transaction((): SwitchResult => {
    // 1. The three decks, each with its launch options.
    const decks = new Map<string, DeckRow>();
    for (const d of SWITCH_DECKS) {
      const row = insertDeck(db, { name: d.name, kind: d.kind, sort: d.sort, createdBy: by.id, at });
      setDeckOptions(db, row.id, { ...LAUNCH_OPTIONS, learningSteps: [...LAUNCH_OPTIONS.learningSteps], relearningSteps: [...LAUNCH_OPTIONS.relearningSteps], weights: [...LAUNCH_OPTIONS.weights!], updatedBy: by.id, updatedAt: at });
      decks.set(d.name, row);
    }
    const family = decks.get('Family Verses')!;
    step(1);

    // 2. Family Verses from the deck file, through the checked-in table.
    const imported = importDeckFile(db, {
      file: verses,
      which: 'family-verses',
      kind: 'verses',
      map: input.map,
      deckId: family.id,
      media: media.verses,
      at,
    });
    checkCounts(input.map, 'family-verses', imported);
    step(2);

    // 3. Family verses the file lacks wait in Add a verse, with no cards until a parent saves them.
    const old = oldNotes(db, familyOld);
    const twins = retiredTwins(old);
    const tombs = new Set(tombstones(db));
    const fileKeys = new Set(input.map.verses.map((v) => referenceKey(v.reference)));
    const entries = new Map<string, string>(); // reference key -> verse id
    for (const v of input.map.verses) entries.set(referenceKey(v.reference), did('sverse', family.id, referenceKey(v.reference)));
    let position = input.map.verses.length;
    let waiting = 0;
    for (const n of old) {
      if (n.kind !== 'verse' || twins.has(n.id) || tombs.has(n.id)) continue;
      const reference = n.reference?.trim();
      if (!reference) throw new Error(`old verse note ${n.id} has no reference`);
      const key = referenceKey(reference);
      if (fileKeys.has(key) || entries.has(key)) continue; // one entry per verse (ISC-104)
      let pile;
      try {
        pile = buildPile(reference, n.text).pile;
      } catch (e) {
        if (e instanceof PileError) throw new Error(`${reference} cannot wait in Add a verse: ${e.message}`);
        throw e;
      }
      if (!pile.some((p) => p.pile === 'whole') || !pile.some((p) => p.pile === 'words' || p.pile === 'phrases')) {
        throw new Error(`${reference}'s built pile has no whole-verse card or no cloze card (ISC-51)`);
      }
      const row = insertVerse(db, {
        deckId: family.id,
        reference,
        text: n.text,
        position,
        status: 'waiting',
        source: `burrow:${n.id}`,
        createdBy: null,
        at,
      });
      entries.set(key, row.id);
      position += 1;
      waiting += 1;
    }
    step(3);

    // 4. The Burrow-written question notes become meaning drafts waiting for a parent.
    let drafts = 0;
    for (const n of old) {
      if (n.kind === 'verse') continue;
      if (tombs.has(n.id)) continue;
      if (n.kind !== 'basic') throw new Error(`Family Verses holds a ${n.kind} note (${n.id}) the switch does not know how to bring in`);
      const reference = n.reference?.trim();
      const question = n.prompt?.trim();
      if (!reference || !question) throw new Error(`question note ${n.id} names no verse or no question`);
      const verseId = entries.get(referenceKey(reference));
      if (!verseId) throw new Error(`question note ${n.id} is about ${reference}, which is not a family verse`);
      insertMeaningDraft(db, {
        id: did('mdraft', 'burrow', n.id),
        verseId,
        question,
        answer: n.text.trim(),
        origin: `burrow:${n.id}`,
        at: n.created_at,
      });
      drafts += 1;
    }
    step(4);

    // 5. The Catechism from its deck file only; the old Burrow notes stay in the old record.
    const cat = importDeckFile(db, {
      file: catechism,
      which: 'catechism',
      kind: 'plain',
      map: input.map,
      deckId: decks.get('Catechism')!.id,
      media: media.catechism,
      at,
    });
    checkCounts(input.map, 'catechism', cat);
    step(5);

    // 6. Recitation: each old part as a plain card, title on the front, in the old order.
    const parts = oldNotes(db, recitationOld).filter((n) => !tombs.has(n.id));
    if (parts.length === 0) throw new Error('the old Recitation deck has no parts');
    const recitation = decks.get('Recitation')!;
    parts.forEach((p, place) => {
      const title = (p.reference ?? p.prompt ?? '').trim();
      if (!title) throw new Error(`Recitation part ${p.id} has no title`);
      const origin = `burrow:${p.id}`;
      const note = insertNote(db, {
        id: importedNoteId(origin),
        deckId: recitation.id,
        verseId: null,
        kind: 'basic',
        fields: { front: textField(title), back: textField(p.text) },
        pileKind: null,
        place,
        origin,
        createdBy: null,
        at,
      });
      insertCard(db, { noteId: note.id, ord: 0, at });
    });
    step(6);

    // 7. Who studies what: exactly Alex's list.
    for (const d of SWITCH_DECKS) for (const user of members.get(d.name)!) addDeckMember(db, decks.get(d.name)!.id, user, by.id, at);
    step(7);

    // 8. The record freeze.
    installRecordFreeze(db);
    step(8);

    // 9. The marker, with the counts.
    const count = (sql: string, ...args: string[]) => db.query<{ n: number }, string[]>(sql).get(...args)!.n;
    const deckCounts = (d: DeckRow): DeckCounts => ({
      notes: count('SELECT COUNT(*) AS n FROM scriptorium_notes WHERE deck_id = ?', d.id),
      cards: count('SELECT COUNT(*) AS n FROM scriptorium_cards c JOIN scriptorium_notes n ON n.id = c.note_id WHERE n.deck_id = ?', d.id),
      ...(d.kind === 'verses'
        ? {
            verses: count("SELECT COUNT(*) AS n FROM scriptorium_verses WHERE deck_id = ? AND status = 'live'", d.id),
            waiting: count("SELECT COUNT(*) AS n FROM scriptorium_verses WHERE deck_id = ? AND status = 'waiting'", d.id),
          }
        : {}),
      members: [...input.members.decks[d.name]!].sort(),
    });
    const counts: SwitchCounts = {
      decks: Object.fromEntries([...decks.values()].map((d) => [d.slug, deckCounts(d)])),
      media: imported.media + cat.media,
      meaning_drafts: drafts,
      retired_copies: { twins_skipped: [...twins].sort(), tombstones: tombs.size },
      deck_files: Object.fromEntries(Object.entries(input.map.deck_files).map(([k, v]) => [k, v.sha256])),
      dormant,
      person_numbers: count('SELECT COUNT(*) AS n FROM scriptorium_person_limits'),
      schedules: count('SELECT COUNT(*) AS n FROM scriptorium_card_state'),
      frozen_tables: FROZEN_TABLES.length,
    };
    if (waiting !== counts.decks['family-verses']!.waiting) throw new Error('the waiting verses did not count up');
    db.query(
      `INSERT INTO scriptorium_switch (id, switched_at, switched_by, code_commit, snapshot_sha256, counts)
       VALUES (1, ?, ?, ?, ?, ?)`,
    ).run(at, by.id, input.codeCommit, input.snapshotSha256, JSON.stringify(counts));
    step(9);
    return { counts, day };
  });
  return run.immediate();
}
