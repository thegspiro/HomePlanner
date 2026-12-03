/**
 * Zone Mode (Phase 48, F6) on the screens: while the house stays locked after
 * a session, the parents' home card and the kitchen wall say plainly "TV and
 * computers locked until zones are done", name whose zones are still open, and
 * give a parent an Unlock that asks once; a girl's home carries the same line
 * above her ordinary list. Nothing about it is carried by colour alone (C45).
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Person, ZoneModeView } from '../client/src/api.ts';
import { ZONE_LOCK_LINE, zoneHomeSlot, zoneHouseLocked, zoneLockZones, zoneWallScreen, ZONE_HOLD_MS, type ZoneLock } from '../client/src/zone-mode.ts';
import { ZoneHomeCard, ZoneLockBlock, ZoneLockedHome } from '../client/src/screens/ZoneMode.tsx';
import { ZoneWall, type ZoneWallFoot } from '../client/src/screens/ZoneWall.tsx';

const MIN = 60_000;
const T0 = Date.parse('2026-11-03T13:10:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const NOOP = () => undefined;
const SAM: Person = { id: 'u-sam', name: 'Sam', username: 'sam', glyph: 'A', role: 'admin', auth_kind: 'password' };
const LEO: Person = { id: 'u-leo', name: 'Leo', username: 'leo', glyph: '🦡', role: 'member', auth_kind: 'password' };
const MAYA: Person = { id: 'u-maya', name: 'Maya', username: 'maya', glyph: '🦊', role: 'member', auth_kind: 'password' };

const LOCK: ZoneLock = {
  state: 'locked', since: iso(T0), lifted_at: null, reason: null, lifted_by_name: null, house: 'ok',
  open: [
    { user_id: 'u-maya', name: 'Maya', glyph: '🦊', zones: ['Living Room', 'Backyard'] },
    { user_id: 'u-nora', name: 'Nora', glyph: '🐈', zones: ['Study'] },
  ],
};
const END = T0 + 30 * MIN;
function buzzer(lock: ZoneLock | undefined, can_control = true): ZoneModeView {
  return {
    active: false, session: null, can_control, ...(lock ? { lock } : {}),
    last: {
      id: 'zone_1', ended_at: iso(END), ends_at: iso(END), outcome: 'buzzer', ended_by_name: null,
      girls: [
        { name: 'Maya', glyph: '🦊', finished_at: null, open: [{ task_id: 't1', name: 'Living Room zone' }, { task_id: 't2', name: 'Backyard zone' }] },
        { name: 'Leo', glyph: '🦡', finished_at: iso(T0 + 9 * MIN), open: [] },
        { name: 'Nora', glyph: '🐈', finished_at: null, open: [{ task_id: 't3', name: 'Study zone' }] },
      ],
    },
  };
}
const LIFTED: ZoneLock = { ...LOCK, state: 'lifted', lifted_at: iso(END + 9 * MIN), reason: 'all_done', lifted_by_name: 'Nora', open: [] };
const LOCKED_FOOT: ZoneWallFoot = { parent: null, controls: [], busy: false, problem: '', onAct: NOOP, onParent: NOOP };
const wall = (view: ZoneModeView, serverNow: number, foot = LOCKED_FOOT) => {
  const screen = zoneWallScreen(view, serverNow);
  if (screen.kind === 'normal') throw new Error('expected a zone screen');
  return renderToStaticMarkup(createElement(ZoneWall, { screen, serverNow, onFace: NOOP, foot }));
};
const buttons = (html: string) => (html.match(/<button/g) ?? []).length;

describe('C45 which screens say the house is locked', () => {
  test('only while it is locked after its session ended; a running session or a lifted lock says nothing', () => {
    expect(zoneHouseLocked(buzzer(LOCK))).toEqual(LOCK);
    expect(zoneHouseLocked(buzzer(LIFTED))).toBeNull();
    expect(zoneHouseLocked(buzzer(undefined))).toBeNull();
    expect(zoneHouseLocked({ active: true, lock: LOCK })).toBeNull();
    expect(zoneHouseLocked(null)).toBeNull();
    expect(zoneLockZones(['Living Room', 'Backyard', 'Study'])).toBe('Living Room, Backyard and Study');
    expect(zoneLockZones(['Stairs zone'])).toBe('Stairs');
  });

  test('a girl gets the locked slot; a parent keeps the card', () => {
    expect(zoneHomeSlot('member', buzzer(LOCK, false))).toBe('locked');
    expect(zoneHomeSlot('member', buzzer(LIFTED, false))).toBeNull();
    expect(zoneHomeSlot('admin', buzzer(LOCK))).toBe('card');
  });

  test('the wall holds the buzzer, then the locked screen until it lifts, then the normal wall', () => {
    const v = buzzer(LOCK);
    expect(zoneWallScreen(v, END + 30_000)).toMatchObject({ kind: 'buzzer', lock: LOCK });
    expect(zoneWallScreen(v, END + ZONE_HOLD_MS + 1)).toEqual({ kind: 'locked', lock: LOCK });
    expect(zoneWallScreen(v, END + 5 * 60 * MIN)).toEqual({ kind: 'locked', lock: LOCK });
    expect(zoneWallScreen(buzzer(LIFTED), END + ZONE_HOLD_MS + 1)).toEqual({ kind: 'normal' });
    // A view with no lock (or from before the lock) is exactly as before.
    expect(zoneWallScreen(buzzer(undefined), END + 30_000)).toEqual({ kind: 'buzzer', last: buzzer(undefined).last!, until: END + ZONE_HOLD_MS });
  });
});

describe('C45 the parents’ home card', () => {
  test('says the sentence, names whose zones are still open, and offers one Unlock beside Start', () => {
    const html = renderToStaticMarkup(createElement(ZoneHomeCard, { me: SAM, view: buzzer(LOCK), skew: 0, onView: NOOP }));
    expect(html).toContain(ZONE_LOCK_LINE);
    expect(html).toContain('data-zone="locked"');
    expect(html).toContain('<b>Maya</b> still has Living Room and Backyard');
    expect(html).toContain('<b>Nora</b> still has Study');
    expect(html).not.toContain('<b>Leo</b> still has');
    expect(html).toContain('Unlock</button>');
    expect(html).toContain('Start zone mode');
    expect(buttons(html)).toBe(4); // Unlock, Start, + a parent's Done beside Maya and Nora (C47)
    expect(html.match(/aria-label="Mark all of [^"]+"/g)).toEqual(['aria-label="Mark all of Maya’s zones done"', 'aria-label="Mark all of Nora’s zones done"']);
    // Words AND a lock symbol, never colour alone.
    expect(html).toContain('<span aria-hidden="true">🔒 </span>TV and computers locked until zones are done');
  });

  test('Unlock asks once before it acts', () => {
    const asking = renderToStaticMarkup(createElement(ZoneLockBlock, { lock: LOCK, canUnlock: true, asking: true }));
    expect(asking).toContain('Unlock the TV and computers now?');
    expect(asking).toContain('Yes, unlock');
    expect(asking).toContain('Keep it locked');
    expect(asking).not.toContain('zm-unlock');
    expect(buttons(asking)).toBe(2);
  });

  test('without control there is no Unlock; a lifted lock leaves the ordinary idle card', () => {
    expect(renderToStaticMarkup(createElement(ZoneLockBlock, { lock: LOCK }))).not.toContain('<button');
    const lifted = renderToStaticMarkup(createElement(ZoneHomeCard, { me: SAM, view: buzzer(LIFTED), skew: 0, onView: NOOP }));
    expect(lifted).not.toContain(ZONE_LOCK_LINE);
    expect(lifted).toContain('data-zone="idle"');
    expect(buttons(lifted)).toBe(1);
  });
});

describe('C45 a girl’s home', () => {
  test('the same sentence above her ordinary list, with no Unlock; what she still owes in words', () => {
    const maya = renderToStaticMarkup(createElement(ZoneLockedHome, { me: MAYA, lock: LOCK }));
    expect(maya).toContain(ZONE_LOCK_LINE);
    expect(maya).toContain('Finish your zones on your Tasks list to unlock them.');
    expect(maya).not.toContain('<button');
    const leo = renderToStaticMarkup(createElement(ZoneLockedHome, { me: LEO, lock: LOCK }));
    expect(leo).toContain(ZONE_LOCK_LINE);
    expect(leo).toContain('Your zones are done. They unlock when every zone is done.');
  });

  test('her ordinary list keeps her zones: the locked slot hides nothing', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'client', 'src', 'screens', 'ZoneMode.tsx'), 'utf8');
    expect(source).toContain("const girlPart = slot === 'girl' && view?.session ? view.session.part : null;");
  });
});

describe('C45 the kitchen wall', () => {
  test('the locked screen: the sentence, each girl still open by name and room, her card the door to her PIN', () => {
    const html = wall(buzzer(LOCK), END + ZONE_HOLD_MS + 1);
    expect(html).toContain('data-zone="locked"');
    expect(html).toContain('TV and computers locked');
    expect(html).toContain('until zones are done');
    expect(html).toContain(`aria-label="${ZONE_LOCK_LINE}"`);
    expect(html).toContain('aria-label="Open Maya’s list with a PIN"');
    expect(html).toContain('still has Living Room and Backyard');
    expect(html).toContain('still has Study');
    expect(html).not.toContain('Leo');
    expect(html).toContain('Tap your face, then your PIN, to tick a zone.');
    expect(html).not.toContain('Unlock</button>');
  });

  test('a parent wall session gets Unlock, and it asks once', () => {
    const foot: ZoneWallFoot = { ...LOCKED_FOOT, parent: { name: 'Mommy', left: 50 }, controls: ['start'], canUnlock: true, onUnlock: NOOP };
    const html = wall(buzzer(LOCK), END + ZONE_HOLD_MS + 1, foot);
    expect(html).toContain('<b>Mommy</b> is in');
    expect(html).toContain('Unlock</button>');
    expect(html).toContain('Start zone mode again');
  });

  test('the buzzer screen says the house is locked instead of when the wall goes back', () => {
    const html = wall(buzzer(LOCK), END + 30_000);
    expect(html).toContain(`${ZONE_LOCK_LINE}.`);
    expect(html).not.toContain('The wall goes back to normal');
    expect(wall(buzzer(undefined), END + 30_000)).toContain('The wall goes back to normal at 7:42.');
  });
});
