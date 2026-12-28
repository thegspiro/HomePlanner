/**
 * One floor of the wall's new Map (run ISA burrow-wall-map, lane F:
 * client/src/wall/map/WallMapFloor.tsx, marks.ts, glyphs.tsx, plan-ink.ts, wall-map-floor.css).
 *
 * - "devices" (ISC-3): every light, switch, speaker and camera the panel block shows has exactly
 *   one pressable mark of its own on the floor, and pressing it fires the callback the shell turns
 *   into today's command. What is not drawn is listed, with why.
 * - "ISC-16 candles": every lamp is its own candle at its own placed spot; no candelabra, no
 *   "N of M lit" badge, no lamp card (Alex, 2026-11-23: "the way we do the candles, with them
 *   being grouped by one larger candle, labra, I hate that").
 * - "spacing" (ISC-9): no two pressable marks sit under WALL_MAP_MIN_MARK_GAP centre to centre,
 *   on the family's real placements and on crowded made-up rooms; a mark is never dropped.
 * - "footprints" (ISC-7, the drawing half): prints only where MapRoom.someone is true, never a name.
 * - "ink" (ISC-2, the stroke half): every plan stroke draws on 'in', wipes on 'out', inside the
 *   contract's times, and the checked-in strokes still match the two plan SVGs.
 * - "text" (ISC-11): every text size on the floor is at least WALL_MAP_MIN_TEXT_PX, no colour literal,
 *   nothing transitioned.
 *
 * The house is a frozen starter snapshot: the 33 sample rows for the 19-room 2-floor starter
 * plan in test/fixtures/wall-map-house-2026-11-23.json, with states from
 * test/fixtures/wall-map-states-2026-11-23.json. No real house is reached.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MapDevice, MapPanelBlock, MapRoom } from '../client/src/api.ts';
import { WALL_MAP_DRAW_MS, WALL_MAP_MIN_MARK_GAP, WALL_MAP_MIN_TEXT_PX, WALL_MAP_WIPE_MS, type WallMapFloorProps, type WallMapInk } from '../client/src/wall/map/contract.ts';
import * as contract from '../client/src/wall/map/contract.ts';
import { WallMapFloor, inkTimes } from '../client/src/wall/map/WallMapFloor.tsx';
import { RIBBON_REACH_X, RIBBON_REACH_Y, ribbonTailBoxes, ribbonTails } from '../client/src/wall/map/WallMapFloor.tsx';
import { BADGE_PX, LABEL_PX, MARK_WORD_PX, RIBBON_PX, SKIP_REASONS, TEMP_PX, clearLabels, closePairs, floorGeometry, floorMarks, layoutFloor, roomRect, spaceMarks } from '../client/src/wall/map/marks.ts';
import { labelBox, markBox, meets, percentToFloor } from '../client/src/wall/map/marks.ts';
import * as marksGeometry from '../client/src/wall/map/marks.ts';
import * as shellModule from '../client/src/wall/map/WallMap.tsx';
import { PLAN_INK } from '../client/src/wall/map/plan-ink.ts';
import { STILL_TONES, inkTokens, planStillSvg, strokeWidth as stillWidth } from '../client/src/wall/map/plan-still.ts';
import { roomFootprints } from '../client/src/wall/map/marks.ts';

/** How many plan shapes ink in stroke by stroke on a floor; the rest are the still picture (ISC-22). */
const INKED = (floor: 1 | 2) => PLAN_INK[floor].filter((s) => !STILL_TONES.has(s.tone)).length;
import { DogsGlyph, PendingRing } from '../client/src/wall/map/glyphs.tsx';
import { MAP_HOUSE_BOX } from '../client/src/screens/map-house.ts';
import { ROOMS } from '../server/modules/map/rooms.ts';
import { canvasToFloor, type Box } from '../client/src/wall/map/marks.ts';
import { MAP_PLAN } from '../server/modules/map/plan.ts';

const ROOT = join(import.meta.dir, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');
type El = ReactElement<any>;

// ------------------------------------------------------------------ the fixture house

type Row = { entity_id: string; room: string | null; floor: 1 | 2 | null; x: number | null; y: number | null; kind: MapDevice['kind']; display_name: string; hidden: number; hero: 0 | 1 };
const SNAPSHOT = JSON.parse(source('test/fixtures/wall-map-house-2026-11-23.json')) as { copied: string; rows: Row[] };
const STATES = new Map((JSON.parse(source('test/fixtures/wall-map-states-2026-11-23.json')) as { entity_id: string; state: string }[]).map((s) => [s.entity_id, s.state]));
/** The rows the panel showed on the snapshot's day: mapEntities(db, true) (server/modules/map/index.ts). */
const SHOWN_ROWS = SNAPSHOT.rows.filter((r) => r.hidden === 0 && r.room && r.floor && r.x !== null && r.y !== null);
const PRESSABLE = new Set(['light', 'switch', 'media', 'camera']);

function house(options: { someone?: string[]; dogs?: MapPanelBlock['dogs']; extra?: MapDevice[]; busyState?: Record<string, string> } = {}): MapPanelBlock {
  const devices: MapDevice[] = SHOWN_ROWS.map((r) => ({
    entity_id: r.entity_id, kind: r.kind, room: r.room, floor: r.floor, x: r.x, y: r.y, hero: r.hero ?? 0, room_x: null, room_y: null,
    display_name: r.display_name, state: options.busyState?.[r.entity_id] ?? STATES.get(r.entity_id) ?? 'unavailable',
  }));
  devices.push(...(options.extra ?? []));
  const temps = new Map<string, number>();
  for (const d of devices) if (d.kind === 'temp' && d.room && Number.isFinite(Number(d.state))) temps.set(d.room, Number(d.state));
  const floors = ([1, 2] as const).map((floor) => ({
    floor,
    rooms: ROOMS.filter((room) => room.floor === floor).map(({ floor: _f, ...room }) => ({
      ...room,
      ...(temps.has(room.id) ? { temp: temps.get(room.id)! } : {}),
      ...(options.someone?.includes(room.id) ? { someone: true } : {}),
    }) as MapRoom),
  }));
  return { floors, devices, roomArt: {}, spells: [], spellZones: [], dogs: options.dogs ?? { room: 'kitchen', at: null, mode: 'resting' } } as MapPanelBlock;
}

/** The shell's box: the house's aspect at the mockup's 820 px tall plan. */
const BOX_H = 820;
const BOX_W = Math.round(MAP_HOUSE_BOX.w * BOX_H / MAP_HOUSE_BOX.h);

type Calls = { kind: string; args: unknown[] }[];
function props(state: MapPanelBlock, floor: 1 | 2, patch: Partial<WallMapFloorProps> = {}, calls: Calls = []): WallMapFloorProps {
  const record = (kind: string) => (...args: unknown[]) => { calls.push({ kind, args }); };
  return {
    floor, state, busy: new Set(), ink: 'rest', width: BOX_W, height: BOX_H,
    onLamp: record('lamp'), onSwitch: record('switch'), onCamera: record('camera'), onMedia: record('media'), onHome: record('home'),
    ...patch,
  } as WallMapFloorProps;
}

function all(node: ReactNode, test: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) { for (const child of node) all(child, test, out); return out; }
  if (!isValidElement(node)) return out;
  const el = node as El;
  if (test(el)) out.push(el);
  for (const child of Children.toArray(el.props.children)) all(child, test, out);
  return out;
}
const tree = (p: WallMapFloorProps) => WallMapFloor(p) as El;
const buttons = (p: WallMapFloorProps) => all(tree(p), (el) => el.type === 'button');
const cls = (el: El) => String(el.props.className ?? '');
const markIds = (el: El) => String(el.props['data-wmf-devices'] ?? '').split(' ').filter(Boolean);
const round1 = (v: number) => Math.round(v * 10) / 10;
const centre = (el: El) => ({ x: Number(el.props['data-wmf-x']), y: Number(el.props['data-wmf-y']) });

// ------------------------------------------------------------------ ISC-3

describe('devices (ISC-3): every shown light, switch, speaker and camera is one press away', () => {
  const state = house();
  const pressable = state.devices.filter((d) => PRESSABLE.has(d.kind) && d.floor !== null && d.x !== null && d.y !== null);

  test('the fixture is the family’s house as the 2026-11-23 snapshot holds it: 33 shown rows, 25 of them controls', () => {
    expect(SNAPSHOT.copied).toBe('2026-11-23');
    expect(SNAPSHOT.rows.length).toBe(33); // the snapshot holds only the shown rows
    expect(SHOWN_ROWS.length).toBe(33);
    expect(pressable.length).toBe(25);
    expect(pressable.filter((d) => d.kind === 'light').length).toBe(22);
  });

  test('each shown control has exactly one mark over both floors; what is skipped is listed with why', () => {
    const routes = new Map<string, number>();
    const skipped: { entity_id: string; reason: string }[] = [];
    for (const floor of [1, 2] as const) {
      for (const b of buttons(props(state, floor))) for (const id of markIds(b)) routes.set(id, (routes.get(id) ?? 0) + 1);
      skipped.push(...layoutFloor(state, floor, BOX_W, BOX_H).skipped.filter((s) => s.reason !== SKIP_REASONS.otherFloor));
    }
    for (const device of pressable) expect(routes.get(device.entity_id), device.entity_id).toBe(1);
    expect([...routes.keys()].sort()).toEqual(pressable.map((d) => d.entity_id).sort());
    // ISC-3: the skip list. The 8 rows the panel shows that are not controls: 5 motion sensors
    // (they feed footprints through MapRoom.someone) and 3 temperatures (the room label's degrees).
    expect(skipped.map((s) => `${s.entity_id}: ${s.reason}`).sort()).toEqual([
      ...['binary_sensor.starter_guest_bath_motion', 'binary_sensor.starter_kitchen_motion', 'binary_sensor.starter_primary_bath_motion',
        'binary_sensor.starter_pantry_motion', 'binary_sensor.starter_stairs_occupancy',
        'sensor.starter_guest_bath_temperature', 'sensor.starter_primary_bath_temperature', 'sensor.starter_pantry_temperature'].map((id) => `${id}: ${SKIP_REASONS.sensor}`),
    ].sort());
  });

  test('every lamp is a candle of its own, in every room, however many lamps the room has', () => {
    const all2 = [...buttons(props(state, 1)), ...buttons(props(state, 2))];
    const candles = all2.filter((b) => cls(b).includes('wmf-lamp'));
    expect(candles.every((b) => markIds(b).length === 1)).toBe(true);
    const perRoom = new Map<string, number>();
    for (const b of candles) perRoom.set(String(b.props['data-wmf-room']), (perRoom.get(String(b.props['data-wmf-room'])) ?? 0) + 1);
    expect([...perRoom].map(([room, n]) => `${room}:${n}`).sort())
      .toEqual(['guest-bath:4', 'kitchen:4', 'living:6', 'master-bath:1', 'master:4', 'pantry:1', 'study:2']);
    expect(candles.map((b) => markIds(b)[0]).sort()).toEqual(pressable.filter((d) => d.kind === 'light').map((d) => d.entity_id).sort());
  });

  test('pressing each mark fires the callback for it, with the device and where the mark sits', () => {
    const swatch: MapDevice = { entity_id: 'switch.test_fan', kind: 'switch', room: 'pantry', floor: 1, x: 24, y: 58, hero: 0, room_x: null, room_y: null, display_name: 'Pantry Fan', state: 'off' };
    const withSwitch = house({ extra: [swatch] });
    for (const floor of [1, 2] as const) {
      const calls: Calls = [];
      const p = props(withSwitch, floor, {}, calls);
      for (const b of buttons(p)) {
        calls.length = 0;
        b.props.onClick();
        expect(calls.length, b.props['aria-label']).toBe(1);
        const [{ kind, args }] = calls as [Calls[number]];
        const ids = markIds(b);
        const at = centre(b);
        const device = args[0] as MapDevice;
        expect(ids).toEqual([device.entity_id]);
        const want = { light: 'lamp', switch: 'switch', camera: 'camera', media: 'media' }[device.kind as 'light'];
        expect(kind).toBe(want);
        if (kind === 'camera' || kind === 'media') expect(args[1]).toEqual(at);
      }
    }
    const calls: Calls = [];
    const sw = buttons(props(withSwitch, 1, {}, calls)).find((b) => markIds(b)[0] === 'switch.test_fan')!;
    sw.props.onClick();
    expect(calls).toEqual([{ kind: 'switch', args: [swatch] }]);
  });

  test('every mark is a labelled HTML button that names the device and what a press does', () => {
    for (const floor of [1, 2] as const) {
      for (const b of buttons(props(state, floor))) {
        expect(b.props.type).toBe('button');
        const label = String(b.props['aria-label']);
        const device = state.devices.find((d) => d.entity_id === markIds(b)[0])!;
        expect(label.startsWith(device.display_name), label).toBe(true);
        expect(label).toMatch(/Press to (turn it (on|off)|look through it|open what is playing)/);
      }
    }
    // a lit lamp offers off and a sleeping one on; the words, not a colour, say which
    const pantry = buttons(props(state, 1)).find((b) => markIds(b)[0] === 'light.starter_pantry')!;
    expect(pantry.props['aria-label']).toBe('Pantry: asleep. Press to turn it on');
  });

  test('marks are disabled until the ink rests, and while a command is out (shown by a pending ring)', () => {
    for (const ink of ['in', 'out'] as WallMapInk[]) for (const b of buttons(props(state, 1, { ink }))) expect(b.props.disabled, `${ink} ${b.props['aria-label']}`).toBe(true);
    for (const b of buttons(props(state, 1))) expect(b.props.disabled).toBe(false);
    const busy = new Set(['light.starter_pantry', 'camera.starter_kitchen', 'light.starter_kitchen_2']);
    const marks = buttons(props(state, 1, { busy }));
    const pantry = marks.find((b) => markIds(b)[0] === 'light.starter_pantry')!;
    expect(pantry.props.disabled).toBe(true);
    expect(pantry.props['aria-busy']).toBe(true);
    expect(cls(pantry)).toContain('is-busy');
    expect(all(pantry, (el) => el.type === PendingRing).length).toBe(1);
    expect(marks.find((b) => markIds(b)[0] === 'camera.starter_kitchen')!.props.disabled).toBe(true);
    // one kitchen lamp's command out holds only that candle: its ring turns, its neighbours still press
    const kitchen = marks.filter((b) => b.props['data-wmf-room'] === 'kitchen' && cls(b).includes('wmf-lamp'));
    expect(kitchen.length).toBe(4);
    for (const b of kitchen) {
      const mine = markIds(b)[0] === 'light.starter_kitchen_2';
      expect(b.props.disabled, markIds(b)[0]).toBe(mine);
      expect(cls(b).includes('is-busy'), markIds(b)[0]).toBe(mine);
      expect(all(b, (el) => el.type === PendingRing).length, markIds(b)[0]).toBe(mine ? 1 : 0);
    }
    expect(all(marks.find((b) => markIds(b)[0] === 'media_player.starter_living_tv')!, (el) => el.type === PendingRing).length).toBe(0);
  });

  test('a device the panel does not place is not drawn, and a lit room is told by its candles, not a wash', () => {
    const unplaced: MapDevice = { entity_id: 'light.nowhere', kind: 'light', room: 'kitchen', floor: 1, x: null, y: null, hero: 0, room_x: null, room_y: null, display_name: 'Nowhere', state: 'on' };
    const p = props(house({ extra: [unplaced] }), 1);
    expect(buttons(p).flatMap(markIds)).not.toContain('light.nowhere');
    // ISC-15 retired the room glow (Alex, 2026-11-23); the lit rooms are the ones with a lit lamp's mark
    expect(all(tree(p), (el) => cls(el).startsWith('wmf-glow')).length).toBe(0);
    const litRooms = [...new Set(buttons(p).filter((b) => /\bis-on\b/.test(cls(b)) && /wmf-(lamp|cluster)\b/.test(cls(b))).map((b) => b.props['data-wmf-room']))].sort();
    expect(litRooms).toEqual(['kitchen', 'living', 'study']); // guest bath and pantry are asleep
  });

  test('state is told by shape: lit flame, snuffed wick, shut eye, moving notes', () => {
    const markup = renderToStaticMarkup(WallMapFloor(props(house({ busyState: { 'media_player.starter_living_tv': 'playing' } }), 1)));
    expect(markup).toContain('wmf-flame');
    expect(markup).toContain('wmf-snuff');
    expect(markup).toContain('wmf-shut'); // the kitchen camera is unavailable
    expect(markup).toContain('wmf-lid'); // the porch camera is not
    expect(markup).toContain('wmf-note');
    const paused = renderToStaticMarkup(WallMapFloor(props(house({ busyState: { 'media_player.starter_living_tv': 'paused' } }), 1)));
    expect(paused).not.toContain('wmf-note');
    expect(paused).toContain('>paused<');
  });

  test('a speaker says what the house says: idle is idle, never off; caption and spoken name agree', () => {
    // review, 2026-11-23: a powered speaker idle between tracks was drawn and read as "off"
    const id = 'media_player.starter_living_tv';
    const words: [string, string][] = [
      ['idle', 'idle'], ['standby', 'off'], ['off', 'off'], ['unavailable', 'out of reach'], ['paused', 'paused'],
    ];
    for (const [state, word] of words) {
      const [mark] = buttons(props(house({ busyState: { [id]: state } }), 1)).filter((b) => markIds(b).includes(id));
      expect(mark, state).toBeDefined();
      const caption = all(mark!.props.children, (el) => cls(el) === 'wmf-word').map((el) => String(el.props.children));
      expect(caption, `${state}: caption`).toEqual([word]);
      expect(String(mark!.props['aria-label']), `${state}: spoken name`).toContain(`: ${word}. Press to open what is playing`);
    }
  });

  test('a speaker\'s word sits below its gramophone, never over it, inside the 64 px button', () => {
    // review, 2026-11-23: the word's box started at 32 px, over the lower half of the 21 px glyph
    const css = source('client/src/wall/map/wall-map-floor.css');
    const body = (selector: string) => css.match(new RegExp(`(?:^|\\})\\s*${selector.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`, 'm'))?.[1] ?? '';
    const num = (text: string, prop: string) => Number(text.match(new RegExp(`(?:^|[;{\\s])${prop}:\\s*(-?[\\d.]+)px`))?.[1] ?? NaN);
    const button = num(body('.wmf-mark'), 'height');
    const glyph = num(body('.wmf-gramophone'), 'height');
    expect(body('.wmf-mark')).toContain('place-items: center;'); // the glyph is centred in the button
    const glyphBottom = (button + glyph) / 2;
    const word = body('.wmf-word');
    const top = num(word, 'top');
    const height = num(word, 'font-size') * Number(word.match(/line-height:\s*([\d.]+);/)?.[1]);
    expect(Number.isFinite(top) && Number.isFinite(height) && Number.isFinite(glyphBottom)).toBe(true);
    expect(top).toBeGreaterThanOrEqual(glyphBottom);
    expect(top + height).toBeLessThanOrEqual(button);
  });
});

// ------------------------------------------------------------------ ISC-9

describe('spacing (ISC-9): no two pressable marks under 64 px, nothing dropped', () => {
  const pairs = (p: WallMapFloorProps) => closePairs(buttons(p).map((b) => ({ key: String(b.props['aria-label']), ...centre(b) })), WALL_MAP_MIN_MARK_GAP);

  test('the family’s real placements, at the shell’s size and at smaller and larger boxes', () => {
    expect(WALL_MAP_MIN_MARK_GAP).toBe(64);
    for (const h of [BOX_H, 700, 960]) {
      const w = Math.round(MAP_HOUSE_BOX.w * h / MAP_HOUSE_BOX.h);
      for (const floor of [1, 2] as const) {
        const p = props(house(), floor, { width: w, height: h });
        expect(buttons(p).length).toBeGreaterThan(0);
        expect(pairs(p), `floor ${floor} at ${w}x${h}`).toEqual([]);
        expect(floorMarks(house(), floor, floorGeometry(w, h)).tooClose).toEqual([]);
      }
    }
  });

  test('marks stay where their device is unless a neighbour forces a nudge, and stay inside the box', () => {
    for (const floor of [1, 2] as const) {
      for (const b of buttons(props(house(), floor))) {
        const { x, y } = centre(b);
        expect(x).toBeGreaterThanOrEqual(WALL_MAP_MIN_MARK_GAP / 2 - 0.01);
        expect(y).toBeGreaterThanOrEqual(WALL_MAP_MIN_MARK_GAP / 2 - 0.01);
        expect(x).toBeLessThanOrEqual(BOX_W - WALL_MAP_MIN_MARK_GAP / 2 + 0.01);
        expect(y).toBeLessThanOrEqual(BOX_H - WALL_MAP_MIN_MARK_GAP / 2 + 0.01);
      }
    }
  });

  test('a crowded made-up room: many lamps, cameras, speakers and switches on one spot', () => {
    const crowd: MapDevice[] = [];
    const add = (kind: MapDevice['kind'], n: number) => { for (let i = 0; i < n; i += 1) crowd.push({ entity_id: `${kind}.crowd_${i}`, kind, room: 'pantry', floor: 1, x: 30 + (i % 2) * 0.3, y: 57, hero: 0, room_x: null, room_y: null, display_name: `Crowd ${kind} ${i}`, state: 'on' }); };
    add('light', 8); add('camera', 3); add('media', 2); add('switch', 3);
    const state = house({ extra: crowd });
    const p = props(state, 1);
    const marks = buttons(p);
    for (const d of crowd) expect(marks.filter((b) => markIds(b).includes(d.entity_id)).length, d.entity_id).toBe(1);
    expect(pairs(p)).toEqual([]);
    // the same block lays out the same way every time
    expect(JSON.stringify(layoutFloor(state, 1, BOX_W, BOX_H))).toBe(JSON.stringify(layoutFloor(state, 1, BOX_W, BOX_H)));
  });

  test('two switches of one room placed past the same corner of its inset keep the gap after the clamp', () => {
    // The review's case: both points lie beyond the entry's inset top-left corner, 64 px or more
    // apart, so a room clamp after the spacing check would land both on that one corner.
    const g = floorGeometry(BOX_W, BOX_H);
    const entry = roomRect(g, 'entry')!;
    const corner = { x: entry.x + WALL_MAP_MIN_MARK_GAP / 2, y: entry.y + WALL_MAP_MIN_MARK_GAP / 2 };
    const toPercent = (p: { x: number; y: number }) => ({ x: (p.x - g.ox) / g.s / 1067 * 100, y: (p.y - g.oy) / g.s / 1067 * 100 });
    const a = { x: corner.x - 6, y: corner.y - 68 };
    const b = { x: corner.x - 76, y: corner.y - 6 };
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(WALL_MAP_MIN_MARK_GAP);
    const sw = (id: string, at: { x: number; y: number }): MapDevice => ({ entity_id: id, kind: 'switch', room: 'entry', floor: 1, ...toPercent(at), hero: 0, room_x: null, room_y: null, display_name: id, state: 'off' });
    const state = { ...house(), devices: [sw('switch.entry_a', a), sw('switch.entry_b', b)] };
    const { marks, tooClose } = floorMarks(state, 1, g);
    expect(marks.map((m) => m.key).sort()).toEqual(['switch:switch.entry_a', 'switch:switch.entry_b']);
    expect(tooClose).toEqual([]);
    expect(Math.hypot(marks[0]!.x - marks[1]!.x, marks[0]!.y - marks[1]!.y)).toBeGreaterThanOrEqual(WALL_MAP_MIN_MARK_GAP - 0.01);
    expect(pairs(props(state, 1))).toEqual([]);
  });

  test('a room too small to hold two marks apart falls back to the whole floor once the clamp has met', () => {
    const room = { x: 100, y: 100, w: 0, h: 0 };
    const bounds = { x: 32, y: 32, w: 519, h: 756 };
    const items = [{ x: 90, y: 30, room }, { x: 30, y: 90, room }];
    expect(Math.hypot(60, 60)).toBeGreaterThanOrEqual(WALL_MAP_MIN_MARK_GAP);
    const at = spaceMarks(items, WALL_MAP_MIN_MARK_GAP, bounds);
    expect(closePairs(at.map((p, i) => ({ key: String(i), ...p })), WALL_MAP_MIN_MARK_GAP)).toEqual([]);
    for (const p of at) {
      expect(p.x).toBeGreaterThanOrEqual(bounds.x);
      expect(p.y).toBeGreaterThanOrEqual(bounds.y);
    }
  });

  /** Every pair of drawn marks at least the gap apart, strictly: what the renderer is handed, not a tolerance. */
  const strictPairs = (points: readonly { key: string; x: number; y: number }[]) => {
    const out: string[] = [];
    for (let i = 0; i < points.length; i += 1) for (let j = i + 1; j < points.length; j += 1) {
      const d = Math.hypot(points[i]!.x - points[j]!.x, points[i]!.y - points[j]!.y);
      if (d < WALL_MAP_MIN_MARK_GAP) out.push(`${points[i]!.key} ${points[j]!.key} ${d.toFixed(3)}`);
    }
    return out;
  };

  test('ten porch switches on one spot at 583 x 820 (the review’s case) reach the renderer 64 px apart', () => {
    expect([BOX_W, BOX_H]).toEqual([747, 820]);
    const g = floorGeometry(BOX_W, BOX_H);
    const toPercent = (p: { x: number; y: number }) => ({ x: (p.x - g.ox) / g.s / 1067 * 100, y: (p.y - g.oy) / g.s / 1067 * 100 });
    const extra: MapDevice[] = Array.from({ length: 10 }, (_, i) => ({
      entity_id: `switch.porch_${i}`, kind: 'switch' as const, room: 'porch', floor: 1 as const, ...toPercent({ x: 310, y: 790 }),
      hero: 0 as const, room_x: null, room_y: null, display_name: `Porch switch ${i}`, state: 'off',
    }));
    // the spacing pass alone, on the review's points
    const porch = roomRect(g, 'porch')!;
    const room = { x: porch.x + 32, y: porch.y + 32, w: Math.max(0, porch.w - 64), h: Math.max(0, porch.h - 64) };
    const at = spaceMarks(extra.map(() => ({ x: 310, y: 790, room })), WALL_MAP_MIN_MARK_GAP, { x: 32, y: 32, w: BOX_W - 64, h: BOX_H - 64 });
    expect(strictPairs(at.map((p, i) => ({ key: String(i), ...p })))).toEqual([]);
    // and the whole floor with the house's own marks around them
    const state = house({ extra });
    const { marks, tooClose } = floorMarks(state, 1, g);
    expect(tooClose).toEqual([]);
    expect(strictPairs(marks)).toEqual([]);
    const layout = layoutFloor(state, 1, BOX_W, BOX_H);
    expect(layout.tooClose).toEqual([]);
    expect(strictPairs(layout.marks)).toEqual([]);
    const drawn = buttons(props(state, 1)).map((b) => ({ key: String(b.props['aria-label']), ...centre(b) }));
    for (const d of extra) expect(drawn.filter((b) => b.key.startsWith(d.display_name)).length, d.entity_id).toBe(1);
    expect(strictPairs(drawn)).toEqual([]);
  });

  test('marks placed a hair under, at and over 64 px apart are never drawn under 64 px after rounding', () => {
    const g = floorGeometry(BOX_W, BOX_H);
    const living = roomRect(g, 'living')!;
    const toPercent = (p: { x: number; y: number }) => ({ x: (p.x - g.ox) / g.s / 1067 * 100, y: (p.y - g.oy) / g.s / 1067 * 100 });
    const sw = (id: string, at: { x: number; y: number }): MapDevice => ({ entity_id: id, kind: 'switch', room: 'living', floor: 1, ...toPercent(at), hero: 0, room_x: null, room_y: null, display_name: id, state: 'off' });
    const failures: string[] = [];
    for (let k = 0; k < 120; k += 1) {
      const a = { x: living.x + 60 + (k % 10) * 0.013, y: living.y + 80 + Math.floor(k / 10) * 0.017 };
      const d = WALL_MAP_MIN_MARK_GAP - 0.012 + (k % 7) * 0.004;
      const angle = k * 0.37;
      const b = { x: a.x + Math.cos(angle) * d, y: a.y + Math.abs(Math.sin(angle)) * d };
      const state = { ...house(), devices: [sw('switch.a', a), sw('switch.b', b)] };
      const { marks, tooClose } = floorMarks(state, 1, g);
      const bad = strictPairs(marks);
      if (bad.length || tooClose.length) failures.push(`case ${k}: ${bad.join(', ')}`);
      const laid = layoutFloor(state, 1, BOX_W, BOX_H);
      const badLaid = strictPairs(laid.marks);
      if (badLaid.length || laid.tooClose.length) failures.push(`layout case ${k}: ${badLaid.join(', ')}`);
    }
    expect(failures).toEqual([]);
  });

  test('a floor that truly cannot hold its marks says so in tooClose rather than drawing them as if it could', () => {
    const many = Array.from({ length: 40 }, () => ({ x: 100, y: 100, room: null }));
    const bounds = { x: 32, y: 32, w: 200, h: 200 };
    const at = spaceMarks(many, WALL_MAP_MIN_MARK_GAP, bounds);
    expect(closePairs(at.map((p, i) => ({ key: String(i), ...p })), WALL_MAP_MIN_MARK_GAP).length).toBeGreaterThan(0);
    for (const p of at) {
      expect(p.x).toBeGreaterThanOrEqual(bounds.x);
      expect(p.x).toBeLessThanOrEqual(bounds.x + bounds.w);
    }
  });

  test('a mark stepping off a room name is checked where it is drawn, after rounding, never just before', () => {
    // A mark on a name and a neighbour 64-and-a-hair away from the first spot the nudge tries: the
    // nudge may only take a spot that is still 64 px clear once it is rounded to the drawn 0.1 px.
    const g = floorGeometry(BOX_W, BOX_H);
    const kitchen = roomRect(g, 'kitchen')!;
    const failures: string[] = [];
    let nudged = 0;
    for (let k = 0; k < 400; k += 1) {
      const a = { x: round1(kitchen.x + 120 + (k % 20) * 0.1), y: round1(kitchen.y + 160 + Math.floor(k / 20) * 0.1) };
      const first = { x: a.x - 6 + 0.04 + (k % 3) * 0.003, y: a.y }; // the nudge's first candidate, unrounded
      const angle = 2.2 + (k % 11) * 0.07;
      const b = { x: round1(first.x + Math.cos(angle) * 64.03), y: round1(first.y + Math.sin(angle) * 64.03) };
      const mark = (key: string, at: { x: number; y: number }) => ({ key, kind: 'switch' as const, room: 'kitchen', devices: [], x: at.x, y: at.y, x0: at.x, y0: at.y });
      const marks = [mark('a', { x: a.x + 0.04 + (k % 3) * 0.003, y: a.y }), mark('b', b)];
      const label = { room: 'kitchen', lines: ['K'], size: 'small' as const, hand: true, rotate: false, temp: null, x: marks[0]!.x + 30, y: a.y, w: 8, h: 8 };
      const before = { x: marks[0]!.x, y: marks[0]!.y };
      clearLabels(marks, [label], g);
      if (marks[0]!.x !== before.x || marks[0]!.y !== before.y) nudged += 1;
      const d = Math.hypot(marks[0]!.x - marks[1]!.x, marks[0]!.y - marks[1]!.y);
      if (d < WALL_MAP_MIN_MARK_GAP) failures.push(`case ${k}: ${d.toFixed(3)}`);
    }
    expect(nudged).toBeGreaterThan(300);
    expect(failures).toEqual([]);
  });

  test('every room upstairs given a camera and a speaker at its middle still keeps the gap', () => {
    const extra: MapDevice[] = ROOMS.filter((r) => r.floor === 2).flatMap((r, i) => (['camera', 'media'] as const).map((kind) => ({
      entity_id: `${kind}.room_${i}`, kind, room: r.id, floor: 2 as const, x: r.cx, y: r.cy, hero: 0 as const, room_x: null, room_y: null, display_name: `${r.label} ${kind}`, state: 'idle',
    })));
    const p = props(house({ extra }), 2);
    expect(buttons(p).length).toBe(5 + extra.length); // the five candles upstairs, one per lamp
    expect(pairs(p)).toEqual([]);
  });
});

// ------------------------------------------------------------------ ISC-16

/** How far a candle with room to stand may be drawn from its lamp's spot: the drawn 0.1 px grid's rounding. */
const CANDLE_DRIFT_PX = 0.1;

describe('ISC-16 candles: every lamp its own candle at its own spot, pressing its own named state', () => {
  const state = house();
  const lamps = state.devices.filter((d) => d.kind === 'light' && d.floor !== null && d.x !== null && d.y !== null);
  const g = floorGeometry(BOX_W, BOX_H);
  const candlesOn = (floor: 1 | 2, s: MapPanelBlock = state) => buttons(props(s, floor)).filter((b) => cls(b).includes('wmf-lamp'));

  test('candles: every light on the fixture has exactly one button of its own, holding one candle', () => {
    expect(lamps.length).toBe(22);
    for (const floor of [1, 2] as const) {
      const marks = buttons(props(state, floor));
      for (const lamp of lamps.filter((d) => d.floor === floor)) {
        const mine = marks.filter((b) => markIds(b).includes(lamp.entity_id));
        expect(mine.length, lamp.entity_id).toBe(1);
        expect(markIds(mine[0]!), lamp.entity_id).toEqual([lamp.entity_id]);
        expect(cls(mine[0]!), lamp.entity_id).toContain('wmf-lamp');
        expect(mine[0]!.props['data-wmf-room']).toBe(lamp.room);
        // one candle in it, in the lamp's own state, told by shape
        const markup = renderToStaticMarkup(mine[0]!);
        expect(markup.match(/class="wmf-gl wmf-candle /g)?.length, lamp.entity_id).toBe(1);
        const shape = lamp.state === 'on' ? 'is-on' : lamp.state === 'off' ? 'is-off' : 'is-na';
        expect(markup, lamp.entity_id).toContain(`wmf-candle ${shape}`);
      }
    }
  });

  test('candles: pressing one hands the shell that lamp alone, and its words name the opposite state', () => {
    const want = (s: string) => (s === 'on' ? 'off' : 'on');
    for (const floor of [1, 2] as const) {
      const calls: Calls = [];
      for (const b of candlesOn(floor).concat([])) {
        const p = props(state, floor, {}, calls);
        const mark = buttons(p).find((x) => markIds(x)[0] === markIds(b)[0])!;
        calls.length = 0;
        mark.props.onClick();
        const lamp = lamps.find((d) => d.entity_id === markIds(b)[0])!;
        expect(calls, lamp.entity_id).toEqual([{ kind: 'lamp', args: [lamp] }]);
        expect(String(mark.props['aria-label']), lamp.entity_id).toEndWith(`Press to turn it ${want(lamp.state)}`);
      }
    }
    // the same lamp, lit and asleep: the words follow the lamp, never its room
    const lit = candlesOn(1, house({ busyState: { 'light.starter_kitchen_3': 'on', 'light.starter_kitchen_1': 'off' } }));
    expect(lit.find((b) => markIds(b)[0] === 'light.starter_kitchen_3')!.props['aria-label']).toEndWith('lit. Press to turn it off');
    expect(lit.find((b) => markIds(b)[0] === 'light.starter_kitchen_1')!.props['aria-label']).toEndWith('asleep. Press to turn it on');
  });

  test('candles: no candelabra, no "N of M lit" badge and no lamp list anywhere on either floor', () => {
    for (const floor of [1, 2] as const) {
      const markup = renderToStaticMarkup(WallMapFloor(props(state, floor)));
      expect(markup).not.toContain('wmf-cluster');
      expect(markup).not.toContain('wmf-candelabra');
      expect(markup).not.toContain('wmf-badge');
      expect(markup).not.toMatch(/\d+ of \d+/);
      expect(markup).not.toMatch(/lamps lit|open its/);
      expect(markup.match(/<button /g)?.length).toBe(buttons(props(state, floor)).length);
    }
    for (const file of ['client/src/wall/map/marks.ts', 'client/src/wall/map/WallMapFloor.tsx', 'client/src/wall/map/contract.ts', 'client/src/wall/map/WallMap.tsx', 'client/src/wall/map/glyphs.tsx', 'client/src/wall/map/wall-map-floor.css', 'client/src/wall/views/WallHouse.tsx']) {
      expect(source(file), file).not.toMatch(/cluster|candelabra|wmf-badge/i);
    }
  });

  test('candles: 64 px between every pressable mark on the fixture’s real placements, nothing dropped', () => {
    for (const floor of [1, 2] as const) {
      const marks = buttons(props(state, floor));
      expect(marks.length).toBe(floor === 1 ? 20 : 5);
      expect(closePairs(marks.map((b) => ({ key: markIds(b)[0]!, ...centre(b) })), WALL_MAP_MIN_MARK_GAP), `floor ${floor}`).toEqual([]);
      expect(layoutFloor(state, floor, BOX_W, BOX_H).tooClose).toEqual([]);
    }
  });

  test('candles: each is placed from its own lamp’s spot, drawn in its own room, and exactly there when nothing crowds it', () => {
    let exact = 0;
    for (const floor of [1, 2] as const) {
      const { marks, labels } = layoutFloor(state, floor, BOX_W, BOX_H);
      const candles = marks.filter((m) => m.kind === 'lamp');
      const others = marks;
      const half = WALL_MAP_MIN_MARK_GAP / 2;
      for (const mark of candles) {
        const lamp = mark.devices[0]!;
        const spot = percentToFloor(g, lamp.x!, lamp.y!);
        expect(mark.x0, lamp.entity_id).toBeCloseTo(spot.x, 6);
        expect(mark.y0, lamp.entity_id).toBeCloseTo(spot.y, 6);
        // drawn inside the floor box
        const room = roomRect(g, lamp.room)!;
        expect(mark.x >= 0 && mark.x <= BOX_W && mark.y >= 0 && mark.y <= BOX_H, `${lamp.entity_id} at ${mark.x},${mark.y}`).toBe(true);
        // a lamp the gap clear of every other mark (as drawn), of its room's walls and of every room
        // name, with nothing to step off: its candle stands on it
        const clear = room
          && others.every((o) => o === mark || Math.hypot(o.x - spot.x, o.y - spot.y) >= WALL_MAP_MIN_MARK_GAP + 1)
          && spot.x >= room.x + half && spot.y >= room.y + half && spot.x <= room.x + room.w - half && spot.y <= room.y + room.h - half
          && labels.every((l) => !(Math.abs(spot.x - l.x) < l.w / 2 + 28 && Math.abs(spot.y - l.y) < l.h / 2 + 28));
        if (clear) {
          exact += 1;
          expect(Math.hypot(mark.x - spot.x, mark.y - spot.y), lamp.entity_id).toBeLessThanOrEqual(CANDLE_DRIFT_PX);
        }
      }
    }
    expect(exact).toBeGreaterThanOrEqual(1);
  });

  test('candles: the dogs and their word ribbon lie clear of every candle, with someone about too', () => {
    // The rig's own state on 2026-11-23: the dogs resting in the kitchen, someone in the kitchen
    // and the master bath. Four kitchen candles now stand where one candelabra stood.
    const s = house({ someone: ['kitchen', 'master-bath'] });
    const layout = layoutFloor(s, 1, BOX_W, BOX_H);
    const dogs = layout.dogs!;
    expect(dogs.room).toBe('kitchen');
    // the dogs' glyph (120 x 60 about their spot) and the ribbon hung under it (wall-map-floor.css .wmf-ribbon)
    const body = { x: dogs.x - 60, y: dogs.y - 30, w: 120, h: 60 };
    const ribbon = { x: dogs.x - 60, y: dogs.y + 36, w: 120, h: 34 };
    const away = (p: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }) =>
      Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
    for (const m of layout.marks) {
      expect(away(m, body), `${m.key} on the dogs`).toBeGreaterThanOrEqual(WALL_MAP_MIN_MARK_GAP / 2);
      expect(away(m, ribbon), `${m.key} on the dogs' ribbon`).toBeGreaterThanOrEqual(WALL_MAP_MIN_MARK_GAP / 2);
    }
    for (const p of layout.prints.flatMap((r) => r.prints)) {
      expect(away(p, body), 'a footprint on the dogs').toBeGreaterThan(0);
      expect(away(p, ribbon), 'a footprint on the dogs\' ribbon').toBeGreaterThan(0);
    }
  });

  test('candles: a room too small for its lamps lays them out in their own order, not in a scatter', () => {
    const { marks } = layoutFloor(state, 1, BOX_W, BOX_H);
    const bath = marks.filter((m) => m.room === 'guest-bath');
    expect(bath.length).toBe(4);
    const byLamp = [...bath].sort((a, b) => a.y0 - b.y0).map((m) => m.key);
    const byCandle = [...bath].sort((a, b) => a.y - b.y).map((m) => m.key);
    expect(new Set(byCandle)).toEqual(new Set(byLamp));
    expect(closePairs(bath.map((m) => ({ key: m.key, x: m.x, y: m.y })), WALL_MAP_MIN_MARK_GAP)).toEqual([]);
  });

  test('candles: they keep clear of the room names where they can', () => {
    const bath = roomRect(g, 'guest-bath')!;
    expect(Math.round(bath.w)).toBe(147);
    expect(bath.w).toBeLessThan(3 * WALL_MAP_MIN_MARK_GAP);
    expect(bath.h).toBeLessThan(3 * WALL_MAP_MIN_MARK_GAP);
    for (const floor of [1, 2] as const) {
      const layout = layoutFloor(state, floor, BOX_W, BOX_H);
      const over = layout.marks.filter((m) => layout.labels.some((l) => Math.abs(m.x - l.x) < l.w / 2 + 28 && Math.abs(m.y - l.y) < l.h / 2 + 28));
      expect(over.filter((m) => m.room !== 'guest-bath').map((m) => m.key), `floor ${floor}`).toEqual([]);
      // and the guest bath's candles touch only the guest bath's own name, never a neighbour's
      for (const m of over) {
        const touched = layout.labels.filter((l) => Math.abs(m.x - l.x) < l.w / 2 + 28 && Math.abs(m.y - l.y) < l.h / 2 + 28).map((l) => l.room);
        expect(touched, m.key).toEqual(['guest-bath']);
      }
    }
  });
});

// ------------------------------------------------------------------ ISC-7 (drawing)

describe('footprints (ISC-7): only where someone is, never a name', () => {
  const prints = (state: MapPanelBlock, floor: 1 | 2) => all(tree(props(state, floor)), (el) => cls(el).startsWith('wmf-prints'));

  test('prints in exactly the rooms marked someone, four to a trail', () => {
    const state = house({ someone: ['kitchen', 'study', 'master-bath'] });
    expect(prints(state, 1).map((el) => el.props['data-wmf-room']).sort()).toEqual(['kitchen', 'study']);
    expect(prints(state, 2).map((el) => el.props['data-wmf-room'])).toEqual(['master-bath']);
    for (const trail of [...prints(state, 1), ...prints(state, 2)]) expect(all(trail, (el) => cls(el) === 'wmf-print').length).toBe(4);
    expect(prints(house(), 1)).toEqual([]);
    expect(prints(house(), 2)).toEqual([]);
    // someone false or missing is the same: no prints
    const off = house(); (off.floors[0]!.rooms.find((r) => r.id === 'kitchen') as MapRoom & { someone?: boolean }).someone = false;
    expect(prints(off, 1)).toEqual([]);
  });

  test('a trail carries no words, no label and no person: the markup only gains the prints', () => {
    const state = house({ someone: ['kitchen'] });
    for (const trail of prints(state, 1)) {
      expect(renderToStaticMarkup(trail).replace(/<[^>]*>/g, '')).toBe('');
      expect(trail.props['aria-label']).toBeUndefined();
      expect(trail.props['aria-hidden']).toBe('true');
    }
    const without = renderToStaticMarkup(WallMapFloor(props(house(), 1)));
    const withPrints = renderToStaticMarkup(WallMapFloor(props(state, 1)));
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    expect(text(withPrints)).toBe(text(without));
    for (const name of ['Maya', 'Leo', 'Nora', 'Eli', 'Maya', 'Eli', 'Sam', 'Alex', 'Daddy', 'Mommy', 'someone']) {
      expect(withPrints.split(name).length, name).toBe(without.split(name).length);
    }
  });

  test('the dogs where state.dogs says, resting or awake by shape and word', () => {
    const resting = renderToStaticMarkup(WallMapFloor(props(house(), 1)));
    expect(resting).toContain('wmf-dogs-gl is-resting');
    expect(resting).toContain('>resting<');
    const awake = renderToStaticMarkup(WallMapFloor(props(house({ dogs: { room: 'master', at: null, mode: 'awake' } }), 2)));
    expect(awake).toContain('wmf-dogs-gl is-awake');
    expect(awake).toContain('>awake<');
    expect(renderToStaticMarkup(WallMapFloor(props(house({ dogs: { room: 'master', at: null, mode: 'awake' } }), 1)))).not.toContain('wmf-dogs');
    // the den is the living room's (today's rule)
    expect(renderToStaticMarkup(WallMapFloor(props(house({ dogs: { room: 'garage', at: null, mode: 'den' } }), 1)))).toContain('data-wmf-dogs="living"');
  });

  test('a room temperature shows in degrees under its name', () => {
    const markup = renderToStaticMarkup(WallMapFloor(props(house(), 1)));
    // the name on its ribbon (ISC-15), the degrees straight after the ribbon's right end, whether
    // that end is a tail or cut square (a tail is never drawn over a mark or another room's name)
    expect(markup).toMatch(/(PANTRY|Pantry)<\/span><\/b>(?:<svg class="wmf-scroll-end is-right"[^>]*>(?:(?!<\/svg>)[\s\S])*<\/svg>)?<\/span><em>65°/);
    expect(markup).toMatch(/G(?:UEST|uest)[\s\S]*?65°/);
    expect(renderToStaticMarkup(WallMapFloor(props(house(), 2)))).toContain('72°');
  });
});

// ------------------------------------------------------------------ ISC-2 (strokes)

function svgShapes(floor: 1 | 2): { tag: string; d?: string }[] {
  const svg = source(`client/public/map/plan/f${floor}.svg`);
  const stack: Record<string, string>[] = [];
  const out: { tag: string; d?: string }[] = [];
  let first = true;
  for (const m of svg.matchAll(/<(\/?)(\w+)([^>]*?)(\/?)>/g)) {
    const [, close, tag, rest, self] = m;
    if (tag === 'svg') continue;
    if (close) { if (tag === 'g') stack.pop(); continue; }
    const a = Object.fromEntries([...rest!.matchAll(/([\w:-]+)="([^"]*)"/g)].map((x) => [x[1]!, x[2]!]));
    if (tag === 'g') { if (!self) stack.push(a); continue; }
    if (first && tag === 'rect' && stack.length === 0) { first = false; continue; } // the full-canvas paper
    const inherit = (k: string) => [...stack, a].reverse().find((x) => x[k] !== undefined)?.[k];
    if (inherit('fill') === 'none' && inherit('stroke') === 'none') continue; // an invisible footprint box
    out.push({ tag: tag!, ...(a.d ? { d: a.d } : {}) });
  }
  return out;
}

describe('ink (ISC-2, the strokes): drawn in on "in", wiped on "out", inside the contract’s times', () => {
  const strokes = (ink: WallMapInk, floor: 1 | 2) => all(tree(props(house(), floor, { ink })), (el) => cls(el).includes('wmf-stroke'));

  test('the checked-in strokes still match the plan SVGs, shape for shape', () => {
    for (const floor of [1, 2] as const) {
      const want = svgShapes(floor);
      expect(want.length).toBeGreaterThan(100);
      expect(PLAN_INK[floor].map((s): { tag: string; d?: string } => ({ tag: s.tag, ...(s.d ? { d: s.d } : {}) }))).toEqual(want);
      expect(PLAN_INK[floor].filter((s) => s.tag === 'path').length).toBe(want.filter((s) => s.tag === 'path').length);
    }
    expect(source('client/src/wall/map/plan-ink.ts')).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  test('every stroke carries the draw class on "in", the wipe class on "out", neither at rest', () => {
    for (const floor of [1, 2] as const) {
      const n = INKED(floor);
      const drawn = strokes('in', floor);
      expect(drawn.length).toBe(n);
      for (const s of drawn) { expect(cls(s)).toContain('wmf-draw'); expect(cls(s)).not.toContain('wmf-wipe'); expect(s.props.pathLength).toBe(1); }
      const wiped = strokes('out', floor);
      expect(wiped.length).toBe(n);
      for (const s of wiped) { expect(cls(s)).toContain('wmf-wipe'); expect(cls(s)).not.toContain('wmf-draw'); }
      for (const s of strokes('rest', floor)) { expect(cls(s)).not.toContain('wmf-draw'); expect(cls(s)).not.toContain('wmf-wipe'); }
      const root = tree(props(house(), floor, { ink: 'in' }));
      expect(cls(root)).toContain('wmf-ink-in');
    }
  });

  test('the whole draw-in ends inside WALL_MAP_DRAW_MS and the wipe inside WALL_MAP_WIPE_MS', () => {
    for (const floor of [1, 2] as const) {
      const ms = (v: unknown) => Number(String(v).replace('ms', ''));
      const drawEnds = strokes('in', floor).map((s) => ms(s.props.style['--d']) + ms(s.props.style['--dur']));
      expect(Math.max(...drawEnds)).toBeLessThanOrEqual(WALL_MAP_DRAW_MS);
      expect(Math.max(...drawEnds)).toBeGreaterThan(WALL_MAP_DRAW_MS * .8); // it takes the time it is given
      const wipeEnds = strokes('out', floor).map((s) => ms(s.props.style['--dx']) + ms(s.props.style['--dur']));
      expect(Math.max(...wipeEnds)).toBeLessThanOrEqual(WALL_MAP_WIPE_MS);
    }
    const times = inkTimes();
    for (const [name, [delay, dur]] of Object.entries(times.draw)) expect(delay + dur, name).toBeLessThanOrEqual(WALL_MAP_DRAW_MS);
    for (const [name, [delay, dur]] of Object.entries(times.wipe)) expect(delay + dur, name).toBeLessThanOrEqual(WALL_MAP_WIPE_MS);
  });

  test('the ink is cropped to the house box, on the canvas the marks are placed on (no painted floor since ISC-15)', () => {
    const root = tree(props(house(), 2));
    // since ISC-17 the one picture is the traced ink drawing (its placement: the ISC-17 tests)
    expect(all(root, (el) => el.type === 'img').map((el) => el.props.src)).toEqual(['/map/ink-f2.webp', '/map/plan-still-f2.svg']);
    const g = floorGeometry(BOX_W, BOX_H);
    const svg = all(root, (el) => el.type === 'svg' && cls(el).includes('wmf-ink'))[0]!;
    expect(svg.props.viewBox).toBe('0 0 1067 1067');
    expect(svg.props.style.width).toBeCloseTo(1067 * g.s, 3);
    expect(svg.props.style.height).toBeCloseTo(1067 * g.s, 3);
    expect(svg.props.style.left).toBeCloseTo(g.ox, 3);
    expect(svg.props.style.top).toBeCloseTo(g.oy, 3);
  });
});

// ------------------------------------------------------------------ ISC-11

describe('text (ISC-11): nothing on the floor is drawn under the readable minimum', () => {
  const css = source('client/src/wall/map/wall-map-floor.css').replace(/\/\*[\s\S]*?\*\//g, '');

  test('every font size in the floor’s CSS and layout is at least WALL_MAP_MIN_TEXT_PX, room names and temperatures at least WALL_MAP_MIN_NAME_PX', () => {
    expect(WALL_MAP_MIN_TEXT_PX).toBe(18);
    // ISC-11 as amended 2026-11-23 (Alex: "The room names are way too big"): the floors' room names
    // and temperatures, the .wmf-label rules and only those, may go down to 15 px
    const MIN_NAME = (contract as Record<string, unknown>).WALL_MAP_MIN_NAME_PX as number;
    expect(MIN_NAME).toBe(15);
    const sizes = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].flatMap((m) => [...m[2]!.matchAll(/font(?:-size)?\s*:([^;}]*)/g)].map((f) => ({ selector: m[1]!.trim(), size: f[1]! })));
    expect(sizes.length).toBeGreaterThan(5);
    expect(sizes.filter((s) => /^\.wmf-label\b/.test(s.selector)).length, 'the sweep found the names').toBeGreaterThanOrEqual(4);
    for (const { selector, size } of sizes) {
      expect(size, `a font size not in px: ${size}`).toMatch(/\d+px|var\(--wmf-[a-z-]+\)|inherit/);
      const floor = /^\.wmf-label\b/.test(selector) ? MIN_NAME : WALL_MAP_MIN_TEXT_PX;
      for (const px of size.matchAll(/(\d+(?:\.\d+)?)px/g)) expect(Number(px[1]), `${selector}: ${size}`).toBeGreaterThanOrEqual(floor);
    }
    for (const px of [...Object.values(LABEL_PX), TEMP_PX]) expect(px).toBeGreaterThanOrEqual(MIN_NAME);
    for (const px of [BADGE_PX, RIBBON_PX, MARK_WORD_PX]) expect(px).toBeGreaterThanOrEqual(WALL_MAP_MIN_TEXT_PX);
    // no em, rem or percentage font size could shrink a label, and nothing scales the floor
    expect(css).not.toMatch(/font-size\s*:\s*[\d.]+(em|rem|%)/);
    expect(css).not.toMatch(/\bzoom\s*:/);
  });

  test('every room label in the markup uses one of the sized hands', () => {
    for (const floor of [1, 2] as const) {
      const labels = all(tree(props(house(), floor)), (el) => cls(el).startsWith('wmf-label'));
      expect(labels.length).toBe(ROOMS.filter((r) => r.floor === floor).length);
      for (const label of labels) expect(cls(label)).toMatch(/wmf-label-(big|mid|small)/);
      const markup = renderToStaticMarkup(WallMapFloor(props(house(), floor)));
      expect(markup).not.toMatch(/font-size/);
    }
  });

  test('the floor’s CSS keeps the wall’s rules: no colour literal, nothing transitioned, no emoji', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(\s*[\d.]|\b(white|black)\b(?!-)/i);
    expect(css).not.toMatch(/transition/i);
    for (const file of ['WallMapFloor.tsx', 'WallMapDogs.tsx', 'glyphs.tsx', 'marks.ts']) {
      const text = source(`client/src/wall/map/${file}`);
      expect(text, file).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text, file).not.toMatch(/#[0-9a-f]{6}\b|rgba?\(/i);
    }
  });
});

// ------------------------------------------------------------------ ISC-15

describe('ISC-15 look: a flat, hand-inked map on parchment, room names on ink ribbons', () => {
  const css = source('client/src/wall/map/wall-map-floor.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = source('design/tokens.css');
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };

  test('nothing on the wall Map loads the painted floors, and no room is washed with a glow', () => {
    // Since ISC-17 the floor draws one picture, the traced flat ink drawing; the painted floor never.
    for (const floor of [1, 2] as const) {
      for (const ink of ['in', 'rest', 'out'] as WallMapInk[]) {
        const root = tree(props(house(), floor, { ink }));
        expect(all(root, (el) => el.type === 'img').map((el) => el.props.src), `${floor} ${ink}`).toEqual([`/map/ink-f${floor}.webp`, `/map/plan-still-f${floor}.svg`]);
        expect(all(root, (el) => /wmf-(art|glow|lights)\b/.test(cls(el))).length).toBe(0);
        const markup = renderToStaticMarkup(WallMapFloor(props(house(), floor, { ink })));
        expect(markup.length).toBeGreaterThan(1000);
        expect(markup).not.toMatch(/flat-f/);
        // (React's server markup also hints the one picture as a preload <link>: the same address)
        expect([...new Set([...markup.matchAll(/[\w/.-]+\.webp/g)].map((m) => m[0]))]).toEqual([`/map/ink-f${floor}.webp`]);
        expect(markup.match(/<img\b/g)?.length).toBe(2); // the etch and the still plan (ISC-22)
      }
    }
    expect(css).not.toMatch(/flat-f|url\(|\.wmf-(art|glow|lights)\b/);
    const floorSource = source('client/src/wall/map/WallMapFloor.tsx');
    expect(floorSource).not.toMatch(/flat-f/);
    expect(floorSource.match(/<img\b[^>]*>/g)).toEqual([
      expect.stringContaining('className="wmf-etch" src={uploaded}'), // a house's own floor plan, already ink
      expect.stringContaining('className="wmf-etch" src={`/map/ink-f${floor}.webp`}'),
      expect.stringContaining('className="wmf-still" src={`/map/plan-still-f${floor}.svg`}'), // ISC-22
    ]);
  });

  test('the ink layer carries one static waver filter and the iron-gall ink token', () => {
    const shared = tokens.slice(tokens.indexOf(':root {'), tokens.indexOf('}', tokens.indexOf(':root {')));
    expect(shared.length).toBeGreaterThan(1000);
    expect(/--map-ink:\s*#[0-9a-f]{6};/.test(shared), 'tokens.css :root names --map-ink').toBe(true);
    expect(/--map-ink-fine:\s*#[0-9a-f]{6};/.test(shared), 'tokens.css :root names --map-ink-fine').toBe(true);
    for (const floor of [1, 2] as const) {
      const root = tree(props(house(), floor, { ink: 'rest' }));
      const svg = all(root, (el) => el.type === 'svg' && cls(el).includes('wmf-ink'))[0]!;
      const filters = all(svg, (el) => el.type === 'filter');
      expect(filters.length).toBe(1);
      const id = String(filters[0]!.props.id);
      expect(id).toContain(`f${floor}`); // two floors on one page never share an id
      expect(all(filters[0]!, (el) => el.type === 'feTurbulence').length).toBe(1);
      expect(all(filters[0]!, (el) => el.type === 'feDisplacementMap').length).toBe(1);
      // static: nothing in the filter animates, and the turbulence is one fixed seed
      expect(all(svg, (el) => /^animate/.test(String(el.type))).length).toBe(0);
      expect(all(filters[0]!, (el) => el.type === 'feTurbulence')[0]!.props.seed).toBeDefined();
      const waved = all(svg, (el) => el.props.filter === `url(#${id})`);
      expect(waved.length).toBe(1);
      expect(all(waved[0]!, (el) => cls(el).includes('wmf-stroke')).length).toBe(INKED(floor));
    }
    // every plan stroke is drawn in the map ink: walls heavy, furniture fine
    expect(rule('.wmf-tone-wall')).toMatch(/stroke:\s*var\(--map-ink\)/);
    expect(rule('.wmf-tone-window')).toMatch(/stroke:\s*var\(--map-ink\)/);
    // the rails, furniture and faint detail are the still picture's (ISC-22): no live rule styles them
    for (const tone of STILL_TONES) expect(css, tone).not.toContain(`.wmf-tone-${tone}`);
    for (const m of css.matchAll(/\.wmf-(?:tone|filled)[^{]*\{([^}]*)\}/g)) expect(m[1], 'a plan stroke drawn in a card ink, not the map ink').not.toMatch(/var\(--ink/);
    const width = (floor: 1 | 2, tone: string) => {
      const svg = all(tree(props(house(), floor)), (el) => el.type === 'svg' && cls(el).includes('wmf-ink'))[0]!;
      return all(svg, (el) => cls(el).includes(`wmf-tone-${tone}`)).map((el) => Number(el.props.strokeWidth));
    };
    for (const floor of [1, 2] as const) {
      const walls = width(floor, 'wall');
      const furniture = PLAN_INK[floor].filter((sh) => sh.tone === 'furniture').map(stillWidth);
      expect(walls.length).toBeGreaterThan(20);
      expect(furniture.length).toBeGreaterThan(20);
      expect(Math.min(...walls)).toBeGreaterThan(2.5 * Math.max(...furniture));
    }
    // at rest the ink stands at full strength: nothing painted beneath it any more
    expect(rule('.wmf-ink')).not.toMatch(/opacity:\s*\.\d/);
  });

  test('every room in the plan has exactly one label, on one ink ribbon, never over a mark', () => {
    for (const floor of [1, 2] as const) {
      const root = tree(props(house(), floor));
      const rooms = ROOMS.filter((r) => r.floor === floor).map((r) => r.id).sort();
      expect(rooms.length).toBeGreaterThan(5);
      const labels = all(root, (el) => /(^| )wmf-label( |$)/.test(cls(el)));
      expect(labels.map((l) => l.props['data-wmf-room']).sort()).toEqual(rooms);
      const layout = layoutFloor(house(), floor, BOX_W, BOX_H);
      let bothTails = 0;
      for (const label of labels) {
        const room = String(label.props['data-wmf-room']);
        const ribbons = all(label, (el) => cls(el).split(' ').includes('wmf-scroll'));
        expect(ribbons.length, room).toBe(1);
        // the ribbon is drawn in ink: its tails are inked svgs, each drawn only where it is free
        const ends = all(ribbons[0]!, (el) => el.type === 'svg' && cls(el).includes('wmf-scroll-end'));
        const placed = layout.labels.find((l) => l.room === room)!;
        const tails = ribbonTails(placed, layout.labels, layout.marks);
        expect(ends.map((e) => cls(e).includes('is-left') ? 'left' : 'right').sort(), room)
          .toEqual((['left', 'right'] as const).filter((side) => tails[side]));
        for (const side of ['left', 'right'] as const) {
          expect(cls(ribbons[0]!).includes(`is-cut-${side}`), `${room} ${side}`).toBe(!tails[side]);
          if (!tails[side]) continue;
          const box = ribbonTailBoxes(placed)[side];
          for (const mark of layout.marks) {
            const over = box.x0 < mark.x + 23 && mark.x - 23 < box.x1 && box.y0 < mark.y + 28 && mark.y - 28 < box.y1;
            expect(over, `${room}'s ${side} tail over ${mark.key}`).toBe(false);
          }
        }
        if (ends.length === 2) bothTails++;
        // the room's name is on the ribbon, the temperature beneath it
        expect(all(ribbons[0]!, (el) => el.type === 'b').length).toBe(1);
        expect(all(ribbons[0]!, (el) => el.type === 'em').length).toBe(0);
      }
      expect(bothTails, `floor ${floor}: most ribbons carry both tails`).toBeGreaterThanOrEqual(Math.ceil(labels.length / 2));
      // the ribbon's reach past the layout's label box stays inside the gap a mark keeps from it
      for (const mark of layout.marks) for (const label of layout.labels) {
        const reachX = label.w / 2 + (label.rotate ? RIBBON_REACH_Y : RIBBON_REACH_X);
        const reachY = label.h / 2 + (label.rotate ? RIBBON_REACH_X : RIBBON_REACH_Y);
        const inside = Math.abs(mark.x - label.x) < reachX && Math.abs(mark.y - label.y) < reachY;
        expect(inside, `${mark.key} under ${label.room}'s ribbon`).toBe(false);
      }
    }
    expect(rule('.wmf-scroll')).toMatch(/border-(top|block)[^;]*var\(--map-ink\)/);
    expect(rule('.wmf-scroll-end')).toMatch(/width:\s*\d+px/);
    expect(Number(rule('.wmf-scroll-end').match(/width:\s*(\d+)px/)![1])).toBeLessThanOrEqual(RIBBON_REACH_X);
  });

  test('a room too small for its candles and its name has its name just outside its own walls, every candle where the spacing put it', () => {
    const state = house();
    const layout = layoutFloor(state, 1, BOX_W, BOX_H);
    const spaced = floorMarks(state, 1, layout.geometry).marks;
    const room = roomRect(layout.geometry, 'guest-bath')!;
    const name = layout.labels.find((l) => l.room === 'guest-bath')!;
    const candles = layout.marks.filter((m) => m.room === 'guest-bath');
    expect(candles.length).toBe(4);
    // no candle is moved, dropped or hidden for the name
    for (const c of candles) {
      const before = spaced.find((m) => m.key === c.key)!;
      expect([c.x, c.y], c.key).toEqual([before.x, before.y]);
    }
    // the name stands outside the room, its box no more than 12 px from the room's walls
    const box = { x0: name.x - name.w / 2, y0: name.y - name.h / 2, x1: name.x + name.w / 2, y1: name.y + name.h / 2 };
    const inside = name.x > room.x && name.x < room.x + room.w && name.y > room.y && name.y < room.y + room.h;
    expect(inside, 'the guest bath name inside the room').toBe(false);
    const apart = Math.hypot(Math.max(room.x - box.x1, 0, box.x0 - room.x - room.w), Math.max(room.y - box.y1, 0, box.y0 - room.y - room.h));
    expect(apart).toBeLessThanOrEqual(15);
    // with both tails, clear of every mark and of every other name and its tails
    const tails = ribbonTails(name, layout.labels, layout.marks);
    expect(tails).toEqual({ left: true, right: true });
    const ink = (l: typeof name) => {
      const t = ribbonTailBoxes(l);
      return { x0: Math.min(l.x - l.w / 2, t.left.x0, t.right.x0), y0: Math.min(l.y - l.h / 2, t.left.y0, t.right.y0), x1: Math.max(l.x + l.w / 2, t.left.x1, t.right.x1), y1: Math.max(l.y + l.h / 2, t.left.y1, t.right.y1) };
    };
    const meets = (a: ReturnType<typeof ink>, b: ReturnType<typeof ink>) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    for (const other of layout.labels) if (other !== name) expect(meets(ink(name), ink(other)), `over ${other.room}`).toBe(false);
    for (const m of layout.marks) expect(meets(ink(name), { x0: m.x - 23, y0: m.y - 28, x1: m.x + 23, y1: m.y + 28 }), m.key).toBe(false);
  });

  test('labels are hand-lettered in P052 and never under 15 px (ISC-11 as amended 2026-11-23)', () => {
    expect(WALL_MAP_MIN_TEXT_PX).toBe(18);
    const MIN_NAME = (contract as Record<string, unknown>).WALL_MAP_MIN_NAME_PX as number;
    expect(MIN_NAME).toBe(15);
    for (const size of ['big', 'mid', 'small'] as const) {
      const px = Number(rule(`.wmf-label-${size} b`).match(/font-size:\s*(\d+)px/)![1]);
      expect(px).toBe(LABEL_PX[size]);
      expect(px).toBeGreaterThanOrEqual(MIN_NAME);
    }
    expect(Number(rule('.wmf-label em').match(/font-size:\s*(\d+)px/)![1])).toBeGreaterThanOrEqual(MIN_NAME);
    expect(rule('.wmf-scroll b')).toMatch(/font-style:\s*italic|font-variant:\s*small-caps/);
    expect(rule('.wmf')).toMatch(/font-family:\s*var\(--wall-serif\)/);
    expect(tokens).toMatch(/--wall-serif:[^;]*P052/);
  });

  test('the ink still draws in on "in" and wipes on "out", inside the filtered layer', () => {
    for (const floor of [1, 2] as const) {
      for (const [ink, want, not] of [['in', 'wmf-draw', 'wmf-wipe'], ['out', 'wmf-wipe', 'wmf-draw']] as const) {
        const svg = all(tree(props(house(), floor, { ink })), (el) => el.type === 'svg' && cls(el).includes('wmf-ink'))[0]!;
        const strokes = all(svg, (el) => cls(el).includes('wmf-stroke'));
        expect(strokes.length).toBe(INKED(floor));
        for (const s of strokes) { expect(cls(s)).toContain(want); expect(cls(s)).not.toContain(not); }
      }
      // the labels' ribbons arrive with the names and leave with the wipe
      expect(rule('.wmf-ink-in .wmf-label')).toMatch(/animation:\s*wmf-fadein/);
      expect(rule('.wmf-ink-out .wmf-label')).toMatch(/animation:\s*wmf-fadeout/);
    }
  });
});

// ------------------------------------------------------------------ ISC-17

/** A webp's canvas size and whether it carries alpha, from its header (no decoder, no dependency). */
function webpHead(path: string): { width: number; height: number; alpha: boolean } {
  const bytes = readFileSync(join(ROOT, path));
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
  expect(bytes.toString('ascii', 8, 12)).toBe('WEBP');
  expect(bytes.toString('ascii', 12, 16), `${path} is an extended webp (it carries alpha)`).toBe('VP8X');
  return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3), alpha: (bytes[20]! & 0x10) !== 0 };
}

describe('ISC-17 detail: the traced ink drawing reads first, the marks sit lightly on it', () => {
  // Alex, 2026-11-23: "The room names are way too big. The candles are way too big. The footsteps are
  // way too big and the map doesn't have enough detail".
  const css = source('client/src/wall/map/wall-map-floor.css').replace(/\/\*[\s\S]*?\*\//g, '');
  // the rule whose selector is exactly this one, at the start of a line (not `.a .wmf-dogs {`)
  const rule = (selector: string) => {
    const at = `\n${css}`.indexOf(`\n${selector} {`);
    expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };
  const px = (body: string, prop: string) => {
    const m = body.match(new RegExp(`(?:^|[;{\\s])${prop}:\\s*(-?[\\d.]+)px`));
    expect(m, `${prop} in px`).not.toBeNull();
    return Number(m![1]);
  };
  const g = floorGeometry(BOX_W, BOX_H);
  /** What the floor drew before this round (wall-map-floor.css at 84b9b052). */
  const BEFORE = { candle: { w: 46, h: 56 }, halo: 126, eye: 50, gramophone: 54, print: { w: 22, h: 36 }, dogs: 120, label: { big: 30, mid: 23, small: 20 }, temp: 21, tail: 12 };

  test('each floor draws exactly one /map/ink-f{n}.webp, placed and cropped as the painted art was, never a painted floor', () => {
    for (const floor of [1, 2] as const) {
      expect(webpHead(`client/public/map/ink-f${floor}.webp`)).toEqual({ width: 2048, height: 2048, alpha: true });
      for (const ink of ['in', 'rest', 'out'] as WallMapInk[]) {
        const root = tree(props(house(), floor, { ink }));
        const imgs = all(root, (el) => el.type === 'img' && String(el.props.src).endsWith('.webp'));
        expect(imgs.length, `floor ${floor} ${ink}`).toBe(1);
        const img = imgs[0]!;
        expect(img.props.src).toBe(`/map/ink-f${floor}.webp`);
        expect(img.props.alt).toBe('');
        expect(cls(img)).toContain('wmf-etch');
        // the old .wmf-art's place: the whole 1067 canvas at the floor's scale, the house box showing
        expect(img.props.style.left).toBeCloseTo(g.ox, 3);
        expect(img.props.style.top).toBeCloseTo(g.oy, 3);
        expect(img.props.style.width).toBeCloseTo(1067 * g.s, 3);
        expect(img.props.style.height).toBeCloseTo(1067 * g.s, 3);
        // on the paper, under the plan's strokes, and never inside the waver
        const paper = all(root, (el) => cls(el) === 'wmf-paper')[0]!;
        const layers = Children.toArray(paper.props.children) as El[];
        expect(layers.map((el) => el.type)).toEqual(['img', 'img', 'svg']);
        const markup = renderToStaticMarkup(WallMapFloor(props(house(), floor, { ink })));
        expect(markup).not.toMatch(/flat-f/);
        expect(markup.match(/<img\b/g)?.length).toBe(2); // the etch and the still plan (ISC-22)
        expect(markup).toContain(`src="/map/ink-f${floor}.webp"`);
      }
    }
    expect(rule('.wmf-paper')).toMatch(/overflow:\s*hidden/);
    // a flat drawing: no filter (no waver on the bitmap), no glow, no fill behind it
    expect(rule('.wmf-etch')).not.toMatch(/filter|shadow|background|blend/);
    expect(css).not.toMatch(/\.wmf-etch[^{]*\{[^}]*(filter|shadow|background)/);
    expect(source('client/src/wall/map/WallMapFloor.tsx')).not.toMatch(/flat-f/);
  });

  test('the drawing comes in with the strokes on "in", top to bottom, and wipes on "out", inside the contract’s times', () => {
    const times = inkTimes();
    expect(times.draw.etch, 'inkTimes().draw.etch').toBeDefined();
    expect(times.wipe.etch, 'inkTimes().wipe.etch').toBeDefined();
    const [d, dur] = times.draw.etch!;
    expect(d + dur).toBeLessThanOrEqual(WALL_MAP_DRAW_MS);
    // in step with the strokes: it starts once the first strokes are inking and ends with the last
    const svg = all(tree(props(house(), 1, { ink: 'in' })), (el) => el.type === 'svg' && cls(el).includes('wmf-ink'))[0]!;
    const firstStroke = Math.min(...all(svg, (el) => cls(el).includes('wmf-stroke')).map((s) => Number(String(s.props.style['--d']).replace('ms', ''))));
    expect(d).toBeGreaterThanOrEqual(firstStroke);
    expect(d + dur).toBeGreaterThan(WALL_MAP_DRAW_MS * .8);
    expect(times.wipe.etch![0] + times.wipe.etch![1]).toBeLessThanOrEqual(WALL_MAP_WIPE_MS);
    expect(rule('.wmf-ink-in .wmf-etch')).toMatch(/animation:\s*wmf-etch-in\b/);
    expect(rule('.wmf-ink-out .wmf-etch')).toMatch(/animation:\s*wmf-etch-out\b/);
    const keyframes = (name: string) => css.slice(css.indexOf(`@keyframes ${name}`), css.indexOf('}\n', css.indexOf(`@keyframes ${name}`)) + 1);
    expect(keyframes('wmf-etch-in')).toMatch(/from\s*\{[^}]*clip-path:\s*inset\(0 0 100% 0\)/);
    expect(keyframes('wmf-etch-out')).toMatch(/to\s*\{[^}]*opacity:\s*0/);
    // at rest the drawing simply stands
    expect(rule('.wmf-etch')).not.toMatch(/animation/);
    const vars = tree(props(house(), 1, { ink: 'in' })).props.style as Record<string, string>;
    expect(vars['--wmf-etch-d']).toBe(`${Math.round(d)}ms`);
    expect(vars['--wmf-etch-dur']).toBe(`${Math.round(dur)}ms`);
  });

  test('the plan keeps its walls on the heavy nib; its furniture, drawn better by the tracing, is a hair line that settles back', () => {
    // walls stay exactly as heavy as before; the furniture is thinner than before (.72) so lines are not doubled
    const width = (floor: 1 | 2, tone: string) => {
      const svg = all(tree(props(house(), floor)), (el) => el.type === 'svg' && cls(el).includes('wmf-ink'))[0]!;
      return all(svg, (el) => cls(el).includes(`wmf-tone-${tone}`)).map((el) => Number(el.props.strokeWidth));
    };
    for (const floor of [1, 2] as const) {
      const walls = PLAN_INK[floor].filter((s) => s.tone === 'wall');
      expect(width(floor, 'wall')).toEqual(walls.map((s) => Math.round(s.w * 1.2 * 1000) / 1000));
      // the furniture is in the still picture (ISC-22): its own widths and its own opacity there
      const furniture = PLAN_INK[floor].filter((s) => s.tone === 'furniture');
      expect(furniture.length).toBeGreaterThan(20);
      const svg = source(`client/public/map/plan-still-f${floor}.svg`);
      const drawn = [...svg.matchAll(/<\w+ stroke="#[0-9a-f]{6}" stroke-opacity="\.4" fill="none" stroke-width="([\d.]+)"/g)].map((m) => Number(m[1]));
      expect(drawn.length).toBe(furniture.length);
      drawn.forEach((w, i) => expect(w).toBeLessThan(furniture[i]!.w * .72));
    }
  });

  test('room names and temperatures are 15 to 17 px, their ribbons scaled with them; every other word on the floor stays at 18 px or more', () => {
    const MIN_NAME = (contract as Record<string, unknown>).WALL_MAP_MIN_NAME_PX;
    expect(MIN_NAME).toBe(15);
    for (const size of ['big', 'mid', 'small'] as const) {
      expect(LABEL_PX[size], size).toBeGreaterThanOrEqual(15);
      expect(LABEL_PX[size], size).toBeLessThan(18);
      expect(LABEL_PX[size], size).toBeLessThan(BEFORE.label[size]);
      expect(px(rule(`.wmf-label-${size} b`), 'font-size')).toBe(LABEL_PX[size]);
    }
    expect(TEMP_PX).toBeGreaterThanOrEqual(15);
    expect(TEMP_PX).toBeLessThan(18);
    expect(px(rule('.wmf-label em'), 'font-size')).toBe(TEMP_PX);
    // the ribbon's tails shrink with the lettering, and the layout's reach follows them
    const tail = px(rule('.wmf-scroll-end'), 'width');
    expect(tail).toBeLessThan(BEFORE.tail);
    expect(RIBBON_REACH_X).toBeLessThan(2 + BEFORE.tail);
    expect(RIBBON_REACH_X).toBeGreaterThanOrEqual(tail);
    // the floor's other words: a speaker's word, the dogs' word, their z
    for (const selector of ['.wmf-word', '.wmf-ribbon', '.wmf-zz']) expect(px(rule(selector), 'font-size'), selector).toBeGreaterThanOrEqual(WALL_MAP_MIN_TEXT_PX);
    for (const v of [MARK_WORD_PX, RIBBON_PX, BADGE_PX]) expect(v).toBeGreaterThanOrEqual(WALL_MAP_MIN_TEXT_PX);
  });

  test('candles are about 70% of their ISC-17 size (ISC-18: "Candles are still too big"); every light still has its own 64 px button, 64 px apart', () => {
    const gl = rule('.wmf-gl');
    // ISC-17 took the candle to 26 x 32; ISC-18 (Alex, 2026-11-23) takes it to about 70% of that, at most 19 x 23
    const ISC17 = { w: 26, h: 32 };
    for (const [axis, old, most] of [['width', ISC17.w, 19], ['height', ISC17.h, 23]] as const) {
      const now = px(gl, axis);
      expect(now / old, axis).toBeGreaterThanOrEqual(.65);
      expect(now / old, axis).toBeLessThanOrEqual(.75);
      expect(now, axis).toBeLessThanOrEqual(most);
    }
    expect(px(rule('.wmf-halo'), 'width')).toBeLessThanOrEqual(BEFORE.halo * .6);
    expect(px(rule('.wmf-eye'), 'width')).toBeLessThanOrEqual(BEFORE.eye * .6);
    expect(px(rule('.wmf-gramophone'), 'width')).toBeLessThanOrEqual(BEFORE.gramophone * .6);
    // the flame sits on the smaller wick
    const lit = renderToStaticMarkup(WallMapFloor(props(house(), 1)));
    const flame = lit.match(/class="wmf-flame" style="left:([\d.]+)px;top:(-?[\d.]+)px"/);
    expect(flame, 'a lit candle draws its flame').not.toBeNull();
    expect(Number(flame![2])).toBeGreaterThan(-10); // was -14 over the 56 px candle
    expect(Number(flame![1]) * 2 + px(rule('.wmf-flame'), 'width')).toBeCloseTo(px(rule('.wmf-gl'), 'width'), 3); // centred on the wick
    expect(px(rule('.wmf-flame'), 'width')).toBeLessThanOrEqual(20 * .6);
    // the press target does not shrink: an invisible 64 px button round each glyph
    const mark = rule('.wmf-mark');
    expect(px(mark, 'width')).toBe(64);
    expect(px(mark, 'height')).toBe(64);
    expect(mark).toMatch(/margin:\s*-32px 0 0 -32px/);
    expect(mark).toMatch(/background:\s*none/);
    for (const floor of [1, 2] as const) {
      const lights = house().devices.filter((d) => d.kind === 'light' && d.floor === floor && d.x !== null && d.y !== null);
      const marks = buttons(props(house(), floor));
      for (const lamp of lights) expect(marks.filter((b) => markIds(b).includes(lamp.entity_id)).length, lamp.entity_id).toBe(1);
      expect(closePairs(marks.map((b) => ({ key: markIds(b).join(), ...centre(b) })), WALL_MAP_MIN_MARK_GAP)).toEqual([]);
    }
  });

  test('footprints are half their old size: the same four-print trail, still no name', () => {
    const print = rule('.wmf-print');
    expect(px(print, 'width')).toBe(BEFORE.print.w / 2);
    expect(px(print, 'height')).toBe(BEFORE.print.h / 2);
    expect(print).toMatch(new RegExp(`margin:\\s*-${BEFORE.print.h / 4}px 0 0 -${BEFORE.print.w / 4}px`));
    const layout = layoutFloor(house({ someone: ['kitchen'] }), 1, BOX_W, BOX_H);
    const trail = layout.prints.find((t) => t.room === 'kitchen')!;
    expect(trail.prints.length).toBe(4);
    // the steps close up with the prints: the trail is a short walk, not four scattered dots
    const step = Math.hypot(trail.prints[1]!.x - trail.prints[0]!.x, trail.prints[1]!.y - trail.prints[0]!.y);
    expect(step).toBeLessThan(40);
    expect(step).toBeGreaterThan(BEFORE.print.h / 2);
  });

  test('the dogs and their word shrink in proportion, inside the room the layout keeps for them', () => {
    const dogs = px(rule('.wmf-dogs'), 'width');
    expect(dogs).toBeLessThanOrEqual(BEFORE.dogs * .65);
    expect(px(rule('.wmf-dogs-gl'), 'width')).toBe(dogs);
    expect(px(rule('.wmf-ribbon'), 'font-size')).toBeLessThan(22);
    expect(px(rule('.wmf-ribbon'), 'font-size')).toBeGreaterThanOrEqual(WALL_MAP_MIN_TEXT_PX);
    // what is drawn stays inside what marks.ts keeps clear about the spot: the glyph inside 120 x 60,
    // the ribbon above 70 px under the spot (its top, plus one 1.2 line, its padding and its rules)
    const box = rule('.wmf-dogs');
    expect(px(box, 'height')).toBeLessThanOrEqual(60);
    const marginTop = Number(box.match(/margin:\s*(-?[\d.]+)px/)![1]);
    expect(marginTop).toBe(-px(box, 'height') / 2);
    const ribbon = rule('.wmf-ribbon');
    const top = marginTop + px(ribbon, 'top');
    expect(top).toBeGreaterThanOrEqual(px(box, 'height') / 2);
    expect(ribbon).toMatch(/line-height:\s*1\.2;/);
    expect(ribbon).toMatch(/padding:\s*1px 10px 2px;/);
    expect(top + px(ribbon, 'font-size') * 1.2 + 3 + 2 * 1.5).toBeLessThanOrEqual(70);
  });
});

// ------------------------------------------------------------------ the review of 2026-11-23

describe('review fixes: a Keeper placement holds unless a neighbour forces it, and the dogs come last', () => {
  const g = floorGeometry(BOX_W, BOX_H);
  const half = WALL_MAP_MIN_MARK_GAP / 2;
  const bounds = { x: half, y: half, w: BOX_W - WALL_MAP_MIN_MARK_GAP, h: BOX_H - WALL_MAP_MIN_MARK_GAP };
  const inBounds = (p: { x: number; y: number }) => p.x >= bounds.x && p.x <= bounds.x + bounds.w && p.y >= bounds.y && p.y <= bounds.y + bounds.h;
  const toPercent = (p: { x: number; y: number }) => ({ x: (p.x - g.ox) / g.s / 1067 * 100, y: (p.y - g.oy) / g.s / 1067 * 100 });
  const sw = (id: string, room: string, at: { x: number; y: number }): MapDevice => ({ entity_id: id, kind: 'switch', room, floor: 1, ...toPercent(at), hero: 0, room_x: null, room_y: null, display_name: id, state: 'off' });

  test('placements: a switch alone by its room’s wall, outside the room’s inset, stays exactly where the Keeper put it', () => {
    const kitchen = roomRect(g, 'kitchen')!;
    const at = { x: kitchen.x + kitchen.w - 6, y: kitchen.y + kitchen.h / 2 }; // by its east wall
    expect(kitchen.x + kitchen.w - at.x, 'outside the room inset the spacing pass used to clamp into').toBeLessThan(half);
    expect(inBounds(at), 'inside the floor').toBe(true);
    const { marks, tooClose } = floorMarks({ ...house(), devices: [sw('switch.kitchen_wall', 'kitchen', at)] }, 1, g);
    expect(marks.length).toBe(1);
    expect(marks[0]!.x0).toBeCloseTo(at.x, 6);
    expect(marks[0]!.x).toBe(marks[0]!.x0);
    expect(marks[0]!.y).toBe(marks[0]!.y0);
    expect(tooClose).toEqual([]);
  });

  test('placements: only the marks that must move are moved; a lone one beside a crowd keeps its spot, its room or not', () => {
    // the lone mark lies outside its own room; the pair, 70 and 75 px from it, is pushed apart toward it
    const lone = { x: 200, y: 200, room: { x: 300, y: 300, w: 40, h: 40 } };
    const at = spaceMarks([lone, { x: 270, y: 200, room: null }, { x: 275, y: 200, room: null }], WALL_MAP_MIN_MARK_GAP, bounds);
    expect(at[0]).toEqual({ x: 200, y: 200 });
    expect(closePairs(at.map((p, i) => ({ key: String(i), ...p })), WALL_MAP_MIN_MARK_GAP)).toEqual([]);
    // and when the push jams (a crowd in a tiny room by the lone mark), the last resort keeps it too
    const tiny = { x: 274, y: 190, w: 2, h: 2 }; // 75 px from the lone mark: none of the crowd is its neighbour
    const crowd = Array.from({ length: 6 }, (_, i) => ({ x: 275 + i * 0.2, y: 191, room: tiny }));
    const jammed = spaceMarks([lone, ...crowd], WALL_MAP_MIN_MARK_GAP, bounds);
    expect(jammed[0]).toEqual({ x: 200, y: 200 });
    expect(closePairs(jammed.map((p, i) => ({ key: String(i), ...p })), WALL_MAP_MIN_MARK_GAP)).toEqual([]);
  });

  test('placements: on the fixture, every mark inside the floor with no neighbour under 64 px is drawn exactly at its placement', () => {
    let lone = 0;
    for (const h of [BOX_H, 700, 960]) {
      const w = Math.round(MAP_HOUSE_BOX.w * h / MAP_HOUSE_BOX.h);
      for (const floor of [1, 2] as const) {
        const { marks, tooClose } = floorMarks(house(), floor, floorGeometry(w, h));
        expect(tooClose).toEqual([]);
        const inside = (m: { x0: number; y0: number }) => m.x0 >= half && m.x0 <= w - half && m.y0 >= half && m.y0 <= h - half;
        for (const m of marks) {
          if (!inside(m) || marks.some((o) => o !== m && Math.hypot(o.x0 - m.x0, o.y0 - m.y0) < WALL_MAP_MIN_MARK_GAP)) continue;
          lone += 1;
          expect(`${m.key} at ${m.x},${m.y}`).toBe(`${m.key} at ${m.x0},${m.y0}`);
        }
      }
    }
    expect(lone).toBeGreaterThan(20);
  });

  test('dogs: a mark stepping off a room name never steps onto the dogs', () => {
    const kitchen = roomRect(g, 'kitchen')!;
    const c = { x: round1(kitchen.x + kitchen.w / 2), y: round1(kitchen.y + kitchen.h / 2) };
    const mark = { key: 'lamp:a', kind: 'lamp' as const, room: 'kitchen', devices: [], x: c.x, y: c.y, x0: c.x, y0: c.y };
    const label = { room: 'kitchen', lines: ['KITCHEN'], size: 'small' as const, hand: false, rotate: false, temp: null, x: c.x, y: c.y, w: 40, h: 16 };
    // the dogs lie just above the name, where the nudge would first put the candle
    const dogs = { x0: c.x - 30, y0: c.y - 70, x1: c.x + 30, y1: c.y - 25 };
    clearLabels([mark], [label], g, WALL_MAP_MIN_MARK_GAP, [dogs]);
    expect(mark.x !== c.x || mark.y !== c.y, 'it stepped off the name').toBe(true);
    expect(meets(markBox(mark), dogs), `on the dogs at ${mark.x},${mark.y}`).toBe(false);
    expect(Math.abs(mark.x - label.x) < label.w / 2 + 28 && Math.abs(mark.y - label.y) < label.h / 2 + 28).toBe(false);
  });

  test('dogs: placed after the last mark and name, in every room they can be, drawn on no candle and no name', () => {
    // The rooms the house can say they are in (server DOG_SENSOR_ROOMS) and the living-room den.
    const rooms = ['dining', 'entry', 'stairs1', 'hallway', 'kids-1', 'kitchen', 'study', 'living'];
    // each glyph as the floor's CSS draws it: a candle's and a switch's .wmf-gl, the eye, the gramophone's ring
    const css = source('client/src/wall/map/wall-map-floor.css');
    const size = (selector: string, w = 'width', h = 'height') => {
      const body = css.match(new RegExp(`(?:^|\\})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'm'))![1]!;
      return { w: Number(body.match(new RegExp(`(?:^|;|\\s)${w}:\\s*([\\d.]+)px`))![1]), h: Number(body.match(new RegExp(`(?:^|;|\\s)${h}:\\s*([\\d.]+)px`))![1]) };
    };
    const GLYPH = { lamp: size('.wmf-gl'), switch: size('.wmf-gl'), camera: size('.wmf-eye'), media: size('.wmf-gramophone::before'), lock: size('.wmf-home'), garage: size('.wmf-home'), fan: size('.wmf-home'), climate: size('.wmf-home') };
    expect(GLYPH.lamp.w).toBeGreaterThan(0);
    const failures: string[] = [];
    let seen = 0;
    for (const room of rooms) for (const mode of ['resting', 'awake'] as const) for (const someone of [[], [room, 'kitchen', 'master-bath']]) {
      const floor = ROOMS.find((r) => r.id === room)!.floor as 1 | 2;
      const layout = layoutFloor(house({ dogs: { room, at: null, mode } as MapPanelBlock['dogs'], someone }), floor, BOX_W, BOX_H);
      const d = layout.dogs!;
      expect(d.room).toBe(room);
      seen += 1;
      // what they draw (wall-map-floor.css): the 72 x 36 glyph on the spot (.wmf-dogs, margin -18px -36px),
      // and the word ribbon from 22 px under it (top 40px less the 18), 28 px tall, no wider than 104
      const drawn = [
        { x0: d.x - 36, y0: d.y - 18, x1: d.x + 36, y1: d.y + 18 },
        { x0: d.x - 52, y0: d.y + 22, x1: d.x + 52, y1: d.y + 52 },
      ];
      const tag = `${room} ${mode}${someone.length ? ' someone' : ''}`;
      for (const m of layout.marks) {
        const { w, h } = GLYPH[m.kind];
        const glyph = { x0: m.x - w / 2, y0: m.y - h / 2, x1: m.x + w / 2, y1: m.y + h / 2 };
        if (drawn.some((b) => meets(b, glyph))) failures.push(`${tag}: ${m.key} on the dogs`);
      }
      for (const l of layout.labels) {
        const t = ribbonTailBoxes(l);
        if (drawn.some((b) => [labelBox(l), t.left, t.right].some((n) => meets(b, n)))) failures.push(`${tag}: ${l.room}'s name on the dogs`);
      }
      // and the prints, drawn after them, stand clear of them
      for (const p of layout.prints.flatMap((r) => r.prints)) {
        if (drawn.some((b) => p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1)) failures.push(`${tag}: a footprint on the dogs`);
      }
    }
    expect(seen).toBe(32);
    expect(failures).toEqual([]);
    // the dogs' ribbon as drawn sits inside that 104 x 30 box
    const ribbon = css.match(/\.wmf-ribbon\s*\{([^}]*)\}/)![1]!;
    expect(ribbon).toMatch(/top:\s*40px;/);
    expect(css).toMatch(/\.wmf-dogs\s*\{[^}]*margin:\s*-18px 0 0 -36px;/);
  });

  test('dogs: the layout places them after clearLabels and nameBeside, and clearLabels is handed their berth', () => {
    const body = source('client/src/wall/map/marks.ts');
    const layout = body.slice(body.indexOf('export function layoutFloor'), body.indexOf('const MARK_R'));
    const at = (needle: string) => { const i = layout.lastIndexOf(needle); expect(i, needle).toBeGreaterThan(-1); return i; };
    expect(at('dogSpot(')).toBeGreaterThan(at('nameBeside('));
    expect(at('nameBeside(')).toBeGreaterThan(at('clearLabels('));
    expect(layout).toMatch(/clearLabels\([^;]*firstBerth/);
  });
});

// ------------------------------------------------------------------ ISC-19 sideways

describe('ISC-19 sideways: one floor turned a quarter turn, its marks and words upright, every control still there', () => {
  // Alex, 2026-11-23: "What the point of folding the spells away was, to expand the map and make it bigger and fill up
  // the entire frame"; his pick "One floor fills the frame". The box is the shell's own sideways box.
  // read off the modules inside the tests, so a missing export fails its test rather than the file
  const canvasToFloor: typeof marksGeometry.canvasToFloor = (g, p) => marksGeometry.canvasToFloor(g, p);
  const canvasTransform: typeof marksGeometry.canvasTransform = (g) => marksGeometry.canvasTransform(g);
  const BOX = new Proxy({} as typeof shellModule.WALL_MAP_SIDE_BOX, { get: (_t, key) => (shellModule.WALL_MAP_SIDE_BOX as Record<string | symbol, unknown>)[key] });
  const side = (state: MapPanelBlock, floor: 1 | 2, patch: Partial<WallMapFloorProps> = {}, calls: Calls = []) =>
    props(state, floor, { orientation: 'sideways', width: BOX.width, height: BOX.height, ...patch }, calls);
  const turnOf = (root: El) => all(root, (el) => el.props['data-wmf-turn'] !== undefined);
  /** Where a CSS `translate(Xpx, Ypx) rotate(90deg)` with origin 0 0 puts a point of the layer. */
  const applyTurn = (transform: string, u: number, v: number) => {
    const m = transform.match(/^translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) rotate\(90deg\)$/);
    expect(m, transform).not.toBeNull();
    return { x: Number(m![1]) - v, y: Number(m![2]) + u };
  };

  test('the box: the folded sheet gives the floor more than the upright 922 px and fills its box on the side that binds', () => {
    expect(BOX.bound).toBe('height');
    expect(BOX.height).toBeGreaterThan(922);
    expect(BOX.width).toBeGreaterThan(BOX.height); // the house's long side runs across
    const g = floorGeometry(BOX.width, BOX.height, 'sideways');
    const upright = floorGeometry(BOX_W, BOX_H);
    expect(g.s).toBeGreaterThan(upright.s * 1.25);
    // the turned house box: its corners land inside the box and it touches both edges of the side that binds
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([fx, fy]) => canvasToFloor(g, { x: MAP_HOUSE_BOX.x + MAP_HOUSE_BOX.w * fx!, y: MAP_HOUSE_BOX.y + MAP_HOUSE_BOX.h * fy! }));
    const xs = corners.map((p) => p.x); const ys = corners.map((p) => p.y);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(-0.01);
    expect(Math.max(...xs)).toBeLessThanOrEqual(BOX.width + 0.01);
    // the box is whole pixels, so the bound side is filled to within the half pixel its rounding leaves
    expect(Math.abs(Math.min(...ys))).toBeLessThanOrEqual(.5);
    expect(Math.abs(Math.max(...ys) - BOX.height)).toBeLessThanOrEqual(.5);
    // a quarter turn clockwise: the plan's x runs down the screen, its y runs right to left
    const o = canvasToFloor(g, { x: 500, y: 500 });
    const dx = canvasToFloor(g, { x: 501, y: 500 }); const dy = canvasToFloor(g, { x: 500, y: 501 });
    expect([dx.x - o.x, dx.y - o.y].map((v) => Math.round(v / g.s * 1000) / 1000)).toEqual([0, 1]);
    expect([dy.x - o.x, dy.y - o.y].map((v) => Math.round(v / g.s * 1000) / 1000)).toEqual([-1, 0]);
  });

  test('only the drawing turns: the traced ink and the plan strokes ride one rotated layer, the same transform the marks are placed by', () => {
    for (const floor of [1, 2] as const) {
      const root = tree(side(house(), floor));
      expect(root.props['data-wmf-orientation']).toBe('sideways');
      const turns = turnOf(root);
      expect(turns.length).toBe(1);
      const g = floorGeometry(BOX.width, BOX.height, 'sideways');
      expect(turns[0]!.props.style.transform).toMatch(/rotate\(90deg\)/);
      expect(turns[0]!.props.style.transformOrigin).toBe('0 0');
      expect(turns[0]!.props.style.transform).toBe(canvasTransform(g));
      const layers = Children.toArray(turns[0]!.props.children) as El[];
      expect(layers.map((el) => el.type)).toEqual(['img', 'img', 'svg']);
      for (const layer of layers) {
        expect(layer.props.style.left).toBe(0);
        expect(layer.props.style.top).toBe(0);
        expect(layer.props.style.width).toBeCloseTo(1067 * g.s, 3);
      }
      // the layer puts each canvas point exactly where canvasToFloor puts a mark placed there
      for (const p of [{ x: 0, y: 0 }, { x: 1067, y: 0 }, { x: 400, y: 700 }]) {
        const drawn = applyTurn(turns[0]!.props.style.transform, p.x * g.s, p.y * g.s);
        const placed = canvasToFloor(g, p);
        expect(drawn.x).toBeCloseTo(placed.x, 6);
        expect(drawn.y).toBeCloseTo(placed.y, 6);
      }
      // a device the spacing left alone is drawn exactly at its turned spot
      const { marks } = layoutFloor(house(), floor, BOX.width, BOX.height, 'sideways');
      const still = marks.filter((m) => m.x === m.x0 && m.y === m.y0);
      expect(still.length).toBeGreaterThan(0);
      for (const m of still) {
        const d = m.devices[0]!;
        const at = percentToFloor(g, d.x!, d.y!);
        expect([round1(at.x), round1(at.y)]).toEqual([round1(m.x), round1(m.y)]);
      }
      // nothing else turns: no mark, name, print or the dogs carries the quarter turn
      const others = all(root, (el) => el.props['data-wmf-turn'] === undefined && typeof el.props.style?.transform === 'string' && /rotate\(90deg\)/.test(el.props.style.transform));
      expect(others).toEqual([]);
      // a name is turned only by the floor's own tight-room fit (-90, as the pantry is upright), never by the plan's turn
      for (const el of all(root, (e) => /(^| )wmf-label( |$)/.test(cls(e)))) {
        expect(el.props.style.transform, String(el.props['data-wmf-room'])).toBeUndefined();
      }
      // and upright, nothing turns at all
      expect(turnOf(tree(props(house(), floor))).length).toBe(0);
    }
  });

  test('every device of the floor has its own button, pressing the same callback with the same device as upright', () => {
    const state = house();
    for (const floor of [1, 2] as const) {
      const pressable = state.devices.filter((d) => d.floor === floor && PRESSABLE.has(d.kind) && d.x !== null && d.y !== null);
      expect(pressable.length).toBeGreaterThan(floor === 1 ? 10 : 2);
      const calls: Calls = [];
      const sideways = buttons(side(state, floor, {}, calls));
      const upright = buttons(props(state, floor));
      expect(sideways.flatMap(markIds).sort()).toEqual(pressable.map((d) => d.entity_id).sort());
      expect(sideways.flatMap(markIds).sort()).toEqual(upright.flatMap(markIds).sort());
      // the same named states, the same words, the same callbacks
      const label = (els: El[]) => Object.fromEntries(els.map((b) => [markIds(b)[0], [b.props['aria-label'], cls(b)]]));
      expect(label(sideways)).toEqual(label(upright));
      for (const b of sideways) { expect(b.props.disabled).toBe(false); b.props.onClick(); }
      const kindOf = (d: MapDevice) => (d.kind === 'light' ? 'lamp' : d.kind);
      expect(calls.map((c) => `${c.kind}:${(c.args[0] as MapDevice).entity_id}`).sort())
        .toEqual(pressable.map((d) => `${kindOf(d)}:${d.entity_id}`).sort());
    }
  });

  test('gap: on the fixture house, both floors sideways keep every mark 64 px from the next, inside the box', () => {
    for (const floor of [1, 2] as const) {
      const layout = layoutFloor(house({ someone: ROOMS.map((r) => r.id) }), floor, BOX.width, BOX.height, 'sideways');
      expect(layout.marks.length).toBeGreaterThan(0);
      expect(layout.tooClose).toEqual([]);
      const drawn = buttons(side(house({ someone: ROOMS.map((r) => r.id) }), floor)).map(centre);
      expect(drawn.length).toBe(layout.marks.length);
      expect(closePairs(drawn.map((p, i) => ({ key: String(i), ...p })), WALL_MAP_MIN_MARK_GAP)).toEqual([]);
      for (const p of drawn) {
        expect(p.x - 32).toBeGreaterThanOrEqual(0);
        expect(p.y - 32).toBeGreaterThanOrEqual(0);
        expect(p.x + 32).toBeLessThanOrEqual(BOX.width);
        expect(p.y + 32).toBeLessThanOrEqual(BOX.height);
      }
    }
  });

  test('room names never sit on a mark, and the names, prints and dogs follow the turn into their own rooms', () => {
    for (const floor of [1, 2] as const) {
      const state = house({ someone: ROOMS.filter((r) => r.floor === floor).map((r) => r.id), dogs: { room: floor === 1 ? 'kitchen' : 'master', at: null, mode: 'resting' } as MapPanelBlock['dogs'] });
      const layout = layoutFloor(state, floor, BOX.width, BOX.height, 'sideways');
      const g = layout.geometry;
      expect(layout.labels.map((l) => l.room).sort()).toEqual(ROOMS.filter((r) => r.floor === floor).map((r) => r.id).sort());
      for (const mark of layout.marks) for (const label of layout.labels) {
        const inside = Math.abs(mark.x - label.x) < label.w / 2 + RIBBON_REACH_X && Math.abs(mark.y - label.y) < label.h / 2 + RIBBON_REACH_Y;
        expect(inside, `${mark.key} under ${label.room}'s name`).toBe(false);
      }
      // every print lies inside its own room, turned
      expect(layout.prints.length).toBeGreaterThan(0);
      for (const trail of layout.prints) {
        const rect = roomRect(g, trail.room)!;
        for (const p of trail.prints) {
          expect(p.x, `${trail.room} print x`).toBeGreaterThanOrEqual(rect.x);
          expect(p.x, `${trail.room} print x`).toBeLessThanOrEqual(rect.x + rect.w);
          expect(p.y, `${trail.room} print y`).toBeGreaterThanOrEqual(rect.y);
          expect(p.y, `${trail.room} print y`).toBeLessThanOrEqual(rect.y + rect.h);
        }
      }
      // the turned room is the upright room turned: as tall as it was wide
      const upright = roomRect(floorGeometry(BOX_W, BOX_H), layout.labels[0]!.room)!;
      const turned = roomRect(g, layout.labels[0]!.room)!;
      expect(turned.w / g.s).toBeCloseTo(upright.h / floorGeometry(BOX_W, BOX_H).s, 6);
      expect(turned.h / g.s).toBeCloseTo(upright.w / floorGeometry(BOX_W, BOX_H).s, 6);
      // the dogs, where the house says (the kitchen downstairs, the master bedroom up), inside that room turned
      expect(layout.dogs).not.toBeNull();
      const room = roomRect(g, layout.dogs!.room)!;
      expect(layout.dogs!.x).toBeGreaterThanOrEqual(room.x);
      expect(layout.dogs!.x).toBeLessThanOrEqual(room.x + room.w);
      expect(layout.dogs!.y).toBeGreaterThanOrEqual(room.y - 30);
      expect(layout.dogs!.y).toBeLessThanOrEqual(room.y + room.h);
    }
  });
});

// ------------------------------------------------------------------ ISC-20

describe('ISC-20 walkable: a footprint falls only on open floor inside its own walls', () => {
  // Alex, 2026-11-23: "there are footsteps on the master bathroom counter. Footsteps should only be
  // occurring on walkable paths". Checked against sources the layout does not read: the plan SVGs'
  // own furniture footprint boxes (each <g data-furniture>'s data-footprint rect, the king's
  // data-headboard, and for the two L-shaped pieces, the kitchen counter and the pantry shelves, their
  // data-counter-outline / data-shelf-outline in place of the L's bounding box), and
  // the room polygons of server/modules/map/plan.ts. Stairs and the landing are walked on, so a
  // print may fall there; nothing else the plan draws may carry one.
  type P = { x: number; y: number };
  const css = source('client/src/wall/map/wall-map-floor.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleOf = (selector: string) => {
    const at = `\n${css}`.indexOf(`\n${selector} {`);
    expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };
  const pxOf = (body: string, prop: string) => Number(body.match(new RegExp(`(?:^|[;{\\s])${prop}:\\s*(-?[\\d.]+)px`))![1]);
  const PRINT = { w: pxOf(ruleOf('.wmf-print'), 'width'), h: pxOf(ruleOf('.wmf-print'), 'height') };
  const GLYPH = {
    lamp: { w: pxOf(ruleOf('.wmf-gl'), 'width'), h: pxOf(ruleOf('.wmf-gl'), 'height') },
    switch: { w: pxOf(ruleOf('.wmf-gl'), 'width'), h: pxOf(ruleOf('.wmf-gl'), 'height') },
    camera: { w: pxOf(ruleOf('.wmf-eye'), 'width'), h: pxOf(ruleOf('.wmf-eye'), 'height') },
    media: { w: 40, h: 40 },
    lock: { w: 40, h: 40 }, garage: { w: 40, h: 40 }, fan: { w: 40, h: 40 }, climate: { w: 40, h: 40 },
  };
  const WALKED = new Set(['stairs', 'landing']);
  type Furniture = { id: string; kind: string; floor: 1 | 2; shape: P[] };
  /** Every furniture outline the plan SVGs draw, in plan-canvas pixels. */
  const FURNITURE: Furniture[] = ([1, 2] as const).flatMap((floor) => {
    const svg = source(`client/public/map/plan/f${floor}.svg`);
    const heads = [...svg.matchAll(/<g data-furniture="([^"]+)" data-kind="([^"]+)"[^>]*transform="translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)"/g)];
    return heads.flatMap((m, i) => {
      const body = svg.slice(m.index!, heads[i + 1]?.index ?? svg.length);
      const [tx, ty, deg] = [Number(m[3]), Number(m[4]), Number(m[5]) * Math.PI / 180];
      const place = (p: P): P => ({ x: tx + p.x * Math.cos(deg) - p.y * Math.sin(deg), y: ty + p.x * Math.sin(deg) + p.y * Math.cos(deg) });
      const rect = (tag: string) => {
        const r = body.match(new RegExp(`<rect ${tag}="[^"]+" x="([-\\d.]+)" y="([-\\d.]+)" width="([\\d.]+)" height="([\\d.]+)"`));
        if (!r) return null;
        const [x, y, w, h] = r.slice(1).map(Number) as [number, number, number, number];
        return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }].map(place);
      };
      const outline = body.match(/data-(?:counter|shelf)-outline="[^"]+" d="([^"]+)"/);
      const shapes = outline
        ? [[...outline[1]!.matchAll(/([-\d.]+) ([-\d.]+)/g)].map((n) => place({ x: Number(n[1]), y: Number(n[2]) }))]
        : [rect('data-footprint'), rect('data-headboard')].filter((s): s is P[] => s !== null);
      // The painting is drawn from a little south of straight down: a piece shows its front up to
      // 0.9 m below its plan box (the master bath vanity's drawers, the beds' ends, the washers' doors).
      const front = (() => {
        if (outline) return [];
        const xs = shapes.flat().map((p) => p.x); const ys = shapes.flat().map((p) => p.y);
        const [x0, x1, y0] = [Math.min(...xs), Math.max(...xs), Math.max(...ys)];
        const y1 = y0 + .9 * MAP_PLAN.canvas.scale;
        return [[{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]];
      })();
      return [...shapes.map((shape) => ({ id: m[1]!, kind: m[2]!, floor, shape })), ...front.map((shape) => ({ id: `${m[1]!}'s painted front`, kind: m[2]!, floor, shape }))];
    });
  });
  const ROOM_POLYGONS = MAP_PLAN.rooms as unknown as Record<string, { floor: number; polygon: P[] }>;
  /**
   * Furniture the painting draws where the plan has none (or has it elsewhere), each box read off
   * the floors drawn over a plan-canvas grid on the rig, 2026-11-23 (plan-canvas pixels): what
   * Alex sees and the plan cannot tell the layout.
   */
  const PAINTED: { id: string; floor: 1 | 2; box: Box }[] = [
    { id: 'the study desk as painted', floor: 2, box: { x0: 342, y0: 925, x1: 414, y1: 955 } },
    { id: 'the study chair as painted', floor: 2, box: { x0: 363, y0: 895, x1: 393, y1: 925 } },
    { id: 'the study armchair as painted', floor: 2, box: { x0: 252, y0: 894, x1: 308, y1: 951 } },
    { id: 'the study archive as painted', floor: 2, box: { x0: 260, y0: 786, x1: 374, y1: 834 } },
    { id: 'the guest toilet as painted', floor: 1, box: { x0: 481, y0: 496, x1: 511, y1: 547 } },
    { id: 'the guest sink as painted', floor: 1, box: { x0: 519, y0: 533, x1: 538, y1: 568 } },
    { id: 'the pantry goods as painted', floor: 1, box: { x0: 251, y0: 576, x1: 366, y1: 642 } },
    { id: 'the dining table and chairs as painted', floor: 1, box: { x0: 372, y0: 112, x1: 458, y1: 202 } },
  ];

  const inside = (p: P, poly: readonly P[]) => {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i]!; const b = poly[j]!;
      if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) hit = !hit;
    }
    return hit;
  };
  const toSegment = (p: P, a: P, b: P) => {
    const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l)) : 0;
    return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
  };
  const crosses = (a: P, b: P, c: P, d: P) => {
    const o = (p: P, q: P, r: P) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
  };
  const corners = (b: Box): P[] => [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
  /** A box and a polygon share ground: a corner of either inside the other, or two edges crossing. */
  const touches = (box: Box, poly: readonly P[]) => {
    const c = corners(box);
    if (c.some((p) => inside(p, poly)) || poly.some((p) => p.x > box.x0 && p.x < box.x1 && p.y > box.y0 && p.y < box.y1)) return true;
    return c.some((p, i) => poly.some((q, j) => crosses(p, c[(i + 1) % 4]!, q, poly[(j + 1) % poly.length]!)));
  };
  /** The print as drawn: 11 x 18 about its spot, turned by its angle (WallMapFloor.tsx .wmf-print). */
  const printCorners = (p: { x: number; y: number; angle: number }): P[] => {
    const r = p.angle * Math.PI / 180;
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
      const dx = u! * PRINT.w / 2; const dy = v! * PRINT.h / 2;
      return { x: p.x + dx * Math.cos(r) - dy * Math.sin(r), y: p.y + dx * Math.sin(r) + dy * Math.cos(r) };
    });
  };
  const hull = (ps: readonly P[]): Box => ({ x0: Math.min(...ps.map((p) => p.x)), y0: Math.min(...ps.map((p) => p.y)), x1: Math.max(...ps.map((p) => p.x)), y1: Math.max(...ps.map((p) => p.y)) });

  /** Every rule broken by a floor's prints, as words. */
  function broken(state: MapPanelBlock, floor: 1 | 2, width: number, height: number) {
    const g = floorGeometry(width, height);
    const layout = layoutFloor(state, floor, width, height);
    const furniture = FURNITURE.filter((f) => f.floor === floor && !WALKED.has(f.kind)).map((f) => ({ ...f, shape: f.shape.map((p) => canvasToFloor(g, p)) }));
    const glyphs = layout.marks.map((m) => { const { w, h } = GLYPH[m.kind]; return { key: m.key, box: { x0: m.x - w / 2, y0: m.y - h / 2, x1: m.x + w / 2, y1: m.y + h / 2 } }; });
    const names = layout.labels.map((l) => { const t = ribbonTailBoxes(l); return { room: l.room, boxes: [labelBox(l), t.left, t.right] }; });
    const d = layout.dogs;
    const dogs = d ? [{ x0: d.x - 36, y0: d.y - 18, x1: d.x + 36, y1: d.y + 18 }, { x0: d.x - 52, y0: d.y + 22, x1: d.x + 52, y1: d.y + 52 }] : [];
    const failures: string[] = [];
    for (const trail of layout.prints) {
      const walls = ROOM_POLYGONS[trail.room]!.polygon.map((p) => canvasToFloor(g, p));
      for (const p of trail.prints) {
        const at = `${trail.room} print ${p.step} at ${p.x},${p.y}`;
        const shape = printCorners(p); const box = hull(shape);
        for (const c of shape) {
          if (!inside(c, walls)) failures.push(`${at}: outside its room`);
          else if (walls.some((a, i) => toSegment(c, a, walls[(i + 1) % walls.length]!) < 3)) failures.push(`${at}: on its wall`);
        }
        if (walls.some((q) => q.x > box.x0 && q.x < box.x1 && q.y > box.y0 && q.y < box.y1)) failures.push(`${at}: across a wall corner`);
        for (const f of furniture) if (!f.id.endsWith("'s painted front") && touches(box, f.shape)) failures.push(`${at}: on the ${f.id} (${f.kind})`);
        for (const m of glyphs) if (meets(box, m.box)) failures.push(`${at}: on the candle or mark ${m.key}`);
        for (const n of names) if (n.boxes.some((b) => meets(box, b))) failures.push(`${at}: on ${n.room}'s name`);
        if (dogs.some((b) => meets(box, b))) failures.push(`${at}: on the dogs`);
      }
    }
    return { layout, failures };
  }

  test('the corpus is real: furniture on both floors, the master bath counter among it, polygons for every room', () => {
    expect(FURNITURE.filter((f) => f.floor === 1).length).toBeGreaterThan(15);
    expect(FURNITURE.filter((f) => f.floor === 2).length).toBeGreaterThan(30);
    expect(FURNITURE.map((f) => f.id)).toContain('main-bath-vanity');
    expect(FURNITURE.find((f) => f.id === 'kitchen-l-counter')!.shape.length).toBe(6);
    expect(FURNITURE.find((f) => f.id === 'main-bed' && f.shape[0]!.x < 250)).toBeTruthy(); // the headboard
    for (const room of ROOMS) expect(ROOM_POLYGONS[room.id]?.polygon.length ?? 0, room.id).toBeGreaterThanOrEqual(4);
  });

  test('master bath, kitchen, kids-1 and study: four prints each, every one on open floor', () => {
    const rooms = ['master-bath', 'kitchen', 'kids-1', 'study'];
    const state = house({ someone: rooms });
    for (const [width, height] of [[BOX_W, BOX_H], [656, 922]] as const) {
      const failures: string[] = [];
      const seen: Record<string, number> = {};
      for (const floor of [1, 2] as const) {
        const { layout, failures: f } = broken(state, floor, width, height);
        failures.push(...f.map((x) => `${width}x${height} ${x}`));
        for (const t of layout.prints) seen[t.room] = t.prints.length;
      }
      expect(seen, `${width}x${height}`).toEqual({ kitchen: 4, 'master-bath': 4, 'kids-1': 4, study: 4 });
      expect(failures).toEqual([]);
    }
  });

  test('the painted counters: in those four rooms every print stands a counter\'s depth (1.1 m) south of a north wall', () => {
    // The floor's drawing is traced from a painting drawn from a little south of straight down, whose
    // fixtures hang off a room's north walls wider than the plan's boxes: the master bath's counter
    // fills its whole north wall, about 1 m deep with its shading (ink-f2.webp), where the plan boxes
    // only the sinks. The prints Alex saw stood on that counter.
    const state = house({ someone: ['master-bath', 'kitchen', 'kids-1', 'study'] });
    const failures: string[] = [];
    let seen = 0;
    for (const [width, height] of [[BOX_W, BOX_H], [656, 922]] as const) {
      const g = floorGeometry(width, height);
      for (const floor of [1, 2] as const) {
        for (const trail of layoutFloor(state, floor, width, height).prints) {
          const poly = ROOM_POLYGONS[trail.room]!.polygon;
          const ledges = poly.flatMap((a, i) => {
            const b = poly[(i + 1) % poly.length]!;
            if (Math.abs(a.y - b.y) > .5 || !inside({ x: (a.x + b.x) / 2, y: a.y + 1 }, poly)) return [];
            return [[{ x: Math.min(a.x, b.x), y: a.y }, { x: Math.max(a.x, b.x), y: a.y }, { x: Math.max(a.x, b.x), y: a.y + 1.1 * MAP_PLAN.canvas.scale }, { x: Math.min(a.x, b.x), y: a.y + 1.1 * MAP_PLAN.canvas.scale }].map((p) => canvasToFloor(g, p))];
          });
          expect(ledges.length, trail.room).toBeGreaterThan(0);
          for (const p of trail.prints) {
            seen += 1;
            if (ledges.some((l) => touches(hull(printCorners(p)), l))) failures.push(`${width}x${height} ${trail.room} print ${p.step} at ${p.x},${p.y}: on the counter's depth below a north wall`);
          }
        }
      }
    }
    expect(seen).toBe(32);
    expect(failures).toEqual([]);
  });

  test('every room in the house, one at a time, with the dogs in it: open floor or a shorter trail, never furniture', () => {
    const short: string[] = [];
    let trails = 0;
    for (const room of ROOMS) {
      const floor = room.floor as 1 | 2;
      for (const dogs of [{ room: 'kitchen', at: null, mode: 'resting' }, { room: room.id, at: null, mode: 'awake' }] as MapPanelBlock['dogs'][]) {
        const { layout, failures } = broken(house({ someone: [room.id], dogs }), floor, BOX_W, BOX_H);
        expect(failures, room.id).toEqual([]);
        const trail = layout.prints.find((t) => t.room === room.id);
        trails += trail ? 1 : 0;
        const n = trail?.prints.length ?? 0;
        if (n !== 4) short.push(`${room.id}${dogs!.room === room.id ? ' with the dogs' : ''}: ${n}`);
        if (trail) {
          expect(n, room.id).toBeGreaterThanOrEqual(2);
          // the same step as a full trail: neighbours one step apart, in order
          const steps = trail.prints.map((p) => p.step);
          expect(steps).toEqual(steps.map((_, i) => i));
        }
      }
    }
    expect(trails).toBeGreaterThan(ROOMS.length);
    expect(short).toEqual([]);
  });
});

// ------------------------------------------------------------------ ISC-21

describe('ISC-21 dogs: Biscuit the fawn pug and Pip the blue merle Aussie, etched in the floor’s ink', () => {
  // Alex, 2026-11-23: "Come on, two lumps? Let's get an actual design of the dog." From his photo:
  // Biscuit a fawn pug (black mask, small black folded ears, curled tail), Pip a blue merle miniature
  // Australian Shepherd (white blaze, white collar and ruff, copper points, white feet, folded ear tips).
  const dogsCss = source('client/src/wall/map/wall-map-dogs.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const pose = (awake: boolean) => renderToStaticMarkup(<DogsGlyph awake={awake} />);
  /** One figure's markup: the whole <g> that carries data-dog="<name>", nested groups included. */
  const figure = (markup: string, name: string): string => {
    const at = markup.indexOf(`data-dog="${name}"`);
    expect(at, name).toBeGreaterThan(-1);
    const start = markup.lastIndexOf('<g', at);
    const tags = /<g[\s>]|<\/g>/g;
    tags.lastIndex = start;
    let depth = 0;
    for (let m = tags.exec(markup); m; m = tags.exec(markup)) {
      depth += m[0] === '</g>' ? -1 : 1;
      if (depth === 0) return markup.slice(start, m.index + 4);
    }
    throw new Error(`${name}'s figure never closes`);
  };
  const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
  const withClass = (s: string, cls: string) => count(s, new RegExp(`class="(?:[^"]* )?${cls}(?: [^"]*)?"`, 'g'));

  test('ISC-21 both poses draw two distinct figures, named Biscuit and Pip, never the two lumps', () => {
    for (const awake of [true, false]) {
      const m = pose(awake);
      expect(count(m, /data-dog="/g), `awake ${awake}`).toBe(2);
      const biscuit = figure(m, 'Biscuit');
      const pip = figure(m, 'Pip');
      expect(biscuit).toContain('<title>Biscuit</title>');
      expect(pip).toContain('<title>Pip</title>');
      expect(biscuit).not.toBe(pip);
      // drawn figures, each of many strokes, not one filled blob apiece
      expect(count(biscuit, /<path|<circle/g), `Biscuit, awake ${awake}`).toBeGreaterThanOrEqual(12);
      expect(count(pip, /<path|<circle/g), `Pip, awake ${awake}`).toBeGreaterThanOrEqual(16);
      // the lumps and their gold fill are gone (wall-map-floor.css .wmf-dog, .wmf-dog-two)
      expect(m).not.toMatch(/class="wmf-dog(?:-two)?[" ]|wmf-dog-two/);
    }
    // resting and awake are two drawings of each dog, not one drawing restyled
    expect(figure(pose(true), 'Biscuit')).not.toBe(figure(pose(false), 'Biscuit'));
    expect(figure(pose(true), 'Pip')).not.toBe(figure(pose(false), 'Pip'));
  });

  test('ISC-21 each is told by line and pattern: the pug’s mask, ears and stipple; the Aussie’s merle, white markings and copper points', () => {
    for (const awake of [true, false]) {
      const m = pose(awake);
      const biscuit = figure(m, 'Biscuit');
      const pip = figure(m, 'Pip');
      expect(withClass(biscuit, 'wmd-solid'), 'Biscuit: the mask and the ear in solid ink').toBeGreaterThanOrEqual(2);
      expect(withClass(biscuit, 'wmd-tone'), 'Biscuit: the fawn as a light stipple').toBeGreaterThanOrEqual(1);
      expect(withClass(biscuit, 'wmd-hatch'), 'Biscuit: no merle').toBe(0);
      expect(withClass(pip, 'wmd-hatch'), 'Pip: merle hatching, crossed again in marbled zones').toBe(2);
      expect(withClass(pip, 'wmd-paper'), 'Pip: collar and ruff, blaze, feet left as paper').toBeGreaterThanOrEqual(3);
      expect(withClass(pip, 'wmd-solid'), 'Pip: merle patches, folded ear tip, nose').toBeGreaterThanOrEqual(5);
      expect(withClass(pip, 'wmd-dot'), 'Pip: copper points stippled').toBe(1);
      expect(withClass(pip, 'wmd-tone'), 'Pip: no fawn').toBe(0);
      // awake the eyes are open rings; resting they are shut lines: the mode by shape, not colour
      expect(withClass(m, 'wmd-eye'), `awake ${awake}`).toBe(awake ? 2 : 0);
    }
  });

  test('ISC-21 no colour but the floor’s two inks and the parchment, and every painted part takes it from wall-map-dogs.css', () => {
    expect(dogsCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(white|black)\b(?!-)/i);
    expect(dogsCss).not.toMatch(/transition/i);
    const allowed = new Set(['var(--map-ink)', 'var(--map-ink-fine)', 'var(--surface-2)', 'none']);
    const values = [...dogsCss.matchAll(/(?:^|[;{\s])(fill|stroke|color|background(?:-color)?)\s*:\s*([^;}]+)/g)];
    expect(values.length, 'the sweep found the paint rules').toBeGreaterThanOrEqual(10);
    for (const v of values) expect(allowed.has(v[2]!.trim()), `${v[1]}: ${v[2]}`).toBe(true);
    const fills = new Set([...dogsCss.matchAll(/(?:^|\n)\s*\.(wmd-[\w-]+)\s*\{([^}]*)\}/g)].filter((r) => /(?:^|[;\s])fill\s*:/.test(r[2]!)).map((r) => r[1]!));
    expect(fills.size).toBeGreaterThanOrEqual(8);
    for (const awake of [true, false]) {
      const m = pose(awake);
      // colour reaches the drawing only through classes, never an attribute or an inline style
      expect(m).not.toMatch(/\s(?:fill|stroke|color|style)="/);
      // a shape with no fill rule paints black: every painted path and circle (clip shapes aside) is
      // covered, the stipple's dots by their group's class
      const groups = m.match(/<g class="wmd-dot">[\s\S]*?<\/g>/g) ?? [];
      expect(groups.length, `awake ${awake}: the copper stipple`).toBe(1);
      expect(fills.has('wmd-dot')).toBe(true);
      const painted = m.replace(/<clipPath[\s\S]*?<\/clipPath>/g, '').replace(/<g class="wmd-dot">[\s\S]*?<\/g>/g, '').match(/<(?:path|circle)\b[^>]*>/g) ?? [];
      expect(painted.length, `awake ${awake}`).toBeGreaterThanOrEqual(30);
      for (const el of painted) {
        const own = (el.match(/class="([^"]*)"/)?.[1] ?? '').split(/\s+/);
        expect(own.some((c) => fills.has(c)), el).toBe(true);
      }
    }
  });

  test('ISC-21 each tone is kept inside its own figure: one clip per tone, unique ids, every reference found', () => {
    const m = renderToStaticMarkup(<><DogsGlyph awake /><DogsGlyph awake={false} /></>);
    const ids = [...m.matchAll(/<clipPath id="([^"]+)"/g)].map((x) => x[1]!);
    expect(ids.length).toBeGreaterThanOrEqual(6);
    expect(new Set(ids).size).toBe(ids.length);
    const refs = [...m.matchAll(/clip-path="url\(#([^)"]+)\)"/g)].map((x) => x[1]!);
    expect(refs.length).toBe(ids.length);
    for (const r of refs) expect(ids).toContain(r);
  });

  test('ISC-21 the floor names them and their mode in the room where they are, and draws both figures', () => {
    const resting = renderToStaticMarkup(WallMapFloor(props(house(), 1)));
    expect(resting).toContain('aria-label="Biscuit and Pip are resting in the Kitchen"');
    const awake = renderToStaticMarkup(WallMapFloor(props(house({ dogs: { room: 'master', at: null, mode: 'awake' } }), 2)));
    expect(awake).toMatch(/aria-label="Biscuit and Pip are awake in the [^"]+"/);
    for (const markup of [resting, awake]) {
      expect(markup).toContain('data-dog="Biscuit"');
      expect(markup).toContain('data-dog="Pip"');
    }
    // drawn in 144 x 72 units: half a CSS pixel each, inside the 72 x 36 glyph the layout keeps (marks.ts DOGS_DRAWN)
    expect(resting).toContain('viewBox="0 0 144 72"');
    // the figures' styles ride the component that draws them
    expect(source('client/src/wall/map/WallMapDogs.tsx')).toContain("import './wall-map-dogs.css';");
  });
});

// ------------------------------------------------------------------ ISC-22

describe('smooth (ISC-22; Alex, 2026-11-23: "it is slow to open and it\'s not smooth")', () => {
  const css = source('client/src/wall/map/wall-map-floor.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = source('design/tokens.css');
  const ink = inkTokens(tokens);
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf('}', at));
  };

  test('the still plan pictures are the generator\'s output, shape for shape, in the two ink tokens', () => {
    for (const floor of [1, 2] as const) {
      const file = source(`client/public/map/plan-still-f${floor}.svg`);
      expect(file, 'run: bun tools/map/plan-still.ts').toBe(planStillSvg(floor, ink));
      const still = PLAN_INK[floor].filter((sh) => STILL_TONES.has(sh.tone));
      expect(still.length).toBeGreaterThan(100);
      expect((file.match(/<(path|rect|circle|ellipse) /g) ?? []).length).toBe(still.length);
      expect(file).toContain('feDisplacementMap');
      for (const hex of file.match(/#[0-9a-fA-F]{6}/g) ?? []) expect([ink.ink, ink.fine]).toContain(hex);
    }
  });

  test('only the walls and windows ink in stroke by stroke; every other plan shape is in the picture, not the page', () => {
    for (const floor of [1, 2] as const) {
      for (const k of ['in', 'rest', 'out'] as WallMapInk[]) {
        const root = tree(props(house(), floor, { ink: k }));
        const strokes = all(root, (el) => cls(el).includes('wmf-stroke'));
        expect(strokes.length).toBe(INKED(floor));
        expect(strokes.length).toBeLessThan(100);
        for (const tone of STILL_TONES) expect(strokes.filter((el) => cls(el).includes(`wmf-tone-${tone}`)).length, tone).toBe(0);
        const still = all(root, (el) => el.type === 'img' && cls(el).includes('wmf-still'));
        expect(still.map((el) => el.props.src)).toEqual([`/map/plan-still-f${floor}.svg`]);
      }
    }
    expect(rule('.wmf-ink-in .wmf-still')).toMatch(/animation:\s*wmf-fadein var\(--wmf-etch-dur\)[^;]*var\(--wmf-etch-d\)/);
    expect(rule('.wmf-ink-out .wmf-still')).toMatch(/animation:\s*wmf-fadeout/);
  });

  test('each drawing is its own layer, so a flickering candle never repaints the wavered ink', () => {
    expect(css).toMatch(/\.wmf-etch,\s*\.wmf-still,\s*\.wmf-ink\s*\{\s*will-change:\s*transform;?\s*\}/);
  });

  test('a room\'s footprint trail is found once for the same room, placement and nearby boxes', () => {
    const state = house();
    for (const floor of [1, 2] as const) {
      for (const turn of ['upright', 'sideways'] as const) {
        const first = layoutFloor(state, floor, BOX_W, BOX_H, turn);
        const again = layoutFloor(state, floor, BOX_W, BOX_H, turn);
        expect(again.prints).toEqual(first.prints);
      }
    }
    const rooms = state.floors.find((fl) => fl.floor === 1)!.rooms.map((r) => ({ ...r, someone: true }));
    const g = floorGeometry(BOX_W, BOX_H);
    const a = roomFootprints(rooms, g, []);
    const b = roomFootprints(rooms, g, []);
    expect(a.length).toBeGreaterThan(0);
    a.forEach((r, i) => expect(b[i]!.prints).toBe(r.prints)); // the very same trail, not found again
  });

  test('once the ink rests, the shell lays out the folded floors ahead of a fold', () => {
    const shell = source('client/src/wall/map/WallMap.tsx');
    expect(shell).toMatch(/if \(ink !== 'rest' \|\| fold\.folded\) return;/);
    expect(shell).toMatch(/layoutFloor\(latest\.current, floor, WALL_MAP_SIDE_BOX\.width, WALL_MAP_SIDE_BOX\.height, 'sideways'\)/);
    expect(shell).toMatch(/clearTimeout/);
  });
});

// ------------------------------------------------------------------ polish map bugs (#162)

describe('polish map bugs (#162): offline speakers, lone candles, and cross-floor dog target', () => {
  const g = floorGeometry(BOX_W, BOX_H);
  const toPercent = (p: { x: number; y: number }) => ({
    x: (p.x - g.ox) / g.s / 1067 * 100,
    y: (p.y - g.oy) / g.s / 1067 * 100,
  });

  test('offline speakers: two unavailable speakers 64 px apart keep 64 px centres and non-overlapping "out of reach" words', () => {
    const living = roomRect(g, 'living')!;
    const aSpot = { x: living.x + 80, y: living.y + living.h / 2 };
    const bSpot = { x: aSpot.x + WALL_MAP_MIN_MARK_GAP, y: aSpot.y };
    const speaker = (id: string, at: { x: number; y: number }): MapDevice => ({
      entity_id: id,
      kind: 'media',
      room: 'living',
      floor: 1,
      ...toPercent(at),
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: id,
      state: 'unavailable',
    });
    for (const placed of [
      [speaker('media_player.speaker_a', aSpot), speaker('media_player.speaker_b', bSpot)],
      [speaker('media_player.speaker_a', aSpot), speaker('media_player.speaker_b', aSpot)],
    ]) {
      const state: MapPanelBlock = {
        ...house({ someone: ['living'], dogs: { room: 'living', at: null, mode: 'awake' } }),
        devices: placed,
      };
      const layout = layoutFloor(state, 1, BOX_W, BOX_H);
      expect(layout.tooClose).toEqual([]);
      const drawn = buttons(props(state, 1)).map((b) => ({ key: markIds(b)[0]!, ...centre(b) }));
      expect(closePairs(drawn, WALL_MAP_MIN_MARK_GAP)).toEqual([]);
      expect(drawn).toHaveLength(2);
      // .wmf-word: top 44px in the 64px button -> [y+12, y+30]; "out of reach" span ~116px wide (58px each side)
      const wordBox = (m: { x: number; y: number }): Box => ({ x0: m.x - 56, y0: m.y + 12, x1: m.x + 56, y1: m.y + 30 });
      expect(meets(wordBox(drawn[0]!), wordBox(drawn[1]!))).toBe(false);
      // Prints and dogs stand clear of each offline speaker's drawn "out of reach" pill as well
      const drawnPrintBoxes = layout.prints.flatMap((t) => t.prints).map((p) => ({ x0: p.x - 9, y0: p.y - 9, x1: p.x + 9, y1: p.y + 9 }));
      for (const m of drawn) {
        const wb = wordBox(m);
        for (const pb of drawnPrintBoxes) expect(meets(wb, pb)).toBe(false);
        if (layout.dogs) {
          const dogBoxes: Box[] = [
            { x0: layout.dogs.x - 36, y0: layout.dogs.y - 18, x1: layout.dogs.x + 36, y1: layout.dogs.y + 18 },
            { x0: layout.dogs.x - 52, y0: layout.dogs.y + 22, x1: layout.dogs.x + 52, y1: layout.dogs.y + 52 },
          ];
          for (const db of dogBoxes) expect(meets(wb, db)).toBe(false);
        }
      }
    }
    const css = source('client/src/wall/map/wall-map-floor.css');
    expect(css).toMatch(/\.wmf-word\s*\{[^}]*top:\s*44px;[^}]*padding:\s*0 3px;[^}]*font-size:\s*18px;[^}]*line-height:\s*1;/s);
  });

  test('lone candle: a lone candle on its room\'s label spot stays on its exact Keeper placement while the room name steps aside', () => {
    const bare = layoutFloor(house(), 2, BOX_W, BOX_H);
    const bathLabel = bare.labels.find((l) => l.room === 'bath')!;
    const loneSpot = { x: bathLabel.x, y: bathLabel.y };
    const candle: MapDevice = {
      entity_id: 'light.girls_bath_lone',
      kind: 'light',
      room: 'bath',
      floor: 2,
      ...toPercent(loneSpot),
      hero: 0,
      room_x: null,
      room_y: null,
      display_name: 'Family Bath Candle',
      state: 'on',
    };
    const state = house({ extra: [candle] });
    const layout = layoutFloor(state, 2, BOX_W, BOX_H);
    const drawn = layout.marks.find((m) => m.devices[0]?.entity_id === 'light.girls_bath_lone')!;
    expect(drawn.x).toBe(drawn.x0);
    expect(drawn.y).toBe(drawn.y0);
    const movedLabel = layout.labels.find((l) => l.room === 'bath')!;
    expect(movedLabel.x !== bathLabel.x || movedLabel.y !== bathLabel.y).toBe(true);
    for (const label of layout.labels) {
      const overlaps = Math.abs(drawn.x - label.x) < label.w / 2 + 28 && Math.abs(drawn.y - label.y) < label.h / 2 + 28;
      expect(overlaps, `lone candle under ${label.room}'s label`).toBe(false);
    }
  });

  test('dogs target: layoutFloor preserves the cross-floor dogs target even when dogs are on the other floor', () => {
    const dogsUpstairs = house({ dogs: { room: 'playroom', at: null, mode: 'awake' } });
    const f1 = layoutFloor(dogsUpstairs, 1, BOX_W, BOX_H);
    expect(f1.dogs).toBeNull();
    expect(f1.dogsTarget).toMatchObject({ floor: 2, room: 'playroom', awake: true });
    const f2 = layoutFloor(dogsUpstairs, 2, BOX_W, BOX_H);
    expect(f2.dogs).toMatchObject({ floor: 2, room: 'playroom', awake: true });
    expect(f2.dogsTarget).toEqual(f2.dogs);
  });
});

describe('expanded starter map entities layout (F2, ISC-12)', () => {
  test('every placed mark in the house snapshot spaces >= 64 px apart on Floor 1 and Floor 2 in upright and sideways views', () => {
    const shown = SNAPSHOT.rows.filter((r) => r.hidden === 0 && r.room && r.floor && r.x !== null && r.y !== null);
    const devices: MapDevice[] = shown.map((r) => ({
      entity_id: r.entity_id, kind: r.kind, room: r.room, floor: r.floor, x: r.x, y: r.y, hero: r.hero ?? 0, room_x: null, room_y: null,
      display_name: r.display_name, state: STATES.get(r.entity_id) ?? 'unavailable',
    }));
    const floors = ([1, 2] as const).map((floor) => ({
      floor,
      rooms: ROOMS.filter((room) => room.floor === floor).map(({ floor: _f, ...room }) => room as MapRoom),
    }));
    const expanded: MapPanelBlock = {
      floors,
      devices,
      roomArt: {},
      spells: [],
      spellZones: [],
      dogs: { room: 'kitchen', at: null, mode: 'resting' },
    } as MapPanelBlock;

    const pressable = devices.filter((d) => PRESSABLE.has(d.kind));
    expect(pressable.filter((d) => d.kind === 'light').length).toBeGreaterThanOrEqual(22);
    expect(pressable.filter((d) => d.kind === 'media').length).toBeGreaterThanOrEqual(1);
    expect(pressable.filter((d) => d.kind === 'camera').length).toBeGreaterThanOrEqual(2);

    const upright = shellModule.WALL_MAP_FLOOR_BOX;
    const sideways = shellModule.WALL_MAP_SIDE_BOX;
    for (const [label, w, h, turn] of [
      ['upright', upright.width, upright.height, 'upright'],
      ['sideways', sideways.width, sideways.height, 'sideways'],
    ] as const) {
      for (const floor of [1, 2] as const) {
        const laid = layoutFloor(expanded, floor, w, h, turn);
        expect(laid.marks.length, `${label} floor ${floor}`).toBeGreaterThan(0);
        expect(laid.tooClose, `${label} floor ${floor} tooClose`).toEqual([]);
      }
    }
  });
});
