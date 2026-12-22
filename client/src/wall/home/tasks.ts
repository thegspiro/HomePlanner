import type { TasksBoard } from '../../api.ts';
import { DOUBLE_TAP_MS } from '../../tick.ts';
import { TASK_PART_LABEL, taskKey, taskPartOrder } from '../../tasks-client.ts';

/**
 * One ring per child on the home board (ISC-17, ISC-18). A ring counts exactly
 * what the Burrow's tasks board counts for her: every item on her list today,
 * done or not ("<left> left · of <total> today" there, "<done> of <total>" here),
 * so the home board and the board behind FAMILY never disagree. With the kids
 * switch off, someone with nothing on their list today is done, not at zero.
 */
export type TaskRing = {
  id: string;
  name: string;
  /** Her initial: the Pi had no emoji face, so the glyph is never drawn. */
  initial: string;
  done: number;
  total: number;
  /** 0 to 100, rounded. */
  pct: number;
  finished: boolean;
  /** "2 of 4", "All done!", or with kids on "Nothing today". */
  words: string;
};

export function taskRings(board: TasksBoard): TaskRing[] {
  return board.lists.map((list) => {
    const total = list.items.length;
    const done = list.items.filter((item) => item.done).length;
    const finished = total === 0 ? board.kids === 'off' : done === total;
    return {
      id: list.id,
      name: list.name,
      initial: (Array.from(list.name.trim())[0] ?? '?').toUpperCase(),
      done,
      total,
      pct: total === 0 ? (finished ? 100 : 0) : Math.round((done / total) * 100),
      finished,
      words: finished ? 'All done!' : total === 0 ? 'Nothing today' : `${done} of ${total}`,
    };
  });
}

/** The card's small label: the count covers the whole day; the part of the day that is now, when the board has one. */
export function tasksPartLine(board: TasksBoard): string {
  if (board.current_part === 'anytime') return 'today';
  return `today · ${TASK_PART_LABEL[board.current_part].toLowerCase()} now`;
}

/** One task on the flat list the card draws with the kids switch off. */
export type TaskLine = {
  key: string;
  task_id: string;
  user_id: string;
  part: TasksBoard['current_part'];
  day: string;
  /** The task's name, with its part of the day when the same person has it more than once today. */
  name: string;
  /** Whose it is. */
  who: string;
  done: boolean;
  /** Another module ticks this one when its work is done (the Remembrall task): no tap does. */
  ticksItself: boolean;
};

/**
 * Everybody's tasks as one list: what is open first, the part of the day that is now before the rest, then by name.
 * A line just ticked (`held`, by key) keeps its place among the open ones, so a slip of the finger is
 * still under the finger to put right.
 */
export function taskLines(board: TasksBoard, held: readonly string[] = []): TaskLine[] {
  const order = taskPartOrder(board.current_part);
  const lines = board.lists.flatMap((list) => list.items.map((item): TaskLine => {
    const again = list.items.some((other) => other.id === item.id && other.part !== item.part);
    return {
      key: `${list.id}:${taskKey(item)}`, task_id: item.id, user_id: list.id, part: item.part, day: item.day,
      name: again ? `${item.name} · ${TASK_PART_LABEL[item.part].toLowerCase()}` : item.name,
      who: list.name,
      done: item.done, ticksItself: typeof item.href === 'string',
    };
  }));
  const last = (line: TaskLine) => Number(line.done && !held.includes(line.key));
  return lines.sort((a, b) => last(a) - last(b) || order.indexOf(a.part) - order.indexOf(b.part) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/** The most lines the card draws at once; one more row's room is kept for the way to the rest, or a problem. */
export const TASK_LINES_MOST = 7;

/**
 * Whether a tap on row `row` is the second half of a double tap on `last`, the tap that just put something else in that
 * row (a reset question, its answer, a turned page). It counts rows, not distance, so a quick tap on the next row, which
 * on a small screen is only a few pixels away, is still its own tap.
 */
export function sameRowTap(last: { row: number; at: number } | null, row: number, now: number): boolean {
  return !!last && last.row === row && now >= last.at && now - last.at <= DOUBLE_TAP_MS;
}

/** The card's small label over the flat list. */
export function taskLinesLeft(lines: readonly TaskLine[]): string {
  const left = lines.filter((line) => !line.done).length;
  return left ? `${left} left today` : 'all done today';
}

/** What each person's small circle says, by id: their initial, or a few letters more where two people share one ("Al", "Av"). */
export function coinLetters(people: readonly { id: string; name: string }[]): Map<string, string> {
  const start = (name: string, n: number) => {
    const [first = '?', ...rest] = Array.from(name.trim());
    return first.toUpperCase() + rest.slice(0, n - 1).join('');
  };
  return new Map(people.map((person) => {
    const others = people.filter((other) => other.id !== person.id);
    const n = [1, 2, 3].find((size) => !others.some((other) => start(other.name, size) === start(person.name, size))) ?? 4;
    return [person.id, start(person.name, n)];
  }));
}
