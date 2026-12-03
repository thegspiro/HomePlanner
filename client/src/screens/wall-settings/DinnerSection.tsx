/**
 * The parents' wall settings, dinner, one line a day for today and the next 7 days (run ISA wall-kit, ISC-91):
 * lane D10's file, one section of /wall-settings (WallSettings.tsx). A parent
 * signed in on a phone sets it here; nothing in it is reachable from the wall.
 *
 * The approved mockup (beats-9-parents.html, "11 · Dinner"): one row per day,
 * tonight's marked TONIGHT in words; a row with no dinner reads "Nothing
 * yet"; a line said to Pat says so. Tapping a row opens it: type the line, or
 * tap a dish had before, then Done. A set row also offers Clear.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from '../../api.ts';
import { createAnswerOrder, type AnswerOrder } from '../../answer-order.ts';
import { houseDay } from '../../wall/home/header.ts';
// Types only from sections.ts: it imports this file, so a value from it would be read before it exists.
import type { WallSettingsSectionProps } from './sections.ts';
import {
  DINNER_HUB, DINNER_PATH, DISH_LETTERS, dayName, dayTile, dinnerProblem, typedDish, type DinnerPage,
} from './dinner-days.ts';
import './dinner-section.css';

export const READY: boolean = true;

let sectionClock: () => Date = () => new Date();
/** Tests only: the instant DinnerSection reads for the house day. */
export function setDinnerSectionClock(next?: () => Date): void {
  sectionClock = next ?? (() => new Date());
}

function addDinnerDays(day: string, n: number): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
}

/** Shifts the 7-day dinner view forward when the house day has passed midnight. */
export function rolloverDinnerPage(page: DinnerPage, currentToday: string): DinnerPage {
  if (currentToday <= page.today) return page;
  const byDay = new Map(page.days.map((row) => [row.day, row]));
  const span = Math.max(0, page.days.length - 1);
  const days = Array.from({ length: span + 1 }, (_, i) => {
    const day = addDinnerDays(currentToday, i);
    return byDay.get(day) ?? { day, dish: null, via: null };
  });
  const recent: string[] = [];
  const seen = new Set<string>();
  const addRecent = (dish: string | null | undefined) => {
    if (!dish) return;
    const key = dish.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    recent.push(dish);
  };
  for (let i = page.days.length - 1; i >= 0; i -= 1) {
    const row = page.days[i]!;
    if (row.day < currentToday && row.dish) addRecent(row.dish);
  }
  for (const dish of page.recent) {
    if (recent.length >= 8) break;
    addRecent(dish);
  }
  return { today: currentToday, days, recent: recent.slice(0, 8) };
}

export type DinnerSectionViewProps = {
  page: DinnerPage | null;
  problem: string;
  /** The day open for typing, or null. */
  editing: string | null;
  draft: string;
  busy: boolean;
  onOpen: (day: string) => void;
  onDraft: (text: string) => void;
  onSave: (day: string, dish: string) => void;
  onClear: (day: string) => void;
  onCancel: () => void;
  onBack: () => void;
};

/** The page as drawn from its state; DinnerSection below holds the state and talks to the Burrow. */
export function DinnerSectionView(props: DinnerSectionViewProps) {
  const { page, problem, editing, draft, busy } = props;
  return (
    <section className="wall-settings dinner-page" aria-label="Dinner">
      <div className="dinner-bar">
        <button type="button" className="dinner-back" onClick={props.onBack}>Back</button>
        <div className="dinner-title">
          <h1>Dinner</h1>
          <p>one line a day</p>
        </div>
      </div>
      {problem ? <p className="dinner-problem" role="alert">{problem}</p> : null}
      {!page ? (
        problem ? null : <p className="dinner-loading">Reading the days ahead…</p>
      ) : (
        <ol className="dinner-days">
          {page.days.map((row) => {
            const tile = dayTile(row.day);
            const tonight = row.day === page.today;
            const name = dayName(row.day, page.today);
            if (editing === row.day) {
              const line = typedDish(draft);
              return (
                <li key={row.day} className="dinner-row dinner-editing" data-dinner-day={row.day} data-tonight={tonight || undefined}>
                  <span className="dinner-tile" aria-hidden="true"><i>{tile.weekday}</i><b>{tile.date}</b></span>
                  <form
                    className="dinner-form"
                    onSubmit={(event) => { event.preventDefault(); if (line && !busy) props.onSave(row.day, line); }}
                  >
                    <label className="dinner-field">
                      <span>Dinner {tonight ? 'tonight' : `for ${name}`}</span>
                      <input
                        type="text"
                        value={draft}
                        maxLength={DISH_LETTERS}
                        autoComplete="off"
                        enterKeyHint="done"
                        autoFocus
                        disabled={busy}
                        onChange={(event) => props.onDraft(event.currentTarget.value)}
                      />
                    </label>
                    {page.recent.length ? (
                      <div className="dinner-chips" aria-label="Had before">
                        {page.recent.map((dish) => (
                          <button key={dish} type="button" className="dinner-chip" disabled={busy} onClick={() => props.onDraft(dish)}>{dish}</button>
                        ))}
                      </div>
                    ) : null}
                    <div className="dinner-actions">
                      <button type="button" className="dinner-chip" disabled={busy} onClick={props.onCancel}>Cancel</button>
                      {row.dish ? <button type="button" className="dinner-chip" disabled={busy} onClick={() => props.onClear(row.day)}>Clear</button> : null}
                      <button type="submit" className="dinner-chip dinner-done" disabled={busy || !line}>{busy ? 'Saving…' : 'Done'}</button>
                    </div>
                  </form>
                </li>
              );
            }
            return (
              <li key={row.day} className="dinner-row" data-dinner-day={row.day} data-tonight={tonight || undefined}>
                <button type="button" className="dinner-open" disabled={busy} onClick={() => props.onOpen(row.day)} aria-label={`${name}: ${row.dish ?? 'nothing yet'}. Change it`}>
                  <span className="dinner-tile" aria-hidden="true"><i>{tile.weekday}</i><b>{tile.date}</b></span>
                  <span className="dinner-text">
                    {tonight ? <span className="dinner-tonight">Tonight</span> : null}
                    {row.dish ? <b>{row.dish}</b> : <span className="dinner-none">Nothing yet</span>}
                    {row.dish && row.via === 'voice' ? <span className="dinner-pat"><i aria-hidden="true" />said to Pat</span> : null}
                  </span>
                  <span className="dinner-change" aria-hidden="true">Change</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** Reads the days ahead once, then shows each save's own answer; an older answer never replaces a newer one. */
export function DinnerSection({ go }: WallSettingsSectionProps) {
  const [order] = useState<AnswerOrder>(() => createAnswerOrder());
  const [page, setPage] = useState<DinnerPage | null>(null);
  const [problem, setProblem] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const pageRef = useRef<DinnerPage | null>(null);
  pageRef.current = page;

  const refresh = useCallback(() => {
    const asked = order.ask();
    call<DinnerPage>(DINNER_PATH)
      .then((answer) => { if (order.show(asked)) setPage(answer); })
      .catch((error: unknown) => { if (order.current(asked)) setProblem(dinnerProblem(error)); });
  }, [order]);

  const ensureCurrentWindow = useCallback((): string => {
    const currentToday = houseDay(sectionClock());
    const current = pageRef.current;
    if (current && current.today !== currentToday) {
      const rolled = rolloverDinnerPage(current, currentToday);
      pageRef.current = rolled;
      setPage(rolled);
      refresh();
    }
    return currentToday;
  }, [refresh]);

  useEffect(() => {
    let live = true;
    const asked = order.ask();
    call<DinnerPage>(DINNER_PATH)
      .then((answer) => { if (live && order.show(asked)) setPage(answer); })
      .catch((error: unknown) => { if (live && order.current(asked)) setProblem(dinnerProblem(error)); });
    const onResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      ensureCurrentWindow();
    };
    window.addEventListener('focus', onResume);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onResume);
    return () => {
      live = false;
      window.removeEventListener('focus', onResume);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onResume);
    };
  }, [order, ensureCurrentWindow]);

  async function send(day: string, init: RequestInit) {
    const currentToday = ensureCurrentWindow();
    if (day < currentToday) {
      setEditing(null);
      setDraft('');
      setProblem('that day has gone by');
      return;
    }
    setBusy(true);
    setProblem('');
    const asked = order.ask();
    try {
      const answer = await call<DinnerPage>(`${DINNER_PATH}/${day}`, init);
      if (order.show(asked)) setPage(answer);
      setEditing(null);
      setDraft('');
    } catch (error) {
      setProblem(dinnerProblem(error));
      refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <DinnerSectionView
      page={page}
      problem={problem}
      editing={editing}
      draft={draft}
      busy={busy}
      onOpen={(day) => {
        const currentToday = ensureCurrentWindow();
        if (day < currentToday) {
          setEditing(null);
          setDraft('');
          setProblem('that day has gone by');
          return;
        }
        const dish = pageRef.current?.days.find((row) => row.day === day)?.dish ?? '';
        setProblem('');
        setEditing(day);
        setDraft(dish);
      }}
      onDraft={setDraft}
      onSave={(day, dish) => void send(day, { method: 'PUT', body: JSON.stringify({ dish }) })}
      onClear={(day) => void send(day, { method: 'DELETE' })}
      onCancel={() => { ensureCurrentWindow(); setEditing(null); setDraft(''); }}
      onBack={() => go(DINNER_HUB)}
    />
  );
}
