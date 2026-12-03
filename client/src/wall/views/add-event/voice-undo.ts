/**
 * The wall's Undo for an event Pat just added by voice (run ISA
 * wall-kit F7 ISC-63, F13 ISC-124; approved mockups
 * beats-1-home ?state=justset, the card that drops in with Undo, and
 * beats-5-add-event ?state=saved, its Undo with the seconds left and a bar
 * that drains). Pure, with no DOM and no request, so the tests drive it.
 *
 * The shell reads the panel the moment Pat's turn ends (WallPage.tsx), so
 * `voice_add` arrives within a read of her answer. The card opens on an offer
 * it has not opened before and counts its own ten seconds from when it is
 * drawn; the server's window (`write/voice.ts`) is longer than the wall's
 * count, so a tap inside the count is never refused for time. The wall never
 * compares the server's `until` with its own clock: the server withholds a
 * closed offer, and a wall clock that runs ahead would otherwise hide an open
 * one (voice-add review S7). At zero the card says "On the calendar" for a
 * beat and goes. An Undo that answers shows its words for a few seconds and
 * goes.
 *
 * The card sits at the foot of the stage, over where the wall's keyboard and
 * PIN pad are, so a finger already on its way there when the card drops in
 * must not undo what Pat just confirmed: a tap in the card's first second
 * does nothing (UNDO_GUARD_MS; the reader's second look, N1). The count and
 * its ten seconds are unchanged.
 *
 * One card at a time (the desk): an offer that arrives while a card is up
 * waits, and opens when that card has gone, so a second voice add is never
 * lost and never replaces the first one's count (review S6).
 */
import type { CalendarVoiceAdd } from '../../../api.ts';
import { UNDO_SECONDS } from './flow.ts';
import { words as houseWords } from '../../../words.ts';

/** How long the card stays after its count ends, saying it is kept. */
export const KEPT_MS = 1_500;
/** How long an Undo's answer stays on the card. */
export const ANSWER_MS = 4_000;
/** A tap this soon after the card is drawn does nothing: it was meant for what lay under the card. */
export const UNDO_GUARD_MS = 1_000;

/** What an Undo's answer comes to: off the calendar, still on it, or not known yet (review S8). */
export type UndoResult = 'undone' | 'kept' | 'unsure';

export type VoiceUndo =
  | { kind: 'none' }
  /** The bar is up: drawn at `drawnAt`, Undo until ten seconds after. */
  | { kind: 'open'; offer: CalendarVoiceAdd; drawnAt: number }
  /** Undo was tapped and has not answered. */
  | { kind: 'busy'; offer: CalendarVoiceAdd; drawnAt: number }
  /** The count ran out: the event stays. Or an Undo answered: `result` says which, `words` what the server said. */
  | { kind: 'kept'; offer: CalendarVoiceAdd; until: number }
  | { kind: 'answered'; offer: CalendarVoiceAdd; result: UndoResult; words: string; until: number };

export const NO_UNDO: VoiceUndo = { kind: 'none' };

/** Whole seconds of Undo left on the wall's own count; 0 once it has run out. */
export function secondsLeft(state: VoiceUndo, now: number): number {
  if (state.kind !== 'open' && state.kind !== 'busy') return 0;
  return Math.max(0, Math.ceil((state.drawnAt + UNDO_SECONDS * 1000 - now) / 1000));
}

/** How full the draining bar is, 1 to 0. */
export function drainShare(state: VoiceUndo, now: number): number {
  if (state.kind !== 'open' && state.kind !== 'busy') return 0;
  return Math.min(1, Math.max(0, (state.drawnAt + UNDO_SECONDS * 1000 - now) / (UNDO_SECONDS * 1000)));
}

/** The clock moved: the count ends into "kept", and a kept or answered card goes when its beat is over. */
export function ticked(state: VoiceUndo, now: number): VoiceUndo {
  if (state.kind === 'open' && secondsLeft(state, now) === 0) return { kind: 'kept', offer: state.offer, until: now + KEPT_MS };
  if ((state.kind === 'kept' || state.kind === 'answered') && now >= state.until) return NO_UNDO;
  return state;
}

/** Undo was tapped. Only an open card past its first second (UNDO_GUARD_MS) and inside its count takes the tap. */
export function undoTapped(state: VoiceUndo, now: number): VoiceUndo {
  if (state.kind !== 'open' || now - state.drawnAt < UNDO_GUARD_MS || secondsLeft(state, now) === 0) return state;
  return { kind: 'busy', offer: state.offer, drawnAt: state.drawnAt };
}

/** What an Undo's answer comes to, from its `state`. No answer at all (it was lost) is not known, never "kept". */
export function undoResult(answer: { state: string } | null): UndoResult {
  if (answer?.state === 'removed' || answer?.state === 'gone') return 'undone';
  return !answer || answer.state === 'not_sure' ? 'unsure' : 'kept';
}

/** An Undo answered: removed (or already gone) is undone; not sure, or no answer, says so; anything else keeps the event and says why. */
export function undoAnswered(state: VoiceUndo, answer: { state: string; words: string } | null, now: number): VoiceUndo {
  if (state.kind !== 'busy') return state;
  const result = undoResult(answer);
  const words = result === 'undone' ? 'Undone. It is off the family calendar.'
    : answer ? answer.words : `The wall lost ${houseWords().house.mid}'s answer, so it may be off the calendar. Look at the day in a minute.`;
  return { kind: 'answered', offer: state.offer, result, words, until: now + ANSWER_MS };
}

/** The card's top line, in words: never told by colour. */
export function undoLabel(state: Exclude<VoiceUndo, { kind: 'none' }>): string {
  if (state.kind !== 'answered') return 'Pat added it to the family calendar';
  if (state.result === 'undone') return 'Undone';
  return state.result === 'unsure' ? 'Not sure it was removed' : 'Still on the family calendar';
}

/** The card, the offers waiting their turn, and every offer id this wall has taken in. */
export type VoiceDesk = { card: VoiceUndo; waiting: readonly CalendarVoiceAdd[]; seen: readonly string[] };
export const EMPTY_DESK: VoiceDesk = { card: NO_UNDO, waiting: [], seen: [] };

/** The ids kept to tell a new offer from one already taken in: far more than an hour of adds. */
const SEEN_KEPT = 50;

/**
 * A panel read's offer. A new one (an id this wall has not taken in) opens the
 * card at `now`, or waits its turn while a card is up; the same offer again,
 * or none, changes nothing.
 */
export function offerArrived(desk: VoiceDesk, offer: CalendarVoiceAdd | null | undefined, now: number): VoiceDesk {
  if (!offer || desk.seen.includes(offer.id)) return desk;
  const seen = [...desk.seen, offer.id].slice(-SEEN_KEPT);
  if (desk.card.kind !== 'none') return { ...desk, waiting: [...desk.waiting, offer], seen };
  return { ...desk, card: { kind: 'open', offer, drawnAt: now }, seen };
}

/** The clock moved: the card ticks, and when it has gone the next waiting offer opens. */
export function deskTicked(desk: VoiceDesk, now: number): VoiceDesk {
  const card = ticked(desk.card, now);
  if (card.kind === 'none' && desk.waiting.length > 0) {
    const [next, ...rest] = desk.waiting;
    return { ...desk, card: { kind: 'open', offer: next!, drawnAt: now }, waiting: rest };
  }
  return card === desk.card ? desk : { ...desk, card };
}

/** The card's own changes (a tap, an answer), applied only while it still shows the offer they were made for. */
export function deskCard(desk: VoiceDesk, id: string, change: (card: VoiceUndo) => VoiceUndo): VoiceDesk {
  if (desk.card.kind === 'none' || desk.card.offer.id !== id) return desk;
  const card = change(desk.card);
  return card === desk.card ? desk : { ...desk, card };
}

/**
 * The server answered `shown` with a refusal (its window has closed, or it is
 * not Pat's to undo): an open card for that offer goes, since its Undo can no
 * longer do anything. A card already tapped keeps waiting for its answer.
 */
export function shownRefused(desk: VoiceDesk, id: string): VoiceDesk {
  return deskCard(desk, id, (card) => (card.kind === 'open' ? NO_UNDO : card));
}

/** Shift the active card's deadline/start forward when time spent under an alarm should not count down. */
export function deskShifted(desk: VoiceDesk, deltaMs: number): VoiceDesk {
  if (deltaMs <= 0 || desk.card.kind === 'none') return desk;
  const card = desk.card;
  if (card.kind === 'open' || card.kind === 'busy') {
    return { ...desk, card: { ...card, drawnAt: card.drawnAt + deltaMs } };
  }
  return { ...desk, card: { ...card, until: card.until + deltaMs } };
}
