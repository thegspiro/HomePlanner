/**
 * Under an adult's day on the Tasks page: Tomorrow, Later and No date (approved mockup 2026-12-22, "Vikunja for two").
 * What is here is never on today; Today, Tomorrow or Pick a date brings a one-time task forward. The server owns which
 * group a task is in, so a tap sends the day and draws the list that comes back.
 */
import { useId, useState } from 'react';
import type { TaskAheadItem, TasksAhead } from '../api.ts';
import { nextDay, taskWeekday } from '../tasks-client.ts';

type Actions = {
  /** The day the list is for. */
  day: string;
  saving?: (item: TaskAheadItem) => boolean;
  onFinish: (item: TaskAheadItem) => void;
  onMove: (item: TaskAheadItem, date: string | null) => void;
};

function shortDate(date: string, day: string): string {
  const year = date.slice(0, 4) === day.slice(0, 4) ? {} : { year: 'numeric' as const };
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...year });
}

function PickDate({ item, day, busy, onMove }: { item: TaskAheadItem; day: string; busy: boolean; onMove: Actions['onMove'] }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(item.date ?? '');
  const id = useId();
  if (!open) return <button type="button" className="btn btn-quiet" aria-label={`Pick a date for ${item.name}`} onClick={() => setOpen(true)}>Pick a date</button>;
  return (
    <form className="tasks-ahead-date" onSubmit={(event) => { event.preventDefault(); if (date >= day) { setOpen(false); onMove(item, date); } }}>
      <label className="tasks-sr" htmlFor={id}>Date for {item.name}</label>
      <input id={id} type="date" required min={day} value={date} onChange={(event) => { const value = event.target.value; setDate(value); }} />
      <button type="submit" className="btn btn-quiet" disabled={busy}>Set</button>
    </form>
  );
}

function AheadRow({ item, group, day, saving, onFinish, onMove }: Actions & { item: TaskAheadItem; group: keyof TasksAhead }) {
  const busy = saving?.(item) ?? false;
  const when = group === 'later' ? shortDate(item.date!, day) : group === 'tomorrow' && !item.once ? `Repeats ${item.repeat}` : null;
  const words = [when, item.from].filter(Boolean).join(' · ') || null;
  return (
    <div className="tasks-entry">
      <div className="tasks-row tasks-ahead-row">
        {item.part
          ? <button type="button" className="btn btn-quiet tasks-check" aria-label={`Tick ${item.name}`} data-saving={busy ? '' : undefined} disabled={busy} onClick={() => onFinish(item)}><span className="tasks-box" aria-hidden="true" /></button>
          : null}
        <div className="tasks-text"><span className="tasks-name">{item.name}</span>{words ? <span className="tasks-meta">{words}</span> : null}</div>
        {item.once ? (
          <div className="tasks-chips tasks-ahead-moves">
            <button type="button" className="btn btn-quiet" aria-label={`Do ${item.name} today`} disabled={busy} onClick={() => onMove(item, day)}>{group === 'no_date' ? 'Today' : 'Do today'}</button>
            {group === 'no_date' ? <button type="button" className="btn btn-quiet" aria-label={`Do ${item.name} tomorrow`} disabled={busy} onClick={() => onMove(item, nextDay(day))}>Tomorrow</button> : null}
            {group === 'tomorrow' ? null : <PickDate item={item} day={day} busy={busy} onMove={onMove} />}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Group({ title, words, group, items, open = false, ...actions }: Actions & { title: string; words: string; group: keyof TasksAhead; items: TaskAheadItem[]; open?: boolean }) {
  if (!items.length) return null;
  return (
    <details className="card tasks-ahead" data-ahead={group} open={open}>
      <summary className="label">{title}<small>{words}</small><b>{items.length}<span className="tasks-sr"> {items.length === 1 ? 'task' : 'tasks'}</span></b></summary>
      {items.map((item) => <AheadRow key={item.id} item={item} group={group} {...actions} />)}
    </details>
  );
}

export function TasksAheadView({ ahead, ...actions }: Actions & { ahead: TasksAhead }) {
  const next = ahead.later[0];
  return (
    <>
      <Group title="Tomorrow" words={taskWeekday(nextDay(actions.day))} group="tomorrow" items={ahead.tomorrow} open {...actions} />
      <Group title="Later" words={next ? `next: ${next.name}, ${shortDate(next.date!, actions.day)}` : ''} group="later" items={ahead.later} {...actions} />
      <Group title="No date" words="not on your day until you choose it" group="no_date" items={ahead.no_date} {...actions} />
    </>
  );
}
