import type { DB } from '../../../db.ts';
import { HttpError } from '../../../lib/http.ts';
import { todayOf, type SchedClock } from './sched.ts';
import {
  dropUndo,
  getAction,
  getAnswerRow,
  getDeckOptions,
  markActionUndone,
  markAnswerUndone,
  pushUndo,
  readOptionsImage,
  readStateImages,
  restoreOptionsImage,
  restoreStateImage,
  saveOptionsImage,
  saveStateImage,
  sweepUndo,
  undoSteps,
  type ActionRow,
  type AnswerRow,
} from './store.ts';
import { requireSwitched } from './gate.ts';

/**
 * Undo on the new Remembrall (P4b): Anki's undo, one step at a time, newest first.
 *
 * Every answer and every card or deck action stores a **before-image** of the rows it is about to
 * change (a typed copy of the `scriptorium_card_state` or `scriptorium_deck_options` row, made inside
 * SQLite, or "there was no row"). Undo puts that copy back column for column and marks the answer or
 * action row undone. Nothing is ever replayed from the answer log (ISC-106): a replay would bring back
 * history a Reset Card cleared, and would differ from the row as it was whenever the scheduler changed.
 *
 * The stack is per person and today only, as Anki's is per open collection: at most `UNDO_LIMIT`
 * steps, and every step from an earlier family day is swept away before anything reads or writes it,
 * so a new day starts with nothing to undo (as Anki does on reopening). The stack is the card owner's:
 * a parent answering a girl's card puts the step on the girl's stack, because it is her schedule row
 * that the step changed. A deck-options change goes on the stack of the parent who made it.
 *
 * Undo never unticks a finished day (ISC-74): `scriptorium_finished_days` is never written here.
 */

/** Anki keeps 30 undo steps. */
export const UNDO_LIMIT = 30;

/** What one step will change, so its before-images can be taken before the change. */
export type StepTarget =
  | { kind: 'answer'; answerRow: number; cards: { cardId: string; userId: string }[] }
  | { kind: 'action'; actionRow: number; cards: { cardId: string; userId: string }[]; deckOptions?: string };

/**
 * Pushes one step and stores its before-images. Call it after the answer or action row is written
 * and BEFORE any schedule or options row is changed, inside the same transaction.
 */
export function pushStep(db: DB, owner: string, clock: SchedClock, target: StepTarget): number {
  const day = todayOf(clock);
  sweepUndo(db, day);
  const seq = pushUndo(db, {
    userId: owner,
    day,
    kind: target.kind,
    answerRow: target.kind === 'answer' ? target.answerRow : null,
    actionRow: target.kind === 'action' ? target.actionRow : null,
    at: new Date(clock.now).toISOString(),
  });
  for (const { cardId, userId } of target.cards) saveStateImage(db, seq, cardId, userId);
  if (target.kind === 'action' && target.deckOptions) saveOptionsImage(db, seq, target.deckOptions);
  trim(db, owner, day);
  return seq;
}

/** Keeps the newest `UNDO_LIMIT` steps of the day; the before-images of older ones go with them. */
function trim(db: DB, owner: string, day: string): void {
  db.query(
    `DELETE FROM scriptorium_undo
      WHERE user_id = ?1 AND day = ?2
        AND seq NOT IN (SELECT seq FROM scriptorium_undo WHERE user_id = ?1 AND day = ?2 ORDER BY seq DESC LIMIT ?3)`,
  ).run(owner, day, UNDO_LIMIT);
}

export type Undone =
  | { kind: 'answer'; answer: AnswerRow; cardId: string }
  | { kind: 'action'; action: ActionRow; cardId: string | null };

/** How many steps the person can undo now. */
export function undoDepth(db: DB, owner: string, clock: SchedClock): number {
  const day = todayOf(clock);
  return undoSteps(db, owner, day).length;
}

/**
 * Undoes the person's newest step today: restores its before-images and marks its record undone.
 * Returns what was undone (the screen shows that card again), or null when there is nothing to undo.
 */
export function undoLast(db: DB, owner: string, clock: SchedClock, may: { changeSharedOptions: boolean } = { changeSharedOptions: true }): Undone | null {
  requireSwitched(db);
  const at = new Date(clock.now).toISOString();
  return db.transaction((): Undone | null => {
    const day = todayOf(clock);
    sweepUndo(db, day);
    const step = undoSteps(db, owner, day)[0];
    if (!step) return null;
    const images = readStateImages(db, step.seq);
    const options = readOptionsImage(db, step.seq);
    if (options && !may.changeSharedOptions) {
      // Undoing a deck-options change writes the shared options, which only a parent may change (ISC-93).
      throw new HttpError(403, 'only a parent may undo a change to deck options', 'forbidden');
    }
    if (step.kind === 'action' && options) {
      // A deck's options are shared: another parent may have changed them since. Putting the old
      // copy back would silently undo her change too, so the step is refused instead. The token is
      // the action row itself: this step may undo only while it is the deck's newest options change
      // not undone. A timestamp cannot tell two changes in the same millisecond apart.
      const newest = db
        .query<{ id: number }, [string]>(
          `SELECT id FROM scriptorium_actions
            WHERE deck_id = ? AND kind = 'options' AND undone_at IS NULL
            ORDER BY id DESC LIMIT 1`,
        )
        .get(options.deck_id);
      if (newest?.id !== step.action_row) {
        throw new HttpError(409, 'the deck options were changed again since', 'changed_since');
      }
    }
    for (const image of images) restoreStateImage(db, image);
    if (options) restoreOptionsImage(db, options);
    let undone: Undone;
    if (step.kind === 'answer') {
      markAnswerUndone(db, step.answer_row!, at);
      const answer = getAnswerRow(db, step.answer_row!)!;
      undone = { kind: 'answer', answer, cardId: answer.card_id };
    } else {
      markActionUndone(db, step.action_row!, at);
      const action = getAction(db, step.action_row!)!;
      undone = { kind: 'action', action, cardId: action.card_id };
    }
    dropUndo(db, step.seq);
    return undone;
  })();
}
