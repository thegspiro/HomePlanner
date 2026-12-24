/**
 * The Daily Burrow on the wall (run ISA wall-kit F5, lane F,
 * release Fa; approved mockup beats-3-daily-burrow.html): when the front page
 * comes up and goes down (front.ts `frontStep`, on a fake clock), what it says
 * (FrontPageView drawn from made-up panels), and how the shell holds it (the
 * mount, the reload rule, the viewer). The test names match the run ISA's Test
 * Strategy probes. Every name, title, dish and photo address is made up.
 */
import { describe, expect, setSystemTime, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalendarDayView, CalendarEvent, CalendarFeed, PensieveSlide, TasksBoard, WallPerson } from '../client/src/api.ts';
import type { WallPanel } from '../client/src/wall/contract.ts';
import { todaysPanel } from '../client/src/wall/home/reader.ts';
import { wallMayReload } from '../client/src/wall/reload-rule.ts';
import { WallFacesProvider } from '../client/src/wall/people/faces.tsx';
import { wallOpenableSlides } from '../client/src/wall/WallPage.tsx';
import { FrontPageView, type FrontPageViewProps } from '../client/src/wall/front/FrontPageView.tsx';
import { FrontPage, READY as FRONT_READY } from '../client/src/wall/front/FrontPage.tsx';
import { LeadPhoto } from '../client/src/wall/front/LeadPhoto.tsx';
import { frontTimerHolds } from '../client/src/wall/front/timers-read.ts';
import { initialTimersState, type TimersState, type WallTimer } from '../client/src/wall/timers/model.ts';
import { TimersShow } from '../client/src/wall/timers/Timers.tsx';
import { installTinyDom, renderCounter, TinyElement } from './fixtures/tiny-dom.ts';
import { timersFront, type TimerFront } from '../client/src/wall/timers/front.ts';
import {
  CLIP_LOAD_MS, CLIP_RETRY_AFTER_MS, CLIP_STALL_MS, clipClock, clipClockMs, clipDrawn, clipMayTry, clipPlays, clipShown, clipStart,
  clipStep, clipWanted, hasPicture, playRefused, refusedClips, type ClipEvent, type ClipState,
} from '../client/src/wall/front/clip.ts';
import {
  AHEAD_MOST, FRONT_IDLE_MS, LEAD_TURN_MS, NO_HOLDS, REST_DEFAULT, agoWords, captionPeople, countWords, dayAhead, frontDrawn, frontEdition,
  frontIssue, frontStart, frontStep, inNightHours, leadCaption, leadHeadline, leadOrder, restHours, type FrontHolds, type FrontState,
} from '../client/src/wall/front/front.ts';
import { REST_DEFAULT as SERVER_REST, restHours as serverRest } from '../server/modules/pensieve/front.ts';
import { wallPeople } from '../server/modules/pensieve/view.ts';
import * as night from '../client/src/screens/wall-settings/NightHoursSection.tsx';
import { WALL_SETTINGS_SECTIONS, wallSettingsPage } from '../client/src/screens/wall-settings/sections.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const FRONT_DIR = 'client/src/wall/front';
const frontFiles = () => readdirSync(join(ROOT, FRONT_DIR)).map((name) => `${FRONT_DIR}/${name}`);

/** 2:30 PM in the house on a made-up Sunday. */
const NOW = new Date('2026-11-22T20:30:00Z');
const DAY = '2026-11-22';
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const clock = (d: Date) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }).format(d);

const PEOPLE: WallPerson[] = [
  { id: 'u-papa', name: 'Papa', names: ['Papa'], face: '/api/panel/m/pensieve/face/u-papa?v=1' },
  { id: 'u-mama', name: 'Mama', names: ['Mama'], face: null },
  { id: 'u-cora', name: 'Cora', names: ['Cora'], face: null },
  { id: 'u-delia', name: 'Delia', names: ['Delia', 'Dee'], face: null },
];
const SLIDES: PensieveSlide[] = [
  { year: 2018, ago: '8 years ago', people: ['Mama', 'Cora', 'Wren'], place: 'Fernhill', src: '/api/panel/m/pensieve/asset/00000000-0000-4000-8000-000000000001/preview' },
  { year: 2020, ago: '6 years ago', people: [], place: null, src: '/api/panel/m/pensieve/asset/00000000-0000-4000-8000-000000000002/preview' },
  { year: 2024, ago: '2 years ago', people: ['Delia'], place: null, src: '/api/panel/m/pensieve/asset/00000000-0000-4000-8000-000000000003/preview' },
];
const FEED: CalendarFeed = { id: 'family', label: 'Family', person: null, state: 'connected', account_email: null, last_synced_at: at(-10).toISOString(), last_error: null, stale: false } as CalendarFeed;
const event = (id: string, title: string, start: number, minutes = 45): CalendarEvent => ({
  id: `family:${id}`, feed: 'family', title, location: null, all_day: false, start: at(start).toISOString(), end: at(start + minutes).toISOString(),
  start_date: null, end_date: null, days: [DAY], start_label: clock(at(start)), end_label: clock(at(start + minutes)),
});
const calendar = (events: CalendarEvent[], extra: Partial<CalendarDayView> = {}): CalendarDayView => ({
  date: DAY, events, pill: { kind: 'unknown', label: 'Dad', until: null, until_label: null, text: '' }, synced_at: at(-10).toISOString(), stale: false, feeds: [FEED], ...extra,
});
const board: TasksBoard = {
  day: DAY, current_part: 'afternoon',
  lists: ['Alma', 'Beatrix', 'Cora', 'Delia', 'Esme', 'Fern'].map((name, index) => ({
    id: `u-${name.toLowerCase()}`, name, glyph: 'x',
    items: Array.from({ length: 4 }, (_, n) => ({ id: `t${index}${n}`, name: 'Sweep', done: index === 2 || n < index % 3 } as never)),
  })),
};
const NOTE = { ink: { strokes: [{ id: 'lineAAAA1', p: [[10, 10], [200, 120]], c: 'blue', w: 2 }] }, updated_at: at(-30).toISOString(), rev: 2 };

function panel(extra: { blocks?: Record<string, unknown>; today?: string } = {}): WallPanel {
  return {
    today: extra.today ?? NOW.toISOString(),
    blocks: {
      calendar: calendar([event('a', 'Lunch out', -150), event('b', "Cora's piano lesson", 60), event('c', 'Delia and Mama swim', 120), event('d', 'Board game evening', 240), event('e', 'Evening walk', 300)],
        { countdowns: [{ id: 'c1', label: 'Lake trip', date: '2026-11-26', days_left: 4, words: '4 days', auto: false }] }),
      grocery: { items: [], dinner: [{ day: DAY, dish: 'Potato soup' }] },
      map: { weather: { now: { condition: 'partlycloudy', temperature: 61.4, unit: '°F', observed_at: at(-20).toISOString(), stale: false }, forecast: [{ day: DAY, condition: 'partlycloudy', high: 64, low: 45 }], forecast_at: at(-25).toISOString() } },
      owlery: { flights: [], broadcasts: [], note: NOTE },
      tasks: board,
      pensieve: { status: 'ok', asOf: at(-60).toISOString(), slides: SLIDES, people: PEOPLE, front: { rest: { ...REST_DEFAULT }, live: [] } },
      ...(extra.blocks ?? {}),
    },
  } as unknown as WallPanel;
}

const LEAD = { shown: { slide: SLIDES[0]!, motion: null }, coming: null };
function draw(props: Partial<FrontPageViewProps> = {}, people: WallPerson[] = PEOPLE): string {
  const view: FrontPageViewProps = { panel: panel(), now: NOW, lost: null, lead: LEAD, timers: [], onOpen: () => {}, ...props };
  return renderToStaticMarkup(createElement(WallFacesProvider, { people, children: createElement(FrontPageView, view) }));
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

/** Run the rules from `state` through the inputs, one second at a time for `seconds`, with `holds`. */
function run(state: FrontState, from: number, seconds: number, holds: FrontHolds = NO_HOLDS): FrontState {
  let next = state;
  for (let s = 1; s <= seconds; s++) next = frontStep(next, { kind: 'tick', at: from + s * 1000, holds });
  return next;
}
const T0 = NOW.getTime();

describe('when it is up', () => {
  test('opens: five minutes with no touch and no voice bring it up, and not a second before', () => {
    expect(FRONT_READY).toBe(true);
    expect(FRONT_IDLE_MS).toBe(300_000);
    const start = frontStart(T0);
    expect(run(start, T0, 299).phase).toBe('board');
    expect(run(start, T0, 300).phase).toBe('front');
    // The shell mounts it on the home board only, with the viewer closed, and it is up from its own clock.
    const shell = source('client/src/wall/WallPage.tsx');
    expect(shell).toContain("{FRONT_PAGE_READY && view === 'home' && !memories");
    expect(shell).toContain('<FrontPage panel={panel} now={now} lost={lost} patActive={pat.active} openPhoto={openMemories} />');
    // Up, it carries its masthead, the date and a lead photograph from this day in an earlier year.
    const html = draw();
    expect(html).toContain('alt="The Daily Burrow"');
    expect(text(html)).toContain('Sunday, November 22, 2026');
    expect(html).toContain(`src="${SLIDES[0]!.src}"`);
    expect(text(html)).toContain('Eight Years Ago Today');
  });

  test('holds off: while Pat is up, a sheet is in use, a timer rings or the night hours run, it never opens; each starts the five minutes over', () => {
    for (const hold of ['pat', 'held', 'ringing', 'night'] as const) {
      const holds = { ...NO_HOLDS, [hold]: true };
      const held = run(frontStart(T0), T0, 3600, holds);
      expect(held.phase, hold).toBe('board');
      // The hold ends at the hour: five more minutes, not at once.
      const after = T0 + 3600_000;
      expect(run(held, after, 299).phase, hold).toBe('board');
      expect(run(held, after, 300).phase, hold).toBe('front');
    }
    // A door, the memories viewer and Zone Mode's takeover (which moves the wall to FAMILY) all leave home,
    // and the shell draws the front page only on home with the viewer closed (asserted in "opens").
    expect(source('client/src/wall/views/auto-view.ts')).toContain('the wall is on FAMILY');
    const page = source(`${FRONT_DIR}/FrontPage.tsx`);
    expect(page).toContain('const held = useWallHeld();');
    expect(page).toContain('ringing: timers.ringing');
    expect(source(`${FRONT_DIR}/timers-read.ts`)).toContain('ringing: view.alarm || view.missed !== null');
  });

  test('night: inside the night hours the front page never opens; 9 PM to 6 AM until a parent sets them', () => {
    expect(REST_DEFAULT).toEqual(SERVER_REST);
    expect(restHours(undefined)).toEqual({ from: '21:00', to: '06:00' });
    expect(restHours({ rest: { from: '25:00', to: '06:00' }, live: [] })).toEqual({ from: '21:00', to: '06:00' });
    const house = (hhmm: string) => new Date(`2026-11-22T${hhmm}:00-06:00`);
    const rest = restHours(undefined);
    for (const [time, dark] of [['20:59', false], ['21:00', true], ['23:59', true], ['00:00', true], ['05:59', true], ['06:00', false], ['14:30', false]] as const) {
      expect(inNightHours(house(time), rest), time).toBe(dark);
    }
    // A daytime stretch a parent might set, not over midnight.
    expect(inNightHours(house('13:00'), { from: '12:30', to: '15:00' })).toBe(true);
    expect(inNightHours(house('15:00'), { from: '12:30', to: '15:00' })).toBe(false);
    // Up when the night begins: it goes down, and stays down all night.
    const up = run(frontStart(T0), T0, 300);
    expect(up.phase).toBe('front');
    expect(run(up, T0 + 300_000, 9 * 3600, { ...NO_HOLDS, night: true }).phase).toBe('board');
    // The parents' page takes 15-minute steps and never lets the two times meet.
    expect(night.READY).toBe(true);
    expect(night.stepRest({ from: '21:00', to: '06:00' }, 'from', 1)).toEqual({ from: '21:15', to: '06:00' });
    expect(night.stepRest({ from: '05:45', to: '06:00' }, 'from', 1)).toEqual({ from: '06:15', to: '06:00' });
    expect(night.stepRest({ from: '00:00', to: '06:00' }, 'from', -1)).toEqual({ from: '23:45', to: '06:00' });
    // A tap sends only the end it moved, so it never sends back the other end from an older read (fix round, digest #14).
    expect(night.stepSent({ from: '21:00', to: '06:00' }, 'from', 1)).toEqual({ from: '21:15' });
    expect(night.stepSent({ from: '21:00', to: '06:00' }, 'to', -1)).toEqual({ to: '05:45' });
    expect(night.restLength({ from: '21:00', to: '06:00' })).toBe('9 hours');
    expect(night.restLength({ from: '21:30', to: '06:00' })).toBe('8 hours 30 minutes');
    expect(() => serverRest('21:00', '21:00')).toThrow();
    expect(WALL_SETTINGS_SECTIONS.find((section) => section.id === 'night')?.ready).toBe(true);
    expect(wallSettingsPage('/wall-settings/night', 'admin')).toBe('night');
    expect(wallSettingsPage('/wall-settings/night', 'member')).toBeNull();
    const page = renderToStaticMarkup(createElement(night.NightHoursView, { page: { rest: { from: '21:00', to: '06:00' }, set: false }, problem: '', busy: false, onStep: () => {}, onBack: () => {} }));
    for (const words of ['Night hours', 'Rests from', '9:00 PM', 'Wakes at', '6:00 AM', 'The newspaper never opens at night.', 'Timers, Pat and the board still work.', '9 hours']) expect(text(page)).toContain(words);
    expect(page.match(/<button/g)?.length).toBe(5);
  });

  test('voice counts: Pat\'s turn ending starts the five minutes over', () => {
    let state = run(frontStart(T0), T0, 200);
    // Pat is up for a minute: held, and the clock restarts from her last instant.
    state = run(state, T0 + 200_000, 60, { ...NO_HOLDS, pat: true });
    const ended = T0 + 260_000;
    expect(run(state, ended, 299).phase).toBe('board');
    expect(run(state, ended, 300).phase).toBe('front');
    // The page tells the rules the hold that just ended, at the moment it ends, not a second later.
    expect(source(`${FRONT_DIR}/FrontPage.tsx`)).toContain('else if (wasHeld.current) dispatch({ kind: \'tick\', at: Date.now(), holds: wasHeld.current });');
  });

  test('stays up: thirty untouched minutes after it opens never take it back to the board', () => {
    const up = run(frontStart(T0), T0, 300);
    expect(run(up, T0 + 300_000, 1800).phase).toBe('front');
  });

  test('one touch: a touch anywhere but the photograph begins taking it down at once and reaches nothing under it; a tap on the photograph opens the viewer', () => {
    const up = run(frontStart(T0), T0, 300);
    const touched = frontStep(up, { kind: 'touch', at: T0 + 400_000, onLead: false });
    expect(touched.phase).toBe('leaving');
    // Still drawn while the finger is down, so the tap lands on the layer; the board is back when it lets go.
    expect(frontDrawn(touched)).toBe(true);
    const gone = frontStep(touched, { kind: 'let-go', at: T0 + 400_100 });
    expect(gone.phase).toBe('board');
    expect(frontDrawn(gone)).toBe(false);
    expect(run(gone, T0 + 400_100, 299).phase).toBe('board');
    // A touch on the photograph leaves the page up (the viewer opens over it, and the shell then unmounts it).
    expect(frontStep(up, { kind: 'touch', at: T0 + 400_000, onLead: true }).phase).toBe('front');
    // The layer: it fades at once (an opacity animation of .15 s, well inside 300 ms; the wall's new CSS transitions nothing), catches the tap, and lets go on it.
    const css = source(`${FRONT_DIR}/wall-front.css`);
    expect(css).toContain('.wall-front[data-front-leaving="true"] { animation: wall-front-out .15s ease-out both; }');
    expect(css).toContain('@keyframes wall-front-out { to { opacity: 0; } }');
    expect(css).toMatch(/\.wall-front-catch \{ position: absolute; inset: 0; z-index: 40; \}/);
    expect(source(`${FRONT_DIR}/FrontPage.tsx`)).toContain('<div className="wall-front-catch" onClick={letGo} onPointerUp={lifted} onPointerCancel={lifted}>');
    // The photograph is one control, wired to the viewer's opener with its own address.
    let opened = '';
    const html = draw({ onOpen: (src) => { opened = src; } });
    expect((html.match(/<button/g) ?? []).length, 'the only control on the page is the photograph').toBe(1);
    expect(html).toContain('data-front-lead=""');
    const lead = source(`${FRONT_DIR}/LeadPhoto.tsx`);
    expect(lead).toContain('onClick={() => onOpen(meant.slide.src)}');
    void opened;
  });

  test('a tap during the page turn opens the photograph the page is turning to, not the one leaving (#16)', () => {
    const entry = (slide: PensieveSlide) => ({ slide, motion: null });
    const tapped: string[] = [];
    const onOpen = (src: string) => { tapped.push(src); };
    const press = (el: ReturnType<typeof LeadPhoto>) => (el.props as { onClick: () => void }).onClick();
    press(LeadPhoto({ shown: entry(SLIDES[0]!), coming: null, onOpen }));
    press(LeadPhoto({ shown: entry(SLIDES[0]!), coming: entry(SLIDES[1]!), onOpen }));
    expect(tapped).toEqual([SLIDES[0]!.src, SLIDES[1]!.src]);
    expect(LeadPhoto({ shown: entry(SLIDES[0]!), coming: entry(SLIDES[2]!), onOpen }).props['aria-label']).toBe('Delia, 2024. Open this photograph in the photo viewer');
  });

  test('keyboard Enter or Space on the focused lead photograph keeps it up to activate onOpen; other keys dismiss the page', async () => {
    const intervals = new Map<number, { run: () => void; ms: number }>();
    const windowListeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
    let next = 1;
    const dom = installTinyDom({
      setInterval: (run: () => void, ms: number) => { intervals.set(next, { run, ms }); return next++; },
      clearInterval: (id: number) => { intervals.delete(id); },
      setTimeout: () => next++,
      clearTimeout: () => {},
      addEventListener: (type: string, fn: (event: unknown) => void) => { windowListeners.push({ type, fn }); },
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        const at = windowListeners.findIndex((item) => item.type === type && item.fn === fn);
        if (at >= 0) windowListeners.splice(at, 1);
      },
    });
    const made = dom.document.createElement.bind(dom.document);
    dom.document.createElement = (tag: string) => {
      const el = made(tag);
      if (tag === 'video') Object.assign(el, { pause() {}, load() {}, play: () => Promise.resolve() });
      return el;
    };
    const opened: string[] = [];
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as never);
      let atNow = T0;
      setSystemTime(new Date(atNow));
      const livePanel = panel({
        blocks: {
          pensieve: {
            status: 'ok',
            asOf: at(-60).toISOString(),
            slides: SLIDES,
            people: PEOPLE,
            front: {
              rest: { ...REST_DEFAULT },
              live: [{ src: SLIDES[0]!.src, motion: '/api/panel/m/pensieve/motion/00000000-0000-4000-8000-000000000001' }],
            },
          },
        },
      });
      const drawPage = () => act(() => {
        root.render(createElement(WallFacesProvider, {
          people: PEOPLE,
          children: createElement(TimersShow, { state: initialTimersState(atNow) },
            createElement(FrontPage, { panel: livePanel, now: NOW, lost: null, patActive: false, openPhoto: (src) => opened.push(src) })),
        }));
      });
      await drawPage();
      atNow += FRONT_IDLE_MS;
      setSystemTime(new Date(atNow));
      const tick = [...intervals.values()].find((entry) => entry.ms === 1_000)!;
      await act(() => { tick.run(); });
      expect(dom.container.findAll('data-front', 'layer')).toHaveLength(1);

      const leadButton = dom.container.findAll('data-front-lead')[0]!;
      // tiny-dom's base closest() returns null; give this button DOM-accurate closest('[data-front-lead]').
      (leadButton as unknown as { closest: (sel: string) => unknown }).closest = (sel: string) => (sel === '[data-front-lead]' ? leadButton : null);
      const catchDiv = dom.container.findAll('class', 'wall-front-catch')[0]!;
      const catchProps = Object.entries(catchDiv).find(([k]) => k.startsWith('__reactProps$'))![1] as { onClick: () => void };
      const btnProps = Object.entries(leadButton).find(([k]) => k.startsWith('__reactProps$'))![1] as { onClick: () => void };
      const fireKey = (key: string, target: unknown) => {
        for (const listener of windowListeners) if (listener.type === 'keydown') listener.fn({ type: 'keydown', key, target });
      };

      for (const key of ['Enter', ' ']) {
        await act(() => {
          fireKey(key, leadButton);
        });
        expect(dom.container.findAll('data-front', 'layer'), `front stays up on ${JSON.stringify(key)}`).toHaveLength(1);
        await act(() => {
          btnProps.onClick();
          catchProps.onClick();
        });
      }
      expect(opened).toEqual([SLIDES[0]!.src, SLIDES[0]!.src]);

      await act(() => {
        fireKey('Escape', leadButton);
      });
      expect(dom.container.findAll('data-front', 'layer')).toHaveLength(0);
      await act(() => { root.unmount(); });
    } finally {
      setSystemTime();
      dom.restore();
    }
  });

  test('comes through: Pat waking, a timer ringing or starting, and Zone Mode each take the front page down at once', () => {
    const up = run(frontStart(T0), T0, 300);
    expect(frontStep(up, { kind: 'tick', at: T0 + 301_000, holds: { ...NO_HOLDS, pat: true } }).phase).toBe('board');
    expect(frontStep(up, { kind: 'tick', at: T0 + 301_000, holds: { ...NO_HOLDS, ringing: true } }).phase).toBe('board');
    expect(frontStep(up, { kind: 'arrival', at: T0 + 301_000 }).phase).toBe('board');
    const page = source(`${FRONT_DIR}/FrontPage.tsx`);
    // Pat and a ring are told at once, not at the next second; a new timer id is an arrival.
    expect(page).toContain('}, [patActive, held, timers.ringing]);');
    expect(page).toContain("dispatch({ kind: 'arrival', at: Date.now() })");
    // Zone Mode's takeover moves the wall to FAMILY, and the shell unmounts the front page off home.
    expect(source('client/src/wall/views/auto-view.ts')).toContain('the wall is on FAMILY');
    // Pat and the timers' cards are drawn after the front page, over it.
    const shell = source('client/src/wall/WallPage.tsx');
    expect(shell.indexOf('<FrontPage ')).toBeLessThan(shell.indexOf('<PatLayer />'));
    expect(shell.indexOf('<FrontPage ')).toBeLessThan(shell.indexOf('<TimersLayer '));
    // The timers' reading: a ring is a ring, the running ones in order.
    // The timers' own read-only view: a timer at zero, and the quiet notice while it stands, each hold the page down.
    const state = initialTimersState(T0);
    expect(frontTimerHolds(timersFront(state))).toEqual({ ringing: false, ids: '' });
    expect(frontTimerHolds(timersFront({ ...state, ringing: { timers: [], startedAt: T0, stopAsked: false, stopOwed: false, heard: true, rungByPage: [] } })).ringing).toBe(true);
    expect(frontTimerHolds({ running: [], alarm: false, missed: { name: 'Pasta timer', when: 'at 2:10 PM' } }).ringing).toBe(true);
    expect(frontTimerHolds(timersFront({ ...state, timers: [{ id: 'a', name: 'pasta', totalSeconds: 60, endsAt: T0 + 60_000 }] })).ids).toBe('a');
  });

  test('new build: the front page is a layer over home, never a view, and takes no hold, so a build reaches the wall while it is up; nothing is kept across a reload', () => {
    // The reload rule answers on home with Pat quiet, no timer and no hold: the front page is none of those.
    expect(wallMayReload('home', { active: false, phase: 'idle' } as never, { holdsReload: false }, false)).toBe(true);
    for (const file of frontFiles()) {
      const code = source(file);
      expect(code, file).not.toMatch(/useWallHold\(|\.hold\(/);
      expect(code, file).not.toMatch(/localStorage|sessionStorage|indexedDB/);
    }
    expect(source('client/src/wall/contract.ts')).toContain("export type WallView =");
    expect(source('client/src/wall/contract.ts')).not.toMatch(/WallView\s*=[^;]*'front'/);
    // After a reload the page starts on the board, from a fresh quiet.
    expect(frontStart(T0)).toEqual({ phase: 'board', quietSince: T0 });
  });

  test('close goes home: closing the viewer opened from the front page shows the home board, and so does the idle return', () => {
    // The shell's viewer closes back to the view it was opened over, which is home; the front page is not a view.
    const shell = source('client/src/wall/WallPage.tsx');
    expect(shell).toContain('const closeMemories = useCallback(() => {\n    viewNow.current = baseNow.current;\n    setMemories(null);');
    // Remounted after the viewer closes, it starts on the board with a fresh quiet: never straight back up.
    expect(frontDrawn(frontStart(T0))).toBe(false);
    expect(source(`${FRONT_DIR}/FrontPage.tsx`)).toContain('useReducer((current: FrontState, input: FrontInput) => frontStep(current, input), Date.now(), frontStart)');
  });
});

describe('the page and a running timer', () => {
  const pasta: WallTimer = { id: 't1', name: 'pasta', totalSeconds: 1_800, endsAt: T0 + 1_200_000 };
  const cookies: WallTimer = { id: 't2', name: 'cookies', totalSeconds: 2_400, endsAt: T0 + 1_500_000 };

  /**
   * The front page in React DOM on the tiny DOM, the wall's own one-second check and the timers' seconds driven by
   * hand on a set clock. The page's element is made once, as the shell makes it between its own clock ticks.
   */
  async function stage(running: WallTimer[], body: (wall: {
    second: (extra?: Partial<TimersState>, timers?: WallTimer[]) => Promise<void>;
    wait: (ms: number) => void;
    up: () => boolean;
    left: () => string[];
    text: () => string;
    counts: () => Readonly<Record<string, number>>;
  }) => Promise<void>, start = T0): Promise<number> {
    const intervals = new Map<number, { run: () => void; ms: number }>();
    let next = 1;
    const dom = installTinyDom({
      setInterval: (run: () => void, ms: number) => { intervals.set(next, { run, ms }); return next++; },
      clearInterval: (id: number) => { intervals.delete(id); },
      setTimeout: () => next++,
      clearTimeout: () => {},
    });
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const counter = renderCounter(dom.container);
      const root = createRoot(dom.container as unknown as HTMLElement);
      const page = createElement(FrontPage, { panel: panel(), now: NOW, lost: null, patActive: false, openPhoto: () => {} });
      let at = start;
      let state: TimersState = { ...initialTimersState(at), timers: running };
      const draw = () => act(() => { root.render(createElement(WallFacesProvider, { people: PEOPLE, children: createElement(TimersShow, { state }, page) })); });
      setSystemTime(new Date(at));
      await draw();
      await body({
        // One second: the clock moves, the timers' view is drawn at it, and the page's own check runs.
        async second(extra = {}, timers = running) {
          at += 1_000;
          setSystemTime(new Date(at));
          state = { ...initialTimersState(at), timers, ...extra };
          await draw();
          const checks = [...intervals.values()].filter((entry) => entry.ms === 1_000);
          expect(checks, 'the page keeps one one-second check').toHaveLength(1);
          await act(() => { checks[0]!.run(); });
        },
        wait(ms) { at += ms; },
        up: () => dom.container.findAll('data-front', 'layer').length === 1,
        left: () => dom.container.findAll('class', 'wall-front-left').map((node) => node.textContent),
        text: () => dom.container.textContent,
        counts: counter.totals,
      });
      const commits = counter.commits();
      await act(() => { root.unmount(); });
      counter.stop();
      return commits;
    } finally {
      setSystemTime();
      dom.restore();
    }
  }

  test('quiet seconds: only STOP PRESS draws again each second; the page draws when a hold changes, and comes down on the alarm', async () => {
    const commits = await stage([pasta, cookies], async (wall) => {
      expect(wall.counts()).toMatchObject({ FrontPage: 1, FrontTimerHoldsGate: 1, FrontPageLayer: 1 });
      expect(wall.up()).toBe(false);
      // Two timers already running when the house goes quiet: five quiet minutes later the page comes up, the
      // soonest timer as STOP PRESS, its words and its clock straight from the view, and how many more.
      wall.wait(300_000);
      await wall.second();
      expect(wall.up()).toBe(true);
      expect(wall.left()).toEqual(['14:59left']);
      expect(wall.text()).toContain('STOP PRESSpasta timer14:59left+1 more');
      const risen = wall.counts();
      expect(risen.FrontPageView).toBe(1);
      expect(risen.StopOrHeadline).toBe(1);

      // Ten seconds of running timers: the gate and STOP PRESS draw each second; the page, its layer and its view never.
      const shown: string[] = [];
      for (let i = 0; i < 10; i++) {
        await wall.second();
        shown.push(wall.left()[0]!);
      }
      const ticked = wall.counts();
      for (const quiet of ['FrontPage', 'FrontPageLayer', 'FrontPageView', 'LeadPhoto', 'Masthead']) expect(ticked[quiet], quiet).toBe(risen[quiet]);
      expect(ticked.FrontTimerHoldsGate).toBe(risen.FrontTimerHoldsGate! + 10);
      expect(ticked.StopOrHeadline).toBe(risen.StopOrHeadline! + 10);
      expect(shown).toEqual(['14:58left', '14:57left', '14:56left', '14:55left', '14:54left', '14:53left', '14:52left', '14:51left', '14:50left', '14:49left']);
      expect(wall.up()).toBe(true);

      // A timer reaches zero: the hold changes, the layer draws for it, and the page comes down at once.
      const ringing = { timers: [pasta], startedAt: T0, stopAsked: false, stopOwed: false, heard: true, rungByPage: [] };
      await wall.second({ ringing });
      expect(wall.up()).toBe(false);
      const rung = wall.counts();
      expect(rung.FrontPageLayer).toBeGreaterThan(ticked.FrontPageLayer!);
      // While it rings, and then while its quiet notice stands, the hold does not change: nothing of the page
      // draws, and five more quiet minutes never bring the page back over the notice.
      for (let i = 0; i < 5; i++) await wall.second({ ringing });
      const missed = { timers: [pasta], alarms: [{ timers: [pasta], startedAt: T0 }] as [{ timers: WallTimer[]; startedAt: number }], until: T0 + 3_600_000 };
      for (let i = 0; i < 5; i++) await wall.second({ missed });
      wall.wait(300_000);
      await wall.second({ missed });
      const held = wall.counts();
      expect(held.FrontPage).toBe(rung.FrontPage);
      expect(held.FrontPageLayer).toBe(rung.FrontPageLayer);
      expect(held.FrontTimerHoldsGate).toBe(rung.FrontTimerHoldsGate! + 11);
      expect(wall.up()).toBe(false);

      // The notice put away: the hold ends, the layer draws for it, and five quiet minutes from then bring the page
      // back, and not a second before.
      await wall.second({}, [cookies]);
      const freed = wall.counts().FrontPageLayer!;
      expect(freed).toBeGreaterThan(held.FrontPageLayer!);
      for (let i = 0; i < 299; i++) await wall.second({}, [cookies]);
      expect(wall.up()).toBe(false);
      await wall.second({}, [cookies]);
      expect(wall.up()).toBe(true);
      expect(wall.text()).toContain('STOP PRESScookies timer');
    });
    // The counter saw every second's commit: it counted something, not nothing.
    expect(commits).toBeGreaterThanOrEqual(320);
  });

  test('the night: its seconds draw nothing, and the five quiet minutes still count from its last second', async () => {
    // 5:58 AM in the house, inside the night hours (9 PM to 6 AM), with no timer and no hold of any other kind.
    const dawn = Date.parse('2026-11-23T11:58:00Z');
    await stage([], async (wall) => {
      const mounted = wall.counts().FrontPageLayer!;
      for (let i = 0; i < 119; i++) await wall.second();
      // 5:59:59: two minutes of night seconds, and the layer never drew for them.
      expect(wall.counts().FrontPageLayer).toBe(mounted);
      expect(wall.up()).toBe(false);
      // 6:00:00 ends the night; the quiet counts from 5:59:59, the night's last second, exactly as before.
      for (let i = 0; i < 299; i++) await wall.second();
      expect(wall.up()).toBe(false);
      await wall.second();
      expect(wall.up()).toBe(true);
    }, dawn);
  });

  test('a new timer comes through: one more running takes the page down at once, as the timers\' own card shows', async () => {
    await stage([pasta], async (wall) => {
      wall.wait(300_000);
      await wall.second();
      expect(wall.up()).toBe(true);
      expect(wall.text()).not.toContain('+1 more');
      const before = wall.counts().FrontPageLayer!;
      await wall.second({}, [pasta, cookies]);
      expect(wall.up()).toBe(false);
      expect(wall.counts().FrontPageLayer!).toBeGreaterThan(before);
    });
  });
});

describe('what it says', () => {
  test('items: the next events with their faces, the weather, the nearest countdown, tonight\'s dinner, the note and the four kids\' rings, each in words', () => {
    const html = draw();
    const words = text(html);
    // The day ahead: only events still to come, next first, at most three, the count in the headline.
    expect(words).toContain('Four More Things Today');
    expect(words).toContain("Cora's piano lesson");
    expect(words).toContain('Delia and Mama swim');
    expect(words).toContain('Board game evening');
    expect(words).not.toContain('Lunch out');
    expect(words).not.toContain('Evening walk');
    expect(html.match(/data-front-event=/g)?.length).toBe(AHEAD_MOST);
    expect(html).toContain('data-front-event="next"');
    expect(words).toContain('next');
    expect(html).toContain('data-event-faces="u-cora"');
    expect(html).toContain('data-event-faces="u-delia u-mama"');
    // The weather, the supper, the countdown, the note.
    expect(words).toContain('61°');
    expect(words).toContain('Partly cloudy');
    expect(words).toContain('High 64° · Low 45°');
    expect(words).toContain('Potato soup');
    expect(html).toContain('data-front-countdown="c1"');
    expect(words).toMatch(/4 days until Lake trip/);
    expect(html).toContain('data-front-item="note"');
    // Six rings, each with a name and a count in words; a finished one says so and wears a tick.
    expect(html.match(/class="wall-front-girl"/g)?.length).toBe(6);
    expect(words).toContain('All done!');
    expect(html).toContain('data-done="true"');
    expect(html).toContain('wall-front-tick');
    // Nothing missing is drawn as an empty item: no dinner, no countdown, no note says so once, in words.
    const bare = text(draw({ panel: panel({ blocks: { grocery: { items: [] }, owlery: { flights: [], broadcasts: [], note: null }, calendar: calendar([]) } }) }));
    expect(bare).toContain('No supper, countdown or note on the board yet');
    expect(bare).toContain('Nothing More on the Calendar Today');
  });

  test('caption: the year and how long ago, who is in it when the library knows, and where', () => {
    expect(leadCaption(SLIDES[0]!, NOW)).toEqual({ who: 'Mama, Cora and Wren', when: 'November 22, 2018 · eight years ago · Fernhill' });
    expect(leadCaption(SLIDES[1]!, NOW)).toEqual({ who: null, when: 'November 22, 2020 · six years ago' });
    expect(leadHeadline(2018, NOW)).toBe('Eight Years Ago Today');
    expect(leadHeadline(2025, NOW)).toBe('One Year Ago Today');
    expect(leadHeadline(2005, NOW)).toBe('Twenty-One Years Ago Today');
    expect(agoWords(2025, NOW)).toBe('a year ago');
    expect(countWords(42)).toBe('forty-two');
    expect(frontIssue(NOW)).toBe('Vol. I · No. 326');
    // Vol. I is 2026, the year the Burrow began; the volume turns on the house's January 1, never UTC's.
    expect(frontIssue(new Date('2026-01-01T06:00:00Z'))).toBe('Vol. I · No. 1'); // midnight, January 1 2026, in the house
    expect(frontIssue(new Date('2027-06-15T17:00:00Z'))).toBe('Vol. II · No. 166');
    expect(frontIssue(new Date('2028-03-01T18:00:00Z'))).toBe('Vol. III · No. 61'); // a leap year counts February 29
    // 11:59 PM on December 31 in the house is already January 1 in UTC: still Vol. I, day 365.
    expect(frontIssue(new Date('2027-01-01T05:59:00Z'))).toBe('Vol. I · No. 365');
    // A minute later the house has turned the year: Vol. II, No. 1.
    expect(frontIssue(new Date('2027-01-01T06:00:00Z'))).toBe('Vol. II · No. 1');
    // 7 PM on December 31 in the house: Vol. I, though a UTC reader would see January 1.
    expect(frontIssue(new Date('2027-01-01T01:00:00Z'))).toBe('Vol. I · No. 365');
    // The rendered dateline carries the same words.
    expect(text(draw())).toContain('Vol. I · No. 326');
    expect(frontEdition(NOW)).toBe('Afternoon');
    expect(frontEdition(new Date('2026-11-22T15:00:00Z'))).toBe('Morning');
    expect(frontEdition(new Date('2026-11-23T00:30:00Z'))).toBe('Evening');
    // The family in it wear their faces; someone outside the family is named, never given a ring.
    expect(captionPeople(SLIDES[0]!, PEOPLE).map((person) => person.id)).toEqual(['u-mama', 'u-cora']);
    expect(captionPeople(SLIDES[2]!, PEOPLE).map((person) => person.id)).toEqual(['u-delia']);
    const words = text(draw());
    expect(words).toContain('Mama, Cora and Wren');
    expect(words).toContain('November 22, 2018 · eight years ago · Fernhill');
  });

  test('names: the caption is the Pensieve\'s own names, and the wall\'s one name rule gives an outsider her first name only', () => {
    const names = new Map([['p-mama', 'Mama']]);
    const item = { people: [{ id: 'p-mama', name: 'Mama Testfamily' }, { id: 'p-wren', name: 'Wren Q. Outsider' }] } as never;
    expect(wallPeople(item, names)).toEqual(['Mama', 'Wren']);
    // The front page adds no name of its own: what it prints is the slide's list, and nothing reads another name source.
    const code = frontFiles().map(source).join('\n');
    expect(code).not.toMatch(/immichName|\/api\/m\/pensieve\/people|pensieve_people/);
    expect(source(`${FRONT_DIR}/front.ts`)).toContain('const who = slide.people.length ? inWords(slide.people) : null;');
  });

  test('stays current: the lead turns on its interval, through today\'s playable Live Photos first, and the items are the panel the board reads', () => {
    expect(LEAD_TURN_MS).toBeLessThanOrEqual(60_000);
    // No Live Photo to play: today's own photos as stills (Gabriel, 2026-12-24), and `library` stays out while today has any.
    const other = { year: 2021, ago: '5 years ago', people: [], place: null, src: '/api/panel/m/pensieve/asset/00000000-0000-4000-8000-000000000077/preview', taken: '2021-07-04' };
    expect(leadOrder(SLIDES, { rest: { ...REST_DEFAULT }, live: [], library: [other] })).toEqual(SLIDES.map((slide) => ({ slide, motion: null })));
    expect(leadOrder([], undefined)).toEqual([]);
    // No photo of today at all: the library's, each with the date it was taken; never an address off the panel.
    const { taken, ...otherSlide } = other;
    expect(leadOrder([], { rest: { ...REST_DEFAULT }, live: [], library: [other, { ...other, src: 'https://evil.example/photo.jpg' }] })).toEqual([{ slide: otherSlide, motion: null, taken }]);
    // A still that would not load is left out until its cooldown ends.
    refusedClips.set(SLIDES[0]!.src, T0);
    try {
      expect(leadOrder(SLIDES, undefined, { now: T0 + 1_000 }).map((entry) => entry.slide.src)).toEqual(SLIDES.slice(1).map((slide) => slide.src));
    } finally {
      refusedClips.delete(SLIDES[0]!.src);
    }
    // Partial front.live returns only those Live Photos and zero stills.
    const live = leadOrder(SLIDES, { rest: { ...REST_DEFAULT }, live: [{ src: SLIDES[2]!.src, motion: '/api/panel/m/pensieve/motion/x' }] });
    expect(live.map((entry) => entry.slide.src)).toEqual([SLIDES[2]!.src]);
    // A Live Photo carrying its own slide outside `SLIDES` is included; non-panel URLs are rejected.
    const extraSlide: PensieveSlide = {
      year: 2017,
      ago: '9 years ago',
      people: ['Papa'],
      place: 'Porch',
      src: '/api/panel/m/pensieve/asset/00000000-0000-4000-8000-000000000099/preview',
    };
    const badSlide: PensieveSlide = {
      year: 2016,
      ago: '10 years ago',
      people: [],
      place: null,
      src: 'https://evil.example/photo.jpg',
    };
    const withExtra = leadOrder(SLIDES, {
      rest: { ...REST_DEFAULT },
      live: [
        { src: SLIDES[0]!.src, motion: '/api/panel/m/pensieve/motion/one' },
        { src: extraSlide.src, motion: '/api/panel/m/pensieve/motion/extra', slide: extraSlide },
        { src: badSlide.src, motion: '/api/panel/m/pensieve/motion/bad', slide: badSlide },
      ],
    });
    expect(withExtra.map((entry) => entry.slide.src)).toEqual([SLIDES[0]!.src, extraSlide.src]);
    // A clip in refusedClips cooldown is excluded; reducedMotion excludes all clips.
    refusedClips.set('/api/panel/m/pensieve/motion/one', T0);
    try {
      const afterRefusal = leadOrder(SLIDES, {
        rest: { ...REST_DEFAULT },
        live: [
          { src: SLIDES[0]!.src, motion: '/api/panel/m/pensieve/motion/one' },
          { src: extraSlide.src, motion: '/api/panel/m/pensieve/motion/extra', slide: extraSlide },
        ],
      }, { now: T0 + 1_000 });
      expect(afterRefusal.map((entry) => entry.slide.src)).toEqual([extraSlide.src]);
    } finally {
      refusedClips.delete('/api/panel/m/pensieve/motion/one');
    }
    // The page reads the shell's panel prop, which the board's reader refreshes every 45 s; LeadClip handles reduced-motion suppression.
    const page = source(`${FRONT_DIR}/FrontPage.tsx`);
    expect(page).toContain('leadOrder(wallSlides(panel?.blocks.pensieve), panel?.blocks.pensieve?.front)');
    expect(source('client/src/wall/home/reader.ts')).toMatch(/PANEL_POLL_MS = 45_000/);
    // Mid-turn, both prints are drawn and the old one is the control until it has turned.
    const turning = draw({ lead: { shown: { slide: SLIDES[0]!, motion: null }, coming: { slide: SLIDES[1]!, motion: null } } });
    expect(turning).toContain('data-turning="true"');
    expect(turning).toContain(`src="${SLIDES[1]!.src}"`);
  });

  test('still-only day: opens with the day\'s news and today\'s first photo as a still', async () => {
    const intervals = new Map<number, { run: () => void; ms: number }>();
    let next = 1;
    const dom = installTinyDom({
      setInterval: (run: () => void, ms: number) => { intervals.set(next, { run, ms }); return next++; },
      clearInterval: (id: number) => { intervals.delete(id); },
      setTimeout: () => next++,
      clearTimeout: () => {},
    });
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as never);
      let atNow = T0;
      setSystemTime(new Date(atNow));
      await act(() => {
        root.render(createElement(WallFacesProvider, {
          people: PEOPLE,
          children: createElement(TimersShow, { state: initialTimersState(atNow) },
            createElement(FrontPage, { panel: panel(), now: NOW, lost: null, patActive: false, openPhoto: () => {} })),
        }));
      });
      atNow += FRONT_IDLE_MS;
      setSystemTime(new Date(atNow));
      const tick = [...intervals.values()].find((entry) => entry.ms === 1_000)!;
      await act(() => { tick.run(); });
      expect(dom.container.findAll('data-front', 'layer')).toHaveLength(1);
      expect(dom.container.findAll('data-front-nophoto')).toHaveLength(0);
      expect(dom.container.findAll('data-front-lead')).toHaveLength(1);
      expect(dom.container.findAll('data-front-motion', 'still')).toHaveLength(1);
      const photoImgs = dom.container.findAll('src').filter((el) => el.tagName.toLowerCase() === 'img' && (el.getAttribute('src') ?? '').includes('/pensieve/asset/'));
      expect(photoImgs.map((img) => img.getAttribute('src'))).toEqual([SLIDES[0]!.src]);
      // The day's news is still printed.
      expect(dom.container.textContent).toContain("Cora's piano lesson");
      await act(() => { root.unmount(); });
    } finally {
      setSystemTime();
      dom.restore();
    }
  });

  test('a photo from another day says its own date, never "today", and is no control: the viewer holds only this day', () => {
    const slide: PensieveSlide = { year: 2021, ago: '5 years ago', people: ['Papa'], place: 'Porch', src: '/api/panel/m/pensieve/asset/00000000-0000-4000-8000-000000000077/preview' };
    const html = draw({ lead: { shown: { slide, motion: null, taken: '2021-07-04' }, coming: null } });
    expect(html).toContain('From the Family Album');
    expect(html).toContain('July 4, 2021 · five years ago · Porch');
    expect(html).toContain('No photos from this day in earlier years');
    expect(html).not.toContain('Years Ago Today');
    expect(html).toContain('data-front-library=""');
    expect(html).not.toContain('data-front-lead');
    expect(html).not.toContain('data-photo-open');
    // With nothing at all the page says so.
    expect(draw({ lead: null })).toContain('No Photos Today');
  });

  test('failed Live Photo clips are dropped immediately until none remain, then today\'s photos show as stills', async () => {
    const intervals = new Map<number, { run: () => void; ms: number }>();
    let next = 1;
    class TestVideo extends TinyElement {
      muted = false;
      defaultMuted = false;
      volume = 1;
      disableRemotePlayback = false;
      disablePictureInPicture = false;
      pause() {}
      load() {}
      play() { return Promise.resolve(); }
      fire(type: string) {
        for (const { type: kind, fn } of [...this.listeners]) {
          if (kind === type) (fn as (event: unknown) => void)({ type, target: this, currentTarget: this, timeStamp: 0, bubbles: false, preventDefault() {}, stopPropagation() {} });
        }
      }
    }
    const videos: TestVideo[] = [];
    const dom = installTinyDom({
      setInterval: (run: () => void, ms: number) => { intervals.set(next, { run, ms }); return next++; },
      clearInterval: (id: number) => { intervals.delete(id); },
      setTimeout: () => next++,
      clearTimeout: () => {},
    });
    const made = dom.document.createElement.bind(dom.document);
    dom.document.createElement = (tag: string) => {
      if (tag !== 'video') return made(tag);
      const video = new TestVideo('video', dom.document);
      videos.push(video);
      return video;
    };
    const clipOne = '/api/panel/m/pensieve/motion/00000000-0000-4000-8000-000000000001';
    const clipTwo = '/api/panel/m/pensieve/motion/00000000-0000-4000-8000-000000000002';
    const twoLivePanel = panel({
      blocks: {
        pensieve: {
          status: 'ok',
          asOf: at(-60).toISOString(),
          slides: SLIDES,
          people: PEOPLE,
          front: {
            rest: { ...REST_DEFAULT },
            live: [
              { src: SLIDES[0]!.src, motion: clipOne },
              { src: SLIDES[1]!.src, motion: clipTwo },
            ],
          },
        },
      },
    });
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as never);
      let atNow = T0;
      setSystemTime(new Date(atNow));
      await act(() => {
        root.render(createElement(WallFacesProvider, {
          people: PEOPLE,
          children: createElement(TimersShow, { state: initialTimersState(atNow) },
            createElement(FrontPage, { panel: twoLivePanel, now: NOW, lost: null, patActive: false, openPhoto: () => {} })),
        }));
      });
      atNow += FRONT_IDLE_MS;
      setSystemTime(new Date(atNow));
      const tick = [...intervals.values()].find((entry) => entry.ms === 1_000)!;
      await act(() => { tick.run(); });
      expect(dom.container.findAll('data-front-lead')).toHaveLength(1);
      expect(videos[videos.length - 1]!.getAttribute('src')).toBe(clipOne);

      // First clip fails: FrontPage immediately drops it and shows the second Live Photo.
      await act(() => { videos[videos.length - 1]!.fire('error'); });
      expect(refusedClips.has(clipOne)).toBe(true);
      expect(dom.container.findAll('data-front-lead')).toHaveLength(1);
      expect(videos[videos.length - 1]!.getAttribute('src')).toBe(clipTwo);

      // Second clip also fails: FrontPage drops it and shows today's first photo as a still.
      await act(() => { videos[videos.length - 1]!.fire('error'); });
      expect(refusedClips.has(clipTwo)).toBe(true);
      expect(dom.container.findAll('data-front-lead')).toHaveLength(1);
      expect(dom.container.findAll('data-front-motion', 'still')).toHaveLength(1);
      expect(dom.container.findAll('data-front-nophoto')).toHaveLength(0);

      await act(() => { root.unmount(); });
    } finally {
      refusedClips.delete(clipOne);
      refusedClips.delete(clipTwo);
      setSystemTime();
      dom.restore();
    }
  });

  test('newly encoded Live Photo arriving earlier in front.live keeps the currently shown Live Photo steady without jumping', async () => {
    const intervals = new Map<number, { run: () => void; ms: number }>();
    let next = 1;
    class TestVideo extends TinyElement {
      muted = false;
      defaultMuted = false;
      volume = 1;
      disableRemotePlayback = false;
      disablePictureInPicture = false;
      pause() {}
      load() {}
      play() { return Promise.resolve(); }
    }
    const dom = installTinyDom({
      setInterval: (run: () => void, ms: number) => { intervals.set(next, { run, ms }); return next++; },
      clearInterval: (id: number) => { intervals.delete(id); },
      setTimeout: () => next++,
      clearTimeout: () => {},
    });
    const made = dom.document.createElement.bind(dom.document);
    dom.document.createElement = (tag: string) => (tag === 'video' ? new TestVideo('video', dom.document) : made(tag));
    const clipOne = '/api/panel/m/pensieve/motion/00000000-0000-4000-8000-000000000001';
    const clipTwo = '/api/panel/m/pensieve/motion/00000000-0000-4000-8000-000000000002';
    const makePanel = (live: { src: string; motion: string }[]) => panel({
      blocks: {
        pensieve: {
          status: 'ok',
          asOf: at(-60).toISOString(),
          slides: SLIDES,
          people: PEOPLE,
          front: { rest: { ...REST_DEFAULT }, live },
        },
      },
    });
    try {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const root = createRoot(dom.container as never);
      let atNow = T0;
      setSystemTime(new Date(atNow));
      await act(() => {
        root.render(createElement(WallFacesProvider, {
          people: PEOPLE,
          children: createElement(TimersShow, { state: initialTimersState(atNow) },
            createElement(FrontPage, { panel: makePanel([{ src: SLIDES[1]!.src, motion: clipTwo }]), now: NOW, lost: null, patActive: false, openPhoto: () => {} })),
        }));
      });
      atNow += FRONT_IDLE_MS;
      setSystemTime(new Date(atNow));
      const tick = [...intervals.values()].find((entry) => entry.ms === 1_000)!;
      await act(() => { tick.run(); });
      const shownImg = () => dom.container.findAll('src').find((el) => el.tagName.toLowerCase() === 'img' && (el.getAttribute('src') ?? '').includes('/pensieve/asset/'))?.getAttribute('src');
      expect(shownImg()).toBe(SLIDES[1]!.src);

      // Next panel poll brings an earlier-ranked clip at index 0; SLIDES[1] stays on screen until the next turn.
      await act(() => {
        root.render(createElement(WallFacesProvider, {
          people: PEOPLE,
          children: createElement(TimersShow, { state: initialTimersState(atNow) },
            createElement(FrontPage, { panel: makePanel([{ src: SLIDES[0]!.src, motion: clipOne }, { src: SLIDES[1]!.src, motion: clipTwo }]), now: NOW, lost: null, patActive: false, openPhoto: () => {} })),
        }));
      });
      expect(shownImg()).toBe(SLIDES[1]!.src);
      await act(() => { root.unmount(); });
    } finally {
      setSystemTime();
      dom.restore();
    }
  });

  test('wallOpenableSlides includes extra front.live slides and rejects non-panel URLs', () => {
    const extraSlide: PensieveSlide = {
      year: 2017,
      ago: '9 years ago',
      people: ['Papa'],
      place: 'Porch',
      src: '/api/panel/m/pensieve/asset/00000000-0000-4000-8000-000000000099/preview',
    };
    const badSlide: PensieveSlide = {
      year: 2016,
      ago: '10 years ago',
      people: [],
      place: null,
      src: 'https://evil.example/photo.jpg',
    };
    const openable = wallOpenableSlides({
      status: 'ok',
      asOf: at(-60).toISOString(),
      slides: SLIDES,
      front: {
        rest: { ...REST_DEFAULT },
        live: [
          { src: SLIDES[0]!.src, motion: '/api/panel/m/pensieve/motion/one', slide: SLIDES[0]! },
          { src: extraSlide.src, motion: '/api/panel/m/pensieve/motion/extra', slide: extraSlide },
          { src: badSlide.src, motion: '/api/panel/m/pensieve/motion/bad', slide: badSlide },
          { src: '/api/panel/m/pensieve/asset/mismatch/preview', motion: '/api/panel/m/pensieve/motion/m', slide: extraSlide },
        ],
      },
    });
    expect(openable.map((slide) => slide.src)).toEqual([...SLIDES.map((s) => s.src), extraSlide.src]);
  });

  // The lead photograph's moving half (ISC-41, ISC-42, ISC-50, ISC-114): every clip address is made up.
  const MOTION = '/api/panel/m/pensieve/motion/made-up-clip-one';
  const MOTION_TWO = '/api/panel/m/pensieve/motion/made-up-clip-two';
  const liveLead = (extra: Partial<{ coming: { slide: PensieveSlide; motion: string | null } }> = {}) => ({ shown: { slide: SLIDES[0]!, motion: MOTION }, coming: null, ...extra });
  /** A look at the element that reports a real picture, the size the server's clips are made at. */
  const PICTURE: ClipEvent = { kind: 'frame', width: 1920, height: 1440 };
  const steps = (state: ClipState, ...events: ClipEvent[]) => events.reduce(clipStep, state);
  const PHASES: ClipState['phase'][] = ['loading', 'starting', 'playing', 'failed'];
  const every = (held: boolean) => PHASES.map((phase) => ({ phase, held }));
  /** The one `<video ...>` tag in the markup. */
  const videoTag = (html: string) => {
    const tags = html.match(/<video\b[^>]*>/g) ?? [];
    expect(tags.length, 'exactly one clip element').toBe(1);
    return tags[0]!;
  };

  test('moves: a Live Photo plays silently on and on with no rest, no fade and no end; a still drifts as before; neither is frozen', () => {
    // Alex 2026-11-24: "a continuous loop, just like Harry Potter, where they're constantly moving".
    // On made-up events: loading unseen, starting unseen, shown only on its first frame, then playing with no clock.
    let state = clipStart(false);
    expect(state.phase).toBe('loading');
    state = clipStep(state, { kind: 'ready' });
    expect([state.phase, clipPlays(state), clipShown(state)]).toEqual(['starting', true, false]);
    state = clipStep(state, PICTURE);
    expect([state.phase, clipPlays(state), clipShown(state), clipClock(state), clipClockMs(state)]).toEqual(['playing', true, true, null, null]);
    // Every look after its first frame keeps it playing and shown: nothing in the rules ends it.
    for (let look = 0; look < 300; look++) state = clipStep(state, PICTURE);
    expect([state.phase, clipShown(state), clipClock(state)]).toEqual(['playing', true, null]);
    // The element loops, no rest clock exists, and nothing listens for an end.
    const lead = source(`${FRONT_DIR}/LeadPhoto.tsx`);
    expect(lead).not.toMatch(/onEnded|currentTime = 0|rest-over/);
    expect(source(`${FRONT_DIR}/clip.ts`)).not.toMatch(/CLIP_REST_MS|'resting'|fading/);
    // Drawn: the clip sits in the same plate as the still, inside the same drift, so the whole photograph moves.
    const html = draw({ lead: liveLead() });
    expect(html).toContain('data-front-motion="live"');
    expect(html).toMatch(/<span class="wall-front-drift" data-front-motion="live"><span class="wall-front-plate"><img src="[^"]+" alt="" draggable="false"\/><video\b/);
    const tag = videoTag(html);
    expect(tag).toContain(`src="${MOTION}"`);
    expect(tag).toContain('class="wall-front-clip"');
    expect(tag).toContain('data-front-clip=""');
    expect(tag).toContain('data-front-clip-phase="loading"');
    expect(tag).toMatch(/\bloop=""/);
    // The drift runs under both, never paused: the still drifts, and so does the clip over it.
    const css = source(`${FRONT_DIR}/wall-front.css`);
    expect(css).toContain('.wall-front-drift { position: absolute; inset: -2%; animation: wall-front-drift 26s ease-in-out infinite alternate; }');
    expect(css).toMatch(/@keyframes wall-front-drift \{ from \{ transform: [^}]+\} to \{ transform: [^}]+\} \}/);
    expect(css).not.toMatch(/animation-play-state/);
    // A still draws no clip and drifts as before.
    const still = draw();
    expect(still).toContain('data-front-motion="still"');
    expect(still).not.toMatch(/<video|<audio/);
  });

  test('moves with no black frame: the still is always under the clip, the clip shows only on a presented frame, and an error, a stall or a 404 leaves the still drifting with no words and no retry', () => {
    // Shown only while playing, held or not: loading, starting and failed all leave the still in view.
    for (const state of [...every(false), ...every(true)]) expect(clipShown(state), `${state.phase} held=${state.held}`).toBe(state.phase === 'playing');
    // The clip is drawn transparent and comes in only on its playing frame; the still under it is a plain picture.
    const css = source(`${FRONT_DIR}/wall-front.css`);
    expect(css).toMatch(/\.wall-front-clip \{[^}]*opacity: 0;[^}]*\}/);
    expect(css).toContain('.wall-front-clip[data-front-clip-phase="playing"] { opacity: 1; animation: wall-front-clip-in .35s ease both; }');
    // It never fades back to the still once shown: it loops on, so no fade-out rule is drawn.
    expect(css).not.toMatch(/wall-front-clip-out|data-front-fading/);
    expect(css).toMatch(/\.wall-front-clip \{[^}]*object-fit: cover; object-position: 50% 30%;[^}]*\}/);
    expect(css).toContain('.wall-front-plate img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 50% 30%; }');
    // The look is taken on each frame the screen presents (requestVideoFrameCallback) and as it plays, and only a
    // real picture counts: on the Pi a clip it cannot decode plays on at 0 by 0 with no error event, so it stays
    // unseen in `starting` and its deadline gives it up, the still drifting on.
    const lead = source(`${FRONT_DIR}/LeadPhoto.tsx`);
    expect(lead).toContain('requestVideoFrameCallback');
    expect(lead).toContain("step({ kind: 'frame', width: element.videoWidth, height: element.videoHeight })");
    for (const blank of [[0, 0], [1920, 0], [0, 1440]] as const) {
      const looked = steps(clipStart(false), { kind: 'ready' }, { kind: 'frame', width: blank[0], height: blank[1] });
      expect([looked.phase, clipShown(looked)], `${blank}`).toEqual(['starting', false]);
      expect(clipStep(looked, { kind: 'timeout' }).phase).toBe('failed');
    }
    expect(hasPicture(1920, 1440)).toBe(true);
    expect(hasPicture(0, 0)).toBe(false);
    // An error from anywhere fails it for good: the element goes, the still stays, and no event brings it back.
    for (const phase of PHASES.filter((p) => p !== 'failed')) {
      const failed = clipStep({ phase, held: false }, { kind: 'error' });
      expect([failed.phase, clipDrawn(failed), clipPlays(failed), clipClock(failed)], phase).toEqual(['failed', false, false, null]);
      for (const event of [{ kind: 'ready' }, PICTURE, { kind: 'rest-over' }, { kind: 'timeout' }, { kind: 'hold', held: true }, { kind: 'stall' }] as ClipEvent[]) {
        expect(clipStep(failed, event), `${phase} then ${event.kind}`).toBe(failed);
      }
    }
    // A stall: never loading through, or no frame after asking it to play, gives up on its deadline.
    expect(clipClockMs(clipStart(false))).toBe(CLIP_LOAD_MS);
    expect(clipStep(clipStart(false), { kind: 'timeout' }).phase).toBe('failed');
    const asked = steps(clipStart(false), { kind: 'ready' });
    expect(clipClockMs(asked)).toBe(CLIP_STALL_MS);
    expect(clipStep(asked, { kind: 'timeout' }).phase).toBe('failed');
    // A stall mid-play drops back to the still at once and waits for its next frame, on the same deadline.
    const stalled = steps(asked, PICTURE, { kind: 'stall' });
    expect([stalled.phase, clipShown(stalled), clipClockMs(stalled)]).toEqual(['starting', false, CLIP_STALL_MS]);
    expect(clipStep(stalled, PICTURE).phase).toBe('playing');
    // A late deadline never fails a clip that is playing.
    expect(clipStep({ phase: 'playing', held: false }, { kind: 'timeout' }).phase).toBe('playing');
    // Being paused before it began is no failure; a refusal for any other reason is.
    expect(playRefused('AbortError')).toBe(false);
    expect(playRefused('NotAllowedError')).toBe(true);
    expect(playRefused('NotSupportedError')).toBe(true);
    // No retry storm: an address that failed is not asked again on this load for ten minutes, then once more.
    expect(clipMayTry(undefined, T0)).toBe(true);
    expect(clipMayTry(T0, T0 + 60_000)).toBe(false);
    expect(clipMayTry(T0, T0 + CLIP_RETRY_AFTER_MS - 1)).toBe(false);
    expect(clipMayTry(T0, T0 + CLIP_RETRY_AFTER_MS)).toBe(true);
    expect(CLIP_RETRY_AFTER_MS).toBeGreaterThanOrEqual(5 * 60_000);
    expect(lead).toContain('if (state.phase === \'failed\') refusedClips.set(src, Date.now());');
    refusedClips.set(MOTION, Date.now());
    try {
      const refused = draw({ lead: liveLead() });
      expect(refused).not.toMatch(/<video/);
      expect(refused).toContain('data-front-motion="live"');
      expect(refused).toContain(`src="${SLIDES[0]!.src}"`);
    } finally {
      refusedClips.delete(MOTION);
    }
    // No words: a failed clip says nothing, the caption and headline are the still's.
    expect(text(draw({ lead: liveLead() }))).toBe(text(draw()));
    // A page turn: the coming print draws its still only (it starts its clip once it is on top), the leaving one
    // holds its frame where it is, so nothing flashes; and the tap still opens the one coming in.
    const turning = draw({ lead: liveLead({ coming: { slide: SLIDES[1]!, motion: MOTION_TWO } }) });
    const tag = videoTag(turning);
    expect(tag).toContain(`src="${MOTION}"`);
    expect(tag).toContain('data-front-held="true"');
    expect(turning.indexOf('wall-front-page-under')).toBeLessThan(turning.indexOf('wall-front-page-top'));
    expect(turning.indexOf('<video')).toBeGreaterThan(turning.indexOf('wall-front-page-top'));
    expect(turning).not.toContain(MOTION_TWO);
    const tapped: string[] = [];
    (LeadPhoto({ shown: { slide: SLIDES[0]!, motion: MOTION }, coming: { slide: SLIDES[1]!, motion: MOTION_TWO }, onOpen: (src) => { tapped.push(src); } }).props as { onClick: () => void }).onClick();
    expect(tapped).toEqual([SLIDES[1]!.src]);
  });

  test('silent: every media element the front page draws is muted in markup and by property, with no controls, no picture-in-picture, no download or remote playback, no focus and no pointer', () => {
    const html = draw({ lead: liveLead() });
    const tag = videoTag(html);
    expect(tag).toContain('muted=""');
    expect(tag).not.toMatch(/\bcontrols(=|\s|>)/);
    expect(tag).not.toMatch(/autoplay/i);
    expect(tag).toMatch(/disablePictureInPicture=""/i);
    expect(tag).toMatch(/disableRemotePlayback=""/i);
    expect(tag).toContain('controlsList="nodownload nofullscreen noremoteplayback"');
    expect(tag).toContain('tabindex="-1"');
    expect(tag).toContain('aria-hidden="true"');
    // The photograph is still the page's one control, and the clip takes no pointer: every tap reaches the button.
    expect((html.match(/<button/g) ?? []).length).toBe(1);
    expect(source(`${FRONT_DIR}/wall-front.css`)).toMatch(/\.wall-front-clip \{[^}]*pointer-events: none;[^}]*\}/);
    // By property too, before it can load: React sets `muted` only as a property, so the element is silenced by hand.
    const lead = source(`${FRONT_DIR}/LeadPhoto.tsx`);
    for (const line of ['film.defaultMuted = true;', 'film.muted = true;', 'film.volume = 0;', 'film.disableRemotePlayback = true;', 'film.disablePictureInPicture = true;']) expect(lead).toContain(line);
    // The sweep: no sound element, no `new Audio`, and every video in the front page's files muted and without controls.
    const files = frontFiles();
    expect(files.length, 'the front page corpus is not empty').toBeGreaterThan(4);
    let videos = 0;
    for (const file of files) {
      const code = source(file);
      expect(code, file).not.toMatch(/<audio\b|new Audio\(|autoPlay|\bcontrols[=\s>]|\.muted = false|\.volume = (?!0;)/);
      for (const tag of code.match(/<video\b[\s\S]*?\/>/g) ?? []) {
        videos++;
        expect(tag, file).toMatch(/\smuted\s/);
        expect(tag, file).toMatch(/\sdisablePictureInPicture\s/);
        expect(tag, file).toMatch(/\sdisableRemotePlayback\s/);
        expect(tag, file).toMatch(/\stabIndex=\{-1\}\s/);
        expect(tag, file).toMatch(/\saria-hidden="true"\s/);
        expect(tag, file).toMatch(/\sref=\{attach\}\s/);
      }
      if (/\.play\(\)/.test(code)) expect(file).toBe(`${FRONT_DIR}/LeadPhoto.tsx`);
    }
    expect(videos, 'the sweep found the clip').toBe(1);
  });

  test('holds still while Pat is up and goes on after; with reduced motion no clip plays at all', () => {
    // Pat up mid-play: it pauses where it is and keeps its frame on screen; no clock runs, so it never times out.
    const playing = steps(clipStart(false), { kind: 'ready' }, PICTURE);
    const held = clipStep(playing, { kind: 'hold', held: true });
    expect([held.phase, clipPlays(held), clipShown(held), clipClock(held)]).toEqual(['playing', false, true, null]);
    expect(clipStep(held, { kind: 'timeout' })).toBe(held);
    // She is gone: it plays on from that frame.
    const after = clipStep(held, { kind: 'hold', held: false });
    expect([after.phase, clipPlays(after), clipShown(after)]).toEqual(['playing', true, true]);
    // Up before its first frame: it stays the still and is not given up on while held.
    const startHeld = steps(clipStart(true), { kind: 'ready' });
    expect([startHeld.phase, clipPlays(startHeld), clipShown(startHeld), clipClock(startHeld)]).toEqual(['starting', false, false, null]);
    // Held while still loading: no load clock runs either, so Pat pausing during load never fails it.
    const loadingHeld = clipStart(true);
    expect([clipClock(loadingHeld), clipClockMs(loadingHeld)]).toEqual([null, null]);
    expect(clipStep(loadingHeld, { kind: 'timeout' })).toBe(loadingHeld);
    // The layer hands Pat down to the photograph; the drawn clip says it is held.
    expect(source(`${FRONT_DIR}/FrontPage.tsx`)).toContain('motionHeld={patActive}');
    expect(source(`${FRONT_DIR}/FrontPageView.tsx`)).toContain('<LeadPhoto shown={lead.shown} coming={lead.coming} held={motionHeld} onOpen={onOpen} onClipFailed={onClipFailed} />');
    expect(videoTag(draw({ lead: liveLead(), motionHeld: true }))).toContain('data-front-held="true"');
    expect(videoTag(draw({ lead: liveLead() }))).not.toContain('data-front-held');
    // Reduced motion: no clip at all, read live from the system's setting.
    expect(clipWanted(MOTION, true)).toBe(false);
    expect(clipWanted(MOTION, false)).toBe(true);
    expect(clipWanted(null, false)).toBe(false);
    const lead = source(`${FRONT_DIR}/LeadPhoto.tsx`);
    expect(lead).toContain("const REDUCED = '(prefers-reduced-motion: reduce)';");
    expect(lead).toContain('if (!clipWanted(src, reduced) || !mayTry) return null;');
  });

  test('a still-only day draws exactly the markup it drew before motion, resting and mid-turn', () => {
    const one = SLIDES[0]!.src;
    const two = SLIDES[1]!.src;
    const plate = (src: string) => `<span class="wall-front-drift" data-front-motion="still"><span class="wall-front-plate"><img src="${src}" alt="" draggable="false"/></span></span>`;
    const resting = renderToStaticMarkup(createElement(LeadPhoto, { shown: { slide: SLIDES[0]!, motion: null }, coming: null, onOpen: () => {} }));
    expect(resting).toBe(`<link rel="preload" as="image" href="${one}"/><button type="button" class="wall-front-lead" data-front-lead="" data-photo-open="" aria-label="Mama, Cora, Wren, 2018. Open this photograph in the photo viewer"><span class="wall-front-page wall-front-page-top"><span class="wall-front-face wall-front-face-front">${plate(one)}<i class="wall-front-screen"></i><i class="wall-front-vign"></i><i class="wall-front-shade"></i><i class="wall-front-curl"></i></span><span class="wall-front-face wall-front-face-back"></span></span></button>`);
    const turning = renderToStaticMarkup(createElement(LeadPhoto, { shown: { slide: SLIDES[0]!, motion: null }, coming: { slide: SLIDES[1]!, motion: null }, held: true, onOpen: () => {} }));
    expect(turning).toBe(`<link rel="preload" as="image" href="${two}"/><link rel="preload" as="image" href="${one}"/><button type="button" class="wall-front-lead" data-front-lead="" data-photo-open="" data-turning="true" aria-label="2020. Open this photograph in the photo viewer"><span class="wall-front-page wall-front-page-under"><span class="wall-front-face">${plate(two)}<i class="wall-front-screen"></i><i class="wall-front-vign"></i><i class="wall-front-shade"></i></span></span><span class="wall-front-page wall-front-page-top"><span class="wall-front-face wall-front-face-front">${plate(one)}<i class="wall-front-screen"></i><i class="wall-front-vign"></i><i class="wall-front-shade"></i><i class="wall-front-curl"></i></span><span class="wall-front-face wall-front-face-back"></span></span></button>`);
  });

  test('timer shows: a running timer takes the headline\'s place with its name and time left', () => {
    const timer: TimerFront = { id: 't1', label: 'Cookies timer', short: 'Cookies', secondsLeft: 462, clock: '7:42', totalSeconds: 720, share: 36, soon: false };
    const words = text(draw({ timers: [timer, { ...timer, id: 't2', label: 'Pasta timer', short: 'Pasta', clock: '15:00' }] }));
    expect(words).toContain('STOP PRESS');
    expect(words).toContain('Cookies timer');
    expect(words).toContain('7:42 left');
    expect(words).toContain('+1 more');
    expect(words).not.toContain('Eight Years Ago Today');
  });

  test('lost the house: the front page says so in words, holds the calendar and the weather, and never prints yesterday\'s items as today\'s', () => {
    const lost = text(draw({ lost: 'Lost the house · last heard 2:10 PM' }));
    expect(lost).toContain('Not printed');
    expect(lost).toContain('The house has not answered');
    expect(lost).toContain('The Calendar Has Not Called In');
    expect(lost).toContain('Two stories held · see within');
    expect(lost).not.toContain("Cora's piano lesson");
    // A calendar out of step says so too, with when it was last heard.
    const stale = text(draw({ panel: panel({ blocks: { calendar: calendar([event('b', "Cora's piano lesson", 60)], { stale: true }) } }) }));
    expect(stale).toContain('The Calendar Has Not Called In');
    expect(stale).toContain('One story held · see within');
    // Yesterday's panel, through the wall's one day rule: no event, no dinner, no rings, no weather forecast from it.
    const yesterday = todaysPanel(panel({ today: new Date(NOW.getTime() - 86_400_000).toISOString() }), NOW);
    const held = text(draw({ panel: yesterday }));
    expect(held).not.toContain("Cora's piano lesson");
    expect(held).not.toContain('Potato soup');
    expect(held).not.toContain('All done!');
    expect(held).toContain('The Calendar Has Not Called In');
    expect(dayAhead(calendar([event('b', 'x', 60)], { date: '2026-11-21' }), NOW).rows).toEqual([]);
  });
});

describe('the wall\'s rules on the page', () => {
  test('no text under 20 px, no colour literal, no colour transition, and the guards\' words kept out', () => {
    const css = source(`${FRONT_DIR}/wall-front.css`) + source('client/src/screens/wall-settings/night-hours.css');
    const sizes = [...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(sizes.length, 'the corpus has sizes').toBeGreaterThan(20);
    expect(sizes.filter((size) => size < 20)).toEqual([]);
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(css).not.toMatch(/transition:[^;]*(background|color|border|fill|stroke)/);
    expect(css).not.toMatch(/cycle|period|pms/i);
    for (const file of [...frontFiles(), 'client/src/screens/wall-settings/NightHoursSection.tsx']) {
      expect(source(file), file).not.toMatch(/\bcycle\b|PMS|\.style\.visibility = /);
    }
  });

  test('the photograph is the one memory the front page draws, and the masthead is no photograph', () => {
    const drawing = frontFiles().filter((file) => /<img\b/.test(source(file))).sort();
    expect(drawing).toEqual([`${FRONT_DIR}/LeadPhoto.tsx`, `${FRONT_DIR}/Masthead.tsx`]);
    expect(source(`${FRONT_DIR}/Masthead.tsx`)).not.toMatch(/pensieve\/asset|memories\/model|PensieveSlide/);
    expect(source('test/wall-memories.test.tsx')).toContain("'wall/front/LeadPhoto.tsx'");
  });
});

test('the chore report keeps more than six people on its one row, and six or fewer as they were', () => {
  const seven: TasksBoard = { ...board, lists: [...board.lists, { ...board.lists[0]!, id: 'u_gwen', name: 'Gwen' }] };
  expect(draw()).not.toContain('data-crowd');
  const html = draw({ panel: panel({ blocks: { tasks: seven } }) });
  expect(html).toContain('data-count="7" data-crowd=""');
  expect(html).toContain('>Gwen<');
});
