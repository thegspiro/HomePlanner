import type { DB } from '../../../db.ts';
import type { Actor } from '../../../auth.ts';
import { requestQuestions, type Question } from '../../../ai.ts';
import { badRequest, HttpError, notFound } from '../../../lib/http.ts';
import { rid } from '../../../lib/ids.ts';
import { kidsOff } from '../../../lib/kids.ts';
import { hasLineBreak } from '../../../lib/text.ts';
import { requireSwitched } from './gate.ts';
import type { CardNode } from './sanitize.ts';
import {
  getMeaningDraft,
  getVerse,
  insertAction,
  insertCard,
  insertMeaningDraft,
  insertNote,
  type CardRow,
  type MeaningDraftRow,
  type NoteRow,
  type VerseRow,
} from './store.ts';

/**
 * Meaning cards (P7b; ISA F6). What a verse means is taught in a parent's words; the
 * Burrow may only save the parent the typing.
 *
 * - **Drafts.** Adding a verse asks the house's question writer (`requestQuestions`) for two to four
 *   questions, each with its answer, stored as drafts (ISC-65). A draft is never a note: it has no
 *   card, so no deck list number and no study queue can hold it (ISC-91). The twelve question cards
 *   the Burrow wrote before the switch arrive the same way, as drafts (Alex, 2026-11-14 14:00).
 * - **Parents only.** Listing, editing, deleting and approving are a parent's: Alex or Sam, or an
 *   agent acting as one of them through `scriptorium:keeper` (ISC-66, ISC-67). The routes decide who;
 *   these writers take the parent and the mouth it came through.
 * - **Approval** writes the draft's `approved_by` as the parent and one record row whose `by_actor`
 *   names the mouth: `user:<parent>` when the parent pressed it, `agent:<token>` when the parent's
 *   agent did (ISC-66, Alex 14:20), so an agent's approval is never recorded as the parent's own.
 *   It makes one Basic note at the end of the verse's pile (`pile_kind` meaning), with one card that
 *   is new for everyone, scheduled like every other card of its verse (ISC-68).
 *
 * Every writer refuses before the switch marker exists (gate.ts). None reads the clock.
 */

/** Adding a verse drafts between these many questions, each with its answer (ISC-65). */
export const MIN_DRAFTS = 2;
export const MAX_DRAFTS = 4;

const MAX_QUESTION_CHARS = 300;
const MAX_ANSWER_CHARS = 2000;

/** A drafted question, from the writer; a draft from the old shelf names its old note instead. */
export const DRAFTED = 'drafted';

/**
 * A meaning card is a front and a back, answered aloud. A question that asks the child to arrange,
 * unscramble or fill something in promises pieces the card does not have; those are the pile's.
 */
const EXERCISE_WORDING =
  /\b(?:put|place|arrange|sort)\b[^?.!]*\bin(?:to)? (?:the )?(?:right |correct |proper )?order\b|\bunscramble\b|\bfill in the blanks?\b/i;

/** What the question writer is asked, for one verse: a child's questions, or an adult's in a house with the kids switch off. */
export function meaningPrompt(reference: string, text: string, adults = false): string {
  const reader = adults ? 'an adult' : 'a child';
  const manner = adults ? 'in plain words, without talking down' : 'the way a parent teaches it at the table';
  return (
    `Write ${MIN_DRAFTS} to ${MAX_DRAFTS} short questions for ${reader} about what ${reference} means, ` +
    `each with its answer in a sentence or two, ${manner}. Use the ` +
    `verse as written as the source; do not rewrite it. Each is a plain flip card answered aloud ` +
    `from memory: never ask the ${adults ? 'reader' : 'child'} to recite the verse, put anything in order, unscramble, or ` +
    `fill in blanks. Verse: ${text}`
  );
}

const oneLine = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ');

/**
 * The questions worth drafting from what the writer returned: each a one-line question with an
 * answer, no exercise wording, no question twice, at most four. Fewer than two usable is none: a
 * verse gets two to four drafts or no drafts (ISC-65).
 */
export function usableQuestions(questions: readonly Question[]): Question[] {
  const seen = new Set<string>();
  const out: Question[] = [];
  for (const q of questions) {
    if (typeof q?.prompt !== 'string' || typeof q?.answer !== 'string') continue;
    if (hasLineBreak(q.prompt.trim())) continue;
    const prompt = oneLine(q.prompt);
    const answer = q.answer.normalize('NFC').trim();
    if (!prompt || !answer) continue;
    if (prompt.length > MAX_QUESTION_CHARS || answer.length > MAX_ANSWER_CHARS) continue;
    if (EXERCISE_WORDING.test(prompt)) continue;
    const key = prompt.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ prompt, answer });
    if (out.length === MAX_DRAFTS) break;
  }
  return out.length >= MIN_DRAFTS ? out : [];
}

export type DraftingStatus = 'ok' | 'unavailable' | 'declined' | 'failed';

/**
 * Asks the question writer for this verse's meaning questions and stores two to four of them as
 * drafts, or none. One call, no retry: a parent may ask again from the verse (`draftAgain`).
 */
export async function draftMeaning(
  db: DB,
  actor: Actor,
  verseId: string,
  at: string,
  opts: { onlyIfNoneWaiting?: boolean } = {},
): Promise<{ status: DraftingStatus; drafts: MeaningDraftRow[] }> {
  requireSwitched(db);
  const verse = getVerse(db, verseId);
  if (!verse) throw notFound('no such verse');
  const outcome = await requestQuestions(db, actor, { prompt: meaningPrompt(verse.reference, verse.text, kidsOff(db)) });
  if (outcome.kind !== 'ok') return { status: outcome.kind, drafts: [] };
  const questions = usableQuestions(outcome.questions);
  if (questions.length === 0) return { status: 'failed', drafts: [] };
  const drafts = db.transaction(() => {
    // The verse may have been deleted while the writer was writing; then there is nothing to draft for.
    if (!getVerse(db, verseId)) return [];
    // Draft again asks only when nothing waits. Checked again here, after the writer answered, so two
    // presses at once leave one set of drafts (review of P7b, 2026-11-15).
    if (opts.onlyIfNoneWaiting && waitingOn(db, verseId) > 0) throw new HttpError(409, 'meaning questions are already waiting for a parent', 'drafts_waiting');
    // One id stem per drafting and the question's place after it, so the drafts list in the writer's order.
    const stem = rid('mdraft');
    return questions.map((q, i) => insertMeaningDraft(db, { id: `${stem}_${i}`, verseId, question: q.prompt, answer: q.answer, origin: DRAFTED, at }));
  })();
  return drafts.length ? { status: 'ok', drafts } : { status: 'failed', drafts: [] };
}

/** Drafts waiting for a parent on one verse; a parent asks again only when none is waiting. */
export function waitingOn(db: DB, verseId: string): number {
  return db
    .query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM scriptorium_meaning_drafts WHERE verse_id = ? AND status = 'draft'")
    .get(verseId)!.n;
}

// ── the parents' list ────────────────────────────────────────────────────────

/** How each draft's approval came in: the record row's `by_actor`, or null before approval. */
function approvedThrough(db: DB, draftId: string): string | null {
  return (
    db
      .query<{ by_actor: string }, [string]>(
        "SELECT by_actor FROM scriptorium_actions WHERE kind = 'approve' AND json_extract(detail, '$.draft') = ? ORDER BY id DESC LIMIT 1",
      )
      .get(draftId)?.by_actor ?? null
  );
}

export function draftPayload(db: DB, d: MeaningDraftRow) {
  const verse = getVerse(db, d.verse_id);
  return {
    id: d.id,
    verse_id: d.verse_id,
    reference: verse?.reference ?? null,
    question: d.question,
    answer: d.answer,
    status: d.status,
    origin: d.origin,
    drafted_at: d.drafted_at,
    edited_by: d.edited_by,
    approved_by: d.approved_by,
    approved_at: d.approved_at,
    approved_through: d.status === 'approved' ? approvedThrough(db, d.id) : null,
    note_id: d.note_id,
  };
}

/** Every draft waiting for a parent in one deck, in the deck's verse order (Browse, "Waiting for a parent"). */
export function waitingDrafts(db: DB, deckId: string): MeaningDraftRow[] {
  return db
    .query<MeaningDraftRow, [string]>(
      `SELECT m.* FROM scriptorium_meaning_drafts m JOIN scriptorium_verses v ON v.id = m.verse_id
        WHERE v.deck_id = ? AND m.status = 'draft'
        ORDER BY v.position, v.id, m.drafted_at, m.id`,
    )
    .all(deckId);
}

// ── edit, delete, approve ────────────────────────────────────────────────────

function waitingDraft(db: DB, draftId: string): MeaningDraftRow {
  const draft = getMeaningDraft(db, draftId);
  if (!draft || draft.status === 'deleted') throw notFound('no such draft');
  if (draft.status !== 'draft') throw new HttpError(409, 'that meaning card is already approved', 'already_approved');
  return draft;
}

/** A parent's question: one line, at most 300 characters. */
export function questionText(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('a question is text');
  if (hasLineBreak(value.trim())) throw badRequest('a question is one line');
  const q = oneLine(value);
  if (!q) throw badRequest('a question is required');
  if (q.length > MAX_QUESTION_CHARS) throw badRequest(`a question is at most ${MAX_QUESTION_CHARS} characters`);
  return q;
}

/** A parent's answer: any lines, at most 2000 characters. */
export function answerText(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('an answer is text');
  const a = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (!a) throw badRequest('an answer is required');
  if (a.length > MAX_ANSWER_CHARS) throw badRequest(`an answer is at most ${MAX_ANSWER_CHARS} characters`);
  return a;
}

/** A parent rewrites a draft's question, its answer, or both, before approving it (ISC-67). */
export function editDraft(
  db: DB,
  input: { draftId: string; question?: unknown; answer?: unknown; parent: string },
): MeaningDraftRow {
  requireSwitched(db);
  if (input.question === undefined && input.answer === undefined) throw badRequest('nothing to change: send a question, an answer or both');
  const question = input.question === undefined ? undefined : questionText(input.question);
  const answer = input.answer === undefined ? undefined : answerText(input.answer);
  return db.transaction(() => {
    const draft = waitingDraft(db, input.draftId);
    db.query("UPDATE scriptorium_meaning_drafts SET question = ?, answer = ?, edited_by = ? WHERE id = ? AND status = 'draft'").run(
      question ?? draft.question,
      answer ?? draft.answer,
      input.parent,
      draft.id,
    );
    return getMeaningDraft(db, draft.id)!;
  })();
}

/** A parent deletes a draft (ISC-67). The row stays, marked deleted, as the record of what was drafted. */
export function deleteDraft(db: DB, input: { draftId: string; parent: string }): MeaningDraftRow {
  requireSwitched(db);
  return db.transaction(() => {
    const draft = waitingDraft(db, input.draftId);
    db.query("UPDATE scriptorium_meaning_drafts SET status = 'deleted', edited_by = ? WHERE id = ? AND status = 'draft'").run(input.parent, draft.id);
    return getMeaningDraft(db, draft.id)!;
  })();
}

/** A meaning card's two faces: the reference and the question, then the answer, line breaks kept. */
export function meaningFields(reference: string, question: string, answer: string): { front: CardNode[]; back: CardNode[] } {
  const back: CardNode[] = [];
  answer.split('\n').forEach((line, i) => {
    if (i > 0) back.push({ t: 'br' });
    if (line) back.push(line);
  });
  return { front: [reference, { t: 'br' }, { t: 'br' }, question], back };
}

export type Approved = { draft: MeaningDraftRow; note: NoteRow; card: CardRow; verse: VerseRow };

/**
 * A parent approves a draft (ISC-66, ISC-68): the meaning note at the end of the verse's pile, its one
 * card new for everyone, the draft marked approved by the parent, and the record row naming the mouth.
 */
export function approveDraft(
  db: DB,
  input: { draftId: string; parent: string; presser: { byUser: string; byActor: string }; day: string; at: string },
): Approved {
  requireSwitched(db);
  return db.transaction((): Approved => {
    const draft = waitingDraft(db, input.draftId);
    const verse = getVerse(db, draft.verse_id);
    if (!verse) throw notFound('no such verse');
    const last = db
      .query<{ p: number | null }, [string]>('SELECT MAX(place) AS p FROM scriptorium_notes WHERE verse_id = ?')
      .get(verse.id)!.p;
    const note = insertNote(db, {
      deckId: verse.deck_id,
      verseId: verse.id,
      kind: 'basic',
      fields: meaningFields(verse.reference, draft.question, draft.answer),
      pileKind: 'meaning',
      place: last === null ? 0 : last + 1,
      origin: `meaning-draft:${draft.id}`,
      createdBy: input.parent,
      at: input.at,
    });
    const card = insertCard(db, { noteId: note.id, ord: 0, at: input.at });
    db.query(
      "UPDATE scriptorium_meaning_drafts SET status = 'approved', approved_by = ?, approved_at = ?, note_id = ? WHERE id = ? AND status = 'draft'",
    ).run(input.parent, input.at, note.id, draft.id);
    insertAction(db, {
      userId: input.parent,
      cardId: card.id,
      deckId: verse.deck_id,
      kind: 'approve',
      byUser: input.presser.byUser,
      byActor: input.presser.byActor,
      day: input.day,
      at: input.at,
      detail: { draft: draft.id, note: note.id },
    });
    return { draft: getMeaningDraft(db, draft.id)!, note, card, verse };
  })();
}
