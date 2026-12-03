/**
 * Timers on the kitchen wall: their state as a pure function of (state, input, clock).
 *
 * Run ISA burrow-wall-command-center, F8 (ISC-112 to ISC-127, ISC-140,
 * ISC-141, ISC-150). Home Assistant makes and counts the timers; the wall's
 * voice service tells the page about them on its feed (Linux Voice Assistant,
 * `satellite.py` and `peripheral_api.py`, read 2026-11-21):
 *
 * - `timer_ticking {id, name, total_seconds, seconds_left}` once, when a timer
 *   starts. Nothing repeats it, so the page counts down by its own clock.
 * - `timer_updated {same}` when it is changed; with `seconds_left` 0 it was
 *   cancelled, and an `idle` follows at once. That idle is the cancel's, never
 *   a stop: an alarm that rings goes on ringing (ISC-189).
 * - `timer_ringing {same}` when it finishes, but only while no timer is
 *   ringing already. A second timer finishing during a ring sends nothing and
 *   never rings later, so the page adds it to the done card from its own count.
 * - Ringing ends on `idle` (the stop word, `stop_timer_ringing`, or
 *   Pat's `cancel_run`), `wake_word_detected` or `listening`. When the alarm gives
 *   up at its ring limit nothing is sent, so the page uses its own clock,
 *   holding the same limit as the Pi (TIMER_RING_LIMIT_SECONDS).
 * - On every connect the service sends a `snapshot` (no timers in it) and then
 *   replays its last "state" event. A replayed `timer_ticking` carries the
 *   count from when that timer started, and a replayed `timer_ringing` may be
 *   an alarm that gave up long ago (its own stop sends nothing, so the state
 *   stays "ringing"). The replay is never taken as live; it only decides
 *   whether a Stop owed across the dropped link still has its alarm to end
 *   (`stop_timer_ringing` names no timer; ISC-207).
 *
 * A timer's name is something a person said. It lives in this state only while
 * the wall shows it, and nothing here stores, logs or sends it (ISC-95).
 */
import { HOUSE_TZ, houseClock } from '../home/header.ts';
import { parseFeedFrame, PAT_TIMING } from '../pat/machine.ts';
import { WALL_IDLE_MS } from '../views/auto-view.ts';

/**
 * How long an alarm nobody stops rings before it stops by itself: Alex's
 * "2 minutes", 2026-11-21. The voice service on the Pi must run with
 * `--timer-max-ring-seconds` set to this same number (ISC-140); the page holds
 * its own copy because the service sends nothing when it gives up (ISC-141).
 */
export const TIMER_RING_LIMIT_SECONDS = 120;

export const TIMER_TIMING = {
  /** The "Timer set" card's stay. It leaves by unmounting, inside ISC-112's 4 s. */
  setCardMs: 3_000,
  /**
   * The page's own count reached zero and the feed has not said it rings: how
   * long the page waits for `timer_ringing` before it shows the done card
   * itself (the feed sends nothing for a timer finishing while another rings,
   * or the link was down at that moment).
   */
  ringGraceMs: 2_500,
  ringLimitMs: TIMER_RING_LIMIT_SECONDS * 1_000,
  /** The quiet notice ends by itself this long after it appeared, so one nobody taps never holds new builds off for the day (ISC-141). */
  missedMs: 60 * 60_000,
  /** The first frame this soon after a snapshot is the service's replay of its last state (as Pat's machine reads it). */
  replayMs: PAT_TIMING.connectSettleMs,
  /**
   * An `idle` that is the very next frame after a cancel, at most this long after it, is the idle the service sends
   * with every cancel, not a stop (ISC-189). The service sends the two back to back; allowing 1,000 ms between them
   * leaves room for a slow link.
   */
  cancelIdleMs: 1_000,
} as const;

/** At most this many pills in the header; the rest are counted on a "+N more" pill (ISC-115). */
export const TIMER_PILLS_MAX = 2;
/** Rows on one page of the timer list; past this it pages (ISC-118). */
export const TIMER_LIST_PAGE = 6;
/** A timer in its last minute pulses and says "soon" (ISC-126). */
export const TIMER_SOON_SECONDS = 60;

/** One frame may name a timer at most this long: the feed is local and unauthenticated. */
const MAX_NAME = 80;

export interface WallTimer {
  id: string;
  /** The family's word for it, cleaned; empty when it was set with no name. */
  name: string;
  totalSeconds: number;
  /** When it reaches zero, on the page's clock. */
  endsAt: number;
}

/** The timers on one alarm, and when that alarm began. */
export interface TimerRing {
  timers: WallTimer[];
  startedAt: number;
}

/** The alarm on the done card, and what the page has done about a Stop. */
export interface TimerRinging extends TimerRing {
  /** Someone tapped Stop: when the page's ring limit ends this card, it was not missed. */
  stopAsked: boolean;
  /** Stop was tapped while the feed's link was down: it is sent the moment a new connection opens (ISC-151). */
  stopOwed: boolean;
  /**
   * The feed has rung this alarm (`timer_ringing`); false while it is a card the page raised from its own count.
   * The service rings only when nothing rings on it, so a live ringing frame over a heard alarm proves that alarm
   * ended unheard and begins a new one (ISC-206).
   */
  heard: boolean;
  /**
   * The timers on this card the page rang itself: each came through `due` and its wait for the feed's ringing ran
   * out. Only a ringing for one of these, on a card not heard, is the feed late for this same alarm (ISC-206). A
   * timer that joined at its own zero (ISC-123) or was folded in as the alarm began (ISC-183) is never on it.
   */
  rungByPage: string[];
}

/** What the page has done about an alarm, besides its timers and when it began. */
type AlarmFacts = Pick<TimerRinging, 'stopAsked' | 'stopOwed' | 'heard' | 'rungByPage'>;

/** What a new alarm starts with: no Stop asked of it, not heard from the feed, no timer rung by the page. */
const NEW_ALARM: AlarmFacts = { stopAsked: false, stopOwed: false, heard: false, rungByPage: [] };

/** The quiet notice, and when it ends by itself. */
export interface TimerMissed {
  /** Every timer it names, in the order their alarms rang: always the timers of `alarms`, in order (`noticeOf`). */
  timers: WallTimer[];
  /**
   * The unanswered alarms, oldest first, each with when it began: each keeps its own time on the notice (ISC-201).
   * Never empty, by its type: a notice with no alarm left is no notice (`noticeOf` returns null).
   */
  alarms: [TimerRing, ...TimerRing[]];
  until: number;
}

export interface TimersState {
  /** The clock of the last input, so the view counts down from it. */
  now: number;
  /** Running, soonest first. */
  timers: WallTimer[];
  /** Counted to zero by the page, waiting for the feed's `timer_ringing` until `by`. */
  due: { timer: WallTimer; by: number }[];
  /** The "Timer set" card. */
  pop: { timer: WallTimer; until: number } | null;
  /**
   * The list of every timer. `until` is when it closes by itself if nobody
   * touches it: the doors' own idle wait, from when it opened or was last paged.
   */
  list: { open: boolean; page: number; until: number };
  /** The done card: the alarm that is ringing now. */
  ringing: TimerRinging | null;
  /** The quiet notice: alarms that rang out with nobody stopping them, until someone taps it away or `until`. */
  missed: TimerMissed | null;
  /** Until when the next frame is the service's replay of its last state; null once it has come or the window passed. */
  replayUntil: number | null;
  /** The previous frame's event: an `idle` or a `listening` that only ends Pat's own run is not a stop. */
  lastEvent: string;
  /** When the previous frame was a cancel (a `timer_updated` with nothing left), its time; else null (ISC-189). */
  cancelAt: number | null;
}

export type TimersInput =
  | { kind: 'frame'; raw: unknown }
  | { kind: 'tick' }
  /** Stop was tapped; `sent` says whether the command went out on an open link. */
  | { kind: 'stop'; sent: boolean }
  /** A command this model asked for did not go out (the link went down between). */
  | { kind: 'unsent' }
  /** A command this model asked for went out: an owed Stop sent on a reconnect. */
  | { kind: 'sent' }
  | { kind: 'open-list' }
  | { kind: 'close-list' }
  | { kind: 'page'; delta: 1 | -1 }
  /** A touch anywhere inside the open list: a row, the card, Back, Next. */
  | { kind: 'touch-list' }
  /** The wall stopped showing the home board, where the list lives. */
  | { kind: 'leave-home' }
  | { kind: 'cancel'; id: string }
  | { kind: 'dismiss' };

export type TimersCommand = 'stop_timer_ringing';

export interface TimersStep {
  state: TimersState;
  command: TimersCommand | null;
}

/** The list, closed. */
const LIST_CLOSED: TimersState['list'] = { open: false, page: 0, until: 0 };

export function initialTimersState(now: number): TimersState {
  return { now, timers: [], due: [], pop: null, list: LIST_CLOSED, ringing: null, missed: null, replayUntil: null, lastEvent: '', cancelAt: null };
}

// ---------------------------------------------------------------- words

/** The family's word as said: spaces collapsed, a trailing "timer" dropped, the first letter capitalised. */
export function cleanTimerName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const flat = value.replace(/\s+/g, ' ').trim().replace(/\s*\btimer$/i, '').trim().slice(0, MAX_NAME);
  return flat ? flat[0]!.toUpperCase() + flat.slice(1) : '';
}

function lengthParts(totalSeconds: number): { hours: number; minutes: number; seconds: number } {
  const s = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  // Seconds count only on a short timer: nobody sets "1 hour 0 minute 5 second".
  return { hours, minutes, seconds: hours === 0 && minutes < 10 ? s % 60 : 0 };
}

/** "45 minute", "1 hour 30 minute", "30 second": how long a timer is, in words (ISC-116). */
export function timerLengthWords(totalSeconds: number, short = false): string {
  const { hours, minutes, seconds } = lengthParts(totalSeconds);
  const unit = { hour: short ? 'hr' : 'hour', minute: short ? 'min' : 'minute', second: short ? 'sec' : 'second' };
  const parts: string[] = [];
  if (hours) parts.push(`${hours} ${unit.hour}`);
  if (minutes) parts.push(`${minutes} ${unit.minute}`);
  if (seconds || parts.length === 0) parts.push(`${seconds} ${unit.second}`);
  return parts.join(' ');
}

/** A timer's whole name: "Pasta timer", or by its length when it has none ("45 minute timer"). */
export function timerLabel(timer: WallTimer): string {
  return `${timer.name || timerLengthWords(timer.totalSeconds)} timer`;
}

/** A timer's name on its pill: "Pasta", or "45 min". */
export function timerShortName(timer: WallTimer): string {
  return timer.name || timerLengthWords(timer.totalSeconds, true);
}

/** Whole seconds left, counted up, as the voice service counts them. */
export function timerSecondsLeft(timer: WallTimer, now: number): number {
  return Math.max(0, Math.ceil((timer.endsAt - now) / 1000));
}

/** "9:59", "1:05:59": the one time format, on the pills and in the list, so a pill is never more than a second from the service's count at any length (ISC-114). */
export function timerClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
}


/** How much of the timer has gone, 0 to 100, for its ring. */
export function timerShare(timer: WallTimer, now: number): number {
  if (timer.totalSeconds <= 0) return 100;
  return Math.round(Math.max(0, Math.min(100, 100 * (1 - timerSecondsLeft(timer, now) / timer.totalSeconds))));
}

export function timerSoon(timer: WallTimer, now: number): boolean {
  return timerSecondsLeft(timer, now) <= TIMER_SOON_SECONDS;
}

/** "Pasta", "Pasta and Tea", "Pasta, Tea and Cookies", "Pasta, Tea and 2 more". */
function joinNames(timers: readonly WallTimer[]): string {
  const names = timers.map((t) => t.name || timerLengthWords(t.totalSeconds));
  if (names.length <= 1) return names[0] ?? '';
  if (names.length > 3) return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The done card's words: "Pasta timer" / "is done", or "Pasta and Tea" / "timers are done". */
export function ringWords(ring: TimerRing): { name: string; is: string } {
  if (ring.timers.length === 1) return { name: timerLabel(ring.timers[0]!), is: 'is done' };
  return { name: joinNames(ring.timers), is: 'timers are done' };
}

/**
 * The quiet notice's words: who finished, and when each alarm began, in the house's time (ISC-201). One time:
 * "rang at 6:00 PM"; two: "rang at 6:00 and 6:15 PM", or "rang at 11:50 AM and 12:05 PM" across the halves; three or
 * more: "first rang at 6:00 PM". Alarms whose printed times are equal count as one time.
 */
export function missedWords(missed: Pick<TimerMissed, 'timers' | 'alarms'>): { name: string; when: string } {
  const name = missed.timers.length === 1 ? timerLabel(missed.timers[0]!) : `${joinNames(missed.timers)} timers`;
  const [oldest, ...later] = missed.alarms;
  const first = houseClock(new Date(oldest.startedAt));
  const times: { time: string; half: string }[] = [first];
  for (const alarm of later) {
    const { time, half } = houseClock(new Date(alarm.startedAt));
    if (!times.some((t) => t.time === time && t.half === half)) times.push({ time, half });
  }
  if (times.length === 1) return { name, when: `rang at ${first.time} ${first.half}` };
  if (times.length === 2) {
    const second = times[1]!;
    const head = first.half === second.half ? first.time : `${first.time} ${first.half}`;
    return { name, when: `rang at ${head} and ${second.time} ${second.half}` };
  }
  return { name, when: `first rang at ${first.time} ${first.half}` };
}

/** A name longer than this is left out of the list's hint, so the hint keeps to its two lines. */
const HINT_NAME_MAX = 24;

/** What to say to change a timer: the feed has no command to cancel one or add time, so the wall says the words. */
export function timerHint(timers: readonly WallTimer[]): string {
  const named = timers.find((t) => t.name && t.name.length <= HINT_NAME_MAX);
  const which = named ? `the ${named.name.toLowerCase()} timer` : 'the timer';
  return `Say “Hey Pat, cancel ${which}” or “add five minutes to ${which}”`;
}

const SHORT_DATE = new Intl.DateTimeFormat('en-GB', { timeZone: HOUSE_TZ, weekday: 'short', day: 'numeric', month: 'short' });

/** The header's date while timers show, "Sat 21 Nov", so the pills have room (the approved mockup). */
export function houseShortDate(now: Date): string {
  return SHORT_DATE.format(now).replace(',', '');
}

// ---------------------------------------------------------------- the pills and the list

export interface PillPlan {
  pills: WallTimer[];
  more: number;
  /** "+2 more" after the pills, or "3 timers" when no pill fits; empty when none are left over. */
  moreLabel: string;
}

/** The soonest `shown` timers as pills and the rest counted. `timers` is soonest first. */
export function pillPlan(timers: readonly WallTimer[], shown: number): PillPlan {
  const n = Math.max(0, Math.min(shown, TIMER_PILLS_MAX, timers.length));
  const more = timers.length - n;
  const moreLabel = more === 0 ? '' : n > 0 ? `+${more} more` : `${more} timer${more === 1 ? '' : 's'}`;
  return { pills: timers.slice(0, n), more, moreLabel };
}

/** As many of the soonest as fit whole, two at most (ISC-115). With none fitting, the count alone. */
export function fitPills(timers: readonly WallTimer[], fits: (plan: PillPlan) => boolean): PillPlan {
  for (let n = Math.min(TIMER_PILLS_MAX, timers.length); n > 0; n--) {
    const plan = pillPlan(timers, n);
    if (fits(plan)) return plan;
  }
  return pillPlan(timers, 0);
}

/** What the header row draws of its pills: how many, for which set of timers, and the layout one more pill last failed to fit. */
export interface PillFit {
  key: string;
  shown: number;
  failed: string | null;
}

/** How many pills the row draws now: a new set of timers starts again from two. */
export function pillsShown(fit: PillFit, key: string, most: number): number {
  return fit.key === key ? Math.min(fit.shown, most) : most;
}

/** What decides the pills' widths besides their names: the row's room and each pill's time text length and "soon" word. */
export function pillShape(timers: readonly WallTimer[], now: number, room: number): string {
  const parts = timers.slice(0, TIMER_PILLS_MAX).map((t) => `${timerClock(timerSecondsLeft(t, now)).length}${timerSoon(t, now) ? 's' : ''}`);
  return `${Math.round(room)}|${parts.join(',')}`;
}

/**
 * One measure of the drawn row: the fit to draw next, or the same object when
 * it holds (ISC-115, ISC-188). A row that does not fit gives up one pill and
 * remembers the layout it failed in. A row showing fewer than it could tries
 * one more only when the layout has changed since (a pill's time text got
 * shorter, the row's room grew), so pills that narrow get their hidden one
 * back, and a row at the edge tries once and holds, never add, remove, add.
 */
export function nextPillFit(fit: PillFit, measured: { key: string; most: number; shape: string; fits: boolean }): PillFit {
  const shown = pillsShown(fit, measured.key, measured.most);
  const failed = fit.key === measured.key ? fit.failed : null;
  if (shown > 0 && !measured.fits) return { key: measured.key, shown: shown - 1, failed: measured.shape };
  if (shown < measured.most && failed !== measured.shape) return { key: measured.key, shown: shown + 1, failed };
  if (fit.key !== measured.key || fit.shown !== shown || fit.failed !== failed) return { key: measured.key, shown, failed };
  return fit;
}

/** Whether laid-out parts of these widths fit the row's inner width: the page's own measure of its header. */
export function pillsFit(row: { width: number; paddingLeft: number; paddingRight: number; gap: number }, widths: readonly number[]): boolean {
  const room = row.width - row.paddingLeft - row.paddingRight;
  const need = widths.reduce((sum, w) => sum + w, 0) + row.gap * Math.max(0, widths.length - 1);
  return need <= room + 0.5;
}

/** The list's rows on its current page, soonest first. */
export function timerListPage(state: TimersState): { rows: WallTimer[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(state.timers.length / TIMER_LIST_PAGE));
  const page = Math.min(state.list.page, pages - 1);
  return { rows: state.timers.slice(page * TIMER_LIST_PAGE, (page + 1) * TIMER_LIST_PAGE), page, pages };
}

/** True while the page is the only record of a timer: one runs, waits to ring, rings, or stands unanswered (ISC-124, ISC-141). */
export function timersHoldReload(state: TimersState): boolean {
  return state.timers.length > 0 || state.due.length > 0 || state.ringing !== null || state.missed !== null;
}

// ---------------------------------------------------------------- the step

/** A timer from a frame's data, or null when the frame is not of the protocol's shape. */
function readTimer(data: Record<string, unknown>, now: number): { timer: WallTimer; left: number } | null {
  const { id, total_seconds: total, seconds_left: left } = data;
  if (typeof id !== 'string' || id.length === 0 || id.length > 200) return null;
  if (typeof total !== 'number' || !Number.isFinite(total) || total < 0) return null;
  if (typeof left !== 'number' || !Number.isFinite(left)) return null;
  const secondsLeft = Math.max(0, left);
  return { timer: { id, name: cleanTimerName(data.name), totalSeconds: total, endsAt: now + secondsLeft * 1000 }, left: secondsLeft };
}

const byEnd = (a: WallTimer, b: WallTimer) => a.endsAt - b.endsAt;

/** The timer `id` taken off every place it can be: running, waiting to ring, the "Timer set" card. */
function without(state: TimersState, id: string): TimersState {
  return {
    ...state,
    timers: state.timers.filter((t) => t.id !== id),
    due: state.due.filter((d) => d.timer.id !== id),
    pop: state.pop?.timer.id === id ? null : state.pop,
  };
}

function addToRing(ring: TimerRing | null, timers: readonly WallTimer[], startedAt: number): TimerRing {
  const kept = ring?.timers ?? [];
  const fresh = timers.filter((t) => !kept.some((k) => k.id === t.id));
  return { timers: [...kept, ...fresh], startedAt: ring?.startedAt ?? startedAt };
}

/**
 * The done card takes the screen, so the list and the "Timer set" card give
 * way. A timer joining an alarm keeps what the page has done about its Stop:
 * it is the same one alarm on the service.
 */
function ring(state: TimersState, timers: TimerRing, stop: AlarmFacts = state.ringing ?? NEW_ALARM, rungByPage: readonly string[] = []): TimersState {
  // Every timer already at zero and waiting out its wait for the feed's ringing is part of this one alarm: the
  // service rings once for all of them. It is named on the card now, not when its own wait runs out (ISC-183). Only
  // one whose zero is before this alarm's limit, though: one at or after it is a new alarm and goes on waiting out
  // its own wait (ISC-211).
  const limit = timers.startedAt + TIMER_TIMING.ringLimitMs;
  const all = addToRing(timers, state.due.filter((d) => d.timer.endsAt < limit).map((d) => d.timer), timers.startedAt);
  // A Stop tapped with the link down was for the timers on the card then. One joining before it goes out is
  // forgotten, so the card offers STOP again and the reconnect silences nothing nobody asked it to (ISC-185).
  const joined = all.timers.some((t) => !state.ringing?.timers.some((k) => k.id === t.id));
  const kept = stop.stopOwed && joined ? { stopAsked: false, stopOwed: false } : stop;
  const ringing: TimerRinging = { ...all, stopAsked: kept.stopAsked, stopOwed: kept.stopOwed, heard: stop.heard, rungByPage: [...stop.rungByPage, ...rungByPage] };
  return { ...state, ringing, due: state.due.filter((d) => d.timer.endsAt >= limit), pop: null, list: LIST_CLOSED };
}

/** The quiet notice over these alarms, each keeping only the timers still on it; null when none is left. */
function noticeOf(alarms: readonly TimerRing[], until: number): TimerMissed | null {
  const [oldest, ...later] = alarms.filter((alarm) => alarm.timers.length > 0);
  if (!oldest) return null;
  const kept: TimerMissed['alarms'] = [oldest, ...later];
  return { timers: kept.flatMap((alarm) => alarm.timers), alarms: kept, until };
}

/**
 * The timer `id` off the done card and the quiet notice. A timer the feed says
 * is still running was rung by the page from its own count after it missed a
 * change (ISC-187); one the feed says was cancelled is simply gone (ISC-200).
 * The card goes when it was the only one there; the others stay, with what the
 * page did about a Stop. On the notice its alarm's time goes with its alarm's
 * last timer (ISC-201).
 */
function offTheAlarms(state: TimersState, id: string): TimersState {
  const onCard = state.ringing?.timers.some((t) => t.id === id) ?? false;
  const onNotice = state.missed?.timers.some((t) => t.id === id) ?? false;
  if (!onCard && !onNotice) return state;
  const left = (ring: TimerRing) => ring.timers.filter((t) => t.id !== id);
  const ringing = onCard && state.ringing
    ? (left(state.ringing).length ? { ...state.ringing, timers: left(state.ringing), rungByPage: state.ringing.rungByPage.filter((k) => k !== id) } : null)
    : state.ringing;
  const missed = onNotice && state.missed
    ? noticeOf(state.missed.alarms.map((alarm) => ({ ...alarm, timers: left(alarm) })), state.missed.until)
    : state.missed;
  return { ...state, ringing, missed };
}

/**
 * The alarm ended by someone (Stop, the stop word, a new "Hey Pat"). Every
 * timer that had reached zero goes with it, so no second card rises later for
 * an alarm already silenced (ISC-182). With no alarm up nothing changes: a
 * timer waiting out its wait for the feed still rings (ISC-154).
 */
function stopped(state: TimersState): TimersState {
  return state.ringing ? { ...state, ringing: null, due: [] } : state;
}

/**
 * Everything the clock alone decides, up to `now`: the "Timer set" card
 * leaving, the page's own count reaching zero, a wait for the feed's ringing
 * running out, and an alarm ringing out its limit into the quiet notice.
 */
/** The running timers that `reached` says have reached zero: onto the ringing card, or waiting for the feed's ringing. */
function reachZero(input: TimersState, reached: (timer: WallTimer) => boolean, now: number): TimersState {
  const ended = input.timers.filter(reached);
  if (!ended.length) return input;
  const state = { ...input, timers: input.timers.filter((t) => !reached(t)) };
  // While one rings the service says nothing of another finishing (ISC-123): it joins the card now.
  if (state.ringing) return ring(state, addToRing(state.ringing, ended, now));
  return { ...state, due: [...state.due, ...ended.map((timer) => ({ timer, by: timer.endsAt + TIMER_TIMING.ringGraceMs }))] };
}

/**
 * The alarm has stopped by itself on the Pi by now (ISC-140). A card someone
 * tapped Stop on just goes; one nobody answered turns into the quiet notice,
 * which ends by itself an hour after it appears (ISC-141).
 */
function ringOut(state: TimersState, now: number): TimersState {
  const gone = state.ringing;
  if (!gone || now < gone.startedAt + TIMER_TIMING.ringLimitMs) return state;
  return alarmEnded(state, now);
}

/**
 * The alarm on the card has ended on the Pi with nobody stopping it on the
 * wall: it rang out (ISC-140), or a new alarm proves it went silent (ISC-206).
 * The one way a card leaves without a stop.
 */
function alarmEnded(state: TimersState, now: number): TimersState {
  const gone = state.ringing;
  if (!gone) return state;
  if (gone.stopAsked) return { ...state, ringing: null };
  // This alarm joins the notice with its own time; a timer already named on it keeps the time it has (ISC-201).
  const named = state.missed?.timers ?? [];
  const alarm: TimerRing = { timers: gone.timers.filter((t) => !named.some((k) => k.id === t.id)), startedAt: gone.startedAt };
  return { ...state, ringing: null, missed: noticeOf([...(state.missed?.alarms ?? []), alarm], now + TIMER_TIMING.missedMs) };
}

function settle(input: TimersState, now: number): TimersState {
  let state: TimersState = { ...input, now };
  if (state.pop && now >= state.pop.until) state = { ...state, pop: null };
  if (state.missed && now >= state.missed.until) state = { ...state, missed: null };
  // A Stop owed across a dropped link, and the new connection brought no replay in its window: the service named no
  // alarm, so nothing is sent and the card someone answered goes (ISC-207).
  if (state.ringing?.stopOwed && state.replayUntil !== null && now >= state.replayUntil) state = { ...alarmEnded(state, now), replayUntil: null };
  const limit = state.ringing ? state.ringing.startedAt + TIMER_TIMING.ringLimitMs : null;
  if (limit !== null && limit <= now) {
    // The alarm's limit falls inside this step, so it ends first, at its limit: a timer that reached zero before
    // that instant was part of it, one that reached zero at or after it is a new alarm with its own card (ISC-184).
    state = ringOut(reachZero(state, (t) => t.endsAt < limit, now), now);
  }
  state = reachZero(state, (t) => t.endsAt <= now, now);
  let late = state.due.filter((d) => d.by <= now).map((d) => d.timer).sort(byEnd);
  if (late.length) state = { ...state, due: state.due.filter((d) => d.by > now) };
  // The feed never said these ring; the page rings them, each alarm counted from the first zero in it. However late
  // this step runs they are taken in the order they reached zero: one at or after an earlier alarm's limit is a new
  // alarm with its own card, and the alarm passed over ends first, as one that rang out does (ISC-211).
  while (late.length) {
    const first = late[0]!.endsAt;
    const limit = first + TIMER_TIMING.ringLimitMs;
    const alarm = late.filter((t) => t.endsAt < limit);
    late = late.filter((t) => t.endsAt >= limit);
    state = ringOut(ring(state, addToRing(state.ringing, alarm, first), state.ringing ?? NEW_ALARM, alarm.map((t) => t.id)), now);
  }
  // An alarm the page has just rung from an old zero can be past its limit already.
  state = ringOut(state, now);
  // The list closes with its last timer, or when nobody has touched it for the doors' idle wait.
  if (state.list.open && (state.timers.length === 0 || now >= state.list.until)) state = { ...state, list: LIST_CLOSED };
  else if (state.list.open) state = { ...state, list: { ...state.list, page: timerListPage(state).page } };
  return state;
}

/** Events after which an `idle` or a `listening` belongs to Pat's own run, never to a stop of the alarm. */
const PAT_RUN_ENDS: ReadonlySet<string> = new Set(['tts_finished', 'muted']);

function onFrame(input: TimersState, raw: unknown, now: number): TimersStep {
  const ev = parseFeedFrame(raw);
  if (!ev) return { state: input, command: null };
  const replay = input.replayUntil !== null && now < input.replayUntil;
  const state: TimersState = { ...input, replayUntil: null, lastEvent: ev.event, cancelAt: null };
  // Every connect opens with a snapshot, which carries no ring state; the service's replay of its last state follows.
  if (ev.event === 'snapshot') return { state: { ...state, replayUntil: now + TIMER_TIMING.replayMs }, command: null };
  if (replay) return replayed(state, ev, now);
  return { state: onEvent(input, state, ev, now), command: null };
}

/**
 * The service's replay of its last state on a new connection: a stale count, or an alarm that may have given up long
 * ago, so it is never taken as live. It answers one question only, for a Stop owed across the dropped link (ISC-207):
 * does the service's last state still name a timer on this card? Then the Stop goes out (stop_timer_ringing names no
 * timer and ends whatever rings), and the card stays until the controller reports the send: gone when it went out,
 * owed again when it did not (ISC-151, ISC-181). Any other state means the alarm the Stop was for no longer rings:
 * nothing is sent, so nothing it was not for is silenced, and the card someone answered goes.
 */
function replayed(state: TimersState, ev: { event: string; data: Record<string, unknown> }, now: number): TimersStep {
  const card = state.ringing;
  if (!card?.stopOwed) return { state, command: null };
  const named = ev.event === 'timer_ringing' && card.timers.some((t) => t.id === ev.data.id);
  if (named) return { state: { ...state, ringing: { ...card, stopOwed: false } }, command: 'stop_timer_ringing' };
  return { state: alarmEnded(state, now), command: null };
}

function onEvent(input: TimersState, start: TimersState, ev: { event: string; data: Record<string, unknown> }, now: number): TimersState {
  let state = start;
  const after = input.lastEvent;
  switch (ev.event) {
    case 'timer_ticking':
    case 'timer_updated': {
      const read = readTimer(ev.data, now);
      if (!read) return input;
      const known = state.timers.some((t) => t.id === read.timer.id);
      state = without(state, read.timer.id);
      if (read.left <= 0) {
        // Nothing left on a change is a cancel (satellite.py, TIMER_CANCELLED): it is gone from everywhere, a card and
        // the notice the page raised from its own count included (ISC-200), and the idle that follows is the cancel's.
        return ev.event === 'timer_updated' ? { ...offTheAlarms(state, read.timer.id), cancelAt: now } : state;
      }
      state = { ...offTheAlarms(state, read.timer.id), timers: [...state.timers, read.timer].sort(byEnd) };
      if (ev.event === 'timer_ticking' && !known && !state.ringing) state = { ...state, pop: { timer: read.timer, until: now + TIMER_TIMING.setCardMs } };
      return state;
    }
    case 'timer_ringing': {
      const read = readTimer(ev.data, now);
      if (!read) return input;
      // The feed late for this same alarm: the page rang this very timer itself after its wait, on a card the feed has
      // not rung (ISC-206). How the timer came onto the card decides it, never how late the frame is.
      const card = state.ringing;
      const late = card !== null && !card.heard && card.rungByPage.includes(read.timer.id);
      state = without(state, read.timer.id);
      const done = { ...read.timer, endsAt: Math.min(read.timer.endsAt, now) };
      // The same alarm: it keeps its timers and what the page has done about a Stop (ISC-208), and counts from now.
      if (late) return ring(state, { timers: addToRing(card, [done], now).timers, startedAt: now }, { ...card, heard: true });
      // The service rings only when no alarm is ringing on it, so a new alarm began now, with no Stop asked of it,
      // and whatever card was up ended on the Pi unheard: it leaves as an alarm that rang out does (ISC-206).
      return ring(alarmEnded(offTheAlarms(state, read.timer.id), now), { timers: [done], startedAt: now }, { ...NEW_ALARM, heard: true });
    }
    case 'wake_word_detected':
      return stopped(state);
    case 'idle':
    case 'listening':
      // A timer finishing while Pat speaks cuts her answer off; the service then ends her run (tts_finished, then
      // idle or a continued conversation's listening) and goes on ringing (satellite.py _tts_finished). An unmute's
      // idle follows its `muted`. A cancel sends its timer_updated and an idle back to back, and the alarm goes on
      // ringing (ISC-189); a stop's own idle is a later frame, or comes more than a second after. Only an idle or a
      // listening of its own ends the alarm.
      if (ev.event === 'idle' && input.cancelAt !== null && now - input.cancelAt <= TIMER_TIMING.cancelIdleMs) return state;
      return PAT_RUN_ENDS.has(after) ? state : stopped(state);
    default:
      return state;
  }
}

/**
 * A Stop that could not be sent is owed to the next connection (ISC-151). The link is down, so any replay window still
 * open belonged to a connection that is gone: it closes, and only a snapshot that arrives while the Stop is owed opens
 * the window that can end it (ISC-207).
 */
function owe(state: TimersState, ringing: TimerRinging): TimersState {
  return { ...state, replayUntil: null, ringing: { ...ringing, stopAsked: true, stopOwed: true } };
}

/** The one transition function. Every time in it comes from `now`. */
export function timersStep(input: TimersState, step: TimersInput, now: number): TimersStep {
  const state = settle(input, now);
  switch (step.kind) {
    case 'frame':
      return onFrame(state, step.raw, now);
    case 'tick':
      return { state, command: null };
    case 'stop':
      if (!state.ringing) return { state, command: null };
      // Sent: the card goes at once (ISC-121). Not sent: a broken link is not proof the alarm stopped, so the card
      // stays and the stop is owed to the next connection (ISC-151).
      if (step.sent) return { state: stopped(state), command: null };
      return { state: owe(state, state.ringing), command: null };
    case 'unsent':
      if (!state.ringing) return { state, command: null };
      return { state: owe(state, state.ringing), command: null };
    case 'sent':
      // The owed Stop went out on the new connection: the card goes with it, exactly as when the tap's own send
      // succeeds (ISC-181). Waiting for an idle could wait for ever: the service may already be idle, and the idle it
      // replays on the connect is never taken as live.
      if (!state.ringing?.stopAsked || state.ringing.stopOwed) return { state, command: null };
      return { state: stopped(state), command: null };
    case 'open-list':
      if (state.ringing || state.timers.length === 0) return { state, command: null };
      return { state: { ...state, list: { open: true, page: 0, until: now + WALL_IDLE_MS } }, command: null };
    case 'close-list':
    case 'leave-home':
      return { state: state.list.open ? { ...state, list: LIST_CLOSED } : state, command: null };
    case 'page': {
      if (!state.list.open) return { state, command: null };
      const { pages } = timerListPage(state);
      const page = Math.max(0, Math.min(pages - 1, state.list.page + step.delta));
      return { state: { ...state, list: { open: true, page, until: now + WALL_IDLE_MS } }, command: null };
    }
    case 'touch-list':
      // Someone is reading or touching the list: its idle wait starts again from this touch (ISC-159).
      if (!state.list.open) return { state, command: null };
      return { state: { ...state, list: { ...state.list, until: now + WALL_IDLE_MS } }, command: null };
    case 'cancel': {
      const next = without(state, step.id);
      const list = next.list.open && next.timers.length === 0 ? LIST_CLOSED : next.list.open ? { ...next.list, page: timerListPage(next).page } : next.list;
      return { state: { ...next, list }, command: null };
    }
    case 'dismiss':
      return { state: { ...state, missed: null }, command: null };
  }
}

/**
 * The earliest time the clock alone changes what the wall shows, or null:
 * each running timer's next whole second (so a pill is never a second behind,
 * ISC-114), the "Timer set" card leaving, a wait for ringing running out, the
 * ring limit, the quiet notice's hour and the list's idle close.
 */
export function timersNextDeadline(state: TimersState): number | null {
  const times: number[] = [];
  for (const timer of state.timers) {
    const left = timer.endsAt - state.now;
    times.push(left <= 0 ? state.now : timer.endsAt - (Math.ceil(left / 1000) - 1) * 1000);
  }
  if (state.pop) times.push(state.pop.until);
  for (const d of state.due) times.push(d.by);
  if (state.ringing) times.push(state.ringing.startedAt + TIMER_TIMING.ringLimitMs);
  if (state.ringing?.stopOwed && state.replayUntil !== null) times.push(state.replayUntil);
  if (state.missed) times.push(state.missed.until);
  if (state.list.open) times.push(state.list.until);
  return times.length ? Math.min(...times) : null;
}
