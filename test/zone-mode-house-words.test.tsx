/**
 * Zone Mode on the screens, fix round 1 (C20): until Home Assistant answers, a
 * house part reads a plain "…" on the home card and the wall, in words and a
 * symbol, never as done and never by colour alone.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Person, ZoneModeView } from '../client/src/api.ts';
import { zoneDoneLine, zoneHouseParts, zoneWallScreen, type ZoneSession } from '../client/src/zone-mode.ts';
import { ZoneHomeCard } from '../client/src/screens/ZoneMode.tsx';
import { ZoneWall, type ZoneWallFoot } from '../client/src/screens/ZoneWall.tsx';

const MIN = 60_000;
const T0 = Date.parse('2026-11-03T13:10:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const NOOP = () => undefined;
const SAM: Person = { id: 'u-sam', name: 'Sam', username: 'sam', glyph: 'A', role: 'admin', auth_kind: 'password' };

function view(house: ZoneSession['house'], at = T0 + 1 * MIN): ZoneModeView {
  return {
    active: true, last: null, can_control: true,
    session: {
      id: 'zone_1', part: 'morning', minutes: 30, started_at: iso(T0), ends_at: iso(T0 + 30 * MIN), now: iso(at),
      seconds_left: Math.ceil((T0 + 30 * MIN - at) / 1000), started_by_name: 'Sam', via: 'home', house,
      girls: [{ user_id: 'u-leo', name: 'Leo', glyph: '🦡', finished_at: null, open: [{ task_id: 't1', name: 'Front Porch zone' }], done_count: 0, total: 1 }],
    },
  };
}
const PENDING = { lights: 'pending', voice: 'pending', music: 'pending' } as ZoneSession['house'];
const words = (house: ZoneSession['house']) => zoneHouseParts(house).map(p => `${p.symbol} ${p.word} ${p.rest}`);
const text = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');

describe('C20 a house part waiting on Home Assistant reads "…", never done', () => {
  test('the words: each pending part says "…", with music still off when none is chosen', () => {
    expect(words(PENDING)).toEqual(['… Pat …', '… Lights …', '… Music …']);
    expect(words({ ...PENDING, music: 'off' } as ZoneSession['house'])).toEqual(['… Pat …', '… Lights …', '– Music none chosen yet']);
    for (const part of zoneHouseParts(PENDING)) {
      expect(part.state).toBe('pending');
      expect(part.rest).not.toMatch(/announced|zone blue|playing/);
    }
    // The answered states keep their words.
    expect(words({ lights: 'ok', voice: 'ok', music: 'off' })).toEqual(['✓ Pat announced it', '✓ Lights zone blue', '– Music none chosen yet']);
  });

  test('the home card shows "…" for each part and never says Pat told the house', () => {
    const v = view(PENDING);
    const html = renderToStaticMarkup(createElement(ZoneHomeCard, { me: SAM, view: v, skew: Date.parse(v.session!.now) - Date.now(), onView: NOOP }));
    const said = text(html);
    expect(said).toContain('Pat …');
    expect(said).toContain('Lights …');
    expect(said).toContain('Music …');
    expect(said).not.toContain('announced it');
    expect(said).not.toContain('zone blue');
    expect(zoneDoneLine('start', v)).toBe('Zone mode is on.');
  });

  test('the wall shows "…" for each part', () => {
    const v = view(PENDING), serverNow = T0 + 1 * MIN;
    const screen = zoneWallScreen(v, serverNow);
    if (screen.kind === 'normal') throw new Error('expected the scoreboard');
    const foot: ZoneWallFoot = { parent: null, controls: [], busy: false, problem: '', onAct: NOOP, onParent: NOOP };
    const said = text(renderToStaticMarkup(createElement(ZoneWall, { screen, serverNow, onFace: NOOP, foot })));
    expect(said).toContain('Pat …');
    expect(said).toContain('Lights …');
    expect(said).not.toContain('announced it');
    expect(said).not.toContain('zone blue');
  });
});
