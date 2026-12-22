import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { TaskMark, TasksBoard } from '../../api.ts';
import { tapPoint, TickGuard, type TapPoint } from '../../tick.ts';
import { TASK_LINES_MOST, taskLines, type TaskLine, type TaskRing } from './tasks.ts';

/** Saves a tick made with no PIN and shows the board it answers with; rejects when it did not save. */
export type WallTick = (tick: Required<TaskMark>) => Promise<void>;

/** A reset question, a turned page or a problem goes away by itself after this long with no tap on the list. */
export const LINES_REST_MS = 15_000;
/** A second tap this soon after a tick is the same finger, not a wish to reset. */
const SAME_FINGER_MS = 1_000;

/** Whose task it is: a small round initial, gray until everything of theirs today is done, then gold. */
function Coin({ ring }: { ring: TaskRing }) {
  return <span className="wall-task-coin" data-done={ring.finished ? 'true' : 'false'} aria-hidden="true">{ring.initial}</span>;
}

/** Everyone on the board, in the card's corner: someone with nothing today is there too, already gold. */
export function TaskPeople({ board, rings, koin }: { board: TasksBoard; rings: readonly TaskRing[]; koin: boolean }) {
  return (
    <span className="wall-task-people">
      {rings.map((ring) => {
        const purse = koin ? board.lists.find((list) => list.id === ring.id)?.koin : null;
        const said = `${ring.name}: ${ring.finished ? 'all done' : `${ring.words} done`}${purse ? `, ${purse.balance} to spend` : ''}`;
        return <span key={ring.id} className="wall-task-person" role="img" aria-label={said}><Coin ring={ring} />{purse ? purse.balance : null}</span>;
      })}
    </span>
  );
}

function Line({ line, ring, saving, onTap }: { line: TaskLine; ring: TaskRing; saving: boolean; onTap?: (at: TapPoint | undefined) => void }) {
  const inside = (
    <>
      <span className="wall-task-box" aria-hidden="true">{line.done ? <svg viewBox="0 0 20 20"><path d="M3 10l5 5 9-11" /></svg> : null}</span>
      <span className="wall-task-name">{line.name}</span>
      <Coin ring={ring} />
    </>
  );
  const said = `${line.name}, ${line.who}, ${line.done ? 'done' : 'to do'}`;
  if (!onTap) return <div className="wall-task-line" data-done={line.done ? 'true' : 'false'} role="img" aria-label={`${said}, ticks itself`}>{inside}</div>;
  const tap = (event: MouseEvent) => onTap(tapPoint(event));
  return <button type="button" className="wall-task-line" data-done={line.done ? 'true' : 'false'} data-saving={saving ? '' : undefined} aria-label={said} onClick={tap}>{inside}</button>;
}

/**
 * The kids switch off: everybody's tasks as one list. With `onTick` (the wall's PIN off) a tap ticks the line, and a tap
 * on a ticked one asks before resetting it. Without it a tap opens that person's list behind their PIN.
 */
export function TaskLines({ board, rings, onOpen, onTick }: { board: TasksBoard; rings: readonly TaskRing[]; onOpen: (id: string) => void; onTick?: WallTick }) {
  const [, rerender] = useState(0);
  const [guard] = useState(() => new TickGuard(() => rerender((n) => n + 1), { serial: true }));
  const [asking, setAsking] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [held, setHeld] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState('');
  const [taps, setTaps] = useState(0);
  const ticked = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    if (!taps) return;
    const rest = window.setTimeout(() => { setAsking(null); setPage(0); setHeld([]); setProblem(''); }, LINES_REST_MS);
    return () => window.clearTimeout(rest);
  }, [taps]);

  const lines = taskLines(board, held);
  if (!lines.length) return <p className="wall-tasks-none">Nothing on the list today</p>;
  const pages = Math.ceil(lines.length / TASK_LINES_MOST), at = Math.min(page, pages - 1);
  const shown = lines.slice(at * TASK_LINES_MOST, (at + 1) * TASK_LINES_MOST);
  const ringOf = (id: string) => rings.find((ring) => ring.id === id)!;

  const save = (line: TaskLine, done: boolean, point: TapPoint | undefined) => {
    if (!onTick) return;
    void guard.run({
      key: line.key, type: 'wall-task', at: point,
      write: () => {
        setProblem('');
        ticked.current = { key: line.key, at: Date.now() };
        setHeld((keys) => (keys.includes(line.key) ? keys : [...keys, line.key]));
        return onTick({ task_id: line.task_id, user_id: line.user_id, day: line.day, part: line.part, done });
      },
      failed: setProblem,
    });
  };
  const tap = (line: TaskLine, point: TapPoint | undefined) => {
    setTaps((n) => n + 1);
    if (!onTick) { onOpen(line.user_id); return; }
    if (guard.saving(line.key)) return;
    if (!line.done) { setAsking(null); save(line, true, point); return; }
    if (ticked.current?.key === line.key && Date.now() - ticked.current.at < SAME_FINGER_MS) return;
    setAsking(line.key);
  };
  const answer = (line: TaskLine, reset: boolean, point: TapPoint | undefined) => {
    setTaps((n) => n + 1);
    setAsking(null);
    if (reset) save(line, false, point);
  };

  const after = lines.length - (at + 1) * TASK_LINES_MOST;
  return (
    <>
      <ul className="wall-task-lines" data-lines={shown.length}>
        {shown.map((line) => (
          <li key={line.key}>
            {onTick && asking === line.key && line.done ? (
              <div className="wall-task-ask" role="group" aria-label={`Reset ${line.name}?`}>
                <span className="wall-task-name">Reset {line.name}?</span>
                <button type="button" className="wall-task-choice" data-go="" onClick={(event) => answer(line, true, tapPoint(event))}>Reset</button>
                <button type="button" className="wall-task-choice" onClick={(event) => answer(line, false, tapPoint(event))}>Keep</button>
              </div>
            ) : <Line line={line} ring={ringOf(line.user_id)} saving={guard.saving(line.key)} onTap={onTick && line.ticksItself ? undefined : (point) => tap(line, point)} />}
          </li>
        ))}
        {pages > 1 && !problem ? (
          <li><button type="button" className="wall-task-line wall-task-more" onClick={() => { setTaps((n) => n + 1); setAsking(null); setPage((at + 1) % pages); }}>{after > 0 ? `${after} more` : 'Back to the first ones'}</button></li>
        ) : null}
      </ul>
      {problem ? <p className="wall-task-problem" role="alert">{problem}</p> : null}
    </>
  );
}
