/**
 * THE DAY's Month page (run ISA burrow-wall-command-center, ISC-102 to ISC-106;
 * approved look design/wall-month-mockup.html): the whole month at once as a
 * Sunday-to-Saturday grid of day tiles, each carrying its events from the live
 * calendar, the month either side one tap each, and a tap on a day opening its
 * whole list large. `month.ts` decides everything about the month; this file
 * draws it and measures, in the face the wall really draws, how much of each
 * day's list fits its tile before "+N more".
 *
 * Nothing here scrolls: the grid's rows are shares of the body, a tile clips
 * nothing it was asked to show (it shows less and says how much less), and the
 * day card steps its type down, then into columns, until every row fits, and
 * pages a day too full even so (day-sheet.ts).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MapWeather } from '../../api.ts';
import { besideHouse, feedColor, feedOf } from '../../calendar-feed.ts';
import { EventPeople } from '../people/EventPeople.tsx';
import { EventRings } from '../people/EventRings.tsx';
import { facesChosen, useWallPeople } from '../people/faces.tsx';
import { eventFaces, ownersOf } from '../people/match.ts';
import { DayForecast } from '../weather/DayForecast.tsx';
import {
  capLanes,
  createMonthReader,
  DAY_CARD_STEPS,
  dayCard,
  fitCount,
  loadWallMonth,
  longDay,
  monthKey,
  moreWords,
  narrowLanes,
  workMark,
  workOwner,
  type DayCard,
  type DayRow,
  type KeptWindow,
  type MeasuredList,
  type MonthBar,
  type MonthCell,
  type MonthChip,
  type MonthCursor,
  type MonthModel,
  type MonthWeek,
  type WallCalendarMonth,
} from './month.ts';
import { layoutFor, planSheet, SHEET_START, sheetPage, type SheetLayout, type SheetProbe } from './day-sheet.ts';
import { fitPageWords, windowStarts } from './fit-rows.ts';

const WEEKDAY_HEADS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

// ── reading ──

export type WallMonthRead = { data: WallCalendarMonth | null; failed: boolean; kept: KeptWindow | null };

/**
 * The month on screen and every month read so far. Reads the shown month on
 * arrival, whenever the cursor moves, and again every PANEL_POLL_MS (the
 * wall's own cadence), so an event added on a phone appears with nobody
 * touching the wall. A failed read keeps what was on screen and says so.
 */
export function useWallMonth(cursor: MonthCursor): WallMonthRead {
  const key = monthKey(cursor);
  const current = useRef(key);
  current.current = key;
  const [store, setStore] = useState<{ answers: Record<string, WallCalendarMonth>; failed: Record<string, boolean>; kept: KeptWindow | null }>(
    { answers: {}, failed: {}, kept: null },
  );
  const reader = useMemo(() => createMonthReader({
    load: loadWallMonth,
    apply: (month, data) => setStore((s) => ({ ...s, answers: { ...s.answers, [month]: data }, failed: { ...s.failed, [month]: false } })),
    keep: (kept) => setStore((s) => ({ ...s, kept })),
    fail: (month) => setStore((s) => ({ ...s, failed: { ...s.failed, [month]: true } })),
  }), []);
  useEffect(() => reader.start(() => current.current, (run, ms) => window.setTimeout(run, ms), (id) => window.clearTimeout(id)), [reader]);
  useEffect(() => { void reader.read(key); }, [reader, key]);
  return { data: store.answers[key] ?? null, failed: store.failed[key] === true, kept: store.kept };
}

// ── small marks ──

function Arrow({ way }: { way: 'left' | 'right' }) {
  return (
    <svg className="wall-month-ico" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path d={way === 'left' ? 'M30 8L14 24l16 16' : 'M18 8l16 16-16 16'} />
    </svg>
  );
}

/** Dad's work: a briefcase, the mark that tells it from a family event without colour. */
export function WorkCase({ label }: { label?: string }) {
  return (
    <svg className="wall-month-case" viewBox="0 0 24 24" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'} focusable="false">
      <rect x="3" y="7.5" width="18" height="12.5" rx="2" />
      <path d="M9 7.5V5.2c0-.7.5-1.2 1.2-1.2h3.6c.7 0 1.2.5 1.2 1.2v2.3M3 13h18" />
    </svg>
  );
}

// ── the month's controls, in the door's bar ──

export function WallMonthNav({ model, onMove, onThisMonth }: { model: MonthModel; onMove: (delta: number) => void; onThisMonth: () => void }) {
  return (
    <nav className="wall-month-nav" aria-label="Months">
      <button type="button" className="wall-month-step" data-month-move="-1" aria-label={`The month before: ${model.prev}`} onClick={() => onMove(-1)}>
        <Arrow way="left" /><span>{model.prev}</span>
      </button>
      <button type="button" className="wall-month-title" data-month-title="" aria-label={model.thisMonth ? `${model.title}, this month` : `${model.title}: back to this month`} onClick={onThisMonth}>
        <b>{model.title}</b>
        <small>{model.sub}</small>
      </button>
      <button type="button" className="wall-month-step" data-month-move="1" aria-label={`The month after: ${model.next}`} onClick={() => onMove(1)}>
        <span>{model.next}</span><Arrow way="right" />
      </button>
    </nav>
  );
}

// ── the grid ──

function cellClass(cell: MonthCell): string {
  if (cell.kept === 'before' || cell.kept === 'after') return 'is-unkept';
  if (cell.today) return 'is-today';
  // A day the held read never covered: a dashed frame and the words "not sure", never a tile that reads as free.
  return [cell.kept === 'unread' ? 'is-unread' : '', cell.inMonth ? '' : 'is-other', cell.past ? 'is-past' : ''].filter(Boolean).join(' ');
}

function cellLabel(cell: MonthCell, longName: string, unsure: boolean): string {
  if (cell.kept === 'before' || cell.kept === 'after') return `${longName}: not kept on the wall`;
  if (cell.kept === 'unread') return `${longName}${cell.today ? ', today' : ''}: not sure what is on`;
  const what = cell.count ? `${cell.count} ${cell.count === 1 ? 'thing' : 'things'}` : unsure ? 'not sure what is on' : 'nothing on';
  return `${longName}${cell.today ? ', today' : ''}: ${what}`;
}

/**
 * An event's faces on its line or bar (run ISA wall-kit F1, ISC-12 to ISC-16;
 * approved mockup beats-10-month.html): the people its title names, or the whole family's mark,
 * a work event its person's face first. Nothing until a parent has chosen someone's face (facesChosen,
 * the Today card's rule), so until then the month is drawn exactly as it was before faces.
 */
function MonthFaces({ id, title, work, model, size }: { id: string; title: string; work: boolean; model: MonthModel; size: 'chip' | 'tiny' }) {
  const people = useWallPeople();
  if (!facesChosen(people)) return null;
  return <EventRings faces={eventFaces(title, people, work ? model.workPerson : null, ownersOf(model, id, people))} size={size} />;
}

function Chip({ chip, work, model }: { chip: MonthChip; work: string; model: MonthModel }) {
  const owner = workOwner(work);
  return (
    <div className={`wall-month-chip${chip.work ? ' is-work' : ''}${chip.done ? ' is-done' : ''}${chip.dates ? ' has-dates' : ''}`} data-month-chip="" data-cal-color={feedColor(model.feeds, feedOf(chip.id))}>
      <span>
        <time>{chip.time}</time>
        {/* Real spaces either side of the dates, so the line breaks between words, never inside the title. */}
        {chip.dates ? <>{' '}<time className="wall-month-dates">{chip.dates}</time>{' '}</> : null}
        {chip.work ? <WorkCase label={owner ? `${owner}'s work` : 'Work'} /> : null}
        {chip.title}
      </span>
      <MonthFaces id={chip.id} title={chip.title} work={chip.work} model={model} size="chip" />
    </div>
  );
}

function Bar({ bar, mark, model }: { bar: MonthBar; mark: string; model: MonthModel }) {
  const cls = ['wall-month-bar', bar.past ? 'is-past' : bar.work ? 'is-work' : 'is-family', bar.startsHere ? '' : 'runs-in', bar.endsHere ? '' : 'runs-on']
    .filter(Boolean).join(' ');
  return (
    <div className={cls} data-month-bar={bar.id} data-cal-color={feedColor(model.feeds, feedOf(bar.id))} style={{ gridColumn: `${bar.from + 1} / ${bar.to + 2}`, gridRow: bar.lane + 2 }}>
      {bar.startsHere ? null : <Arrow way="left" />}
      {bar.work ? <b className="wall-month-tag">{mark}</b> : null}
      <span className="wall-month-bar-title">
        {bar.title}
        {bar.range ? <span className="wall-month-range"> · {bar.range}</span> : null}
      </span>
      {bar.startsHere ? <MonthFaces id={bar.id} title={bar.title} work={bar.work} model={model} size="chip" /> : null}
      {bar.endsHere ? null : <Arrow way="right" />}
    </div>
  );
}

function Week({ week, model, shown, longName, onOpen, showQuiet, weather, now }: {
  week: MonthWeek;
  model: MonthModel;
  shown: (day: string) => number;
  longName: (day: string) => string;
  onOpen: (day: string) => void;
  showQuiet: boolean;
  /** The panel's weather: each coming day's tile carries its forecast (run ISA wall-kit ISC-31). */
  weather?: MapWeather;
  now: number;
}) {
  const mark = workMark(model.work);
  return (
    <div className={`wall-month-week${week.goneBy ? ' is-gone-by' : ''}`} data-month-week={week.days[0]!.day} style={{ gridTemplateRows: `44px ${week.lanes ? `repeat(${week.lanes}, auto) ` : ''}minmax(0, 1fr)` }}>
      {week.days.map((cell) => {
        const limit = Math.min(cell.chips.length, shown(cell.day));
        const visible = cell.chips.slice(0, limit);
        const folded = cell.chips.slice(limit);
        const words = moreWords(cell.chips.length, limit, folded.length > 0 && folded.every((chip) => chip.done));
        const state = cellClass(cell);
        return [
          <button
            key={`c-${cell.day}`}
            type="button"
            className={`wall-month-cell ${state}`.trim()}
            data-month-day={cell.day}
            style={{ gridColumn: cell.column + 1 }}
            aria-label={cellLabel(cell, longName(cell.day), model.unsure)}
            onClick={() => onOpen(cell.day)}
          >
            {/* The date is the tile's own: held, the tile and its date take the wall's one press together. */}
            <span className={`wall-month-num ${state}`.trim()} aria-hidden="true">
              <b>{cell.date}</b>
              {cell.monthLabel ? <i>{cell.monthLabel}</i> : null}
              {cell.today ? <i className="wall-month-today-word">TODAY</i> : null}
              {cell.kept === 'before' ? <em>not kept</em> : cell.kept === 'after' ? <em>not yet</em> : cell.kept === 'unread' ? <em>not sure</em> : null}
              {/* A day gone by is never in the forecast; a day the wall does not keep shows none. */}
              {cell.past || cell.kept === 'before' || cell.kept === 'after' ? null : (
                <span className="wall-month-wx"><DayForecast weather={weather} day={cell.day} now={new Date(now)} on={cell.inMonth ? 'card' : 'ground'} size="month" /></span>
              )}
            </span>
          </button>,
          <div
            key={`l-${cell.day}`}
            className={`wall-month-list${cell.today ? ' is-today' : ''}${cell.inMonth ? '' : ' is-other'}${cell.past && !cell.today ? ' is-past' : ''}`}
            data-month-list={cell.day}
            style={{ gridColumn: cell.column + 1, gridRow: `${cell.listRow + 2} / -1` }}
            aria-hidden="true"
          >
            {visible.map((chip) => <Chip key={chip.id} chip={chip} work={model.work} model={model} />)}
            {words ? <div className="wall-month-more">{words}</div> : null}
          </div>,
        ];
      })}
      {week.bars.map((bar) => <Bar key={`${bar.id}-${bar.from}`} bar={bar} mark={mark} model={model} />)}
      {showQuiet && week.quiet ? <div className="wall-month-quiet">{model.quietWords}</div> : null}
    </div>
  );
}

export function WallMonth({ model, data, kept, failed, now, visible, weather }: {
  model: MonthModel;
  /** The panel's weather, for each coming day's forecast (run ISA wall-kit ISC-31); absent, none is drawn. */
  weather?: MapWeather;
  data: WallCalendarMonth | null;
  kept: KeptWindow | null;
  /** The newest read of this month failed: what is drawn is what the wall last held. */
  failed: boolean;
  now: number;
  /** False while the door shows its other page: a hidden grid has no size to measure. */
  visible: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => { if (live) setFonts((n) => n + 1); });
    return () => { live = false; };
  }, []);

  // What each tile lists is measured: every line is laid out at the tile's real
  // width in the real face, then the most that fit are kept (ISC-103). A day
  // with no room under its week's bars for even its count takes a lane from that
  // week, and the week is measured again (ISC-168).
  const sig = visible ? `${model.key}|${data?.now ?? ''}|${now}|${fonts}` : null;
  const [fit, setFit] = useState<{ sig: string; lanes: Record<string, number>; shown: Record<string, number> | null } | null>(null);
  const lanes = fit?.sig === sig ? fit.lanes : {};
  const weeks = model.weeks.map((week) => capLanes(week, lanes[week.days[0]!.day] ?? week.lanes));
  const measuring = sig !== null && (fit?.sig !== sig || fit.shown === null);
  useLayoutEffect(() => {
    const host = root.current;
    if (!measuring || !host || sig === null) return;
    const probe = host.querySelector<HTMLElement>('[data-month-probe]');
    const scale = host.offsetHeight > 0 ? host.getBoundingClientRect().height / host.offsetHeight : 1;
    const more = probe ? probe.getBoundingClientRect().height / scale : 26;
    const drawn = Object.fromEntries(weeks.map((week) => [week.days[0]!.day, week.lanes]));
    const shown: Record<string, number> = {};
    const measured: MeasuredList[] = [];
    const lists = host.querySelectorAll<HTMLElement>('[data-month-list]');
    for (const list of lists) {
      const style = getComputedStyle(list);
      const room = list.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const heights = [...list.querySelectorAll<HTMLElement>('[data-month-chip]')].map((chip) => chip.getBoundingClientRect().height / scale);
      shown[list.dataset.monthList!] = fitCount(heights, parseFloat(style.rowGap) || 0, room, more);
      const week = list.closest<HTMLElement>('[data-month-week]')!.dataset.monthWeek!;
      measured.push({ week, drawn: drawn[week]!, lines: heights.length, room });
    }
    const narrowed = narrowLanes(lanes, measured, more);
    setFit(narrowed ? { sig, lanes: narrowed, shown: null } : { sig, lanes, shown });
  }, [measuring, sig, fit]);

  // While a day is open its card is all a key or a tap reaches; closing gives focus back to its day (ISC-167).
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const host = root.current!;
    return coverBehind(layer.current!, host.closest<HTMLElement>('[data-wall-view-root]')!, host.querySelector<HTMLElement>(`[data-month-day="${open}"]`)!);
  }, [open]);

  const shown = (day: string): number => (measuring || !fit?.shown ? Infinity : fit.shown[day] ?? Infinity);
  /** The calendars a parent chose and colored, for the key; none while the calendars are set in .env. */
  const chosen = model.feeds.filter((feed) => feed.color !== null && feed.color !== undefined);
  const card = open ? dayCard(open, data, kept, now, failed) : null;
  const overlay = model.gone ?? model.blind;

  return (
    <div className="wall-month" ref={root} data-wall-month={model.key}>
      <div className="wall-month-dow" aria-hidden="true">
        {WEEKDAY_HEADS.map((name, column) => (
          <span key={name} className={column === model.todayColumn ? 'is-now' : undefined}>{name}</span>
        ))}
      </div>
      <div className="wall-month-weeks" style={{ gridTemplateRows: model.weeks.map((week) => (week.goneBy ? 'minmax(0, .85fr)' : 'minmax(0, 1fr)')).join(' ') }}>
        {weeks.map((week) => (
          <Week key={week.days[0]!.day} week={week} model={model} shown={shown} longName={longDay} onOpen={setOpen} showQuiet={!overlay} weather={weather} now={now} />
        ))}
        {overlay ? (
          <div className="wall-month-over" role="status">
            <div><b>{overlay.title}</b><span>{overlay.body}</span></div>
          </div>
        ) : null}
        <div className="wall-month-more wall-month-probe" data-month-probe="" aria-hidden="true">+9 more</div>
      </div>
      <footer className={`wall-month-foot${chosen.length ? ' has-calendars' : ''}`}>
        {chosen.length ? chosen.map((feed) => (
          <span key={feed.id} className="wall-month-key-calendar" data-cal-color={feed.color ?? undefined}><i className="wall-month-key-family" aria-hidden="true" /><em>{feed.label}</em></span>
        )) : <span><i className="wall-month-key-family" aria-hidden="true" />Family</span>}
        {/* A house whose calendars were chosen on the Connections page has a work key only while a work calendar is set too. */}
        {chosen.length === 0 || model.feeds.some((feed) => feed.kind === 'work')
          ? <span><i className="wall-month-key-work" aria-hidden="true" /><WorkCase />{workOwner(model.work) ? <>{model.work}&rsquo;s work</> : 'Work'}</span>
          : null}
        <span><i className="wall-month-key-bar" aria-hidden="true" />All day, or several days</span>
        <span className={`wall-month-sync${model.status.warn ? ' is-warn' : ''}`} role="status" data-month-status="">
          <svg className="wall-month-ico" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
            <path d={model.status.warn ? 'M24 8v20M24 37v2' : 'M10 25l9 9 19-20'} />
          </svg>
          {model.status.text}
        </span>
      </footer>
      {card ? <div ref={layer} data-month-layer=""><WallDaySheet key={card.day} card={card} mark={workMark(model.work)} extra={<DayForecast weather={weather} day={card.day} now={new Date(now)} on="card" size="line" />} onClose={() => setOpen(null)} /></div> : null}
    </div>
  );
}

// ── a day, opened ──

/**
 * Make everything an open day's card covers inert: every sibling of `layer`
 * (the scrim and the card) and of each box round it, up to the door's `view`,
 * the door's bar included, so no key or tap reaches a covered day or control.
 * Pat's layer and the timers sit over the view and stay live. Returns the
 * undo, which lifts what it set and gives focus back to `opener`, the day.
 */
export function coverBehind(layer: HTMLElement, view: HTMLElement, opener: HTMLElement): () => void {
  const covered: HTMLElement[] = [];
  for (let node = layer; node !== view; node = node.parentElement!) {
    for (const sibling of Array.from(node.parentElement!.children) as HTMLElement[]) {
      if (sibling === node) continue;
      sibling.inert = true;
      covered.push(sibling);
    }
  }
  return () => {
    for (const box of covered) box.inert = false;
    opener.focus();
  };
}

/**
 * The card's measure (day-sheet.ts `SheetProbe`): a hidden copy of the drawn
 * card, laid out beside it in the same layer, so it has the card's own width,
 * face and rules, with every row it was drawn with (the unsettled card draws
 * them all). Each question re-lays the copy out and reads it; the card React
 * drew is never touched. `done` removes the copy, before the browser paints.
 */
function probeSheet(sheet: HTMLElement): SheetProbe & { done: () => void } {
  const copy = sheet.cloneNode(true) as HTMLElement;
  for (const name of ['role', 'aria-modal', 'aria-label', 'data-month-sheet']) copy.removeAttribute(name);
  for (const node of copy.querySelectorAll('[autofocus]')) node.removeAttribute('autofocus');
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  copy.style.setProperty('visibility', 'hidden');
  const box = copy.querySelector<HTMLElement>('.wall-month-rows')!;
  const rows = [...box.querySelectorAll<HTMLElement>('[data-month-row]')];
  // The paging button as a paged card draws it, in its longest words.
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'wall-pane-more';
  button.textContent = fitPageWords(98, 99);
  copy.append(button);
  sheet.after(copy);
  const last = DAY_CARD_STEPS.length - 1;
  const lay = (step: number, paged: boolean, from: number, to: number, wide: boolean) => {
    const { columns, title } = DAY_CARD_STEPS[step]!;
    const across = wide ? 1 : columns;
    copy.classList.toggle('is-paged', paged);
    button.style.display = paged ? '' : 'none';
    box.className = `wall-month-rows cols-${across}`;
    box.style.setProperty('--sheet-title', `${title}px`);
    box.style.gridTemplateRows = across > 1 ? `repeat(${Math.max(1, Math.ceil((to - from) / across))}, auto)` : '';
    rows.forEach((row, index) => { row.style.display = index >= from && index < to ? '' : 'none'; });
  };
  const holds = () => box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1;
  return {
    holdsAll: (step) => { lay(step, false, 0, rows.length, false); return holds(); },
    holdsPage: (from, to, wide) => { lay(last, true, from, to, wide); return holds(); },
    windows: (at) => { lay(last, true, at, at + 1, true); return windowStarts(box.scrollHeight, box.clientHeight); },
    done: () => copy.remove(),
  };
}

/** The line above a row's title: 'Next up' or 'Day 2 of 3', then an event's dates when it lasts a week or longer. */
function rowLead(row: DayRow): string | null {
  return [row.next ? 'Next up' : row.nth, row.span].filter(Boolean).join(' · ') || null;
}

export function WallDaySheet({ card, mark, onClose, start = SHEET_START, extra = null }: {
  card: DayCard;
  mark: string;
  onClose: () => void;
  /** The layout the card is first drawn at; an unsettled one is planned from it. */
  start?: SheetLayout;
  /** A line under the card's words, such as the day's forecast (run ISA wall-kit ISC-31). */
  extra?: ReactNode;
}) {
  // Each row wears its event's faces once a parent has chosen someone's face (ISC-12; facesChosen, as Today's rows).
  const people = useWallPeople();
  const faces = facesChosen(people);
  const sheet = useRef<HTMLElement>(null);
  const rowsSig = JSON.stringify(card.rows);
  const [held, setHeld] = useState({ rows: rowsSig, layout: start });
  const fit = layoutFor(held, rowsSig);
  const [page, setPage] = useState(0);
  // The first step that holds every row: larger type first, then more columns (ISC-105). A day
  // too full for the last step is paged at it, every row on some page (day-sheet.ts, ISC-172).
  // Planned whole from one measure of the card drawn with every row, so this sets state once
  // per list of rows and the card settles in two renders, whatever the day holds.
  useLayoutEffect(() => {
    const at = sheet.current;
    if (fit.settled || !at) return;
    const probe = probeSheet(at);
    try {
      setHeld({ rows: rowsSig, layout: planSheet(card.rows.length, probe) });
    } finally {
      probe.done();
    }
  }, [fit, rowsSig]);
  const shown = sheetPage(fit, card.rows.length, page);
  const { columns: stepColumns, title } = DAY_CARD_STEPS[fit.step]!;
  const columns = shown.wide ? 1 : stepColumns;
  const drawn = card.rows.slice(shown.from, shown.to);
  const perColumn = Math.max(1, Math.ceil(drawn.length / columns));
  return (
    <>
      {/* A full-stage layer: the press never dims or scales it (the backdrop rule, ISC-99). It is a place
          to tap, not a stop for Tab: the card is the dialog (ISC-167). */}
      <button type="button" className="wall-month-scrim" data-month-scrim="" data-no-press="" aria-label="Close this day" tabIndex={-1} onClick={onClose} />
      <section ref={sheet} className={`wall-month-sheet${shown.pages > 1 ? ' is-paged' : ''}`} role="dialog" aria-modal="true" aria-label={card.title} data-month-sheet={card.day} data-sheet-step={fit.step}>
        <div className="wall-month-sheet-head">
          <div>
            <h2>{card.title}</h2>
            <p>{card.today ? <b>TODAY</b> : null}{card.sub}</p>
            {extra ? <div className="wall-month-sheet-extra">{extra}</div> : null}
          </div>
          <button type="button" className="wall-month-close" data-month-close="" aria-label="Close this day" autoFocus onClick={onClose}>
            <svg className="wall-month-ico" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M12 12l24 24M36 12L12 36" /></svg>
            CLOSE
          </button>
        </div>
        <div
          className={`wall-month-rows cols-${columns}`}
          style={{ ['--sheet-title' as string]: `${title}px`, gridTemplateRows: columns > 1 ? `repeat(${perColumn}, auto)` : undefined }}
        >
          {card.rows.length === 0 ? <p className="wall-month-none">{card.none}</p> : drawn.map((row) => (
            <div
              key={row.id}
              className={`wall-month-row${row.work ? ' is-work' : ''}${row.done ? ' is-done' : ''}${row.next ? ' is-next' : ''}${faces ? ' has-faces' : ''}`}
              data-month-row=""
              data-cal-color={feedColor(card.feeds, feedOf(row.id))}
              // A window into a row no page holds whole: moved up to this window's start; the box clips (no scroll).
              style={shown.shift > 0 ? { translate: `0px ${-shown.shift}px` } : undefined}
            >
              <time>{row.time}</time>
              <b>
                {rowLead(row) ? <small>{rowLead(row)}</small> : null}
                {row.work ? <span className="wall-month-tag">{mark}</span> : null}
                {besideHouse(card.feeds, feedOf(row.id)) ? <span className="wall-month-tag is-calendar">{besideHouse(card.feeds, feedOf(row.id))}</span> : null}
                {row.title}
              </b>
              {faces ? <span className="wall-month-row-faces"><EventPeople title={row.title} past={row.done} work={row.work ? card.workPerson ?? null : null} owners={ownersOf(card, row.id, people)} /></span> : null}
            </div>
          ))}
        </div>
        {/* The wall's own paging button and words (fit-rows.ts): on, then back to the start. */}
        {shown.pages > 1 ? (
          <button type="button" className="wall-pane-more" data-month-page="" onClick={() => setPage((shown.page + 1) % shown.pages)}>
            {fitPageWords(shown.page, shown.pages)}
          </button>
        ) : null}
      </section>
    </>
  );
}
