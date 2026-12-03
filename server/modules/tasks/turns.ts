import { dueDayCount } from './rules.ts';
import type { Task } from './model.ts';
/** One turn per due day, even when that day has several parts. */
export function turnFor(task: Pick<Task, 'rule' | 'anchor' | 'turn_anchor' | 'turn_offset' | 'who'>, day: string): string | null {
  if (!task.who.length || day < task.turn_anchor)
    return null;
  if (task.rule.freq === 'once')
    return task.who[task.turn_offset % task.who.length] ?? null;
  const index = Math.max(0, dueDayCount(task.rule, task.anchor, task.turn_anchor, day) - 1);
  return task.who[(task.turn_offset + index) % task.who.length] ?? null;
}
