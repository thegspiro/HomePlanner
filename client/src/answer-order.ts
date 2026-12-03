/**
 * The order of answers for one piece of state that several requests write: a
 * poll, the read after a command, a command's own answer, a parent read that
 * carries the same piece. Every request is numbered as it goes out, from one
 * count shared by the whole page, so answers from different readers compare.
 * An answer is shown only when it was asked for after everything already on
 * screen, so whatever order the answers land in, an older one never replaces
 * a newer one.
 */

/** The page's one count of moments: each request asked and each change the wall knows is on screen. */
let moments = 0;

function nextMoment(): number {
  moments += 1;
  return moments;
}

export type AnswerOrder = {
  /** A request goes out now: the number its answer carries. */
  ask: () => number;
  /**
   * May the answer to the request numbered `asked` be shown? Only when it was
   * asked after what is on screen; it then is what is on screen.
   */
  show: (asked: number) => boolean;
  /** Does a failed request still speak for the screen, with nothing newer shown since it was asked? */
  current: (asked: number) => boolean;
  /**
   * What the screen shows is right as of now: the wall drew a change itself
   * (an optimistic toggle, a command's own answer), or the house accepted a
   * command, so every answer already asked for may hold the state from before
   * it. None of them is shown. Returns the moment it marked.
   */
  mark: () => number;
  /**
   * Has anything gone on screen after `moment` (an answer shown, a change
   * marked)? A change the wall drew at `moment` may be undone only while not.
   */
  shownSince: (moment: number) => boolean;
};

/**
 * One piece of state's order. It keeps only the number of what it last
 * showed; the numbers themselves all come from the page's one count above,
 * never a count of its own, so a number one order hands out compares with
 * every other order's.
 */
export function createAnswerOrder(): AnswerOrder {
  let shown = 0;
  return {
    ask: nextMoment,
    show(asked) {
      if (asked <= shown) return false;
      shown = asked;
      return true;
    },
    current: (asked) => asked > shown,
    mark() {
      shown = nextMoment();
      return shown;
    },
    shownSince: (moment) => shown > moment,
  };
}
