/**
 * The parents' wall settings, the night hours, when the front page never opens (run ISA wall-kit, ISC-49):
 * lane F's file, one section of /wall-settings (WallSettings.tsx). A parent
 * signed in on a phone sets it here; nothing in it is reachable from the wall.
 *
 * The approved mockup (beats-9-parents.html, "12 · Night hours"): a dial of
 * the day with the night drawn as a thick arc and its length in words, the two
 * times with Earlier and Later, a line on what the hours mean, and "Each tap
 * is 15 minutes, and it saves as you tap." Until a parent sets them the hours
 * are 9 PM to 6 AM. The dial is a picture only; the controls are HTML buttons.
 */
import { useEffect, useState } from 'react';
import { call } from '../../api.ts';
import { createAnswerOrder, type AnswerOrder } from '../../answer-order.ts';
// Types only from sections.ts: it imports this file, so a value from it would be read before it exists.
import type { WallSettingsSectionProps } from './sections.ts';
import './night-hours.css';
import { words as houseWords } from '../../words.ts';

export const READY: boolean = true;

/** The parents' route for the night hours (server/modules/pensieve/front.ts). */
export const NIGHT_PATH = '/api/m/pensieve/front';
export const NIGHT_HUB = '/wall-settings';
/** One tap moves a time this far. */
export const NIGHT_STEP_MINUTES = 15;

export type NightRest = { from: string; to: string };
export type NightPage = { rest: NightRest; set: boolean };

const DAY = 24 * 60;
export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
export const timeOf = (minutes: number) => {
  const at = ((minutes % DAY) + DAY) % DAY;
  return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
};

/** "9:00 PM" from "21:00". */
export function clockWords(time: string): string {
  const minutes = minutesOf(time);
  const hour = Math.floor(minutes / 60);
  return `${((hour + 11) % 12) + 1}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** How long the wall rests each night, in words: "9 hours", "8 hours 30 minutes". */
export function restLength(rest: NightRest): string {
  const length = (minutesOf(rest.to) - minutesOf(rest.from) + DAY) % DAY;
  const hours = Math.floor(length / 60);
  const minutes = length % 60;
  return [hours ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : null, minutes ? `${minutes} minutes` : null].filter(Boolean).join(' ');
}

/** One tap on Earlier (-1) or Later (+1) for one end; a step that would meet the other end steps past it. */
export function stepRest(rest: NightRest, end: 'from' | 'to', way: 1 | -1): NightRest {
  const other = end === 'from' ? rest.to : rest.from;
  let next = timeOf(minutesOf(rest[end]) + way * NIGHT_STEP_MINUTES);
  if (next === other) next = timeOf(minutesOf(next) + way * NIGHT_STEP_MINUTES);
  return { ...rest, [end]: next };
}

/** What one tap sends: only the end it moved, so the house keeps the other end as another parent may have just set it. */
export function stepSent(rest: NightRest, end: 'from' | 'to', way: 1 | -1): Partial<NightRest> {
  return { [end]: stepRest(rest, end, way)[end] };
}

/** A point on the dial: midnight at the top, the day running clockwise. */
function onDial(minutes: number, radius: number): [number, number] {
  const angle = (minutes / DAY) * 2 * Math.PI;
  return [150 + radius * Math.sin(angle), 150 - radius * Math.cos(angle)];
}

/** The dial: the day as a ring, the night as a thick arc from rest to wake, its length in words in the middle. */
export function NightDial({ rest }: { rest: NightRest }) {
  const from = minutesOf(rest.from);
  const to = minutesOf(rest.to);
  const length = (to - from + DAY) % DAY;
  const [x1, y1] = onDial(from, 112);
  const [x2, y2] = onDial(to, 112);
  const arc = `M${x1.toFixed(1)} ${y1.toFixed(1)} A112 112 0 ${length > DAY / 2 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  return (
    <svg className="night-dial" viewBox="0 0 300 300" role="img" aria-label={`Night from ${clockWords(rest.from)} to ${clockWords(rest.to)}`}>
      <circle cx="150" cy="150" r="112" fill="none" className="night-dial-day" strokeWidth="26" />
      <path d={arc} fill="none" className="night-dial-night" strokeWidth="26" />
      <circle cx="150" cy="150" r="125" fill="none" className="night-dial-keyline" strokeWidth="1.5" />
      <circle cx="150" cy="150" r="99" fill="none" className="night-dial-keyline" strokeWidth="1.5" />
      <circle cx={x1} cy={y1} r="15" className="night-dial-end" strokeWidth="2.5" />
      <circle cx={x2} cy={y2} r="15" className="night-dial-end" strokeWidth="2.5" />
      <text x="150" y="20" textAnchor="middle" className="night-dial-word">midnight</text>
      <text x="150" y="296" textAnchor="middle" className="night-dial-word">noon</text>
      <text x="150" y="128" textAnchor="middle" className="night-dial-rests">RESTS</text>
      <text x="150" y="162" textAnchor="middle" className="night-dial-long">{restLength(rest)}</text>
      <text x="150" y="190" textAnchor="middle" className="night-dial-word">each night</text>
    </svg>
  );
}

export type NightHoursViewProps = {
  page: NightPage | null;
  problem: string;
  busy: boolean;
  onStep: (end: 'from' | 'to', way: 1 | -1) => void;
  onBack: () => void;
};

function TimeRow({ end, words, time, busy, onStep }: { end: 'from' | 'to'; words: string; time: string; busy: boolean; onStep: NightHoursViewProps['onStep'] }) {
  return (
    <div className="night-row" data-night={end}>
      <span className="night-mark" data-mark={end === 'from' ? 'moon' : 'sun'} aria-hidden="true" />
      <span className="night-tx"><span>{words}</span><b>{clockWords(time)}</b></span>
      <span className="night-step">
        <button type="button" disabled={busy} aria-label={`${words}: 15 minutes earlier`} onClick={() => onStep(end, -1)}>Earlier</button>
        <button type="button" disabled={busy} aria-label={`${words}: 15 minutes later`} onClick={() => onStep(end, 1)}>Later</button>
      </span>
    </div>
  );
}

/** The page as drawn from its state; NightHoursSection below holds the state and talks to the Burrow. */
export function NightHoursView({ page, problem, busy, onStep, onBack }: NightHoursViewProps) {
  return (
    <section className="wall-settings night-page" aria-label="Night hours">
      <div className="night-bar">
        <button type="button" className="night-back" onClick={onBack}>Back</button>
        <div className="night-title"><h1>Night hours</h1><p>the same every night</p></div>
      </div>
      {problem ? <p className="night-problem" role="alert">{problem}</p> : null}
      {!page ? (problem ? null : <p className="night-loading">Reading the night hours…</p>) : (
        <>
          <div className="night-card"><NightDial rest={page.rest} /></div>
          <div className="night-card">
            <TimeRow end="from" words="Rests from" time={page.rest.from} busy={busy} onStep={onStep} />
            <TimeRow end="to" words="Wakes at" time={page.rest.to} busy={busy} onStep={onStep} />
          </div>
          <div className="night-card">
            <ul className="night-rules">
              <li data-rule="no"><span aria-hidden="true">No</span>The newspaper never opens at night.</li>
              <li data-rule="yes"><span aria-hidden="true">Yes</span>Timers, Pat and the board still work.</li>
            </ul>
          </div>
          <p className="night-note">{page.set ? 'Each tap is 15 minutes, and it saves as you tap.' : 'Nobody has set these yet: 9 PM to 6 AM. Each tap is 15 minutes, and it saves as you tap.'}</p>
        </>
      )}
    </section>
  );
}

/** Reads the night hours once, then shows each save's own answer; an older answer never replaces a newer one. */
export function NightHoursSection({ go }: WallSettingsSectionProps) {
  const [order] = useState<AnswerOrder>(() => createAnswerOrder());
  const [page, setPage] = useState<NightPage | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const asked = order.ask();
    call<NightPage>(NIGHT_PATH)
      .then((answer) => { if (live && order.show(asked)) setPage(answer); })
      .catch((error: unknown) => { if (live && order.current(asked)) setProblem(error instanceof Error && error.message ? error.message : `${houseWords().house.name} did not answer. Try again.`); });
    return () => { live = false; };
  }, [order]);

  async function step(end: 'from' | 'to', way: 1 | -1) {
    if (!page) return;
    const sent = stepSent(page.rest, end, way);
    setBusy(true);
    setProblem('');
    const asked = order.ask();
    try {
      const answer = await call<NightPage>(NIGHT_PATH, { method: 'PUT', body: JSON.stringify(sent) });
      if (order.show(asked)) setPage(answer);
    } catch (error) {
      setProblem(error instanceof Error && error.message ? error.message : `${houseWords().house.name} did not answer. Try again.`);
    } finally {
      setBusy(false);
    }
  }

  return <NightHoursView page={page} problem={problem} busy={busy} onStep={(end, way) => void step(end, way)} onBack={() => go(NIGHT_HUB)} />;
}
