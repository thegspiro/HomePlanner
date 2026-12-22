import { useRef, useState } from 'react';
import { Icon, Seal } from '../icons.tsx';
import type { TaskPerson } from '../tasks-client.ts';
import {
  zoneAsks, zoneCallBanner, zoneCallNext, zoneClockText, zoneConfirm, zoneEnding, zoneHouseParts, zoneMoment,
  zonePartWords, zoneRoom, zoneSecondsLeft, zoneStartedLine, zoneTeam, zoneTime,
  type ZoneAction, type ZoneLast, type ZoneSession, type ZoneWallScreen,
  ZONE_LOCK_LINE, zoneLockZones, zoneUnlockConfirm, type ZoneLock,
} from '../zone-mode.ts';
import { ZoneDoneButton, ZoneGlyph, ZoneTrack } from './ZoneMode.tsx';
import { TaskPersonMark, TaskPictureMark } from './TaskMarks.tsx';
import { byKids, kidsOff } from '../words.ts';

/**
 * ZONE MODE on the kitchen wall (Phase 48, C27; mockup zone-mode-wall.html,
 * approved 2026-11-02).
 *
 * While a session runs the wall is a scoreboard: the big clock, the call
 * banner for the minute after each call (otherwise "Next call"), every girl in
 * family order (never ranked) with her open zones by name, and a finished girl
 * marked by a double rule, a seal AND the words. A swept or buzzer ending holds
 * for two minutes, then the normal wall returns. A parent wall session (face,
 * then PIN) gets the controls in the footer.
 *
 * Everything on the ground takes `--on-*`; the girls' cards and the roll call
 * paint cream and take `--ink*`.
 *
 * The Pi's one typeface (P052) has no emoji and no symbol font behind it, so
 * nothing here prints a person's glyph or a pictograph (wall beats F8, the
 * polish run): a person is her mark (TaskPersonMark: her chosen face, or her
 * letter in a gold ring) beside her name, and every tick, cross, star and lock
 * is a drawn shape beside its words (test/tasks-wall-glyphs.test.tsx).
 */

/** The parents' doors: the ids are what the PIN and the house see; the names are only drawn and read aloud (2026-11-23: "Mommy and Daddy"). */
const PARENTS: TaskPerson[] = [{ id: 'mum', name: 'Mommy', glyph: 'M' }, { id: 'dad', name: 'Daddy', glyph: 'D' }];

/** A house part's state as a drawn mark (the words beside it carry it too): a tick, a cross, "…" or "–". */
function HouseMark({ state, symbol }: { state: string; symbol: string }) {
  if (state === 'ok') return <Icon name="check" className="i zw-house-i" />;
  if (state === 'failed') return <Icon name="close" className="i zw-house-i" />;
  return <span className="zw-house-t" aria-hidden="true">{symbol}</span>;
}

/** The ribbon's star: a drawn shape, presentation only. */
const Star = () => <span className="zw-star" aria-hidden="true" />;

/** An open lock for Unlock: the shackle lifted off the body, presentation only. */
function OpenLock() {
  return (
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="5" y="10.5" width="14" height="9.5" rx="1.5" /><path d="M8 10.5V8a4 4 0 0 1 7.6-1.7" />
    </svg>
  );
}

export type ZoneWallFoot = {
  /** The parent who is in, and the seconds before the wall locks; null while locked. */
  parent: { name: string; left: number } | null;
  controls: ZoneAction[];
  busy: boolean;
  problem: string;
  onAct: (action: ZoneAction) => void;
  onParent: (person: TaskPerson) => void;
  /** The Keepers by name, whose PINs work the controls while the kids switch is off; with it on the parents' doors are drawn. */
  keepers?: TaskPerson[];
  /** The house lock (F6): a parent who is in may lift it; Unlock asks once. */
  canUnlock?: boolean;
  onUnlock?: () => void;
  /** A parent who is in may mark a girl done in one tap (C47). */
  canDone?: boolean;
  onDone?: (userId: string) => void;
};

/** A parent's Done on the wall: only while a parent is in, never for a girl's session. */
export type ZoneWallDone = { ids: string[]; busy: boolean; onDone: (userId: string) => void } | null;

/**
 * Which girls get a Done on this screen (C47): her zones still open in the
 * running session, or still keeping the house locked after a buzzer.
 */
function wallDone(screen: Exclude<ZoneWallScreen, { kind: 'normal' }>, foot: ZoneWallFoot): ZoneWallDone {
  if (!foot.parent || !foot.canDone || !foot.onDone) return null;
  const ids = screen.kind === 'running'
    ? screen.session.girls.filter(g => !g.finished_at && g.open.length > 0).map(g => g.user_id)
    : (screen.lock?.state === 'locked' ? screen.lock.open.filter(g => g.zones.length > 0).map(g => g.user_id) : []);
  return { ids, busy: foot.busy, onDone: foot.onDone };
}

export function ZoneWall({ screen, serverNow, onFace, foot }: {
  screen: Exclude<ZoneWallScreen, { kind: 'normal' }>;
  serverNow: number;
  onFace: (person: TaskPerson) => void;
  foot: ZoneWallFoot;
}) {
  const done = wallDone(screen, foot);
  return (
    <div className={`zw${screen.kind === 'running' && zoneMoment(screen.session, serverNow).lastCall ? ' is-lastcall' : ''}`} data-zone={screen.kind}>
      {screen.kind === 'running'
        ? <ZoneScoreboard session={screen.session} serverNow={serverNow} onFace={onFace} done={done} />
        : screen.kind === 'locked'
          ? <ZoneWallLocked lock={screen.lock} onFace={onFace} done={done} />
          : <ZoneWallEnd last={screen.last} until={screen.until} lock={screen.lock ?? null} done={done} />}
      <ZoneFoot foot={foot} kind={screen.kind} />
    </div>
  );
}

export function ZoneScoreboard({ session, serverNow, onFace, done = null }: { session: ZoneSession; serverNow: number; onFace: (person: TaskPerson) => void; done?: ZoneWallDone }) {
  const left = zoneSecondsLeft(session, serverNow);
  const moment = zoneMoment(session, serverNow);
  const team = zoneTeam(session);
  // A girl who has just finished gets the stamp once, for a moment; never on first sight of the wall.
  const seen = useRef<Map<string, number> | null>(null);
  const firstSight = seen.current === null;
  seen.current ??= new Map();
  for (const g of session.girls) {
    if (g.finished_at && !seen.current.has(g.user_id)) seen.current.set(g.user_id, firstSight ? 0 : Date.now());
    if (!g.finished_at) seen.current.delete(g.user_id);
  }
  const fresh = (id: string) => Date.now() - (seen.current?.get(id) ?? 0) < 1500;
  const rows = Math.max(1, Math.ceil(session.girls.length / 3));
  return (
    <>
      <section className="zw-hero" aria-label="Zone mode">
        <h1 className="zw-title"><Icon name="broom" />Zone mode<Icon name="broom" className="i flip" /></h1>
        <p className="zw-sub">{zonePartWords(session.part)} · {zoneStartedLine(session)}</p>
        <p className="zw-clock" role="timer" aria-label={`${Math.floor(left / 60)} minutes ${left % 60} seconds left`}>{zoneClockText(left)}</p>
        <p className="zw-clock-l"><b>{moment.lastCall ? 'Last call' : 'minutes left'}</b> · ends <b>{zoneTime(session.ends_at, false)}</b></p>
        <div className="zw-ribbon-slot">
          {moment.banner ? <div className="zw-ribbon" role="status"><Star />{zoneCallBanner(moment.banner)}<Star /></div>
            : moment.next ? <p className="zw-next">Next call: <b>{zoneCallNext(moment.next)}</b></p> : null}
        </div>
        <ZoneTrack session={session} serverNow={serverNow} variant="zw" wide />
        <ul className="zw-house" aria-label="The house">
          {zoneHouseParts(session.house).map(part => (
            <li key={part.key} className={part.state}><HouseMark state={part.state} symbol={part.symbol} /> <b>{part.word}</b> {part.rest}</li>
          ))}
        </ul>
      </section>

      <div className="zw-team">
        <p>{team.words} <small>· {team.rest}</small></p>
        <div className="zw-pips" aria-hidden="true">
          {session.girls.map(g => <span key={g.user_id} className={g.finished_at ? 'done' : ''}><TaskPersonMark id={g.user_id} name={g.name} size={40} />{g.finished_at ? <Seal /> : null}</span>)}
        </div>
      </div>

      <div className={`zw-grid zw-rows-${rows}${kidsOff() && session.girls.length < 3 ? ` zw-cols-${session.girls.length}` : ''}`}>
        {session.girls.map(g => {
          const person = { id: g.user_id, name: g.name, glyph: g.glyph };
          const leftCount = g.total - g.done_count;
          const who = (
            <button className="zw-who" type="button" aria-label={`Open ${g.name}’s list with a PIN`} onClick={() => onFace(person)}>
              <span className="zw-glyph" aria-hidden="true"><TaskPersonMark id={g.user_id} name={g.name} size={56} /></span>
              <span className="zw-name">{g.name}</span>
              {g.finished_at ? null : <span className="zw-left"><b>{leftCount} left</b>of {g.total}</span>}
            </button>
          );
          if (g.finished_at) return (
            <article key={g.user_id} className={`zw-card is-done${fresh(g.user_id) ? ' just-done' : ''}`} aria-label={`${g.name}, all zones done`}>
              {who}
              <div className="zw-done"><Seal /><p className="k">All zones done</p><p className="t">finished {zoneTime(g.finished_at, false)}</p></div>
            </article>
          );
          return (
            <article key={g.user_id} className="zw-card" aria-label={`${g.name}, ${leftCount} zone${leftCount === 1 ? '' : 's'} left`}>
              {who}
              <div className="zw-boxes" aria-hidden="true">{Array.from({ length: g.total }, (_, i) => <i key={i} className={i < g.done_count ? 'done' : ''}>{i < g.done_count ? <Icon name="check" /> : null}</i>)}</div>
              <ul className="zw-zones">
                {g.open.slice(0, g.open.length > 4 ? 3 : 4).map(z => (
                  <li key={z.task_id} style={{ maxHeight: '76px', overflow: 'hidden' }}><span className="bx" aria-hidden="true" /><span className="pic" aria-hidden="true"><TaskPictureMark picture="" name={z.name} size={36}/></span><span className="nm">{zoneRoom(z.name)}</span></li>
                ))}
                {g.open.length > 4 ? <li key="more" className="zw-more"><span className="nm">+{g.open.length - 3} more</span></li> : null}
              </ul>
              {done?.ids.includes(g.user_id) ? (
                <div className="zw-card-end">
                  <p className="zw-card-foot">{g.done_count} of {g.total} done</p>
                  <ZoneDoneButton name={g.name} busy={done.busy} onDone={() => done.onDone(g.user_id)} wall />
                </div>
              ) : <p className="zw-card-foot">{g.done_count} of {g.total} done</p>}
            </article>
          );
        })}
      </div>
    </>
  );
}

const WALL_SPARKS = Array.from({ length: 14 }, (_, i) => {
  const a = (i / 14) * Math.PI * 2, r = 175 + (i % 3) * 30;
  return { left: 130 + Math.cos(a) * r - 7, top: 130 + Math.sin(a) * r - 7, delay: (i * 0.17).toFixed(2) };
});

/**
 * The house stays locked after the session (F6, C45): the one sentence, and
 * each girl whose zones still keep it locked, by name and room. Her card is
 * the door to her PIN, so she can tick the rest right here.
 */
export function ZoneWallLocked({ lock, onFace, done = null }: { lock: ZoneLock; onFace: (person: TaskPerson) => void; done?: ZoneWallDone }) {
  const girls = lock.open;
  return (
    <section className="zw-end zw-locked" aria-live="polite" aria-label={ZONE_LOCK_LINE}>
      <h1><Icon name="lock" className="i zw-lock-i" />TV and computers locked</h1>
      <p className="s1">until zones are done</p>
      <p className="s2">{girls.length ? 'Tap your face, then your PIN, to tick what is left.' : 'Waiting for the last tick.'}</p>
      {girls.length ? (
        <ul className={`zw-roll zw-roll-${Math.min(3, Math.max(1, girls.length))}`}>
          {girls.map(g => (
            <li key={g.user_id} className="not">
              <button className="zw-locked-who" type="button" aria-label={`Open ${g.name}’s list with a PIN`} onClick={() => onFace({ id: g.user_id, name: g.name, glyph: g.glyph })}>
                <span className="g" aria-hidden="true"><TaskPersonMark id={g.user_id} name={g.name} size={96} /></span>
                <span className="n">{g.name}</span>
                <span className="st"><span className="ring" aria-hidden="true" />still has {zoneLockZones(g.zones)}</span>
              </button>
              {done?.ids.includes(g.user_id) ? <ZoneDoneButton name={g.name} busy={done.busy} onDone={() => done.onDone(g.user_id)} wall /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function ZoneWallEnd({ last, until, lock = null, done = null }: { last: ZoneLast; until: number; lock?: ZoneLock | null; done?: ZoneWallDone }) {
  const swept = last.outcome === 'swept';
  const ending = zoneEnding(last);
  // A Done acts on the person of its own row, found in the lock by id: two people may share a name (C47).
  const doneButton = ({ user_id, name }: ZoneLast['girls'][number]) => {
    const target = done && lock ? lock.open.find(o => o.user_id === user_id && done.ids.includes(o.user_id)) : undefined;
    return target && done ? <ZoneDoneButton name={name} busy={done.busy} onDone={() => done.onDone(target.user_id)} wall /> : null;
  };
  return (
    <section className="zw-end" aria-live="polite" aria-label="Zone mode is over">
      <h1 className={swept ? '' : 'big'}>{ending.title}</h1>
      <div className="sealwrap">
        {swept ? <><Seal />{WALL_SPARKS.map((s, i) => <span key={i} className="spark" style={{ left: `${s.left}px`, top: `${s.top}px`, animationDelay: `${s.delay}s` }} />)}</>
          : <span className="ring-big" aria-hidden="true"><ZoneGlyph name="clock" /></span>}
      </div>
      <p className="s1">{ending.line}</p>
      <p className="s2">{ending.sub}</p>
      <ul className={`zw-roll zw-roll-${Math.min(3, Math.max(1, last.girls.length))}`}>
        {last.girls.map(g => (
          <li key={g.user_id ?? g.name} className={g.finished_at ? 'done' : 'not'}>
            <span className="g" aria-hidden="true"><TaskPersonMark id={g.user_id ?? ''} name={g.name} size={96} /></span>
            <span className="n">{g.name}</span>
            {g.finished_at
              ? <span className="st"><Seal />done {zoneTime(g.finished_at, false)}</span>
              : <span className="st"><span className="ring" aria-hidden="true" />not finished</span>}
            {!g.finished_at && g.open.length ? <p className="open">still open: {g.open.map(z => zoneRoom(z.name)).join(', ')}</p> : null}
            {doneButton(g)}
          </li>
        ))}
      </ul>
      {lock
        ? <p className="zw-back zw-lockline"><Icon name="lock" className="i zw-lock-i" /><b>{ZONE_LOCK_LINE}.</b></p>
        : <p className="zw-back">The wall goes back to normal at {zoneTime(until, false)}.</p>}
    </section>
  );
}

function ZoneFoot({ foot, kind }: { foot: ZoneWallFoot; kind: ZoneWallScreen['kind'] }) {
  const [ask, setAsk] = useState<'stop' | 'restart' | 'unlock' | null>(null);
  const press = (action: ZoneAction) => { if (zoneAsks(action)) setAsk(action as 'stop' | 'restart'); else foot.onAct(action); };
  const unlocking = ask === 'unlock' && !!foot.parent && !!foot.canUnlock;
  const confirm = ask && ask !== 'unlock' && foot.parent && foot.controls.includes(ask) ? zoneConfirm(ask, 0) : null;
  const unlockConfirm = zoneUnlockConfirm();
  const doors = kidsOff() ? foot.keepers ?? [] : PARENTS;
  return (
    <footer className="zw-foot">
      <div className="zw-foot-l">
        {foot.parent
          ? <p><b>{foot.parent.name}</b> is in · <span className="zw-lock">locks in {foot.parent.left} s</span></p>
          : <p>{kind === 'running' || kind === 'locked' ? 'Tap your face, then your PIN, to tick a zone.' : byKids('Well done, kids.', 'Well done, everyone.')}</p>}
        {foot.problem ? <p className="zw-problem" role="alert">{foot.problem}</p> : null}
      </div>
      <div className="zw-parents">
        {!foot.parent ? (
          <>
            {doors.length ? <span className="lab">{byKids('Parent', 'Keeper')}</span> : null}
            {doors.map(p => <button key={p.id} className="zw-face" type="button" aria-label={`Open with ${p.name}’s PIN`} onClick={() => foot.onParent(p)}><TaskPersonMark id={p.id} name={p.name} size={56} /><span className="zw-face-name">{p.name}</span></button>)}
          </>
        ) : unlocking ? (
          <div className="zw-confirm" role="group" aria-label={unlockConfirm.question}>
            <p>{unlockConfirm.question}</p>
            <button className="zbtn danger" type="button" disabled={foot.busy} onClick={() => { setAsk(null); foot.onUnlock?.(); }}>{unlockConfirm.yes}</button>
            <button className="zbtn ground" type="button" onClick={() => setAsk(null)}>Keep it locked</button>
          </div>
        ) : confirm ? (
          <div className="zw-confirm" role="group" aria-label={confirm.question}>
            <p>{ask === 'restart' ? 'Restart the clock from now?' : confirm.question}</p>
            <button className="zbtn danger" type="button" disabled={foot.busy} onClick={() => { const a = ask as 'stop' | 'restart'; setAsk(null); foot.onAct(a); }}>{confirm.yes}</button>
            <button className="zbtn ground" type="button" onClick={() => setAsk(null)}>Keep going</button>
          </div>
        ) : (
          [...(foot.canUnlock ? [<button key="unlock" className="zbtn ground" type="button" disabled={foot.busy} onClick={() => setAsk('unlock')}><OpenLock />Unlock</button>] : []),
          ...foot.controls.map(action => action === 'start'
            ? <button key={action} className="zbtn" type="button" disabled={foot.busy} onClick={() => press('start')}><Icon name="play" />{kind === 'running' ? 'Start zone mode' : 'Start zone mode again'}</button>
            : action === 'extend'
              ? <button key={action} className="zbtn" type="button" disabled={foot.busy} onClick={() => press('extend')}><b>+5</b>&nbsp;minutes</button>
              : action === 'restart'
                ? <button key={action} className="zbtn ground" type="button" disabled={foot.busy} onClick={() => press('restart')}><ZoneGlyph name="restart" />Restart</button>
                : <button key={action} className="zbtn danger" type="button" disabled={foot.busy} onClick={() => press('stop')}><ZoneGlyph name="stop" />Stop</button>)]
        )}
      </div>
    </footer>
  );
}
