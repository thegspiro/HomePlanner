import { useEffect, useRef, useState } from 'react';
import { api, type Person, type TaskItem, type TasksToday, type ZoneModeView } from '../api.ts';
import { Icon, Seal } from '../icons.tsx';
import { TASK_PART_LABEL } from '../tasks-client.ts';
import {
  startZonePolling, zoneAsks, zoneCallBanner, zoneCallFlag, zoneCallNext, zoneClockText, zoneConfirm, zoneControls,
  zoneDoneLine, zoneEnding, zoneHomeSlot, zoneHouseParts, zoneMoment, zoneRoom, zoneRowsFor, zoneSecondsLeft,
  zoneSkew, zoneStartedLine, zoneTime, zoneTrack, type ZoneAction, type ZoneLast, type ZonePart, type ZoneSession,
  ZONE_LOCK_LINE, zoneHouseLocked, zoneLockZones, zoneUnlockConfirm, type ZoneLock,
  ZONE_DONE_WORDS, zoneDoneLabel, zoneDoneTargets, zoneGirlDoneLine,
} from '../zone-mode.ts';
import { onTasksTicked, useTasksToday } from './useTasks.ts';
import { TaskPictureMark } from './TaskMarks.tsx';
import { tapPoint, type TapPoint } from '../tick.ts';
import { byKids } from '../words.ts';
import { footprint, recordFootprint, forgetFootprint } from '../kept.ts';
import '../zone.css';

/**
 * ZONE MODE on the home page (Phase 48, C26 and C28; mockups
 * zone-mode-home.html and zone-mode-girl.html, approved 2026-11-02).
 *
 * A parent sees one card at the top of the left column: Start in one tap;
 * while it runs, the clock, every girl, the house and +5 / Restart / Stop
 * (Stop and Restart ask once). A girl with the Burrow open sees the
 * countdown on the ground and her own zones on a cream card, ticked through
 * the ordinary Tasks mark. Nothing here is carried by colour alone.
 *
 * Ink: `.home-sheet` and `.card` paint cream and take `--ink*`; the girl's
 * banner and the house faces sit on the jewel ground and take `--on-*`.
 */

// ── following the session ────────────────────────────────────────────────────

/** Polls a Zone Mode view (5 s running, 15 s idle, paused while hidden) and hears every tick on this page. */
export function useZoneMode(load: () => Promise<ZoneModeView>, enabled = true) {
  const [state, setState] = useState<{ view: ZoneModeView | null; skew: number }>({ view: null, skew: 0 });
  const poller = useRef<ReturnType<typeof startZonePolling> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const polling = startZonePolling({
      load,
      now: Date.now,
      visibility: () => document.visibilityState,
      schedule: (run, delay) => window.setTimeout(run, delay),
      cancel: timer => window.clearTimeout(timer),
      subscribe: listener => { document.addEventListener('visibilitychange', listener); return () => document.removeEventListener('visibilitychange', listener); },
      apply: (view, receivedAt) => setState(prev => ({ view, skew: zoneSkew(view, receivedAt, prev.skew) })),
    });
    poller.current = polling;
    const off = onTasksTicked(() => { void polling.refresh(); });
    return () => { polling.stop(); off(); poller.current = null; };
  }, [load, enabled]);
  return {
    view: state.view,
    skew: state.skew,
    refresh: () => { void poller.current?.refresh(); },
    accept: (view: ZoneModeView) => poller.current?.accept(view),
  };
}

/** Re-render twice a second while `on`, so the local countdown stays within half a second of the server's. */
export function useZoneTick(on: boolean): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => setTick(n => n + 1), 500);
    return () => window.clearInterval(timer);
  }, [on]);
  return Date.now();
}

// ── shared pieces ────────────────────────────────────────────────────────────

export function ZoneGlyph({ name }: { name: 'restart' | 'stop' | 'clock' }) {
  return (
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {name === 'restart' ? <><path d="M4 12a8 8 0 1 0 2.4-5.7" /><path d="M4 4v4.5h4.5" /></>
        : name === 'stop' ? <rect x="6" y="6" width="12" height="12" rx="1" />
        : <><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5" /><path d="M9.5 2.5h5M12 2.5V5" /></>}
    </svg>
  );
}

/** Elapsed is a hatched fill AND the broom riding it; each call is a flag with words. */
export function ZoneTrack({ session, serverNow, variant, wide = false }: { session: ZoneSession; serverNow: number; variant: 'zm' | 'zw' | 'zg'; wide?: boolean }) {
  const track = zoneTrack(session, serverNow);
  const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
  return (
    <div className={`${variant}-track`} aria-hidden="true">
      <div className={`${variant}-rail`}><div className={`${variant}-fill`} style={{ width: pct(track.elapsed) }} /></div>
      {track.flags.map((flag, index) => (
        <div
          key={flag.call.kind}
          className={`${variant}-flag${flag.passed ? ' passed' : ''}${index === track.flags.length - 1 && flag.at > 0.9 ? ' end' : ''}`}
          style={{ left: pct(flag.at) }}
        >
          <i /><span>{zoneCallFlag(flag.call, wide)}</span>
        </div>
      ))}
      {variant === 'zw' ? <><span className="zw-starts">{zoneTime(session.started_at, false)}</span><span className="zw-ends">{zoneTime(session.ends_at, false)}</span></> : null}
      <div className={`${variant}-marker`} style={{ left: pct(track.elapsed) }}><Icon name="broom" /></div>
    </div>
  );
}

/**
 * A parent's one tap beside a girl (C47): the word AND the tick, never colour
 * alone; its name says whose zones it ticks. No confirm: it acts at once.
 */
/** `wall`: on the kitchen wall, whose typeface has no tick, the tick is drawn (Icon), not a character. */
export function ZoneDoneButton({ name, busy = false, onDone, wall = false }: { name: string; busy?: boolean; onDone: () => void; wall?: boolean }) {
  return (
    <button className="zbtn quiet zone-done" type="button" disabled={busy} aria-label={zoneDoneLabel(name)} onClick={onDone}>
      {ZONE_DONE_WORDS}{wall ? <Icon name="check" /> : <span aria-hidden="true">✓</span>}
    </button>
  );
}

function clockLabel(seconds: number): string {
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return `${m} minute${m === 1 ? '' : 's'} ${s} second${s === 1 ? '' : 's'} left`;
}

// ── the home page ────────────────────────────────────────────────────────────

/** The home's Zone Mode slot: a parent's card, a girl's countdown while it runs, otherwise nothing. */
export function ZoneHome({ me, tasks, onGirlCountdown }: { me: Person; tasks: TasksToday; onGirlCountdown?: (part: ZonePart | null) => void }) {
  const zone = useZoneMode(api.zoneMode);
  const view = zone.view;
  const slot = zoneHomeSlot(me.role, view);
  // The part whose zones the girl's countdown lists, or null when it is not on.
  const girlPart = slot === 'girl' && view?.session ? view.session.part : null;
  useEffect(() => { onGirlCountdown?.(girlPart); }, [girlPart, onGirlCountdown]);
  if (!view) {
    // The Zone clock is never kept: until its own read answers, the slot keeps the height it last had on this page
    // and says nothing (smooth pass CONTRACT.md §3.3, §7.6). No kept value reaches the poll or `apply()`.
    // The box takes the class of the slot last drawn, so its margins match too.
    const height = footprint('today.zone');
    return height === undefined ? null : <div className={zoneHeldClass} aria-busy="true" style={{ minHeight: height }} />;
  }
  if (slot === 'card') return <ZoneHomeCard me={me} view={view} skew={zone.skew} onView={zone.accept} measure={measureZoneSheet} />;
  if (slot === 'girl' && view.session) return <ZoneGirl me={me} session={view.session} skew={zone.skew} initial={tasks} measure={measureZoneGirl} />;
  if (slot === 'locked' && view.lock) return <ZoneLockedHome me={me} lock={view.lock} measure={measureZoneSheet} />;
  // The read has answered and the slot draws nothing: the next held visit keeps no box here.
  forgetFootprint('today.zone');
  return null;
}

/** The class of the Zone slot last measured on this page: the cream sheet (a parent's card, the locked line) or the
 *  girl's countdown. Memory only, like the footprint itself; a document belongs to one person. */
let zoneHeldClass = 'home-sheet zm';

/** Records the Zone slot's height on Today whenever a slot renders (smooth pass CONTRACT.md §3.3). */
function measureZoneSheet(el: HTMLElement | null): void {
  if (el === null) return;
  zoneHeldClass = 'home-sheet zm';
  recordFootprint('today.zone', el);
}
function measureZoneGirl(el: HTMLElement | null): void {
  if (el === null) return;
  zoneHeldClass = 'zg';
  recordFootprint('today.zone', el);
}

/**
 * The house lock in words (F6, C45): the one sentence, whose zones still keep
 * it locked, and for a parent an Unlock that asks once. It paints cream, so it
 * takes `--ink*`; the lock is said in words and a symbol, never colour alone.
 */
export function ZoneLockBlock({ lock, canUnlock = false, busy = false, asking = false, onUnlock = NO_UNLOCK, wall = false, doneIds = [], onDone }: {
  lock: ZoneLock; canUnlock?: boolean; busy?: boolean; asking?: boolean; onUnlock?: () => void; wall?: boolean;
  /** A parent's Done beside each girl whose zones keep the house locked (C47). */
  doneIds?: string[]; onDone?: (girl: { user_id: string; name: string }) => void;
}) {
  const [ask, setAsk] = useState(asking);
  const confirm = zoneUnlockConfirm();
  return (
    <div className={`zm-lock${wall ? ' zm-lock-wall' : ''}`} data-lock="locked">
      <p className="zm-lock-line" role="status"><span aria-hidden="true">🔒 </span>{ZONE_LOCK_LINE}</p>
      {lock.open.length ? (
        <ul className="zm-lock-open" aria-label="Zones still open">
          {lock.open.map(girl => (
            <li key={girl.user_id}><span className="g" aria-hidden="true">{girl.glyph}</span><span className="t"><b>{girl.name}</b> still has {zoneLockZones(girl.zones)}</span>
              {onDone && doneIds.includes(girl.user_id) ? <ZoneDoneButton name={girl.name} busy={busy} onDone={() => onDone(girl)} /> : null}</li>
          ))}
        </ul>
      ) : null}
      {!canUnlock ? null : ask ? (
        <div className="zm-confirm" role="group" aria-label={confirm.question}>
          <p>{confirm.question}<small>{confirm.detail}</small></p>
          <div className="row2">
            <button className="zbtn danger" type="button" disabled={busy} onClick={() => { setAsk(false); onUnlock(); }}>{confirm.yes}</button>
            <button className="zbtn quiet" type="button" onClick={() => setAsk(false)}>Keep it locked</button>
          </div>
        </div>
      ) : (
        <button className="zbtn quiet zm-unlock" type="button" disabled={busy} onClick={() => setAsk(true)}><span aria-hidden="true">🔓</span>Unlock</button>
      )}
    </div>
  );
}
const NO_UNLOCK = () => undefined;

/** A girl's home while the house stays locked: the line, above her ordinary list, where her zones already are. */
export function ZoneLockedHome({ me, lock, measure }: { me: Person; lock: ZoneLock; measure?: (el: HTMLElement | null) => void }) {
  const mine = lock.open.some(g => g.user_id === me.id);
  return (
    <section className="home-sheet zm" aria-label="The house is locked" data-zone="locked" ref={measure}>
      <ZoneLockBlock lock={{ ...lock, open: [] }} />
      <p className="zm-sub">{mine ? 'Finish your zones on your Tasks list to unlock them.' : 'Your zones are done. They unlock when every zone is done.'}</p>
    </section>
  );
}

export function ZoneRollCall({ last }: { last: ZoneLast }) {
  const ending = zoneEnding(last);
  return (
    <div className="zm-last" aria-label="Earlier today">
      <div className="zm-last-head">
        <span className="k">Earlier today · ended {zoneTime(last.ended_at)}</span>
        <span className="o">{last.outcome === 'swept' ? '✓ ' : ''}<b>{ending.head}</b> · {ending.more}</span>
      </div>
      <ul className="zm-roll">
        {last.girls.map(girl => (
          <li key={girl.user_id ?? girl.name} className={girl.finished_at ? 'done' : 'not'}>
            <span className="g" aria-hidden="true">{girl.glyph}</span>
            <span className="nt"><span className="n">{girl.name}</span><span className="t">{girl.finished_at ? `done ${zoneTime(girl.finished_at, false)}` : 'not finished'}</span></span>
            {girl.finished_at ? <Seal /> : <span className="ring" aria-hidden="true" />}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ZoneHomeCard({ me, view, skew, onView, act = api.zoneControl, unlock = api.zoneUnlock, markDone = api.zoneGirlDone, measure }: {
  me: Person; view: ZoneModeView; skew: number; onView: (view: ZoneModeView) => void;
  /** Today records the card's height for its held box (smooth pass CONTRACT.md §3.3). */
  measure?: (el: HTMLElement | null) => void;
  act?: (action: ZoneAction) => ReturnType<typeof api.zoneControl>;
  unlock?: () => ReturnType<typeof api.zoneUnlock>;
  markDone?: (userId: string) => ReturnType<typeof api.zoneGirlDone>;
}) {
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<'stop' | 'restart' | null>(null);
  const [toast, setToast] = useState('');
  const [problem, setProblem] = useState('');
  const [minutes, setMinutes] = useState<number | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    api.zoneSettings().then(s => { if (mounted.current) setMinutes(s.minutes); }).catch(() => undefined);
    return () => { mounted.current = false; };
  }, []);
  const serverNow = useZoneTick(view.active) + skew;
  const session = view.active ? view.session : null;
  const controls = zoneControls(view, view.can_control);

  const doneIds = zoneDoneTargets(view, view.can_control);
  /** A control, Unlock, or a parent's Done beside one girl (C47), which acts at once. */
  const run = async (action: ZoneAction | 'unlock' | { done: { user_id: string; name: string } }) => {
    if (busy) return;
    setBusy(true); setProblem(''); setToast(''); setAsk(null);
    try {
      const answer = action === 'unlock' ? await unlock() : typeof action === 'object' ? await markDone(action.done.user_id) : await act(action);
      if (!mounted.current) return;
      if (answer.ok) {
        onView(answer.view);
        setToast(action === 'unlock' ? 'Unlocked. The TV and computers are free.' : typeof action === 'object' ? zoneGirlDoneLine(action.done.name) : zoneDoneLine(action, answer.view));
      }
      else setProblem(answer.message);
    } catch (error) {
      if (mounted.current) setProblem(error instanceof Error ? error.message : 'Zone mode did not answer.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const press = (action: ZoneAction) => { if (zoneAsks(action)) { setAsk(action as 'stop' | 'restart'); setToast(''); } else void run(action); };
  const messages = (
    <>
      {problem ? <p className="zm-problem" role="alert">{problem}</p> : null}
      <p className="zm-toast" role="status">{toast}</p>
    </>
  );

  if (!session) {
    const locked = zoneHouseLocked(view);
    return (
      <section className="home-sheet zm" aria-labelledby="zm-title" data-zone={locked ? 'locked' : 'idle'} ref={measure}>
        <div className="zm-head">
          <span className="zm-broom" aria-hidden="true"><Icon name="broom" /></span>
          <div>
            <h2 className="zm-title" id="zm-title">Zone mode</h2>
            <p className="zm-sub">{minutes ?? 30} minutes. Pat calls it on every speaker, the lights turn zone blue, every screen counts down.</p>
          </div>
        </div>
        {locked ? <ZoneLockBlock lock={locked} canUnlock={view.can_control} busy={busy} onUnlock={() => void run('unlock')}
          doneIds={doneIds} onDone={girl => void run({ done: girl })} /> : null}
        {controls.includes('start') ? (
          <button className="home-cta zm-start" type="button" disabled={busy} onClick={() => press('start')}>
            <Icon name="play" />{busy ? 'Starting…' : 'Start zone mode'}
          </button>
        ) : null}
        {messages}
        {view.last ? <ZoneRollCall last={view.last} /> : null}
      </section>
    );
  }

  const left = zoneSecondsLeft(session, serverNow);
  const confirm = ask ? zoneConfirm(ask, session.minutes) : null;
  return (
    <section className="home-sheet zm is-live" aria-labelledby="zm-title" data-zone="running" ref={measure}>
      <h2 className="zm-live" id="zm-title"><span className="zm-dot" aria-hidden="true" />Zone mode is on · {session.part === 'morning' ? 'morning' : 'evening'}</h2>
      <div className="zm-clockrow">
        <p className="zm-clock" role="timer" aria-label={clockLabel(left)}>{zoneClockText(left)}</p>
        <div className="zm-clockmeta">
          <span><b>left</b> · ends <b>{zoneTime(session.ends_at)}</b></span>
          <span>{capital(zoneStartedLine(session, me.name))}</span>
        </div>
      </div>
      <ZoneTrack session={session} serverNow={serverNow} variant="zm" />
      <ul className="zm-faces" aria-label={byKids('The kids', 'Who is taking part')}>
        {session.girls.map(girl => {
          const open = girl.open.length;
          return (
            <li key={girl.user_id} className={`zm-face${girl.finished_at ? ' is-done' : ''}`}>
              <span className="zm-av" aria-hidden="true">{girl.glyph}{girl.finished_at ? <Seal /> : null}</span>
              <span className="zm-face-name">{girl.name}</span>
              <span className="zm-face-state">{girl.finished_at ? '✓ done' : `${open} left`}</span>
              {doneIds.includes(girl.user_id) ? <ZoneDoneButton name={girl.name} busy={busy} onDone={() => void run({ done: girl })} /> : null}
            </li>
          );
        })}
      </ul>
      <ZoneHouseChips house={session.house} className="zm-house" />
      {confirm ? (
        <div className="zm-confirm" role="group" aria-label={confirm.question}>
          <p>{confirm.question}<small>{confirm.detail}</small></p>
          <div className="row2">
            <button className="zbtn danger" type="button" disabled={busy} onClick={() => void run(ask!)}>{confirm.yes}</button>
            <button className="zbtn quiet" type="button" onClick={() => setAsk(null)}>Keep going</button>
          </div>
        </div>
      ) : (
        <div className="zm-controls">
          <button className="zbtn" type="button" disabled={busy} onClick={() => press('extend')}><b>+5</b>&nbsp;min</button>
          <button className="zbtn quiet" type="button" disabled={busy} onClick={() => press('restart')}><ZoneGlyph name="restart" />Restart</button>
          <button className="zbtn danger" type="button" disabled={busy} onClick={() => press('stop')}><ZoneGlyph name="stop" />Stop</button>
        </div>
      )}
      {messages}
    </section>
  );
}

function capital(text: string) { return text.charAt(0).toUpperCase() + text.slice(1); }

export function ZoneHouseChips({ house, className }: { house: ZoneSession['house']; className: string }) {
  return (
    <ul className={className} aria-label="The house">
      {zoneHouseParts(house).map(part => (
        <li key={part.key} className={part.state === 'ok' ? 'ok' : part.state}>
          <span aria-hidden="true">{part.symbol}</span><b>{part.word}</b> {part.rest}
        </li>
      ))}
    </ul>
  );
}

// ── a girl's open Burrow ─────────────────────────────────────────────────────

function ZoneRow({ item, saving, onMark }: { item: TaskItem; saving: boolean; onMark: (item: TaskItem, at?: TapPoint) => void }) {
  const room = zoneRoom(item.name);
  return (
    <div className={`tasks-entry${item.done ? ' is-done' : ''}`}>
      <div className="tasks-row">
        <button className="btn btn-quiet tasks-check" type="button" aria-pressed={item.done} aria-label={`${item.done ? 'Untick' : 'Tick'} ${room}`} data-saving={saving ? '' : undefined} onClick={event => onMark(item, tapPoint(event))}>
          <span className="tasks-box" aria-hidden="true">{item.done ? '✓' : ''}</span>
        </button>
        <span className="tasks-picture" aria-hidden="true"><TaskPictureMark picture={item.picture} name={item.name} size={60} fill /></span>
        <div className="tasks-text">
          <span className="tasks-name">{room}</span>
          <span className="tasks-meta">{item.done ? `Done · ${TASK_PART_LABEL[item.part]}` : `${TASK_PART_LABEL[item.part]} · to do`}</span>
        </div>
      </div>
      {item.state === 'sent_back' ? <p className="tasks-note">Sent back: have another look{item.note ? `. ${item.note}` : '.'}</p> : null}
    </div>
  );
}

export function ZoneGirl({ me, session, skew, initial, measure }: { me: Person; session: ZoneSession; skew: number; initial?: TasksToday; measure?: (el: HTMLElement | null) => void }) {
  const { today, problem, saving, mark } = useTasksToday(initial);
  const [toast, setToast] = useState('');
  const serverNow = useZoneTick(true) + skew;
  return <ZoneGirlView me={me} session={session} serverNow={serverNow} today={today} problem={problem} saving={saving} toast={toast} measure={measure}
    onMark={async (item, at) => {
      const next = await mark(item, undefined, at);
      if (!next) return;
      const rows = zoneRowsFor(next.items, session.part), room = zoneRoom(item.name);
      setToast(rows.length && rows.every(r => r.done) ? 'All your zones are done. Pat is telling the house.' : !item.done ? `✓ ${room} ticked.` : `${room} unticked.`);
    }} />;
}

const NOT_SAVING = (): boolean => false;

/** The girl's screen, from data alone (rendered directly in tests). */
export function ZoneGirlView({ me, session, serverNow, today, problem = '', saving = NOT_SAVING, toast = '', onMark, measure }: {
  me: Person; session: ZoneSession; serverNow: number; today: TasksToday | null; problem?: string; toast?: string; onMark: (item: TaskItem, at?: TapPoint) => void;
  /** Whether that one zone's tick is saving: only its box carries the in-flight cue (ISC-59). */
  saving?: (item: TaskItem) => boolean;
  /** Today records the countdown's height for its held box (smooth pass CONTRACT.md §3.3). */
  measure?: (el: HTMLElement | null) => void;
}) {
  const left = zoneSecondsLeft(session, serverNow);
  const moment = zoneMoment(session, serverNow);
  const mine = session.girls.find(g => g.user_id === me.id);
  const rows = today ? zoneRowsFor(today.items, session.part) : [];
  const open = rows.filter(r => !r.done);
  const finished = rows.length > 0 && open.length === 0;
  const doneCount = session.girls.filter(g => g.user_id === me.id ? finished || !!g.finished_at : !!g.finished_at).length;
  return (
    <div className="zg" data-zone="girl" data-no-page-motion="" ref={measure}>
      <section className={`zg-banner${moment.lastCall ? ' is-lastcall' : ''}`} aria-label="Zone mode">
        <p className="zg-live"><Icon name="broom" />Zone mode<Icon name="broom" className="i flip" /></p>
        <p className="zg-clock" role="timer" aria-label={clockLabel(left)}>{zoneClockText(left)}</p>
        <p className="zg-clock-l"><b>{moment.lastCall ? 'Last call' : 'minutes left'}</b> · ends <b>{zoneTime(session.ends_at, false)}</b></p>
        <ZoneTrack session={session} serverNow={serverNow} variant="zg" />
        {moment.banner ? <p className="zg-next zg-called"><b>★ {zoneCallBanner(moment.banner)} ★</b></p>
          : moment.next ? <p className="zg-next">Next call: <b>{zoneCallNext(moment.next)}</b></p> : null}
      </section>

      {problem ? <p className="zg-toast" role="alert">{problem}</p> : null}
      {!mine && rows.length === 0 ? (
        <section className="card zg-card" aria-label="Your zones"><p className="zg-tip">You have no zones this time. Cheer everyone on.</p></section>
      ) : !today ? (
        <section className="card zg-card" aria-label="Your zones"><p className="zg-tip" role="status">Opening your zones…</p></section>
      ) : finished ? (
        <section className="card zg-card zg-win" aria-label="Your zones">
          <div className="sparks" aria-hidden="true">{SPARKS.map(([x, y], i) => <span key={i} className="spark" style={{ left: `${x}%`, top: `${y}%`, animationDelay: `${(i * 0.2).toFixed(1)}s` }} />)}</div>
          <Seal />
          <p className="k">All zones done</p>
          <h2>You finished your zones!</h2>
          <p>{mine?.finished_at ? `${zoneTime(mine.finished_at)} · ` : ''}{session.house.voice === 'ok' ? 'Pat told the house.' : 'Well done.'}</p>
          <details className="zg-mine"><summary>Your {rows.length} zone{rows.length === 1 ? '' : 's'} ✓</summary>
            {rows.map(item => <ZoneRow key={`${item.id}:${item.part}`} item={item} saving={saving(item)} onMark={onMark} />)}
          </details>
        </section>
      ) : (
        <section className="card zg-card" aria-labelledby="zg-mine-h">
          <div className="zg-head"><h2 id="zg-mine-h">Your zones</h2><span className="c"><b>{open.length} left</b> of {rows.length}</span></div>
          <div className="zg-boxes" aria-hidden="true">{[...rows].sort((a, b) => Number(b.done) - Number(a.done)).map(r => <i key={`${r.id}:${r.part}`} className={r.done ? 'done' : ''}>{r.done ? '✓' : ''}</i>)}</div>
          {rows.map(item => <ZoneRow key={`${item.id}:${item.part}`} item={item} saving={saving(item)} onMark={onMark} />)}
          <p className="zg-tip">Tick a box when the room is done.{byKids(' A parent can send it back.', '')}</p>
        </section>
      )}
      <p className="zg-toast" role="status">{toast}</p>

      <section aria-labelledby="zg-house-h">
        <div className="zg-sec"><h2 id="zg-house-h">The house</h2><span className="n">{doneCount} of {session.girls.length} done</span></div>
        <ul className="zg-faces">
          {session.girls.map(girl => {
            const me_ = girl.user_id === me.id;
            const done = me_ ? finished || !!girl.finished_at : !!girl.finished_at;
            const leftCount = me_ && today ? open.length : girl.open.length;
            return (
              <li key={girl.user_id} className={`zg-face${done ? ' done' : ''}${me_ ? ' me' : ''}`}>
                <span className="zg-av" aria-hidden="true">{girl.glyph}{done ? <Seal /> : null}</span>
                <span className="zg-fn">{me_ ? 'You' : girl.name}</span>
                <span className="zg-fs">{done ? '✓ done' : `${leftCount} left`}</span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

const SPARKS: [number, number][] = [[8, 8], [18, 26], [10, 44], [24, 6], [76, 6], [90, 24], [82, 42], [70, 26], [30, 30], [64, 10]];

