/**
 * Zone Mode (Phase 48, C47) on the screens: a parent marks a girl done in one
 * tap. The parents' running card and the locked-after-buzzer card carry a
 * "Done ✓" beside each girl who still has zones open; the wall carries the
 * same only inside a parent wall session. A girl never sees it. The button is
 * the word AND a tick (never colour alone), says whose zones it ticks, and
 * acts at once with no confirm step.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Person, TasksToday, ZoneModeView } from '../client/src/api.ts';
import { zoneDoneLabel, zoneDoneTargets, zoneGirlDoneLine, zoneWallScreen, type ZoneLock, type ZoneSession } from '../client/src/zone-mode.ts';
import { ZoneDoneButton, ZoneGirlView, ZoneHomeCard, ZoneLockedHome } from '../client/src/screens/ZoneMode.tsx';
import { ZoneWall, type ZoneWallFoot } from '../client/src/screens/ZoneWall.tsx';

const MIN = 60_000;
const T0 = Date.parse('2026-11-03T13:10:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const NOOP = () => undefined;
const SAM: Person = { id: 'u-sam', name: 'Sam', username: 'sam', glyph: 'A', role: 'admin', auth_kind: 'password' };
const LEO: Person = { id: 'u-leo', name: 'Leo', username: 'leo', glyph: '🦡', role: 'member', auth_kind: 'password' };
const ELI: Person = { id: 'u-eli', name: 'Eli', username: 'eli', glyph: '🌸', role: 'member', auth_kind: 'password' };

/** Leo finished; Eli, Maya and Eli still have zones open. */
const GIRLS = [
  ['u-leo', 'Leo', '🦡', [], 3, 3],
  ['u-eli', 'Eli', '🦉', ['Laundry zone'], 1, 2],
  ['u-maya', 'Maya', '🐝', ['Shoe Closet zone'], 0, 1],
  ['u-eli', 'Eli', '🌸', ['Stairs zone', 'Hallway zone'], 0, 2],
] as const;
function session(): ZoneSession {
  const at = T0 + 6 * MIN;
  return {
    id: 'zone_1', part: 'morning', minutes: 30, started_at: iso(T0), ends_at: iso(T0 + 30 * MIN), now: iso(at),
    seconds_left: 24 * 60, started_by_name: 'Sam', via: 'home',
    girls: GIRLS.map(([user_id, name, glyph, open, done_count, total]) => ({
      user_id, name, glyph, finished_at: open.length ? null : iso(T0 + 4 * MIN),
      open: open.map((n, i) => ({ task_id: `t-${user_id}-${i}`, name: n })), done_count, total,
    })),
    house: { lights: 'ok', voice: 'ok', music: 'off' },
  };
}
const running = (can_control = true): ZoneModeView => ({ active: true, session: session(), last: null, can_control });
const LOCK: ZoneLock = {
  state: 'locked', since: iso(T0), lifted_at: null, reason: null, lifted_by_name: null, house: 'ok',
  open: [
    { user_id: 'u-maya', name: 'Maya', glyph: '🐝', zones: ['Shoe Closet'] },
    { user_id: 'u-eli', name: 'Eli', glyph: '🌸', zones: ['Stairs', 'Hallway'] },
  ],
};
const END = T0 + 30 * MIN;
function buzzer(lock: ZoneLock | undefined, can_control = true): ZoneModeView {
  return {
    active: false, session: null, can_control, ...(lock ? { lock } : {}),
    last: {
      id: 'zone_1', ended_at: iso(END), ends_at: iso(END), outcome: 'buzzer', ended_by_name: null,
      girls: [
        { user_id: 'u-leo', name: 'Leo', glyph: '🦡', finished_at: iso(T0 + 4 * MIN), open: [] },
        { user_id: 'u-maya', name: 'Maya', glyph: '🐝', finished_at: null, open: [{ task_id: 't1', name: 'Shoe Closet zone' }] },
        { user_id: 'u-eli', name: 'Eli', glyph: '🌸', finished_at: null, open: [{ task_id: 't2', name: 'Stairs zone' }, { task_id: 't3', name: 'Hallway zone' }] },
      ],
    },
  };
}
const TODAY: TasksToday = { day: '2026-11-03', current_part: 'morning', user_id: 'u-eli', read_aloud: false, items: [] };

/** Every Done button in some markup, by its accessible name. */
const doneButtons = (html: string) => [...html.matchAll(/<button[^>]*class="zbtn quiet zone-done"[^>]*aria-label="([^"]+)"[^>]*>(.*?)<\/button>/g)].map(m => ({ label: m[1]!.replace(/&#x27;|&#39;/g, "'"), inner: m[2]! }));
const names = (html: string) => doneButtons(html).map(b => b.label);
const label = (name: string) => zoneDoneLabel(name);
const home = (view: ZoneModeView) => renderToStaticMarkup(createElement(ZoneHomeCard, { me: SAM, view, skew: 0, onView: NOOP }));
const IN: ZoneWallFoot = { parent: { name: 'Sam', left: 52 }, controls: ['extend', 'restart', 'stop'], busy: false, problem: '', onAct: NOOP, onParent: NOOP, canDone: true, onDone: NOOP };
const OUT: ZoneWallFoot = { parent: null, controls: [], busy: false, problem: '', onAct: NOOP, onParent: NOOP };
const wall = (view: ZoneModeView, serverNow: number, foot: ZoneWallFoot) => {
  const screen = zoneWallScreen(view, serverNow);
  if (screen.kind === 'normal') throw new Error('expected a zone screen');
  return renderToStaticMarkup(createElement(ZoneWall, { screen, serverNow, onFace: NOOP, foot }));
};

describe('C47 who gets a Done', () => {
  test('a parent: each girl with zones open while running (never a finished one); each girl keeping the house locked after a buzzer', () => {
    expect(zoneDoneTargets(running(), true)).toEqual(['u-eli', 'u-maya', 'u-eli']);
    expect(zoneDoneTargets(buzzer(LOCK), true)).toEqual(['u-maya', 'u-eli']);
  });
  test('nobody without control, after a lift, after a buzzer with no lock, or with no view', () => {
    expect(zoneDoneTargets(running(false), false)).toEqual([]);
    expect(zoneDoneTargets(buzzer(LOCK, false), false)).toEqual([]);
    expect(zoneDoneTargets(buzzer({ ...LOCK, state: 'lifted', reason: 'all_done', open: [] }), true)).toEqual([]);
    expect(zoneDoneTargets(buzzer(undefined), true)).toEqual([]);
    expect(zoneDoneTargets(null, true)).toEqual([]);
  });
  test('the words', () => {
    expect(zoneDoneLabel('Eli')).toBe('Mark all of Eli’s zones done');
    expect(zoneGirlDoneLine('Eli')).toBe('Eli’s zones are marked done.');
  });
});

describe('C47 the button: the word and a tick, one tap, no confirm', () => {
  test('it reads "Done ✓" with the tick hidden from a screen reader, which hears whose zones it ticks', () => {
    const html = renderToStaticMarkup(createElement(ZoneDoneButton, { name: 'Eli', onDone: NOOP }));
    expect(html).toBe('<button class="zbtn quiet zone-done" type="button" aria-label="Mark all of Eli’s zones done">Done<span aria-hidden="true">✓</span></button>');
  });
  test('a tap calls Done at once: no question first', () => {
    let calls = 0;
    const el = ZoneDoneButton({ name: 'Eli', onDone: () => { calls++; } }) as ReactElement<{ onClick: () => void; disabled: boolean }>;
    el.props.onClick();
    expect(calls).toBe(1);
    expect(el.props.disabled).toBe(false);
    const busy = ZoneDoneButton({ name: 'Eli', busy: true, onDone: NOOP }) as ReactElement<{ disabled: boolean }>;
    expect(busy.props.disabled).toBe(true);
  });
});

describe('C47 the parents’ home card', () => {
  test('running: a Done beside Eli, Maya and Eli, none beside Leo who finished', () => {
    const html = home(running());
    expect(names(html)).toEqual([label('Eli'), label('Maya'), label('Eli')]);
    for (const b of doneButtons(html)) expect(b.inner).toBe('Done<span aria-hidden="true">✓</span>');
    // The controls are still there, unchanged.
    expect(html).toContain('Restart');
    expect(html).toContain('Stop');
  });
  test('locked after the buzzer: a Done beside each girl whose zones keep it locked, beside the Unlock', () => {
    const html = home(buzzer(LOCK));
    expect(names(html)).toEqual([label('Maya'), label('Eli')]);
    expect(html).toContain('Unlock');
    expect(html.indexOf(label('Maya'))).toBeGreaterThan(html.indexOf('Maya</b> still has'));
  });
  test('no Done once the lock lifted', () => {
    expect(names(home(buzzer({ ...LOCK, state: 'lifted', reason: 'all_done', open: [] })))).toEqual([]);
  });
});

describe('C47 a girl never sees it', () => {
  test('her countdown, and her locked home, carry no Done', () => {
    const html = renderToStaticMarkup(createElement(ZoneGirlView, { me: ELI, session: session(), serverNow: T0 + 6 * MIN, today: TODAY, onMark: NOOP }));
    expect(html).toContain('Zone mode');
    expect(html).not.toContain('zone-done');
    expect(html).not.toContain('Mark all of');
    const locked = renderToStaticMarkup(createElement(ZoneLockedHome, { me: LEO, lock: LOCK }));
    expect(locked).toContain('TV and computers locked');
    expect(locked).not.toContain('zone-done');
  });
});

describe('C47 the wall: only inside a parent wall session', () => {
  test('scoreboard: a parent who is in gets a Done on each open girl’s card', () => {
    const html = wall(running(false), T0 + 6 * MIN, IN);
    expect(names(html)).toEqual([label('Eli'), label('Maya'), label('Eli')]);
    expect((html.match(/class="zw-card-end"/g) ?? []).length).toBe(3);
  });
  test('scoreboard: nobody in (a girl at the wall, or nobody), or a parent foot without canDone: no Done', () => {
    expect(names(wall(running(false), T0 + 6 * MIN, OUT))).toEqual([]);
    expect(names(wall(running(false), T0 + 6 * MIN, { ...IN, parent: null }))).toEqual([]);
    expect(names(wall(running(false), T0 + 6 * MIN, { ...IN, canDone: false }))).toEqual([]);
    expect(wall(running(false), T0 + 6 * MIN, OUT)).not.toContain('zw-card-end');
  });
  test('locked screen and the buzzer hold with the lock: a Done beside each girl still open, for a parent who is in', () => {
    const locked = wall(buzzer(LOCK, false), END + 10 * MIN, IN);
    expect(locked).toContain('data-zone="locked"');
    expect(names(locked)).toEqual([label('Maya'), label('Eli')]);
    expect(names(wall(buzzer(LOCK, false), END + 10 * MIN, OUT))).toEqual([]);
    const hold = wall(buzzer(LOCK, false), END + 30_000, IN);
    expect(hold).toContain('data-zone="buzzer"');
    expect(names(hold)).toEqual([label('Maya'), label('Eli')]);
    expect(names(wall(buzzer(LOCK, false), END + 30_000, OUT))).toEqual([]);
    // A buzzer with no lock has nothing to unlock: no Done on its roll call.
    expect(names(wall(buzzer(undefined, false), END + 30_000, IN))).toEqual([]);
  });
});

describe('C47 the styles', () => {
  const css = readFileSync(join(import.meta.dir, '..', 'client/src/zone.css'), 'utf8');
  const rules = css.split('\n').filter(line => /zone-done|zw-card-end/.test(line));
  test('the Done rules exist, keep a 44 px target, and use tokens only', () => {
    expect(rules.length).toBeGreaterThan(0);
    for (const line of rules) {
      expect(line).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
      expect(line).not.toMatch(/transition:[^;]*background/);
      const min = /min-height:\s*(\d+)px/.exec(line);
      if (min) expect(Number(min[1])).toBeGreaterThanOrEqual(44);
    }
  });
});
