/**
 * THE DAY's Week page (run ISA wall-kit F2, ISC-20 to
 * ISC-29, ISC-104; approved mockup beats-2-week.html): lane C's file.
 * WallDayDoor gives it a page between Today and Month and puts `WallWeekNav`
 * (whose week, the week before, this week, the week after) in the bar while
 * it shows. It reads its own week (GET /api/panel/m/calendar/week?from=).
 *
 * `week.ts` decides everything about a week; this file draws it and measures,
 * in the face the wall really draws, how tall each block's words are, so a
 * block is never cut and never shorter than 64 px (ISC-104). Nothing scrolls:
 * the hours shown fit the page, and anything outside them is named on its day.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CalendarColor, CalendarEvent, GroceryDinner, MapWeather, WallPerson } from '../../../api.ts';
import { feedColor } from '../../../calendar-feed.ts';
import { dinnerOn } from '../../dinner/dinner.ts';
import { forecastFor } from '../../weather/sky.ts';
import type { WallPanel } from '../../contract.ts';
import { DayDinner } from '../../dinner/DayDinner.tsx';
import { EventRings } from '../../people/EventRings.tsx';
import { FamilyRing } from '../../people/FaceRing.tsx';
import { useWallPeople } from '../../people/faces.tsx';
import { eventFaces, ownersOf, type EventFaces } from '../../people/match.ts';
import { PeopleRow } from '../../people/PeopleRow.tsx';
import { PersonMark } from '../../people/PersonMark.tsx';
import { DayForecast } from '../../weather/DayForecast.tsx';
import { LONG_EVENT_DAYS, wallToday } from '../month.ts';
import { coverBehind, WallDaySheet, WorkCase } from '../WallMonth.tsx';
import {
  buildWeek,
  clockWords,
  createWeekReader,
  eventFacts,
  layoutDay,
  loadWallWeek,
  moveWeek,
  rangeClock,
  shortClock,
  thisWeekFrom,
  weekDayCard,
  weekWorkMark,
  type Placed,
  type WallCalendarWeek,
  type WeekBar,
  type WeekDayHead,
  type WeekModel,
  type WeekPart,
} from './week.ts';
import { useWeekState, weekStore } from './state.ts';
import './wall-week.css';
import { words as houseWords } from '../../../words.ts';

export const READY: boolean = true;

export type WallWeekProps = { panel: WallPanel; now: number; visible: boolean };

// ── reading ──

export type WallWeekRead = { data: WallCalendarWeek | null; failed: boolean };

/** The week on screen and every week read so far, read again on the wall's cadence (month.ts's rule). */
export function useWallWeek(from: string): WallWeekRead {
  const current = useRef(from);
  current.current = from;
  const [store, setStore] = useState<{ answers: Record<string, WallCalendarWeek>; failed: Record<string, boolean> }>({ answers: {}, failed: {} });
  const reader = useMemo(() => createWeekReader({
    load: loadWallWeek,
    apply: (week, data) => setStore((s) => ({ answers: { ...s.answers, [week]: data }, failed: { ...s.failed, [week]: false } })),
    fail: (week) => setStore((s) => ({ ...s, failed: { ...s.failed, [week]: true } })),
  }), []);
  useEffect(() => reader.start(() => current.current, (run, ms) => window.setTimeout(run, ms), (id) => window.clearTimeout(id)), [reader]);
  useEffect(() => { void reader.read(from); }, [reader, from]);
  return { data: store.answers[from] ?? null, failed: store.failed[from] === true };
}

// ── the bar's controls ──

function Arrow({ way }: { way: 'left' | 'right' }) {
  return (
    <svg className="wall-week-ico" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path d={way === 'left' ? 'M30 8L14 24l16 16' : 'M18 8l16 16-16 16'} />
    </svg>
  );
}

/** Whose week, the week before, this week and the week after, in THE DAY's bar while the Week page shows (ISC-17, ISC-26). */
export function WallWeekNav() {
  const state = useWeekState();
  const people = useWallPeople();
  // The door ticks every 30 s and at each turn of the house day, so this follows the house's week.
  const from = moveWeek(thisWeekFrom(Date.now()), state.offset);
  const model = buildWeek({ from, data: null, now: Date.now(), failed: false, person: state.person, people });
  const paged = state.offset !== 0;
  return (
    <div className="wall-week-bar" data-week-bar="">
      <PeopleRow people={people} chosen={state.person} onChoose={(person) => weekStore.set({ person })} />
      <nav className="wall-week-nav" aria-label="Weeks">
        <button type="button" className="wall-week-step" data-week-move="-1" aria-label={`The week before: ${model.prev}`} onClick={() => weekStore.set({ offset: state.offset - 1 })}>
          <Arrow way="left" /><span>{model.prev}</span>
        </button>
        <button
          type="button"
          className={`wall-week-title${paged ? ' is-paged' : ''}${/[A-Z].* [A-Z]/.test(model.title) ? ' is-across' : ''}`}
          data-week-title=""
          aria-label={paged ? `${model.title}, ${model.whose}: back to this week` : `${model.title}, this week, ${model.whose}`}
          onClick={() => weekStore.set({ offset: 0 })}
        >
          <b>{model.title}</b>
          <small data-week-whose="">{model.whose}</small>
          {paged ? <small className="wall-week-back">tap for this week</small> : null}
        </button>
        <button type="button" className="wall-week-step" data-week-move="1" aria-label={`The week after: ${model.next}`} onClick={() => weekStore.set({ offset: state.offset + 1 })}>
          <Arrow way="right" /><span>{model.next}</span>
        </button>
      </nav>
    </div>
  );
}

// ── geometry ──

/** The gutter for the hours, the gap between days, the day heads' top and height: the mockup's numbers. */
const GUT = 86;
const GAP = 6;
const HEAD_T = 16;
const HEAD_H = 88;
const LANE_H = 70;
const LINE_H = 34;

export type WeekGeometry = {
  colW: number;
  colX: (column: number) => number;
  bandTop: number;
  bandMoreTop: number;
  earlierTop: number;
  gridTop: number;
  gridBottom: number;
  laterTop: number;
  bottom: number;
  y: (minutes: number) => number;
};

/** Where everything sits on a page `width` by `height`, for this week's lanes, lines and hours. */
export function weekGeometry(model: WeekModel, width: number, height: number): WeekGeometry {
  const colW = (width - GUT - 7 * GAP) / 7;
  const colX = (column: number) => GUT + GAP + column * (colW + GAP);
  const bandTop = HEAD_T + HEAD_H + 8;
  let y = bandTop + model.lanes * LANE_H;
  const bandMoreTop = y;
  if (model.bandMore.some(Boolean)) y += LINE_H;
  const earlierTop = y;
  if (model.earlier.some(Boolean)) y += LINE_H;
  const gridTop = y + 12;
  const laterTop = height - 36;
  const gridBottom = model.later.some(Boolean) ? laterTop - 12 : height - 12;
  const perMinute = (gridBottom - gridTop) / Math.max(1, model.hours.to - model.hours.from);
  return { colW, colX, bandTop, bandMoreTop, earlierTop, gridTop, gridBottom, laterTop, bottom: height, y: (minutes) => gridTop + (minutes - model.hours.from) * perMinute };
}

// ── small pieces ──

function Warn() {
  return <svg className="wall-week-ico" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M24 6L44 40H4z" /><path d="M24 18v10M24 34v1" /></svg>;
}
function Check() {
  return <svg className="wall-week-ico" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M10 25l9 9 19-20" /></svg>;
}

function BlockWords({ part, half, mark }: { part: WeekPart; half: boolean; mark: string }) {
  const work = part.work ? <WorkCase label={`${mark} work`} /> : null;
  return half ? (
    <>
      <span className="wall-week-bh"><time>{shortClock(part.start)}</time><EventRings faces={part.faces} size="tiny" /></span>
      <b className="wall-week-bt">{work}{part.event.title}</b>
    </>
  ) : (
    <>
      <span className="wall-week-bh"><time>{rangeClock(part.start, part.end)}</time>{work}<EventRings faces={part.faces} size="tiny" /></span>
      <b className="wall-week-bt">{part.event.title}</b>
    </>
  );
}

/** The faces of the first two people a "+N more" tile holds, or the family's mark. */
/** A line's words: the title up to a colon, as the mockup writes "Turkey in" for "Turkey in: Papa"; the faces say who. */
export function lineTitle(title: string): string {
  const cut = title.replace(/:\s.*$/, '').trim();
  return cut || title;
}

function moreFaces(parts: WeekPart[]): EventFaces {
  const ids: string[] = [];
  for (const part of parts) if (part.faces.kind === 'people') for (const id of part.faces.ids) if (!ids.includes(id)) ids.push(id);
  return ids.length ? { kind: 'people', ids: ids.slice(0, 2) } : { kind: 'family' };
}

function MoreWords({ start, count, faces }: { start: number; count: number; faces: EventFaces }) {
  return (
    <>
      <span className="wall-week-bh"><time>{shortClock(start)}</time></span>
      <b className="wall-week-bt">+{count} more</b>
      <span className="wall-week-mf"><EventRings faces={faces} size="tiny" /></span>
    </>
  );
}

function Bar({ bar, color, geo, onOpen }: { bar: WeekBar; color: CalendarColor | undefined; geo: WeekGeometry; onOpen: (id: string, day: number) => void }) {
  const left = geo.colX(bar.from) + (bar.startsHere ? 6 : 0);
  const right = geo.colX(bar.to) + geo.colW - (bar.endsHere ? 6 : 0);
  const cls = ['wall-week-abar', bar.work ? 'is-work' : '', bar.past ? 'is-past' : '', bar.startsHere ? '' : 'runs-in', bar.endsHere ? '' : 'runs-on', bar.from === bar.to ? 'is-narrow' : ''].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={cls}
      data-week-bar-event={bar.id}
      data-cal-color={color}
      style={{ left, top: geo.bandTop + bar.lane * LANE_H, width: right - left }}
      aria-label={`${bar.title}${bar.range ? `, ${bar.range}` : ', all day'}`}
      onClick={() => onOpen(bar.id, bar.from)}
    >
      {bar.startsHere ? null : <Arrow way="left" />}
      <b>{bar.title}</b>
      {bar.range && (bar.startsHere || bar.event.days.length >= LONG_EVENT_DAYS) ? <small>{bar.range}</small> : null}
      <EventRings faces={bar.faces} size="bar" />
      {bar.endsHere ? null : <Arrow way="right" />}
    </button>
  );
}

// ── the page ──

type Open = { kind: 'event'; id: string; day: string } | { kind: 'day'; day: string } | null;

function eventDay(event: CalendarEvent, day: string, days: readonly WeekDayHead[]): string {
  if (event.days.includes(day)) return day;
  return event.days.find((d) => days.some((h) => h.day === d && h.kept === 'kept'))
    ?? event.days.find((d) => days.some((h) => h.day === d))
    ?? event.days[0]
    ?? day;
}

/** What is open as drawn: an event that has left the refreshed week closes; one that moved inside it follows its new day. */
export function openShown(open: Open, model: WeekModel, data: WallCalendarWeek | null): Open {
  if (open?.kind !== 'event') return open;
  const event = data ? model.events.get(open.id) : undefined;
  if (!event) return null;
  const day = eventDay(event, open.day, model.days);
  return day === open.day ? open : { ...open, day };
}

type Measured = { sig: string; full: Record<string, number>; half: Record<string, number>; more: number };

export function WallWeek({ panel, now, visible }: WallWeekProps) {
  const state = useWeekState();
  const people = useWallPeople();
  // The page lives as long as the door: everyone's week, this week, each time it opens and when it goes (ISC-18).
  useEffect(() => {
    weekStore.reset();
    return () => weekStore.reset();
  }, []);
  const from = moveWeek(thisWeekFrom(now), state.offset);
  const read = useWallWeek(from);
  const model = buildWeek({ from, data: read.data, now, failed: read.failed, person: state.person, people });
  const [open, setOpen] = useState<Open>(null);
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1832, h: 910 });
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => { if (live) setFonts((n) => n + 1); });
    return () => { live = false; };
  }, []);
  useLayoutEffect(() => {
    const host = root.current;
    if (!visible || !host) return;
    const w = host.clientWidth, h = host.clientHeight;
    if (w > 0 && h > 0 && (w !== size.w || h !== size.h)) setSize({ w, h });
  }, [visible, size.w, size.h]);
  const geo = weekGeometry(model, size.w, size.h);
  const mark = weekWorkMark(model);
  const blockW = geo.colW - 8, halfW = (blockW - 4) / 2;

  // Every block's words are measured at full and half width in the face the wall draws, before the first paint.
  const parts = model.timed.flat();
  const sig = visible ? `${from}|${read.data?.now ?? ''}|${state.person ?? ''}|${fonts}|${size.w}x${size.h}|${people.map((p) => p.id + (p.face ?? '')).join(',')}` : null;
  const [measured, setMeasured] = useState<Measured | null>(null);
  const measuring = sig !== null && measured?.sig !== sig;
  const probe = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = probe.current;
    if (!measuring || !host || sig === null) return;
    const full: Record<string, number> = {}, half: Record<string, number> = {};
    for (const el of host.querySelectorAll<HTMLElement>('[data-probe-full]')) full[el.dataset.probeFull!] = el.offsetHeight;
    for (const el of host.querySelectorAll<HTMLElement>('[data-probe-half]')) half[el.dataset.probeHalf!] = el.offsetHeight;
    const more = host.querySelector<HTMLElement>('[data-probe-more]')?.offsetHeight ?? 64;
    setMeasured({ sig, full, half, more });
  }, [measuring, sig]);

  const key = (part: WeekPart) => `${part.id}@${part.day}`;
  const placed: Placed[][] = measuring || !measured ? model.timed.map(() => []) : model.timed.map((list) => layoutDay({
    items: list.map((part) => ({ id: key(part), start: part.start, end: part.end })),
    y: geo.y,
    bottom: geo.gridBottom + 6,
    wordsHeight: (id, isHalf) => (isHalf ? measured.half[id] : measured.full[id]) ?? 64,
    moreHeight: () => measured.more,
  }));
  const partOf = new Map(parts.map((part) => [key(part), part]));

  // While something is open, the sheet is all a tap reaches; closing gives focus back to the page.
  // An opened event that the refreshed week no longer holds closes, so the page behind is never left inert.
  const sheet = openShown(open, model, read.data);
  useEffect(() => { if (open && !sheet) setOpen(null); }, [open, sheet]);
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!sheet) return;
    const host = root.current!;
    const view = host.closest<HTMLElement>('[data-wall-view-root]');
    if (!view || !layer.current) return;
    return coverBehind(layer.current, view, host);
  }, [sheet]);

  const weather = panel.blocks.map?.weather;
  const dinner = panel.blocks.grocery?.dinner;
  const nowDate = new Date(now);
  const covered = !!model.cover;
  // The now line, only while it is drawn: the hours beside its tag make room for it.
  const nowY = model.now && !covered ? geo.y(model.now.minutes) : null;
  const hours: number[] = [];
  for (let h = Math.ceil(model.hours.from / 60) * 60; h <= model.hours.to; h += 60) hours.push(h);

  return (
    <div
      className={`wall-week${covered ? ' is-covered' : ''}`}
      ref={root}
      data-wall-week={from}
      data-week-person={state.person ?? ''}
      data-week-hours={`${model.hours.from}-${model.hours.to}`}
    >
      {/* the corner: whether the calendar is up to date, in words (ISC-28) */}
      <div className={`wall-week-corner${model.corner.warn ? ' is-warn' : ''}`} role="status" data-week-corner="" style={{ left: -14, top: HEAD_T, width: GUT + 14, height: HEAD_H }}>
        {model.corner.lines.map((line, index) => (
          index === 0 ? <b key={line}>{model.corner.warn ? <Warn /> : <Check />}{line}</b> : <span key={line}>{line}</span>
        ))}
      </div>
      {model.lanes && !covered ? <div className="wall-week-glabel" style={{ top: geo.bandTop + 8 }}>all day,<br />or more</div> : null}
      {model.earlier.some(Boolean) && !covered ? <div className="wall-week-glabel" style={{ top: geo.earlierTop + 4 }}>earlier</div> : null}
      {model.later.some(Boolean) && !covered ? <div className="wall-week-glabel" style={{ top: geo.laterTop + 6 }}>later</div> : null}
      {hours.map((h) => (nowY !== null && geo.y(h) > nowY - 30 && geo.y(h) < nowY + 62 ? null : (
        <div key={h} className="wall-week-hour" data-week-hour={h} style={{ top: geo.y(h) - 13 }}>{clockWords(h)}</div>
      )))}

      {model.days.map((head) => {
        const x = geo.colX(head.column);
        const cls = covered || model.unread && !read.data ? 'is-unread' : head.today ? 'is-today' : head.past ? 'is-past' : '';
        return (
          <div key={head.day} className="wall-week-day" data-week-day={head.day}>
            <div className={`wall-week-paper ${cls}${head.kept !== 'kept' ? ' is-unkept' : ''}`.trim()} style={{ left: x, top: geo.bandTop, width: geo.colW, height: geo.bottom - geo.bandTop }} />
            {head.today ? <div className="wall-week-ttab" aria-hidden="true" style={{ left: x + geo.colW / 2, top: HEAD_T - 29 }}>TODAY</div> : null}
            <button
              type="button"
              className={`wall-week-head${head.today ? ' is-today' : head.past ? ' is-past' : ''}`}
              data-week-head={head.day}
              style={{ left: x, top: HEAD_T, width: geo.colW, height: HEAD_H }}
              aria-label={`${head.name} ${head.date}${head.today ? ', today' : ''}: ${head.kept !== 'kept' ? 'not kept on the wall' : covered ? 'not sure what is on' : `${head.count} ${head.count === 1 ? 'thing' : 'things'}`}`}
              onClick={() => setOpen({ kind: 'day', day: head.day })}
            >
              <span className="wall-week-dn"><i>{head.name}</i><b>{head.date}</b></span>
              <span className="wall-week-dwx">
                {head.past ? <em>gone by</em> : <DayForecast weather={weather} day={head.day} now={nowDate} on="card" size="week" />}
              </span>
              <span className="wall-week-ddin"><DayDinner dinner={dinner} day={head.day} on="card" /></span>
            </button>
            {Array.from({ length: Math.max(0, Math.floor((model.hours.to - model.hours.from) / 30)) }, (_, index) => model.hours.from + (index + 1) * 30)
              .filter((m) => m < model.hours.to)
              .map((m) => <div key={m} className={`wall-week-hline${m % 60 ? ' is-half' : ''}`} style={{ left: x + 4, width: geo.colW - 8, top: geo.y(m) }} />)}
            {covered ? (
              <>
                <div className="wall-week-colword" style={{ left: x, width: geo.colW, top: geo.gridTop - 14 }}>not read</div>
                <div className="wall-week-colword" style={{ left: x, width: geo.colW, top: geo.bottom - 46 }}>not read</div>
              </>
            ) : head.kept !== 'kept' ? (
              <div className="wall-week-colword is-ground" style={{ left: x, width: geo.colW, top: geo.gridTop - 14 }}>{head.kept === 'before' ? 'not kept' : 'not yet'}</div>
            ) : null}
          </div>
        );
      })}

      {covered ? null : model.bars.map((bar) => <Bar key={bar.id} bar={bar} color={feedColor(model.feeds, bar.event.feed)} geo={geo} onOpen={(id, column) => setOpen({ kind: 'event', id, day: model.days[column]!.day })} />)}

      {covered ? null : model.bandMore.map((more, column) => (more ? (
        <button
          key={`band-more-${column}`}
          type="button"
          className="wall-week-strip wall-week-bandmore"
          data-week-band-more={model.days[column]!.day}
          style={{ left: geo.colX(column) + 6, top: geo.bandMoreTop, width: geo.colW - 12, height: LINE_H }}
          aria-label={`${more.count} more all-day ${more.count === 1 ? 'event' : 'events'}: open the day`}
          onClick={() => setOpen({ kind: 'day', day: model.days[column]!.day })}
        >
          <b>+{more.count} more</b>
        </button>
      ) : null))}

      {covered ? null : ([['earlier', model.earlier, geo.earlierTop], ['later', model.later, geo.laterTop]] as const).flatMap(([which, lines, top]) => lines.map((line, column) => (line ? (
        <div key={`${which}-${column}`} className="wall-week-strip" data-week-line={which} data-cal-color={feedColor(model.feeds, line.first.event.feed)} style={{ left: geo.colX(column) + 2, top, width: geo.colW - 4, height: LINE_H }}>
          <EventRings faces={line.first.faces} size="tiny" />
          <time>{clockWords(line.first.start)}</time>
          <span>{lineTitle(line.first.event.title)}</span>
          {line.more ? <b>+{line.more}</b> : null}
        </div>
      ) : null)))}

      {covered ? null : placed.flatMap((blocks, column) => blocks.map((block) => {
        const x = geo.colX(column) + 4;
        const left = block.lanes === 2 && block.lane === 1 ? x + halfW + 4 : x;
        const width = block.lanes === 2 ? halfW : blockW;
        if (block.kind === 'more') {
          const members = block.ids.map((id) => partOf.get(id)!).filter(Boolean);
          return (
            <button
              key={`more-${column}-${block.start}`}
              type="button"
              className="wall-week-blk is-more is-half"
              data-week-more={model.days[column]!.day}
              style={{ left, top: block.top, width, height: block.height }}
              aria-label={`${block.ids.length} more from ${clockWords(block.start)}: open the day`}
              onClick={() => setOpen({ kind: 'day', day: model.days[column]!.day })}
            >
              <MoreWords start={block.start} count={block.ids.length} faces={moreFaces(members)} />
            </button>
          );
        }
        const part = partOf.get(block.id)!;
        const day = model.days[column]!.day;
        const past = day < wallToday(now) || (day === wallToday(now) && part.event.end !== null && Date.parse(part.event.end) <= now);
        const cls = ['wall-week-blk', part.work ? 'is-work' : '', block.lanes === 2 ? 'is-half' : '', past ? 'is-past' : ''].filter(Boolean).join(' ');
        return (
          <button
            key={block.id}
            type="button"
            className={cls}
            data-week-event={part.id}
            data-cal-color={feedColor(model.feeds, part.event.feed)}
            style={{ left, top: block.top, width, height: block.height }}
            aria-label={`${rangeClock(part.start, part.end)}: ${part.event.title}`}
            onClick={() => setOpen({ kind: 'event', id: part.id, day })}
          >
            <i className="wall-week-real" aria-hidden="true" style={{ top: block.realTop - block.top + 4, height: Math.max(4, block.realHeight - 8) }} />
            <BlockWords part={part} half={block.lanes === 2} mark={mark} />
          </button>
        );
      }))}

      {model.now && nowY !== null && !covered ? (
        <>
          <div className="wall-week-nowfaint" style={{ left: geo.colX(0), width: geo.colX(6) + geo.colW - geo.colX(0), top: nowY - 1 }} />
          <div className="wall-week-nowline" data-week-now={model.now.minutes} style={{ left: geo.colX(model.now.column), width: geo.colW, top: nowY - 2 }} />
          <div className="wall-week-nowtag" style={{ top: nowY - 14 }}><span>NOW</span><b>{clockWords(Math.floor(model.now.minutes))}</b></div>
        </>
      ) : null}

      {model.cover ? (
        <div className="wall-week-fail" role="status" data-week-cover="" style={{ left: geo.colX(0) + 80, width: geo.colX(6) + geo.colW - geo.colX(0) - 160, top: geo.gridTop + 110 }}>
          <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false"><rect x="8" y="12" width="48" height="44" rx="5" /><path d="M8 24h48M20 6v10M44 6v10" /><path d="M25 33l14 14M39 33L25 47" /></svg>
          <div>
            <h2>{model.cover.title}</h2>
            <p>{model.cover.since ? <>The wall last read it at <b>{model.cover.since}</b> and keeps trying. </> : null}<b>{model.cover.body.split('. ')[0]}.</b>{model.cover.body.includes('. ') ? ` ${model.cover.body.split('. ').slice(1).join('. ')}` : ''}</p>
            {(weather?.forecast?.length || dinner?.length) ? <div className="wall-week-still">Dinner and the weather are {houseWords().house.mid}&rsquo;s own, so they still show above.</div> : null}
          </div>
        </div>
      ) : null}

      {/* The measure: every block's words at full and half width, laid out, never seen. */}
      {measuring ? (
        <div className="wall-week-probe" ref={probe} aria-hidden="true">
          {parts.map((part) => (
            <div key={key(part)}>
              <div className={`wall-week-blk${part.work ? ' is-work' : ''}`} data-probe-full={key(part)} style={{ width: blockW }}><BlockWords part={part} half={false} mark={mark} /></div>
              <div className={`wall-week-blk is-half${part.work ? ' is-work' : ''}`} data-probe-half={key(part)} style={{ width: halfW }}><BlockWords part={part} half mark={mark} /></div>
            </div>
          ))}
          <div className="wall-week-blk is-more is-half" data-probe-more="" style={{ width: halfW }}><MoreWords start={600} count={9} faces={{ kind: 'family' }} /></div>
        </div>
      ) : null}

      {sheet ? (
        <div ref={layer} data-week-layer="">
          {sheet.kind === 'event'
            ? <WeekEventSheet model={model} data={read.data} id={sheet.id} day={sheet.day} now={now} people={people} weather={weather} dinner={dinner} onClose={() => setOpen(null)} />
            : <WallDaySheet
              key={`${sheet.day}|${state.person ?? ''}`}
              card={weekDayCard(sheet.day, model, read.data, now, state.person, people)}
              mark={mark}
              extra={<DayForecast weather={weather} day={sheet.day} now={nowDate} on="card" size="line" />}
              onClose={() => setOpen(null)}
            />}
        </div>
      ) : null}
    </div>
  );
}

// ── an event, opened (ISC-29) ──

function WhoList({ faces, people }: { faces: EventFaces; people: readonly WallPerson[] }) {
  const named = faces.kind === 'people' ? faces.ids.map((id) => people.find((person) => person.id === id)).filter((person): person is WallPerson => !!person) : [];
  if (named.length === 0) {
    return <div className="wall-week-who"><span className="wall-week-whoone"><FamilyRing size="event" /><span>The whole family</span></span></div>;
  }
  return (
    <div className="wall-week-who">
      {named.map((person) => <span key={person.id} className="wall-week-whoone"><PersonMark shape="event" id={person.id} size="event" /><span>{person.name}</span></span>)}
    </div>
  );
}

function Fact({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <>
      <svg className="wall-week-fico" viewBox="0 0 48 48" aria-hidden="true" focusable="false">{icon}</svg>
      <div><small>{label}</small>{children}</div>
    </>
  );
}

export function WeekEventSheet({ model, data, id, day, now, people, weather, dinner, onClose }: {
  model: WeekModel;
  data: WallCalendarWeek | null;
  id: string;
  day: string;
  now: number;
  people: readonly WallPerson[];
  weather: MapWeather | undefined;
  dinner: GroceryDinner[] | undefined;
  onClose: () => void;
}) {
  const event = model.events.get(id);
  if (!event || !data) return null;
  const activeDay = eventDay(event, day, model.days);
  const facts = eventFacts(event, activeDay, wallToday(now), data.tz, data.work_label, data.feeds);
  const bar = model.bars.find((one) => one.id === id);
  const part = model.timed.flat().find((one) => one.id === id) ?? null;
  const faces: EventFaces = bar?.faces ?? part?.faces ?? eventFaces(event.title, people, event.feed === 'work' ? model.workPerson : null, ownersOf(data, event.id, people));
  const forecast = <DayForecast weather={weather} day={activeDay} now={new Date(now)} on="card" size="line" />;
  const supper = <DayDinner dinner={dinner} day={activeDay} on="card" />;
  return (
    <>
      <button type="button" className="wall-month-scrim" data-week-scrim="" data-no-press="" aria-label="Close this event" tabIndex={-1} onClick={onClose} />
      <section className="wall-week-sheet" role="dialog" aria-modal="true" aria-label={facts.title} data-week-sheet={id}>
        <div className="wall-week-shead">
          <div>
            <div className="wall-week-over">{facts.day}<span className={`wall-week-tag${event.feed === 'work' ? ' is-work' : ''}`} data-cal-color={feedColor(data.feeds, event.feed)}>{facts.calendar}</span></div>
            <h2 className={facts.title.length > 80 ? 'is-longer' : facts.title.length > 40 ? 'is-long' : undefined}>{facts.title}</h2>
          </div>
          <button type="button" className="wall-month-close" data-week-close="" aria-label="Close this event" autoFocus onClick={onClose}>
            <svg className="wall-month-ico" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M12 12l24 24M36 12L12 36" /></svg>
            CLOSE
          </button>
        </div>
        <div className="wall-week-facts">
          <Fact icon={<><circle cx="24" cy="24" r="18" /><path d="M24 13v11l7 5" /></>} label="When">
            {facts.when}{facts.length ? <em> · {facts.length}</em> : null}
          </Fact>
          {facts.where ? (
            <Fact icon={<><path d="M24 43s14-13 14-24a14 14 0 0 0-28 0c0 11 14 24 14 24z" /><circle cx="24" cy="19" r="5" /></>} label="Where"><span className="wall-week-where">{facts.where}</span></Fact>
          ) : null}
          {people.length ? (
            <Fact icon={<><circle cx="17" cy="17" r="7" /><circle cx="33" cy="19" r="6" /><path d="M5 40c0-8 6-13 12-13s12 5 12 13M27 40c0-6 3-10 7-10s9 4 9 10" /></>} label="Who">
              <WhoList faces={faces} people={people} />
            </Fact>
          ) : null}
        </div>
        {forecastFor(weather, activeDay, new Date(now)) || dinnerOn(dinner, activeDay) ? <div className="wall-week-sfoot">{forecast}{supper}</div> : null}
      </section>
    </>
  );
}
