/**
 * The note board's own "in use" (run ISA wall-kit F6,
 * ISC-116; the lead's call of 2026-11-22 14:01): a finger is down on the
 * sheet, or a line was finished less than HOLD_AFTER_LINE ago. Two readers:
 *
 * - The wall's idle return (views/auto-view.ts) asks `stayFor()` before it
 *   leaves the note board, so it never leaves while a finger is down or within
 *   90 seconds of the last line, and leaves once that is over. Zone Mode does
 *   not ask: started by a person, it takes the wall at once, and the board
 *   finishes and saves the line under the finger as it closes (ISC-115).
 * - The board's busy hold (hold.ts) lapses four minutes after its last touch,
 *   so the board touches it whenever this says `renew`: as a finger lands, as
 *   a line is finished, and every NOTE_RENEW_MS while a finger stays down, so a
 *   long sitting never lapses in the middle of a line.
 *
 * Pure, on a clock handed in, so the tests drive both readers with a fake one.
 * `wallNoteUse()` is the page's one copy, shared by the board and the idle return.
 */
import { HOLD_AFTER_LINE } from './words.ts';

/** While a finger stays down, the board's hold is touched this often: well inside its four minutes. */
export const NOTE_RENEW_MS = 30_000;

export interface NoteUseClock {
  now: () => number;
  schedule: (run: () => void, ms: number) => number;
  cancel: (id: number) => void;
}

export type NoteUse = {
  /** A finger landed on the sheet and began a line. */
  down: () => void;
  /** A line was finished: lifted, or a lost finger's line finished for it. */
  lifted: () => void;
  /** The board closed: nothing of it is in use any more. */
  end: () => void;
  /**
   * How much longer the wall stays on the board, in ms: HOLD_AFTER_LINE while a
   * finger is down, what is left of it after the last line, and 0 once it may go.
   */
  stayFor: () => number;
  /**
   * Told whenever the board's hold is due a touch, with how many renewals
   * there have been (a new number each time, so a board can hand it straight
   * to its hold as the value that changed); returns the unsubscribe.
   */
  onRenew: (listener: (count: number) => void) => () => void;
};

const PAGE_CLOCK: NoteUseClock = {
  now: () => Date.now(),
  schedule: (run, ms) => window.setTimeout(run, ms),
  cancel: (id) => window.clearTimeout(id),
};

export function createNoteUse(clock: NoteUseClock = PAGE_CLOCK): NoteUse {
  let fingerDown = false;
  let lastLineAt: number | null = null;
  let timer: number | null = null;
  let renewals = 0;
  const listeners = new Set<(count: number) => void>();
  const renew = () => {
    renewals += 1;
    for (const listener of [...listeners]) listener(renewals);
  };
  const stopTimer = () => {
    if (timer !== null) clock.cancel(timer);
    timer = null;
  };
  // While a finger stays down, touch the hold again and again; the timer goes when it lifts.
  const keepRenewing = () => {
    stopTimer();
    timer = clock.schedule(() => {
      timer = null;
      if (!fingerDown) return;
      renew();
      keepRenewing();
    }, NOTE_RENEW_MS);
  };
  return {
    down() {
      fingerDown = true;
      renew();
      keepRenewing();
    },
    lifted() {
      fingerDown = false;
      lastLineAt = clock.now();
      stopTimer();
      renew();
    },
    end() {
      fingerDown = false;
      lastLineAt = null;
      stopTimer();
    },
    stayFor() {
      if (fingerDown) return HOLD_AFTER_LINE;
      if (lastLineAt === null) return 0;
      return Math.max(0, lastLineAt + HOLD_AFTER_LINE - clock.now());
    },
    onRenew(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

let page: NoteUse | null = null;

/** The wall's one note-in-use: the board writes it, the idle return reads it. */
export function wallNoteUse(): NoteUse {
  page ??= createNoteUse();
  return page;
}
