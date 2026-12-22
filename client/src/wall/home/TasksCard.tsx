import type { CSSProperties } from 'react';
import type { CalendarCountdown, TasksBoard } from '../../api.ts';
import { taskLinesLeft, taskLines, taskRings, tasksPartLine } from './tasks.ts';
import { TaskLines, TaskPeople, type WallTick } from './TaskLines.tsx';
import { TASKS_WITH_KOIN, type WallPlaceId } from './places.ts';
import { PersonMark } from '../people/PersonMark.tsx';
import { KoinBadge } from '../koin/KoinBadge.tsx';
import { CountdownLine } from '../countdowns/CountdownLine.tsx';

/**
 * TASKS on the home board: one ring per child, filled to how much she has done,
 * the count in words, a gold ring and "All done!" when she finishes (ISC-17,
 * ISC-18). A ring is a button: it opens her list behind her PIN (ISC-21).
 * No hooks here, so the card renders the same on the server and in a test.
 *
 * Two places wait on it (places.ts): each child's Burrow Koin under her name
 * (lane G, laid out for up to two rows of three), and the nearest countdown in
 * place of the foot's "Tap your name" line (lane D4). While their lanes are
 * off neither is drawn and the card is as it was. With lane G on, the balances
 * take their room only while some girl on the board earns (her list carries
 * `koin`): a house where nobody is switched on to earn keeps the card as it was.
 *
 * With the kids switch off (`adults`) the card is one flat list instead (TaskLines.tsx): a line a task, a small
 * circle saying whose. A line opens that person's list behind their PIN, or with the PIN off (`pinOff`) ticks there.
 */
export function TasksCard({ board, onRing, onTick, pinOff = false, countdowns, now, places = [], adults = false }: {
  board: TasksBoard | null | undefined;
  onRing: (id: string) => void;
  /** Save a tick made with no PIN, and put the board it answers with on screen. */
  onTick?: WallTick;
  /** The house has the wall's PIN switched off, and this wall may tick without one (GET /api/panel's `taps`). */
  pinOff?: boolean;
  /** The calendar block's countdowns, for the countdown place. */
  countdowns?: CalendarCountdown[];
  now?: Date;
  /** The house's kids switch is off. */
  adults?: boolean;
  /** The board's places that are on. */
  places?: readonly WallPlaceId[];
}) {
  const rings = board ? taskRings(board) : [];
  const rows = Math.max(1, Math.ceil(rings.length / 3));
  const koin = places.includes('koin') && rows <= TASKS_WITH_KOIN.rows && Boolean(board?.lists.some((list) => list.koin));
  const countdown = places.includes('countdown');
  const foot = (words: string) => (countdown
    ? <div className="wall-place" data-place="countdown"><CountdownLine countdowns={countdowns} now={now ?? new Date()} /></div>
    : <p className="wall-tasks-foot">{words}</p>);
  if (adults && board && rings.length > 0) {
    const tick = pinOff ? onTick : undefined;
    return (
      <section className="wall-card wall-tasks" data-wall-card="tasks" data-flat="true" aria-label="Tasks">
        <h2 className="wall-label">Tasks <em>{taskLinesLeft(taskLines(board))}</em><TaskPeople board={board} rings={rings} koin={places.includes('koin')} /></h2>
        <TaskLines board={board} rings={rings} onOpen={onRing} onTick={tick} />
        {foot(tick ? 'Tap a task to tick it' : 'Tap a task, then your PIN, to tick it')}
      </section>
    );
  }
  return (
    <section className="wall-card wall-tasks" data-wall-card="tasks" data-rows={rows} data-koin={koin ? 'true' : undefined} aria-label="Tasks">
      <h2 className="wall-label">Tasks {board ? <em>{tasksPartLine(board)}</em> : null}</h2>
      {/* No board is not an empty board: the wall does not have today's (ISC-178), in FAMILY's words. */}
      {!board ? <p className="wall-tasks-none">No task lists are on the wall today</p> : rings.length === 0 ? <p className="wall-tasks-none">No task lists today</p> : (
        <div className="wall-girls">
          {rings.map((ring) => (
            <button
              key={ring.id}
              type="button"
              className="wall-girl"
              data-wall-ring={ring.id}
              data-done={ring.finished ? 'true' : 'false'}
              aria-label={`${ring.name}: ${ring.total === 0 ? 'nothing today' : ring.finished ? 'all done' : `${ring.words} tasks done`}. Open her list with her PIN`}
              onClick={() => onRing(ring.id)}
            >
              <span className="wall-ring" style={{ '--p': ring.finished ? 100 : ring.pct } as CSSProperties}><PersonMark shape="ring" id={ring.id} initial={ring.initial} /></span>
              <b>{ring.name}</b>
              <span className="wall-girl-count">{ring.words}</span>
              {koin ? <span className="wall-place" data-place="koin"><KoinBadge koin={board.lists.find((list) => list.id === ring.id)?.koin} name={ring.name} /></span> : null}
            </button>
          ))}
        </div>
      )}
      {foot('Tap your name to tick your tasks')}
    </section>
  );
}
