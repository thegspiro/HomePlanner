/**
 * ZONE MODE on the screens (Phase 48, client lane): the countdown math, the
 * view each surface shows, the control gating, the polling loop, the settings
 * form's patch, and the rendered home card, girl's countdown and wall
 * scoreboard. Each test names the claim it carries (ISA F4: C25–C29).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Person, TasksToday, ZoneModeView, ZoneSettings } from '../client/src/api.ts';
import {
  startZonePolling, zoneAsks, zoneCalls, zoneClockText, zoneControls, zoneEnding, zoneHouseParts, zoneMoment,
  zoneHomeSlot, zonePollDelay, zoneRoom, zoneRowsFor, zoneSecondsLeft, zoneSkew, zoneStartedLine, zoneTrack, zoneWallScreen,
  ZONE_HOLD_MS, ZONE_POLL_ACTIVE_MS, ZONE_POLL_IDLE_MS, type ZoneSession,
} from '../client/src/zone-mode.ts';
import { ZoneGirlView, ZoneHomeCard } from '../client/src/screens/ZoneMode.tsx';
import { ZoneWall, type ZoneWallFoot } from '../client/src/screens/ZoneWall.tsx';
import { zoneSettingsPatch } from '../client/src/screens/ZoneSettings.tsx';
import { pictureFor } from '../shared/tasks-pictures.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const MIN = 60_000;
/** 07:10 Tuesday in Pine Ridge, as the server fixture. */
const T0 = Date.parse('2026-11-03T13:10:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const NOOP = () => undefined;

const GIRLS = [
  ['u-maya', 'Maya', '🦊', ['Living Room zone', 'Backyard zone', 'Girls Bathroom zone'], 1, 4],
  ['u-leo', 'Leo', '🦡', ['Front Porch zone'], 2, 3],
  ['u-nora', 'Nora', '🐈', ['Study zone', 'Dining Room zone'], 2, 4],
  ['u-eli', 'Eli', '🦉', [], 2, 2],
  ['u-maya', 'Maya', '🐝', ['Shoe Closet zone'], 1, 2],
  ['u-eli', 'Eli', '🌸', [], 1, 1],
] as const;

function session(over: Partial<ZoneSession> = {}, at = T0 + 6 * MIN + 19_000): ZoneSession {
  return {
    id: 'zone_1', part: 'morning', minutes: 30, started_at: iso(T0), ends_at: iso(T0 + 30 * MIN), now: iso(at),
    seconds_left: Math.ceil((T0 + 30 * MIN - at) / 1000), started_by_name: 'Sam', via: 'home',
    girls: GIRLS.map(([user_id, name, glyph, open, done_count, total]) => ({
      user_id, name, glyph, finished_at: open.length ? null : iso(T0 + 4 * MIN),
      open: open.map((n, i) => ({ task_id: `t-${user_id}-${i}`, name: n })), done_count, total,
    })),
    house: { lights: 'ok', voice: 'ok', music: 'off' },
    ...over,
  };
}
const running = (over: Partial<ZoneSession> = {}, can_control = true): ZoneModeView => ({ active: true, session: session(over), last: null, can_control });
function ended(outcome: 'swept' | 'buzzer' | 'stopped', endedAt: number, can_control = false): ZoneModeView {
  return {
    active: false, session: null, can_control,
    last: {
      id: 'zone_1', ended_at: iso(endedAt), ends_at: iso(T0 + 30 * MIN), outcome, ended_by_name: outcome === 'stopped' ? 'Alex' : null,
      girls: GIRLS.map(([, name, glyph, open]) => ({
        name, glyph, finished_at: outcome === 'swept' || !open.length ? iso(T0 + 4 * MIN) : null,
        open: outcome === 'swept' ? [] : open.map((n, i) => ({ task_id: `t-${name}-${i}`, name: n })),
      })),
    },
  };
}
const SAM: Person = { id: 'u-sam', name: 'Sam', username: 'sam', glyph: 'A', role: 'admin', auth_kind: 'password' };
const LEO: Person = { id: 'u-leo', name: 'Leo', username: 'leo', glyph: '🦡', role: 'member', auth_kind: 'password' };
const item = (id: string, name: string, done: boolean, part: 'morning' | 'evening' | 'anytime' = 'morning') => ({
  id, name, picture: pictureFor(name), part, day: '2026-11-03', done, state: done ? 'done' as const : 'to_do' as const,
  steps: [], note: null, habit: false, streak: null, your_turn: false, repeat: 'Every day',
});
const LEO_TODAY: TasksToday = {
  day: '2026-11-03', current_part: 'morning', user_id: 'u-leo', read_aloud: false,
  items: [item('k', 'Kitchen zone', true), item('p', 'Front Porch zone', false), item('b', 'Make your bed', false), item('e', 'Bedroom zone', false, 'evening')],
};

// ── C28 · the countdown ─────────────────────────────────────────────────────

describe('C28 the clock counts down locally between polls from the server’s now and ends_at', () => {
  test('the skew is measured from the view; a view with no session keeps the last skew', () => {
    const v = running();
    const receivedAt = Date.parse(v.session!.now) - 2_500; // this screen runs 2.5 s behind the server
    expect(zoneSkew(v, receivedAt)).toBe(2_500);
    expect(zoneSkew(ended('swept', T0), receivedAt, 2_500)).toBe(2_500);
    expect(zoneSkew(null, receivedAt)).toBe(0);
  });

  test('seconds left follow the server clock, count down each second, and never go below zero', () => {
    const s = session();
    const serverNow = Date.parse(s.now);
    expect(zoneSecondsLeft(s, serverNow)).toBe(s.seconds_left);
    expect(zoneSecondsLeft(s, serverNow)).toBe(23 * 60 + 41);
    // A screen 90 s fast still shows the server's countdown, a second at a time.
    const skew = zoneSkew(running(), serverNow + 90_000);
    for (let i = 0; i <= 5; i++) expect(zoneSecondsLeft(s, serverNow + 90_000 + i * 1000 + skew)).toBe(23 * 60 + 41 - i);
    expect(zoneSecondsLeft(s, T0 + 31 * MIN)).toBe(0);
    expect(zoneSecondsLeft(s, T0 + 30 * MIN - 1)).toBe(1);
  });

  test('the clock text', () => {
    expect(zoneClockText(23 * 60 + 41)).toBe('23:41');
    expect(zoneClockText(59)).toBe('0:59');
    expect(zoneClockText(0)).toBe('0:00');
    expect(zoneClockText(-3)).toBe('0:00');
    expect(zoneClockText(65 * 60)).toBe('1:05:00');
  });

  test('the track: elapsed fraction and the flags, each passed once its call is due', () => {
    const s = session();
    const t = zoneTrack(s, T0 + 15 * MIN);
    expect(t.elapsed).toBeCloseTo(0.5);
    expect(t.flags.map(f => [f.call.kind, Number(f.at.toFixed(3)), f.passed])).toEqual([['half', 0.5, true], ['five', 0.833, false], ['one', 0.967, false]]);
  });
});

// ── C27 · state to view ─────────────────────────────────────────────────────

describe('C27 the calls fall where the server places them, and the banner holds for the minute after', () => {
  test('30 minutes: halftime (15 left), 5 and 1, exactly as zoneSchedule', () => {
    expect(zoneCalls(session()).map(c => [c.kind, (c.at - T0) / MIN, c.minutesLeft])).toEqual([['half', 15, 15], ['five', 25, 5], ['one', 29, 1]]);
  });
  test('60 minutes: halftime, a separate 15 left, 5 and 1', () => {
    const s = session({ minutes: 60, ends_at: iso(T0 + 60 * MIN) });
    expect(zoneCalls(s).map(c => [c.kind, (c.at - T0) / MIN])).toEqual([['half', 30], ['fifteen', 45], ['five', 55], ['one', 59]]);
  });
  test('+5 moves the 5 and 1 calls with the end; halftime stays at half the configured length', () => {
    const s = session({ ends_at: iso(T0 + 35 * MIN) });
    expect(zoneCalls(s).map(c => [c.kind, (c.at - T0) / MIN, c.minutesLeft])).toEqual([['half', 15, 20], ['five', 30, 5], ['one', 34, 1]]);
  });

  test('the called-banner minute: shown from the call for 60 s, otherwise the next call', () => {
    const s = session();
    expect(zoneMoment(s, T0 + 14 * MIN + 59_000)).toMatchObject({ banner: null, next: { kind: 'half' }, lastCall: false });
    expect(zoneMoment(s, T0 + 15 * MIN)).toMatchObject({ banner: { kind: 'half', minutesLeft: 15 }, next: null });
    expect(zoneMoment(s, T0 + 15 * MIN + 59_999).banner?.kind).toBe('half');
    expect(zoneMoment(s, T0 + 16 * MIN)).toMatchObject({ banner: null, next: { kind: 'five' } });
    expect(zoneMoment(s, T0 + 25 * MIN + 30_000).banner?.kind).toBe('five');
    const last = zoneMoment(s, T0 + 29 * MIN + 2_000);
    expect(last).toMatchObject({ banner: { kind: 'one' }, next: null, lastCall: true });
    expect(zoneMoment(s, T0 + 2 * MIN).lastCall).toBe(false);
  });

  test('the wall: normal when idle, the scoreboard while running', () => {
    expect(zoneWallScreen(null, T0).kind).toBe('normal');
    expect(zoneWallScreen({ active: false, session: null, last: null, can_control: false }, T0).kind).toBe('normal');
    const screen = zoneWallScreen(running(), T0 + 5 * MIN);
    expect(screen.kind).toBe('running');
  });

  test('swept and buzzer hold about two minutes, then the normal wall returns', () => {
    for (const outcome of ['swept', 'buzzer'] as const) {
      const at = T0 + 27 * MIN;
      const v = ended(outcome, at);
      const held = zoneWallScreen(v, at + 1_000);
      expect(held).toMatchObject({ kind: outcome, until: at + ZONE_HOLD_MS });
      expect(zoneWallScreen(v, at + ZONE_HOLD_MS - 1).kind).toBe(outcome);
      expect(zoneWallScreen(v, at + ZONE_HOLD_MS).kind).toBe('normal');
    }
    expect(ZONE_HOLD_MS).toBe(2 * MIN);
  });

  test('a stop returns the wall to normal at once', () => {
    expect(zoneWallScreen(ended('stopped', T0 + 7 * MIN), T0 + 7 * MIN + 1).kind).toBe('normal');
  });

  test('the ending in words: how early a sweep was, who finished at the buzzer', () => {
    const swept = zoneEnding(ended('swept', T0 + 27 * MIN).last!);
    expect(swept.title).toBe('Every zone is done!');
    expect(swept.line).toBe('Zone mode is over · swept at 7:37 AM');
    expect(swept.sub).toBe('6 of 6 kids finished · 3 minutes early');
    const buzzer = zoneEnding(ended('buzzer', T0 + 30 * MIN).last!);
    expect(buzzer.title).toBe('Time!');
    expect(buzzer.sub).toBe('2 of 6 kids finished');
    expect(zoneEnding(ended('stopped', T0 + 7 * MIN).last!)).toMatchObject({ head: 'Stopped at 7:17', more: 'by Alex' });
  });

  test('the started line, the room names, the house parts in words', () => {
    expect(zoneStartedLine(session())).toBe('started 7:10 by Sam, from the home page');
    expect(zoneStartedLine(session(), 'Sam')).toBe('started 7:10 by you, from here');
    expect(zoneStartedLine(session({ via: 'wall' }))).toBe('started 7:10 by Sam, from the wall');
    expect(zoneStartedLine(session({ via: 'voice', started_by_name: 'Pat (voice)' }))).toBe('started 7:10 by Pat (voice)');
    expect(zoneRoom('Living Room zone')).toBe('Living Room');
    expect(zoneRoom('Front Porch Zone')).toBe('Front Porch');
    expect(zoneHouseParts({ lights: 'ok', voice: 'ok', music: 'off' }).map(p => `${p.symbol} ${p.word} ${p.rest}`)).toEqual(['✓ Pat announced it', '✓ Lights zone blue', '– Music none chosen yet']);
    expect(zoneHouseParts({ lights: 'failed', voice: 'off', music: 'off' }).map(p => `${p.symbol} ${p.word} ${p.rest}`)).toEqual(['– Pat not connected', '✗ Lights did not answer', '– Music not connected']);
  });
});

// ── C26 · the controls ──────────────────────────────────────────────────────

describe('C26 control gating: Start when idle, +5 / Restart / Stop while running, nothing without control', () => {
  test('the gating', () => {
    expect(zoneControls(null, true)).toEqual([]);
    expect(zoneControls({ active: false }, false)).toEqual([]);
    expect(zoneControls({ active: true }, false)).toEqual([]);
    expect(zoneControls({ active: false }, true)).toEqual(['start']);
    expect(zoneControls({ active: true }, true)).toEqual(['extend', 'restart', 'stop']);
    expect(['start', 'extend', 'restart', 'stop'].filter(a => zoneAsks(a as 'start'))).toEqual(['restart', 'stop']);
  });

  test('the home slot: a parent gets the card idle or running; a girl only her countdown while it runs', () => {
    const idle: ZoneModeView = { active: false, session: null, last: null, can_control: true };
    expect(zoneHomeSlot('admin', idle)).toBe('card');
    expect(zoneHomeSlot('admin', running())).toBe('card');
    expect(zoneHomeSlot('admin', { ...idle, can_control: false })).toBeNull();
    expect(zoneHomeSlot('member', running({}, false))).toBe('girl');
    expect(zoneHomeSlot('member', { ...idle, can_control: false })).toBeNull();
    expect(zoneHomeSlot('member', ended('swept', T0))).toBeNull();
    expect(zoneHomeSlot('member', null)).toBeNull();
  });

  test('idle: one Start button, the minutes, and today’s last roll call', () => {
    const html = renderToStaticMarkup(createElement(ZoneHomeCard, { me: SAM, view: ended('swept', T0 + 27 * MIN, true), skew: 0, onView: NOOP }));
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('Start zone mode');
    expect(html).toContain('30 minutes.');
    expect(html).toContain('Earlier today · ended 7:37 AM');
    expect(html).toContain('Swept at 7:37');
    for (const [, name, glyph] of GIRLS) { expect(html).toContain(`>${name}<`); expect(html).toContain(glyph); }
    expect(html.match(/done 7:14/g)).toHaveLength(6);
    expect(html.match(/<svg class="seal"/g)).toHaveLength(6);
  });

  test('a buzzer roll call says who did not finish, in words', () => {
    const html = renderToStaticMarkup(createElement(ZoneHomeCard, { me: SAM, view: ended('buzzer', T0 + 30 * MIN, true), skew: 0, onView: NOOP }));
    expect(html.match(/not finished/g)).toHaveLength(4);
    expect(html).toContain('Time ran out at 7:40');
  });

  test('running: the clock, time left, every girl’s state, the house, and +5, Restart, Stop', () => {
    const v = running();
    const html = renderToStaticMarkup(createElement(ZoneHomeCard, { me: SAM, view: v, skew: Date.parse(v.session!.now) - Date.now(), onView: NOOP }));
    expect(html).toContain('Zone mode is on · morning');
    expect(html).toContain('role="timer"');
    expect(html).toContain('>23:41<');
    expect(html).toContain('ends <b>7:40 AM</b>');
    expect(html).toContain('Started 7:10 by you, from here');
    expect(html).toContain('3 left'); expect(html).toContain('1 left');
    expect(html.match(/✓ done/g)).toHaveLength(2);
    expect(html).toContain('<b>Pat</b> announced it');
    expect(html).toContain('<b>Music</b> none chosen yet');
    const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1]!.replace(/<[^>]+>/g, '').replace(/\u00a0|&nbsp;/g, ' ').trim());
    // + a parent's Done beside each girl with zones open: Maya, Leo, Nora, Maya (C47).
    expect(buttons).toEqual(['Done✓', 'Done✓', 'Done✓', 'Done✓', '+5 min', 'Restart', 'Stop']);
  });

  test('a girl’s home page carries no controls', () => {
    const v = running({}, false);
    const html = renderToStaticMarkup(createElement(ZoneGirlView, { me: LEO, session: v.session!, serverNow: Date.parse(v.session!.now), today: LEO_TODAY, onMark: NOOP }));
    for (const word of ['Start', 'Stop', 'Restart', '+5']) expect(html).not.toContain(`>${word}`);
    // Her only buttons are her own zones' tick boxes.
    const labels = [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map(m => m[1]);
    expect(labels).toEqual(['Tick Front Porch', 'Untick Kitchen']);
  });
});

// ── C28 · a girl's open Burrow ──────────────────────────────────────────────

describe('C28 a girl sees the countdown and her own open zones, ticked through the Tasks mark', () => {
  test('her zones this part, open first, the word "zone" dropped; another part’s zone and her bed stay off', () => {
    expect(zoneRowsFor(LEO_TODAY.items, 'morning').map(i => i.id)).toEqual(['p', 'k']);
    expect(zoneRowsFor(LEO_TODAY.items, 'evening').map(i => i.id)).toEqual(['e']);
    const v = running({}, false);
    const html = renderToStaticMarkup(createElement(ZoneGirlView, { me: LEO, session: v.session!, serverNow: Date.parse(v.session!.now), today: LEO_TODAY, onMark: NOOP }));
    expect(html).toContain('>23:41<');
    expect(html).toContain('Your zones');
    expect(html).toContain('<b>1 left</b> of 2');
    expect(html).toContain('>Front Porch<');
    expect(html).not.toContain('Make your bed');
    expect(html).not.toContain('Front Porch zone');
    expect(html).toContain('Next call: <b>halftime at 15 left</b>');
    expect(html).toContain('>You<');
  });

  test('her open zone shows its painted picture, never the picture key as a word (#48)', () => {
    const v = running({}, false);
    const html = renderToStaticMarkup(createElement(ZoneGirlView, { me: LEO, session: v.session!, serverNow: Date.parse(v.session!.now), today: LEO_TODAY, onMark: NOOP }));
    expect(pictureFor('Front Porch zone')).toBe('broom');
    expect(html).toContain('data-task-picture="broom"');
    expect(html).toContain('<img class="tasks-kit-img" src="/wall/kit/task/broom.svg"');
    expect(html).not.toMatch(/>\s*broom\s*</);
    expect(html).not.toMatch(/>\s*kitchen\s*</);
  });

  test('finished: the seal AND the words', () => {
    const v = running({}, false);
    const done: TasksToday = { ...LEO_TODAY, items: LEO_TODAY.items.map(i => (i.id === 'p' ? { ...i, done: true, state: 'done' as const } : i)) };
    const html = renderToStaticMarkup(createElement(ZoneGirlView, { me: LEO, session: v.session!, serverNow: Date.parse(v.session!.now), today: done, onMark: NOOP }));
    expect(html).toContain('All zones done');
    expect(html).toContain('You finished your zones!');
    expect(html).toContain('<svg class="seal"');
  });

  test('polling: 5 s while running, 15 s idle, paused while hidden', () => {
    expect(zonePollDelay({ active: true }, 'visible')).toBe(ZONE_POLL_ACTIVE_MS);
    expect(zonePollDelay({ active: false }, 'visible')).toBe(ZONE_POLL_IDLE_MS);
    expect(zonePollDelay(null, 'visible')).toBe(ZONE_POLL_IDLE_MS);
    expect(zonePollDelay({ active: true }, 'hidden')).toBeNull();
    expect(ZONE_POLL_ACTIVE_MS).toBeLessThanOrEqual(5_000);
  });

  test('the polling loop re-arms from each answer, lets a newer answer win, and stops clean', async () => {
    const timers = new Map<number, { run: () => void; delay: number }>();
    let next = 1, visibility = 'visible', listener = () => {};
    const answers: ((v: ZoneModeView) => void)[] = [];
    const applied: ZoneModeView[] = [];
    const poll = startZonePolling({
      load: () => new Promise(resolve => answers.push(resolve)),
      apply: v => applied.push(v),
      now: () => T0,
      visibility: () => visibility,
      schedule: (run, delay) => { const id = next++; timers.set(id, { run, delay }); return id; },
      cancel: id => { timers.delete(id); },
      subscribe: l => { listener = l; return () => { listener = () => {}; }; },
    });
    const flush = () => new Promise(r => setTimeout(r, 0));
    expect(answers).toHaveLength(1);
    answers[0]!(running());
    await flush();
    expect(applied).toHaveLength(1);
    expect([...timers.values()].map(t => t.delay)).toEqual([ZONE_POLL_ACTIVE_MS]);
    // Two requests in flight: the older one lands last and is dropped.
    void poll.refresh();
    void poll.refresh();
    answers[2]!(ended('swept', T0));
    await flush();
    answers[1]!(running());
    await flush();
    expect(applied.at(-1)!.active).toBe(false);
    expect([...timers.values()].map(t => t.delay)).toEqual([ZONE_POLL_IDLE_MS]);
    // Hidden: no timer; shown again: asks at once.
    visibility = 'hidden'; listener();
    expect(timers.size).toBe(0);
    visibility = 'visible'; listener();
    expect(answers).toHaveLength(4);
    poll.accept(running());
    expect(applied.at(-1)!.active).toBe(true);
    poll.stop();
    expect(timers.size).toBe(0);
    answers[3]!(ended('stopped', T0));
    await flush();
    expect(applied.at(-1)!.active).toBe(true);
  });
});

// ── C27 · the wall, rendered ────────────────────────────────────────────────

const LOCKED: ZoneWallFoot = { parent: null, controls: [], busy: false, problem: '', onAct: NOOP, onParent: NOOP };
const wall = (view: ZoneModeView, serverNow: number, foot = LOCKED) => {
  const screen = zoneWallScreen(view, serverNow);
  if (screen.kind === 'normal') throw new Error('expected a zone screen');
  return renderToStaticMarkup(createElement(ZoneWall, { screen, serverNow, onFace: NOOP, foot }));
};

describe('C27 the wall scoreboard', () => {
  test('every girl in family order, open zones by name with pictures, finished girls marked in words and a seal', () => {
    const html = wall(running(), T0 + 6 * MIN + 19_000);
    const order = [...html.matchAll(/class="zw-name">([^<]+)</g)].map(m => m[1]);
    expect(order).toEqual(['Maya', 'Leo', 'Nora', 'Eli', 'Maya', 'Eli']);
    expect(html).toContain('<span class="nm">Living Room</span>');
    expect(html).not.toMatch(/class="nm">[^<]* zone</);
    expect(html).toContain(`<span class="pic" aria-hidden="true"><span class="tasks-kit-picture" data-task-picture="${pictureFor('Girls Bathroom zone')}" aria-hidden="true"><img class="tasks-kit-img" src="/wall/kit/task/bathroom.svg"`);
    expect(html.match(/All zones done/g)).toHaveLength(2);
    expect(html.match(/zw-card is-done/g)).toHaveLength(2);
    expect(html).toContain('2 of 6 kids done');
    expect(html).toContain('7 zones to go');
    expect(html).toContain('>23:41<');
    expect(html).toContain('Morning zones · started 7:10 by Sam, from the home page');
    expect(html).toContain('Next call: <b>halftime at 15 left</b>');
    expect(html).toContain('Tap your face, then your PIN, to tick a zone.');
    expect(html.match(/aria-label="Open with (Mommy|Daddy)’s PIN"/g)).toHaveLength(2);
    expect(html).toContain('<span class="zw-face-name">Mommy</span>');
    expect(html).toContain('<span class="zw-face-name">Daddy</span>');
    expect(html).not.toContain('+5');
  });

  test('the call banner for the minute after halftime, and last call beats', () => {
    // The ribbon's words between two drawn stars (the wall's typeface has no star character, wall beats polish).
    const STAR = '<span class="zw-star" aria-hidden="true"></span>';
    const half = wall(running(), T0 + 15 * MIN + 5_000);
    expect(half).toContain(`<div class="zw-ribbon" role="status">${STAR}Halftime · 15 minutes left${STAR}</div>`);
    expect(half).not.toContain('★');
    const last = wall(running(), T0 + 29 * MIN + 2_000);
    expect(last).toContain(`<div class="zw-ribbon" role="status">${STAR}Last call · one minute${STAR}</div>`);
    expect(last).toContain('class="zw is-lastcall"');
    expect(last).toContain('<b>Last call</b>');
  });

  test('a parent wall session gets the controls in the footer', () => {
    const foot = { ...LOCKED, parent: { name: 'Mommy', left: 54 }, controls: zoneControls({ active: true }, true) };
    const html = wall(running(), T0 + 9 * MIN, foot);
    expect(html).toContain('<b>Mommy</b> is in');
    expect(html).toContain('locks in 54 s');
    expect(html).toContain('+5');
    expect(html).toContain('Restart');
    expect(html).toContain('Stop');
    expect(html).not.toContain('Open with Mommy’s PIN');
  });

  test('swept and buzzer screens: the roll call, who still has what, and when the wall returns', () => {
    const swept = wall(ended('swept', T0 + 27 * MIN), T0 + 27 * MIN + 5_000);
    expect(swept).toContain('Every zone is done!');
    expect(swept).toContain('3 minutes early');
    expect(swept).toContain('The wall goes back to normal at 7:39.');
    expect(swept).toContain('Well done, kids.');
    const buzzer = wall(ended('buzzer', T0 + 30 * MIN), T0 + 30 * MIN + 5_000);
    expect(buzzer).toContain('Time!');
    expect(buzzer.match(/not finished/g)).toHaveLength(4);
    expect(buzzer).toContain('still open: Living Room, Backyard, Girls Bathroom');
    expect(buzzer).toContain('The wall goes back to normal at 7:42.');
    const parent = wall(ended('buzzer', T0 + 30 * MIN), T0 + 30 * MIN + 5_000, { ...LOCKED, parent: { name: 'Daddy', left: 40 }, controls: ['start'] });
    expect(parent).toContain('Start zone mode again');
  });

  test('a girl with 5 or more open zones shows the first 3 and "+N more", never overflowing 4 rows, while 4 keeps all 4', () => {
    const fourNames = ['Living Room zone', 'Kitchen zone', 'Backyard zone', 'Front Porch zone'];
    const fiveNames = [...fourNames, 'Girls Bathroom zone', 'VeryLongSingleWordZoneWithoutSpacesForClampingTesting'];
    const fourHtml = wall(running({
      girls: session().girls.map((g, i) => (i === 0 ? { ...g, total: 5, open: fourNames.map((name, j) => ({ task_id: `z4-${j}`, name })) } : g)),
    }), T0 + 6 * MIN);
    const firstCardFour = fourHtml.split('<article class="zw-card"')[1]!.split('</article>')[0]!;
    expect(firstCardFour).not.toContain('more</span>');
    expect(firstCardFour.split('<ul class="zw-zones">')[1]!.split('</ul>')[0]!.match(/<li\b/g)).toHaveLength(4);

    const fiveHtml = wall(running({
      girls: session().girls.map((g, i) => (i === 0 ? { ...g, total: 7, open: fiveNames.map((name, j) => ({ task_id: `z5-${j}`, name })) } : g)),
    }), T0 + 6 * MIN);
    const firstCardFive = fiveHtml.split('<article class="zw-card"')[1]!.split('</article>')[0]!;
    const zoneList = firstCardFive.split('<ul class="zw-zones">')[1]!.split('</ul>')[0]!;
    expect(zoneList.match(/<li\b/g)).toHaveLength(4);
    expect(zoneList).toContain('Living Room');
    expect(zoneList).toContain('Kitchen');
    expect(zoneList).toContain('Backyard');
    expect(zoneList).not.toContain('Front Porch');
    expect(zoneList).toContain('+3 more');
  });
});

// ── C25 · settings ──────────────────────────────────────────────────────────

describe('C25 the settings form sends only what changed; empty music means voice and lights only', () => {
  const saved: ZoneSettings = { minutes: 30, music: 'Anthem', lines: { start: 'a', finished: 'b', fifteen: 'c', five: 'd', one: 'e', sweep: 'f', buzzer: 'g', extend: 'h', stop: 'i', restart: 'j' } };
  const draft = (over: Partial<{ minutes: string; music: string; lines: ZoneSettings['lines'] }> = {}) => ({ minutes: '30', music: 'Anthem', lines: { ...saved.lines }, ...over });
  test('the patch', () => {
    expect(zoneSettingsPatch(saved, draft())).toEqual({});
    expect(zoneSettingsPatch(saved, draft({ minutes: '25', music: '  ' }))).toEqual({ minutes: 25, music: null });
    expect(zoneSettingsPatch(saved, draft({ lines: { ...saved.lines, finished: '{name} is DONE!' } }))).toEqual({ lines: { finished: '{name} is DONE!' } as ZoneSettings['lines'] });
    expect(zoneSettingsPatch(saved, draft({ minutes: '4' }))).toBe('Minutes must be a whole number from 5 to 120.');
    expect(zoneSettingsPatch(saved, draft({ lines: { ...saved.lines, stop: ' ' } }))).toBe('Every line needs some words.');
  });
  test('the form says what an empty music field means, and lives in the Tasks keeper desk', () => {
    expect(source('client/src/screens/ZoneSettings.tsx')).toContain('Leave empty for voice and lights only.');
    expect(source('client/src/screens/TasksKeeper.tsx')).toContain('<ZoneSettingsSection request={request}/>');
  });
});

// ── C29 · the repo's traps ──────────────────────────────────────────────────

describe('C29 Zone Mode keeps the repo’s traps', () => {
  const css = source('client/src/zone.css');
  test('every colour a token; no transition of colour or background; no overflow hidden around anything sticky', () => {
    expect(css.length).toBeGreaterThan(5000);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    expect(css).not.toMatch(/transition\s*:/);
    expect(css).not.toMatch(/overflow-x:\s*hidden/);
  });
  test('every animation stops under prefers-reduced-motion', () => {
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced.length).toBeGreaterThan(50);
    const animated = [...css.slice(0, css.indexOf('@media (prefers-reduced-motion: reduce)')).matchAll(/([^{}]+)\{[^}]*animation:/g)].map(m => m[1]!.trim());
    expect(animated.length).toBeGreaterThanOrEqual(8);
    for (const selector of animated) expect(reduced, selector).toContain(selector.split(',')[0]!.trim());
  });
  test('ground text takes --on-*, cream text takes --ink*', () => {
    const color = (selector: string) => new RegExp(`(?:^|\\n|\\})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{[^}]*?(?:^|;|\\s)color:\\s*var\\(--([a-z-]+\\d?)\\)`).exec(css)?.[1];
    for (const ground of ['.zg-clock', '.zg-next', '.zg-fn', '.zw-clock', '.zw-sub', '.zw-next', '.zw-team p', '.zw-flag span', '.zw-foot']) expect(color(ground), ground).toMatch(/^on-/);
    for (const cream of ['.zm-title', '.zm-clock', '.zm-face-name', '.zw-name', '.zw-zones li', '.zw-ribbon', '.zg-head h2', '.zw-roll .n', '.zw-who', '.zg-marker', '.zw-marker']) expect(color(cream), cream).toMatch(/^(ink|accent-ink)/);
  });
  test('the zone screens are HTML, and the source never persists a wall session', () => {
    for (const path of ['client/src/screens/ZoneMode.tsx', 'client/src/screens/ZoneWall.tsx', 'client/src/zone-mode.ts']) {
      const text = source(path);
      expect(text.length).toBeGreaterThan(1000);
      expect(text).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
      expect(text).not.toMatch(/<svg[^>]*onClick|<svg[^>]*onPointer/);
    }
  });
});
