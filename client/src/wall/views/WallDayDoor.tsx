/**
 * THE DAY's two pages (run ISA burrow-wall-command-center, ISC-33, ISC-102):
 * Month, the whole month at once, which is where a tap on THE DAY lands (Alex,
 * 2026-11-21: "Yes, opens on Month (Recommended)"), and Today, the page built
 * first, one tap away in the bar. Both stay mounted and the other is hidden,
 * as FAMILY's pages are, so switching is instant and Today's panes keep their
 * fit. The door is remounted each time it opens, so it always opens on Month
 * at this month; the shell's idle return and Zone Mode's hold work on it as on
 * every door, because it lives inside the `day` view.
 */
import { useEffect, useState } from 'react';
import type { WallPanel } from '../contract.ts';
import { buildMonth, moveMonth, startMonthClock, thisMonthCursor, type MonthCursor } from './month.ts';
import { WallDay } from './WallDay.tsx';
import { useWallMonth, WallMonth, WallMonthNav } from './WallMonth.tsx';
import { WallViewBar } from './WallViewBar.tsx';
import { READY as WEEK_READY, WallWeek, WallWeekNav } from './week/WallWeek.tsx';
import { AddEventButton, READY as ADD_READY, WallAddEvent } from './add-event/WallAddEvent.tsx';
import '../wall-month.css';

export const WALL_DAY_PAGES = [
  { id: 'today', label: 'Today' },
  { id: 'month', label: 'Month' },
] as const;
/** The Week page (run ISA wall-kit F2, lane C), between Today and Month once its lane is on. */
export const WALL_WEEK_PAGE = { id: 'week', label: 'Week' } as const;
/** THE DAY's page buttons: Today and Month, with Week between them once lane C is on. */
export function wallDayPages(week: boolean = WEEK_READY) {
  return week ? [WALL_DAY_PAGES[0], WALL_WEEK_PAGE, WALL_DAY_PAGES[1]] as const : WALL_DAY_PAGES;
}
/** `add` is the Add event page (F7, lane H): no page button, opened from the bar's Add event control. */
export type WallDayPage = (typeof WALL_DAY_PAGES)[number]['id'] | 'week' | 'add';
/** The page a bar button opens: Week only while it exists. */
export function wallDayPageFor(id: string, week: boolean = WEEK_READY): WallDayPage {
  return id === 'today' ? 'today' : id === 'week' && week ? 'week' : 'month';
}

/**
 * The month the Month page shows: the one someone paged to stays where they
 * put it; otherwise the house's own month, so a page left open on this month
 * turns into the next when the house day does.
 */
export function wallDayMonth(paged: MonthCursor | null, now: number): MonthCursor {
  return paged ?? thisMonthCursor(now);
}

export function WallDayDoor({ panel, onHome, onMemories }: { panel: WallPanel; onHome: () => void; onMemories?: (src: string) => void }) {
  const [page, setPage] = useState<WallDayPage>('month');
  const [now, setNow] = useState(() => Date.now());
  // What is over today, and the turn of the house day the moment it comes (month.ts).
  useEffect(() => startMonthClock({
    now: Date.now,
    schedule: (run, ms) => window.setTimeout(run, ms),
    cancel: (id) => window.clearTimeout(id),
    tick: setNow,
  }), []);
  // The month someone paged to, or null while the page is on this month and follows it (ISC-178).
  const [paged, setPaged] = useState<MonthCursor | null>(null);
  const cursor = wallDayMonth(paged, now);
  const month = useWallMonth(cursor);
  const model = buildMonth({ cursor, data: month.data, kept: month.kept, now, failed: month.failed });
  const monthNav = <WallMonthNav model={model} onMove={(delta) => setPaged((at) => moveMonth(at ?? cursor, delta))} onThisMonth={() => setPaged(null)} />;
  // The Add event control (lane H), in the bar on the Week and Month pages once its lane is on.
  // Once lane H's server answers (the wall's Google account is set up, so the panel carries `adds`); dormant without it.
  const addEvent = ADD_READY && panel.blocks.calendar?.adds ? <AddEventButton onOpen={() => setPage('add')} /> : null;
  return (
    <>
      <WallViewBar
        door="day"
        onHome={onHome}
        pages={wallDayPages()}
        page={page}
        onPage={(id) => setPage(wallDayPageFor(id))}
        extra={page === 'month'
          ? (addEvent
            ? <>{addEvent}{monthNav}</>
            : monthNav)
          : page === 'week' ? <>{addEvent}<WallWeekNav /></> : null}
      />
      <div className="wall-view-body wall-month-body" hidden={page !== 'month'}>
        <WallMonth model={model} data={month.data} kept={month.kept} failed={month.failed} now={now} visible={page === 'month'} weather={panel.blocks.map?.weather} />
      </div>
      <div className="wall-view-body" hidden={page !== 'today'}>
        <WallDay panel={panel} onMemories={onMemories} />
      </div>
      {WEEK_READY ? (
        <div className="wall-view-body" hidden={page !== 'week'}>
          <WallWeek panel={panel} now={now} visible={page === 'week'} />
        </div>
      ) : null}
      {ADD_READY && page === 'add' ? (
        <div className="wall-view-body">
          <WallAddEvent panel={panel} onDone={() => setPage('month')} />
        </div>
      ) : null}
    </>
  );
}
