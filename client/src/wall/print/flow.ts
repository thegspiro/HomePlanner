/**
 * The wall Print sheet's steps (spec docs/superpowers/specs/2026-12-09-daily-printout-ui-design.md §4), as plain
 * functions so each tap and each answer can be checked directly: pick a person, one request on its way, then one of
 * three answers. A pick while a request is on its way sends nothing, so one tap is one slip.
 */

export type PrintPerson = { id: string; name: string };

export type PrintSheetState =
  | { open: false }
  | { open: true; step: 'pick' }
  | { open: true; step: 'sending' | 'sent' | 'waiting'; person: PrintPerson; ask: number }
  | { open: true; step: 'failed'; person: PrintPerson; reason: string | null; ask: number };

export const CLOSED: PrintSheetState = Object.freeze({ open: false });

export type PrintTap = { kind: 'open' } | { kind: 'close' } | { kind: 'pick'; person: PrintPerson };

/** What the server said to one request: the job it holds for that person, or why not. */
export type PrintAnswer = { ok: true; job: { requested_at: string } } | { ok: false; reason: string | null };

/** A new slip closes its answer by itself after this long. */
export const SENT_CLOSE_MS = 4_000;

/** A job asked for more than this before the tap was already waiting (the server hands back the waiting one). */
const ALREADY_WAITING_MS = 1_000;

let asks = 0;

/**
 * One tap: the next state, and the person to send for, if this tap sends. Each send gets a fresh `ask` number, so an
 * answer to a request the sheet gave up on (closed and picked again) is told apart from the newer one's.
 */
export function printTap(state: PrintSheetState, tap: PrintTap): { state: PrintSheetState; send: PrintPerson | null; ask: number | null } {
  if (tap.kind === 'close') return { state: CLOSED, send: null, ask: null };
  if (tap.kind === 'open') return { state: state.open ? state : { open: true, step: 'pick' }, send: null, ask: null };
  if (!state.open || state.step !== 'pick') return { state, send: null, ask: null };
  asks += 1;
  return { state: { open: true, step: 'sending', person: tap.person, ask: asks }, send: tap.person, ask: asks };
}

/** A new job, or one the server already held for that person from before the tap. */
export function answerStep(tappedAt: number, requestedAt: string): 'sent' | 'waiting' {
  const asked = Date.parse(requestedAt);
  return Number.isFinite(asked) && asked < tappedAt - ALREADY_WAITING_MS ? 'waiting' : 'sent';
}

/** The answer lands only on the sheet still waiting for that very request (`ask`); anything else stays as it is. */
export function printAnswered(state: PrintSheetState, answer: PrintAnswer, tappedAt: number, ask: number): PrintSheetState {
  if (!state.open || state.step !== 'sending' || state.ask !== ask) return state;
  if (!answer.ok) return { open: true, step: 'failed', person: state.person, reason: answer.reason, ask };
  return { open: true, step: answerStep(tappedAt, answer.job.requested_at), person: state.person, ask };
}
