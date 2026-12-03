/**
 * The parents' wall settings, the note (run ISA wall-kit F6,
 * ISC-55): lane E's file, one section of /wall-settings (WallSettings.tsx).
 *
 * A parent signed in on a phone sees the note on the wall now and the last
 * note someone cleared there, and brings that one back for a day after it was
 * cleared. Bringing it back never loses the note it replaces: that note becomes
 * the last cleared one in its place (server/modules/owlery/note.ts). Nothing
 * here is reachable from the wall; the routes are a parent's alone.
 */
import { useEffect, useState } from 'react';
import { call, type OwleryNote } from '../../api.ts';
import { createAnswerOrder } from '../../answer-order.ts';
import { houseClock, houseDay } from '../../wall/home/header.ts';
import { readNote } from '../../wall/note/ink.ts';
import { NoteSheet } from '../../wall/note/NoteSheet.tsx';
import type { WallSettingsSectionProps } from './sections.ts';
import './note-section.css';

export const READY: boolean = true;

/** What GET /api/m/owlery/note answers: the note now, and the last cleared note while it can come back. */
export type NoteRead = {
  note: OwleryNote | null;
  cleared: { sheet: string; cleared_at: string; until: string; ink: OwleryNote['ink'] } | null;
};

const ROUTE = '/api/m/owlery/note';
/** The hub: WALL_SETTINGS_PATH in sections.ts, written here because sections.ts imports this file. */
export const HUB = '/wall-settings';

/** "9:14 AM", or "9:14 AM tomorrow" when that is not the house's today. */
export function whenWords(iso: string, now: Date): string {
  const at = new Date(iso);
  const clock = houseClock(at);
  const today = houseDay(now);
  const day = houseDay(at);
  const next = new Date(`${today}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const tomorrow = next.toISOString().slice(0, 10);
  const suffix = day === today ? '' : day === tomorrow ? ' tomorrow' : ` on ${clock.date}`;
  return `${clock.time} ${clock.half}${suffix}`;
}

export function NoteSection({ go }: WallSettingsSectionProps) {
  const [read, setRead] = useState<NoteRead | null>(null);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [order] = useState(createAnswerOrder);

  useEffect(() => {
    const asked = order.ask();
    call<NoteRead>(ROUTE).then(
      (answer) => { if (order.show(asked)) setRead(answer); },
      () => { if (order.current(asked)) setProblem('The note could not be read. Try again in a moment.'); },
    );
  }, [order]);

  const untilIso = read?.cleared?.until ?? null;
  useEffect(() => {
    if (!untilIso) return;
    const nowTime = Date.now();
    setNowMs(nowTime);
    const untilTime = Date.parse(untilIso);
    if (!Number.isFinite(untilTime) || nowTime > untilTime) return;
    const wait = Math.min(2_147_483_647, untilTime - nowTime + 1);
    const timer = window.setTimeout(() => setNowMs(Date.now()), wait);
    return () => window.clearTimeout(timer);
  }, [untilIso]);

  const now = new Date(nowMs);
  const onWall = readNote(read?.note)?.strokes ?? [];
  const cleared = read?.cleared ?? null;
  const clearedStrokes = cleared ? readNote({ ink: cleared.ink, updated_at: cleared.cleared_at })?.strokes ?? [] : [];
  const untilMs = cleared ? Date.parse(cleared.until) : NaN;
  const expired = cleared !== null && Number.isFinite(untilMs) && nowMs > untilMs;

  const bringBack = async (sheet: string) => {
    if (busy || expired) return;
    setBusy(true);
    setProblem('');
    setDone('');
    const asked = order.ask();
    try {
      const answer = await call<NoteRead>(`${ROUTE}/restore`, { method: 'POST', body: JSON.stringify({ sheet }) });
      if (order.show(asked)) setRead(answer);
      setDone('The note is back on the wall.');
    } catch (error) {
      if (order.current(asked)) {
        setProblem('It could not be brought back. It may be more than a day since it was cleared.');
        const status = (error as { status?: unknown } | null)?.status;
        if (status === 404) {
          const refreshed = order.ask();
          void call<NoteRead>(ROUTE).then(
            (answer) => { if (order.show(refreshed)) setRead(answer); },
            () => {},
          );
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ws-note" aria-label="The note">
      <header className="ws-note-bar">
        <button type="button" className="btn btn-quiet ws-note-back" onClick={() => go(HUB)}>Back</button>
        <div>
          <h1>The note</h1>
          <p>the family&rsquo;s note on the kitchen wall</p>
        </div>
      </header>

      {read === null && !problem ? <p className="ws-note-words">Reading the note.</p> : null}
      {problem ? <p className="ws-note-words" role="alert">{problem}</p> : null}
      {done ? <p className="ws-note-words" role="status">{done}</p> : null}

      {read ? (
        <>
          <div className="card ws-note-card">
            <h2>On the wall now</h2>
            {onWall.length ? (
              <span className="ws-note-sheet"><NoteSheet strokes={onWall} className="ws-note-ink" /></span>
            ) : (
              <p className="ws-note-words">There is no note on the wall.</p>
            )}
          </div>

          <div className="card ws-note-card">
            <h2>The last note cleared</h2>
            {cleared ? (
              <>
                <span className="ws-note-sheet"><NoteSheet strokes={clearedStrokes} className="ws-note-ink" /></span>
                <p className="ws-note-words">
                  {expired
                    ? `Cleared at ${whenWords(cleared.cleared_at, now)}. It can no longer be brought back.`
                    : `Cleared at ${whenWords(cleared.cleared_at, now)}. It can be brought back until ${whenWords(cleared.until, now)}.`}
                </p>
                <button type="button" className="btn ws-note-restore" data-note-restore="" disabled={busy || expired} onClick={() => { if (!expired) void bringBack(cleared.sheet); }}>
                  {busy ? 'Bringing it back' : 'Bring it back'}
                </button>
                <p className="ws-note-small">The note on the wall now is kept as the last cleared note, so nothing is lost.</p>
              </>
            ) : (
              <p className="ws-note-words">No cleared note to bring back. A note cleared at the wall can be brought back here for a day.</p>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
