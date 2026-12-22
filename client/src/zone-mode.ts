/**
 * ZONE MODE on the screens (Phase 48, client lane): the pure logic.
 *
 * The server keeps the clock and the truth (`server/modules/tasks/zone.ts`).
 * A screen anchors a local countdown to the server's own `now` and `ends_at`
 * when a view arrives, counts down between polls, and decides what to show
 * from the view alone. Nothing here talks to the network or the DOM, so every
 * rule below is tested directly (test/zone-mode-client.test.ts).
 */
import type { ZoneModeView } from './api.ts';
import type { TaskItem } from './api.ts';
import { houseTimeZone } from './wall/home/header.ts';
import { byKids } from './words.ts';

export type ZoneSession = NonNullable<ZoneModeView['session']>;
export type ZoneLast = NonNullable<ZoneModeView['last']>;
export type ZoneAction = 'start' | 'stop' | 'restart' | 'extend';
export type ZonePart = ZoneSession['part'];
export type HousePart = ZoneSession['house']['voice'];

const MIN = 60_000;

// ── the clock ────────────────────────────────────────────────────────────────

/**
 * The difference between the server's clock and this screen's, measured when
 * a view arrived: server time = local time + skew. A view with no session
 * carries no `now`, so the last skew seen is kept (0 before any).
 */
export function zoneSkew(view: ZoneModeView | null, receivedAt: number, previous = 0): number {
  const now = view?.session ? Date.parse(view.session.now) : Number.NaN;
  return Number.isFinite(now) ? now - receivedAt : previous;
}

/** Whole seconds left on the session at server time `serverNow`, never below 0 (ceil, as the server counts). */
export function zoneSecondsLeft(session: Pick<ZoneSession, 'ends_at'>, serverNow: number): number {
  return Math.max(0, Math.ceil((Date.parse(session.ends_at) - serverNow) / 1000));
}

/** "23:41"; a session over an hour reads "1:05:00". */
export function zoneClockText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

/** The house's wall-clock time of an instant, "7:40 PM". */
export function zoneTime(at: string | number, ampm = true): string {
  const text = new Date(at).toLocaleTimeString('en-US', { timeZone: houseTimeZone(), hour: 'numeric', minute: '2-digit' });
  return ampm ? text : text.replace(/\s?[AP]M$/i, '');
}

// ── the calls ────────────────────────────────────────────────────────────────

export type ZoneCallKind = 'half' | 'fifteen' | 'five' | 'one';
export type ZoneCall = { kind: ZoneCallKind; at: number; minutesLeft: number };

/**
 * Where the house calls fall, exactly as the server's `zoneSchedule` places
 * them: halftime at half the configured length (on 30 minutes it IS "15
 * left", D5), a separate 15-left only on longer sessions, and the 5- and
 * 1-minute calls keyed to the current end, so +5 moves them and a restart
 * starts them over.
 */
export function zoneCalls(session: Pick<ZoneSession, 'minutes' | 'started_at' | 'ends_at'>): ZoneCall[] {
  const start = Date.parse(session.started_at), end = Date.parse(session.ends_at);
  const half = start + session.minutes * 30_000, five = end - 5 * MIN, one = end - MIN, fifteen = end - 15 * MIN;
  const list: Omit<ZoneCall, 'minutesLeft'>[] = [];
  if (session.minutes > 30 && fifteen > start) list.push({ kind: 'fifteen', at: fifteen });
  if (five > start) list.push({ kind: 'five', at: five });
  if (one > start) list.push({ kind: 'one', at: one });
  if (half > start && half < end && list.every(c => Math.abs(c.at - half) >= MIN)) list.push({ kind: 'half', at: half });
  return list.map(c => ({ ...c, minutesLeft: Math.max(1, Math.round((end - c.at) / MIN)) })).sort((a, b) => a.at - b.at);
}

/** The words a call shows on its banner for the minute after it. */
export function zoneCallBanner(call: ZoneCall): string {
  switch (call.kind) {
    case 'half': return `Halftime · ${call.minutesLeft} minutes left`;
    case 'fifteen': return '15 minutes left';
    case 'five': return 'Five minutes left';
    case 'one': return 'Last call · one minute';
  }
}

/** The quiet "Next call" words. */
export function zoneCallNext(call: ZoneCall): string {
  switch (call.kind) {
    case 'half': return `halftime at ${call.minutesLeft} left`;
    case 'fifteen': return '15 minutes left';
    case 'five': return '5 minutes left';
    case 'one': return 'last call at 1 left';
  }
}

/** The short flag under the track. */
export function zoneCallFlag(call: ZoneCall, wide: boolean): string {
  switch (call.kind) {
    case 'half': return wide ? `${call.minutesLeft} left · halftime` : `${call.minutesLeft} left`;
    case 'fifteen': return '15 left';
    case 'five': return '5';
    case 'one': return wide ? '1 · last call' : '1';
  }
}

export const ZONE_BANNER_MS = MIN;

export type ZoneMoment = {
  /** A call made in the last minute: the banner shows it. */
  banner: ZoneCall | null;
  /** Otherwise the next call still to come. */
  next: ZoneCall | null;
  /** The last minute: the clock beats and its label says "Last call". */
  lastCall: boolean;
};

export function zoneMoment(session: Pick<ZoneSession, 'minutes' | 'started_at' | 'ends_at'>, serverNow: number): ZoneMoment {
  const calls = zoneCalls(session);
  const banner = [...calls].reverse().find(c => serverNow >= c.at && serverNow < c.at + ZONE_BANNER_MS) ?? null;
  const next = calls.find(c => c.at > serverNow) ?? null;
  const end = Date.parse(session.ends_at);
  return { banner, next: banner ? null : next, lastCall: serverNow >= end - MIN && serverNow < end };
}

/** Where on the track: the elapsed fraction, and each call's position and whether it has passed. */
export function zoneTrack(session: Pick<ZoneSession, 'minutes' | 'started_at' | 'ends_at'>, serverNow: number) {
  const start = Date.parse(session.started_at), end = Date.parse(session.ends_at), span = Math.max(1, end - start);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  return {
    elapsed: clamp((serverNow - start) / span),
    flags: zoneCalls(session).map(call => ({ call, at: clamp((call.at - start) / span), passed: serverNow >= call.at })),
  };
}

// ── what a screen shows ──────────────────────────────────────────────────────

/** How long the wall holds a swept or buzzer ending before it returns to normal (D9). */
export const ZONE_HOLD_MS = 2 * MIN;

export type ZoneLock = NonNullable<ZoneModeView['lock']>;

export type ZoneWallScreen =
  | { kind: 'normal' }
  | { kind: 'running'; session: ZoneSession }
  | { kind: 'swept' | 'buzzer'; last: ZoneLast; until: number; lock?: ZoneLock | null }
  | { kind: 'locked'; lock: ZoneLock };

// ── the house lock (F6, C45) ─────────────────────────────────────────────────

/** The one plain sentence every screen says while the house stays locked after a session. */
export const ZONE_LOCK_LINE = 'TV and computers locked until zones are done';

/**
 * The house lock to show, or null: only while the TV and computers are still
 * locked after the session itself has ended (a buzzer with zones open). While a
 * session runs, its own countdown says it all.
 */
export function zoneHouseLocked(view: Pick<ZoneModeView, 'active' | 'lock'> | null): ZoneLock | null {
  return view && !view.active && view.lock?.state === 'locked' ? view.lock : null;
}

/** "Stairs, Kitchen and Study": a girl's still-open zones, as Pat would say them. */
export function zoneLockZones(zones: string[]): string {
  const names = zones.map(zoneRoom);
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** Unlock asks once. */
export function zoneUnlockConfirm() {
  return { question: 'Unlock the TV and computers now?', detail: 'Zones still open stay open on their lists.', yes: 'Yes, unlock' };
}

/**
 * The kitchen wall: the scoreboard while a session runs; after a swept or
 * buzzer ending, that ending for two minutes from when it ended; then, while
 * the house is still locked, the locked screen naming whose zones keep it
 * locked; otherwise (and at once after a stop) the normal wall.
 */
export function zoneWallScreen(view: ZoneModeView | null, serverNow: number, hold = ZONE_HOLD_MS): ZoneWallScreen {
  if (!view) return { kind: 'normal' };
  if (view.active && view.session) return { kind: 'running', session: view.session };
  const last = view.last, lock = zoneHouseLocked(view);
  if (last && (last.outcome === 'swept' || last.outcome === 'buzzer')) {
    const until = Date.parse(last.ended_at) + hold;
    if (serverNow < until) return lock ? { kind: last.outcome, last, until, lock } : { kind: last.outcome, last, until };
  }
  if (lock) return { kind: 'locked', lock };
  return { kind: 'normal' };
}

/**
 * What the home page shows: a parent with control gets the card (idle or
 * running); a girl gets her countdown only while a session runs, and the
 * locked line while the house stays locked after it; anyone else, or a girl
 * when nothing runs, gets nothing at all.
 */
export function zoneHomeSlot(role: string, view: ZoneModeView | null): 'card' | 'girl' | 'locked' | null {
  if (!view) return null;
  if (role === 'admin') return view.can_control ? 'card' : null;
  if (view.active && view.session) return 'girl';
  return zoneHouseLocked(view) ? 'locked' : null;
}

/**
 * While a girl's countdown is on her home, its card lists her zones for the
 * session's part; her ordinary list on the same page leaves out exactly those
 * (the same rule as zoneRowsFor), so each shows once and a zone of another part
 * stays where it was (acceptance round 1, review round 2, 2026-11-02).
 */
export function withoutZoneItems<T extends { items: Pick<TaskItem, 'name' | 'part' | 'done'>[] }>(today: T, part: ZonePart): T {
  const shown = new Set(zoneRowsFor(today.items, part));
  return { ...today, items: today.items.filter(item => !shown.has(item)) };
}

// ── a parent marks a girl done (C47) ─────────────────────────────────────────

/**
 * Who gets a "Done ✓" beside her: nobody without control; while a session
 * runs, every girl with a zone still open; while the house stays locked after
 * a buzzer, every girl whose zones keep it locked. A finished girl gets none.
 */
export function zoneDoneTargets(view: Pick<ZoneModeView, 'active' | 'session' | 'lock'> | null, canControl: boolean): string[] {
  if (!view || !canControl) return [];
  if (view.active && view.session) return view.session.girls.filter(g => !g.finished_at && g.open.length > 0).map(g => g.user_id);
  return zoneHouseLocked(view)?.open.filter(g => g.zones.length > 0).map(g => g.user_id) ?? [];
}

/** The button says "Done ✓"; its name says whose zones it ticks, so a screen reader never hears six identical buttons. */
export const ZONE_DONE_WORDS = 'Done';
export function zoneDoneLabel(name: string): string {
  return `Mark all of ${name}’s zones done`;
}

/** The quiet line after a parent's Done. */
export function zoneGirlDoneLine(name: string): string {
  return `${name}’s zones are marked done.`;
}

/** Which controls a surface may offer: nothing without control; Start when idle; +5, Restart, Stop while running. */
export function zoneControls(view: Pick<ZoneModeView, 'active'> | null, canControl: boolean): ZoneAction[] {
  if (!view || !canControl) return [];
  return view.active ? ['extend', 'restart', 'stop'] : ['start'];
}

/** Stop and Restart ask once; Start and +5 act at once. */
export function zoneAsks(action: ZoneAction): boolean {
  return action === 'stop' || action === 'restart';
}

export function zoneConfirm(action: 'stop' | 'restart', minutes: number) {
  return action === 'stop'
    ? { question: 'Stop zone mode for everyone?', detail: 'Pat says “Zone mode is off” and the lights go back to normal. Checked zones stay checked.', yes: 'Yes, stop it' }
    : { question: `Restart the ${minutes} minutes from now?`, detail: 'Pat announces the start again. Checked zones stay checked.', yes: 'Yes, restart' };
}

/** The home card's quiet line after a control answers. */
export function zoneDoneLine(action: ZoneAction, view: ZoneModeView): string {
  const voice = view.session?.house.voice === 'ok';
  if (action === 'extend') return voice ? 'Five more minutes. Pat told the house.' : 'Five more minutes.';
  if (action === 'restart') return view.session ? `Restarted: a fresh ${view.session.minutes} minutes. Checked zones stayed checked.` : 'Restarted. Checked zones stayed checked.';
  if (action === 'stop') return 'Zone mode is off. Checked zones stay checked.';
  return voice ? 'Zone mode is on. Pat told the house.' : 'Zone mode is on.';
}

/**
 * Each house part as a symbol AND words, never colour alone. A part the house
 * has not answered for yet (`pending`) reads a plain "…", never as done (C20).
 */
export function zoneHouseParts(house: ZoneSession['house']) {
  const WAITING = '…';
  const symbol = (s: HousePart) => (s === 'ok' ? '✓' : s === 'failed' ? '✗' : s === 'pending' ? WAITING : '–');
  const music = house.music === 'ok' ? 'playing' : house.music === 'failed' ? 'did not start' : house.music === 'pending' ? WAITING : house.voice === 'off' ? 'not connected' : 'none chosen yet';
  const rest = (s: HousePart, done: string) => (s === 'ok' ? done : s === 'failed' ? 'did not answer' : s === 'pending' ? WAITING : 'not connected');
  return [
    { key: 'voice', state: house.voice, symbol: symbol(house.voice), word: 'Pat', rest: rest(house.voice, 'announced it') },
    { key: 'lights', state: house.lights, symbol: symbol(house.lights), word: 'Lights', rest: rest(house.lights, 'zone blue') },
    { key: 'music', state: house.music, symbol: symbol(house.music), word: 'Music', rest: music },
  ] as const;
}

// ── the wall's layers (C27) ──────────────────────────────────────────────────

/** What the wall holds: a face chosen, a wall session open, and whether that session is a parent's zone footer. */
export type WallState = { chosen: boolean; session: boolean; zoneParent: boolean };
/** What the wall shows over its board: nothing, a PIN prompt, a person's open list, or the parent's zone footer. */
export type WallLayer = 'board' | 'pin' | 'list' | 'footer';

export function wallLayer(s: WallState): WallLayer {
  if (s.chosen && !s.session) return 'pin';
  if (s.session && s.zoneParent) return 'footer';
  if (s.session && s.chosen) return 'list';
  return 'board';
}

/**
 * A face tapped on the board or the scoreboard. A girl's face always leads to
 * HER PIN prompt: if a parent's footer is unlocked, the parent's unlock yields
 * (it ends, and is closed on the server), because the girl at the wall is the
 * one standing there now.
 */
export function wallAfterFace(s: WallState): { next: WallState; endSession: boolean } {
  return { next: { chosen: true, session: false, zoneParent: false }, endSession: s.session };
}

/** A PIN accepted: a parent who entered through the zone footer works it; anyone else gets the list. */
export function wallAfterPin(s: WallState, opened: { parentEntry: boolean; parentSession: boolean; zoneOn: boolean }): WallState {
  return { chosen: s.chosen, session: true, zoneParent: opened.zoneOn && opened.parentEntry && opened.parentSession };
}

/** "Living Room zone" → "Living Room": the screens drop the word, as Pat does. */
export function zoneRoom(name: string): string {
  return name.replace(/\s+zone$/i, '').trim();
}

export function zonePartWords(part: ZonePart): string {
  return part === 'morning' ? 'Morning zones' : part === 'evening' ? 'Evening zones' : 'Zones';
}

/** "started 7:10 by Sam, from the home page"; on the starter's own card, "by you, from here". */
export function zoneStartedLine(session: Pick<ZoneSession, 'started_at' | 'started_by_name' | 'via'>, me?: string): string {
  const at = zoneTime(session.started_at, false);
  const mine = me !== undefined && me === session.started_by_name;
  const from = session.via === 'home' ? (mine ? 'from here' : 'from the home page')
    : session.via === 'wall' ? 'from the wall' : session.via === 'voice' ? 'by voice' : '';
  const who = mine ? 'you' : session.started_by_name;
  return `started ${at} by ${who}${from && !(session.via === 'voice' && /\(voice\)$/i.test(who)) ? `, ${from}` : ''}`;
}

/** The team line: how many kids (or people, with the kids switch off) are done and how many zones are still open. */
export function zoneTeam(session: Pick<ZoneSession, 'girls'>) {
  const done = session.girls.filter(g => g.finished_at).length;
  const zones = session.girls.reduce((n, g) => n + g.open.length, 0);
  return { done, of: session.girls.length, zones, words: `${done} of ${session.girls.length}${byKids(` kid${session.girls.length === 1 ? '' : 's'}`, '')} done`, rest: `${zones} zone${zones === 1 ? '' : 's'} to go` };
}

/** The ending in words, for the wall's end screen and the home card's roll call. */
export function zoneEnding(last: ZoneLast) {
  const finished = last.girls.filter(g => g.finished_at).length, of = last.girls.length;
  const early = Math.round((Date.parse(last.ends_at) - Date.parse(last.ended_at)) / MIN);
  const at = zoneTime(last.ended_at);
  if (last.outcome === 'swept') return {
    title: 'Every zone is done!',
    line: `Zone mode is over · swept at ${at}`,
    sub: `${finished} of ${of}${byKids(' kids', '')} finished${early >= 1 ? ` · ${early} minute${early === 1 ? '' : 's'} early` : ''}`,
    head: `Swept at ${zoneTime(last.ended_at, false)}`,
    more: 'every zone done',
  };
  if (last.outcome === 'buzzer') return {
    title: 'Time!',
    line: `Zone mode is over · the buzzer went at ${at}`,
    sub: `${finished} of ${of}${byKids(' kids', '')} finished`,
    head: `Time ran out at ${zoneTime(last.ended_at, false)}`,
    more: `${finished} of ${of} finished`,
  };
  return {
    title: 'Zone mode is off',
    line: `Zone mode stopped at ${at}`,
    sub: `${finished} of ${of}${byKids(' kids', '')} finished`,
    head: `Stopped at ${zoneTime(last.ended_at, false)}`,
    more: last.ended_by_name ? `by ${last.ended_by_name}` : `${finished} of ${of} finished`,
  };
}

/** A girl's own zone rows for this session, from her ordinary Tasks list: open first, then done. */
export function zoneRowsFor<T extends Pick<TaskItem, 'name' | 'part' | 'done'>>(items: T[], part: ZonePart): T[] {
  const mine = items.filter(i => / zone$/i.test(i.name) && (i.part === part || i.part === 'anytime'));
  return [...mine.filter(i => !i.done), ...mine.filter(i => i.done)];
}

// ── following the session ────────────────────────────────────────────────────

export const ZONE_POLL_ACTIVE_MS = 5_000;
export const ZONE_POLL_IDLE_MS = 15_000;

/**
 * How soon to ask again: every 5 s while a session runs (the clock itself
 * counts down locally every second), every 15 s otherwise, and not at all
 * while the page is hidden; showing it again asks at once.
 */
export function zonePollDelay(view: Pick<ZoneModeView, 'active'> | null, visibility: DocumentVisibilityState | string): number | null {
  if (visibility === 'hidden') return null;
  return view?.active ? ZONE_POLL_ACTIVE_MS : ZONE_POLL_IDLE_MS;
}

type PollOptions = {
  load: () => Promise<ZoneModeView>;
  apply: (view: ZoneModeView, receivedAt: number) => void;
  onFailure?: (error: unknown) => void;
  now: () => number;
  visibility: () => DocumentVisibilityState | string;
  schedule: (run: () => void, delay: number) => number;
  cancel: (timer: number) => void;
  subscribe: (listener: () => void) => () => void;
};

/**
 * The polling loop, the Panel map's shape: one timer, re-armed after each
 * answer from that answer's own delay; a newer request always wins over an
 * older one that lands late; `refresh` asks at once (after a tick or a control).
 */
export function startZonePolling(options: PollOptions) {
  let stopped = false, timer: number | null = null, revision = 0, last: ZoneModeView | null = null;
  const clear = () => { if (timer !== null) options.cancel(timer); timer = null; };
  const arm = () => {
    clear();
    const delay = zonePollDelay(last, options.visibility());
    if (stopped || delay === null) return;
    timer = options.schedule(() => { timer = null; void refresh(); }, delay);
  };
  const refresh = async () => {
    const mine = ++revision;
    try {
      const view = await options.load();
      if (stopped || mine !== revision) return;
      last = view;
      options.apply(view, options.now());
    } catch (error) {
      if (!stopped && mine === revision) options.onFailure?.(error);
    } finally {
      if (!stopped && mine === revision) arm();
    }
  };
  const unsubscribe = options.subscribe(() => { if (options.visibility() !== 'hidden') void refresh(); else clear(); });
  void refresh();
  return {
    refresh,
    /** A control's own answer is a fresh view: take it as if polled. */
    accept(view: ZoneModeView) { if (stopped) return; revision++; last = view; options.apply(view, options.now()); arm(); },
    stop() { stopped = true; clear(); unsubscribe(); },
  };
}
