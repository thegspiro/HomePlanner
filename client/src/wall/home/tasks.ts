import type { TasksBoard } from '../../api.ts';
import { TASK_PART_LABEL } from '../../tasks-client.ts';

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

/** With the kids switch off, a card of one or two people names what each has open. */
export const OPEN_TASKS_PEOPLE = 2;
export const OPEN_TASKS_MOST = 4;

export type OpenTasks = { shown: { key: string; name: string }[]; more: number };

/** One person's open tasks in the board's own order (now first), at most four, and how many are left out. */
export function openTasks(board: TasksBoard, id: string): OpenTasks {
  const open = (board.lists.find((list) => list.id === id)?.items ?? []).filter((item) => !item.done);
  return { shown: open.slice(0, OPEN_TASKS_MOST).map((item) => ({ key: `${item.id}:${item.part}`, name: item.name })), more: Math.max(0, open.length - OPEN_TASKS_MOST) };
}
