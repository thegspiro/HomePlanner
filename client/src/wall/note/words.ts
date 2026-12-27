/**
 * What the note board says, worked out with no React (run ISA
 * wall-kit F6). Every state is said in words, never by a
 * colour alone (Alex is colourblind), and every count is a number in words.
 */
import { houseClock } from '../home/header.ts';
import type { NoteBoardState } from './board.ts';

/** The wall stays on the note board this long after a line is finished (ISC-116). */
export const HOLD_AFTER_LINE = 90_000;

/** Saving, in two lines: the state and what it means. */
export function savingWords(state: Pick<NoteBoardState, 'saving' | 'owed' | 'savedAt'>): { line: string; sub: string; saved: boolean } {
  switch (state.saving) {
    case 'saving':
      return { line: 'Saving', sub: state.owed === 1 ? 'one change on its way' : `${state.owed} changes on their way`, saved: false };
    case 'waiting':
      return { line: 'Not saved yet', sub: 'it saves when the wall reconnects', saved: false };
    case 'not-here':
      return { line: 'Not saved', sub: "this screen isn't allowed to change it", saved: false };
    case 'full':
      return { line: 'The note is full', sub: 'clear it to write more', saved: false };
    case 'refused':
      return { line: 'That line did not save', sub: 'the house could not save it', saved: false };
    case 'saved': {
      if (!state.savedAt) return { line: 'Saved', sub: 'it saves when you lift your finger', saved: true };
      const clock = houseClock(new Date(state.savedAt));
      return { line: `Saved · ${clock.time} ${clock.half}`, sub: 'it saves when you lift your finger', saved: true };
    }
  }
}

/** The header's Undo: what it takes back, or that there is nothing to. */
export function undoWords(state: Pick<NoteBoardState, 'cleared' | 'strokes'>): { sub: string; can: boolean } {
  if (state.cleared) return { sub: 'bring the note back', can: true };
  if (state.strokes.length) return { sub: 'the last line', can: true };
  return { sub: 'nothing to undo', can: false };
}

export function clearWords(state: Pick<NoteBoardState, 'strokes'>): { sub: string; can: boolean } {
  return state.strokes.length ? { sub: 'undo for 10 seconds', can: true } : { sub: 'nothing to clear', can: false };
}

/** The bar's Send: the house sends the note it holds, so a line still on its way goes first. */
export function sendWords(state: Pick<NoteBoardState, 'strokes' | 'owed'>): { sub: string; can: boolean } {
  if (state.strokes.length === 0) return { sub: 'nothing to send', can: false };
  if (state.owed > 0) return { sub: 'wait, still saving', can: false };
  return { sub: 'print it for someone', can: true };
}

/** "Undo for 6 more seconds." while a clear can still be undone here. */
export function undoLeftWords(until: number, now: number): string {
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return left === 1 ? 'Undo for 1 more second.' : `Undo for ${left} more seconds.`;
}

/**
 * Whether the board holds the wall (ISC-116): a finger on the sheet, a line
 * finished within HOLD_AFTER_LINE, a clear whose Undo is still offered, or a
 * change the house has not yet saved.
 */
export function noteHolds(args: { fingerDown: boolean; lastLineAt: number | null; now: number; offered: boolean; owed: number }): boolean {
  return args.fingerDown
    || args.offered
    || args.owed > 0
    || (args.lastLineAt !== null && args.now - args.lastLineAt < HOLD_AFTER_LINE);
}
