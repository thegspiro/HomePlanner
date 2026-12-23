/**
 * Where everything on one floor of the wall's Map goes (run ISA burrow-wall-map: ISC-3, ISC-7,
 * ISC-9, ISC-11). Pure and deterministic: the same panel block and the same box always give the
 * same layout, so a test can measure it and the wall never jitters between reads.
 *
 * Units. Device x/y and room cx/cy arrive as percent (0..100) of the 1067x1067 plan canvas; room
 * crops and polygons (MAP_PLAN) are canvas pixels. The floor box shows MAP_HOUSE_BOX, so with
 * S = min(width / box.w, height / box.h):
 *   px_x = (x / 100 * 1067 - box.x) * S + ox,  px_y = (y / 100 * 1067 - box.y) * S + oy
 * where ox, oy centre the house in the box when its aspect is not the house's. Every length that
 * leaves this file is a stage pixel inside the floor box.
 */
import type { MapDevice, MapPanelBlock, MapRoom } from '../../api.ts';
import { MAP_HOUSE_BOX } from '../../screens/map-house.ts';
import { MAP_PLAN } from '../../../../server/modules/map/plan.ts';
import { WALL_MAP_MIN_MARK_GAP, WALL_MAP_MIN_NAME_PX, WALL_MAP_MIN_TEXT_PX, type WallMapOrientation } from './contract.ts';
import { homeWord, isHomeKind, type HomeKind } from '../../screens/map-home-device.ts';
import { PLAN_INK, type PlanInkShape } from './plan-ink.ts';
import { HOUSE_DEN_ROOM, HOUSE_KIDS_ROOMS } from '../../../../server/modules/map/house.ts';
import { kidsOff } from '../../words.ts';

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
type PlanRoom = { floor: number; polygon: readonly Point[]; center: Point; crop: Rect };

const CANVAS = MAP_PLAN.canvas.width;
const PLAN_ROOMS = MAP_PLAN.rooms as unknown as Record<string, PlanRoom>;

/** The kinds that get a mark a finger can press (today's wall: Map.tsx isMapPinInteractive). */
export const PRESSABLE_KINDS = ['light', 'switch', 'media', 'camera', 'lock', 'garage', 'fan', 'climate'] as const;
type PressableKind = (typeof PRESSABLE_KINDS)[number];
const isPressable = (kind: MapDevice['kind']): kind is PressableKind => (PRESSABLE_KINDS as readonly string[]).includes(kind);

/**
 * How the plan lies in the floor box. 'upright' is the plan as drawn. 'sideways' (run ISA ISC-19,
 * the folded Map: one floor filling the frame) turns it a quarter turn clockwise, so the house's long
 * side runs across the screen: the canvas point (x, y) lands at (ox - y * s, oy + x * s). Only the
 * drawing turns; everything placed from here (marks, names, prints, the dogs) is a point or an
 * axis-aligned box in the floor box, so it follows this one transform and is drawn upright.
 */
export type FloorOrientation = WallMapOrientation;
export type FloorGeometry = {
  s: number; ox: number; oy: number; width: number; height: number; turn: FloorOrientation;
  /** The rooms of an uploaded floor plan, in place of the built-in plan's. It has no furniture or doors to step round. */
  rooms?: Readonly<Record<string, PlanRoom>>;
};

const planRoom = (g: FloorGeometry, roomId: string): PlanRoom | undefined => (g.rooms ?? PLAN_ROOMS)[roomId];

/** An uploaded plan's room boxes (server/modules/map/floor-plan.ts), or undefined on the built-in house. */
export function uploadedRooms(state: Pick<MapPanelBlock, 'floors' | 'housePlan' | 'roomArt'>): FloorGeometry['rooms'] {
  if (!state.housePlan) return undefined;
  return Object.fromEntries(state.floors.flatMap(({ floor, rooms }) => rooms.flatMap((room) => {
    const crop = state.roomArt[room.id]?.crop;
    if (!crop) return [];
    const { x, y, w, h } = crop;
    const polygon = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    return [[room.id, { floor, polygon, center: { x: x + w / 2, y: y + h / 2 }, crop }] as const];
  })));
}

export function floorGeometry(width: number, height: number, turn: FloorOrientation = 'upright'): FloorGeometry {
  const box = MAP_HOUSE_BOX;
  if (turn === 'sideways') {
    // the turned house is box.h wide and box.w tall, centred in the floor box
    const s = Math.max(0, Math.min(width / box.h, height / box.w));
    return { s, width, height, turn, ox: width / 2 + (box.y + box.h / 2) * s, oy: height / 2 - (box.x + box.w / 2) * s };
  }
  const s = Math.max(0, Math.min(width / box.w, height / box.h));
  return { s, width, height, turn, ox: (width - box.w * s) / 2 - box.x * s, oy: (height - box.h * s) / 2 - box.y * s };
}

/** A plan-canvas point (canvas px) to the floor box. */
export function canvasToFloor(g: FloorGeometry, p: Point): Point {
  if (g.turn === 'sideways') return { x: g.ox - p.y * g.s, y: g.oy + p.x * g.s };
  return { x: p.x * g.s + g.ox, y: p.y * g.s + g.oy };
}

/**
 * The CSS transform that lays the plan canvas (drawn 1067 * s square, origin 0 0, at the floor box's
 * top left) where canvasToFloor puts every point of it: the drawing's half of the one transform.
 */
export function canvasTransform(g: FloorGeometry): string {
  return g.turn === 'sideways' ? `translate(${g.ox}px, ${g.oy}px) rotate(90deg)` : `translate(${g.ox}px, ${g.oy}px)`;
}

/** A device or room position (percent of the canvas) to the floor box. */
export function percentToFloor(g: FloorGeometry, x: number, y: number): Point {
  return canvasToFloor(g, { x: x / 100 * CANVAS, y: y / 100 * CANVAS });
}

/** A canvas rect to the floor box: still axis-aligned after a quarter turn, its width and height swapped. */
export function canvasRectToFloor(g: FloorGeometry, r: Rect): Rect {
  const a = canvasToFloor(g, r);
  const b = canvasToFloor(g, { x: r.x + r.w, y: r.y + r.h });
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

export function roomRect(g: FloorGeometry, roomId: string | null): Rect | null {
  const room = roomId ? planRoom(g, roomId) : undefined;
  if (!room) return null;
  if (g.turn === 'sideways') return canvasRectToFloor(g, room.crop);
  const at = canvasToFloor(g, room.crop);
  return { x: at.x, y: at.y, w: room.crop.w * g.s, h: room.crop.h * g.s };
}

export function roomPolygon(roomId: string): readonly Point[] {
  return PLAN_ROOMS[roomId]?.polygon ?? [];
}

// ------------------------------------------------------------------------ marks

export type FloorMarkKind = 'lamp' | 'switch' | 'camera' | 'media' | HomeKind;
export type FloorMark = {
  key: string;
  kind: FloorMarkKind;
  room: string;
  /** The one device the mark presses (ISC-16: a lamp is always a candle of its own). */
  devices: readonly MapDevice[];
  /** Where the mark is drawn, its centre, in floor-box px. */
  x: number;
  y: number;
  /** Where the device itself sits, before any nudge. */
  x0: number;
  y0: number;
};
export type SkippedDevice = { entity_id: string; kind: MapDevice['kind']; reason: string };

/** Why a device in the panel block has no mark of its own. Every reason here is listed in the test. */
export const SKIP_REASONS = {
  sensor: 'a sensor: motion feeds the footprints (MapRoom.someone) and temperature the room label, not a control',
  door: 'a door: not a control on today’s wall; parent ISC-109 offers the guest bath door as a later mark',
  unplaced: 'no floor or no x/y: the panel never shows an unplaced row (mapEntities visible rows)',
  otherFloor: 'drawn on the other floor',
} as const;

/** Every device the panel block shows on this floor, sorted into a mark or a stated skip. */
export function floorDevices(state: MapPanelBlock, floor: 1 | 2): { shown: MapDevice[]; skipped: SkippedDevice[] } {
  const shown: MapDevice[] = [];
  const skipped: SkippedDevice[] = [];
  for (const device of state.devices) {
    const skip = (reason: string) => skipped.push({ entity_id: device.entity_id, kind: device.kind, reason });
    if (device.floor === null || device.x === null || device.y === null) { skip(SKIP_REASONS.unplaced); continue; }
    if (device.floor !== floor) { skip(SKIP_REASONS.otherFloor); continue; }
    if (device.kind === 'motion' || device.kind === 'temp') { skip(SKIP_REASONS.sensor); continue; }
    if (!isPressable(device.kind)) { skip(SKIP_REASONS.door); continue; }
    shown.push(device);
  }
  return { shown, skipped };
}

/**
 * One mark per light, switch, speaker, camera, lock, garage door, fan and thermostat on the floor, each at its own placed spot: every
 * lamp is a candle of its own, however many share its room (ISC-16; Alex, 2026-11-23, of the one
 * big candle a room's lamps once shared: "I hate that"). Then nudged until no two marks sit closer than
 * WALL_MAP_MIN_MARK_GAP, centre to centre (ISC-9). A mark is never dropped to pass the rule.
 */
export function floorMarks(state: MapPanelBlock, floor: 1 | 2, g: FloorGeometry, gap = WALL_MAP_MIN_MARK_GAP): {
  marks: FloorMark[];
  skipped: SkippedDevice[];
  tooClose: { a: string; b: string; px: number }[];
} {
  const { shown, skipped } = floorDevices(state, floor);
  const marks: FloorMark[] = shown.map((device) => {
    const at = percentToFloor(g, device.x!, device.y!);
    const kind: FloorMarkKind = device.kind === 'light' ? 'lamp' : (device.kind as Exclude<PressableKind, 'light'>);
    return { key: `${kind}:${device.entity_id}`, kind, room: device.room ?? '', devices: [device], x: at.x, y: at.y, x0: at.x, y0: at.y };
  });
  const bounds = inset({ x: 0, y: 0, w: g.width, h: g.height }, gap / 2)!;
  const starts = crowdStarts(marks, g, gap);
  const spaced = spaceMarks(starts, gap, bounds);
  // spaceMarks hands back the centres as they are drawn: rounded, and checked there
  spaced.forEach((p, i) => { marks[i]!.x = p.x; marks[i]!.y = p.y; });
  return { marks, skipped, tooClose: closePairs(marks.map((m) => ({ key: m.key, x: m.x, y: m.y })), gap) };
}

export type WordClearance = { hw: number; y0: number; y1: number };
export type SpaceItem = {
  x: number;
  y: number;
  room?: Rect | null;
  home?: Point;
  word?: WordClearance;
  glyph?: WordClearance;
};

/**
 * The CSS `.wmf-word` status pill under a non-playing media mark (wall-map-floor.css: top 44px,
 * 18px italic serif inside the 64px button). `"out of reach"` runs wider than 64 px, so spaced
 * speakers reserve its drawn span alongside the 64 px centre-to-centre gap.
 */
function markWordClearance(mark: FloorMark): WordClearance | undefined {
  const [device] = mark.devices;
  const raw = device?.state ?? 'unavailable';
  if (device && isHomeKind(device.kind)) {
    return { hw: Math.max(18, Math.ceil((homeWord(device).length * 9 + 10) / 2)), y0: 12, y1: 30 };
  }
  if (mark.kind !== 'media' || raw === 'playing') return undefined;
  const word = raw === 'standby' || raw === 'off' ? 'off' : raw === 'unavailable' ? 'out of reach' : raw;
  const hw = Math.max(18, Math.ceil((word.length * 9 + 10) / 2));
  return { hw, y0: 12, y1: 30 };
}

/** Each mark's drawn icon extent around its centre, matching wall-map-floor.css (.wmf-gl / .wmf-eye / .wmf-gramophone). */
const MARK_GLYPH_CLEARANCE: Record<FloorMarkKind, WordClearance> = {
  lamp: { hw: 9, y0: -11, y1: 11 },
  switch: { hw: 9, y0: -11, y1: 11 },
  camera: { hw: 10, y0: -7, y1: 7 },
  media: { hw: 15, y0: -15, y1: 15 },
  lock: { hw: 11, y0: -11, y1: 11 },
  garage: { hw: 11, y0: -11, y1: 11 },
  fan: { hw: 11, y0: -11, y1: 11 },
  climate: { hw: 11, y0: -11, y1: 11 },
};

/**
 * Overlap between two marks' drawn status words (or an over-wide status word hitting a
 * neighbour's icon). Words fitting within the 64 px mark button never move a non-word mark.
 */
function markBoxOverlap(a: Point, ia: Pick<SpaceItem, 'word' | 'glyph'>, b: Point, ib: Pick<SpaceItem, 'word' | 'glyph'>): { ox: number; oy: number; midYDiff: number } | null {
  const boxesOverlap = (c1: WordClearance, p1: Point, c2: WordClearance, p2: Point) => {
    const ox = (c1.hw + c2.hw + 2) - Math.abs(p2.x - p1.x);
    if (ox <= 0) return null;
    const oy = (Math.min(p1.y + c1.y1, p2.y + c2.y1) - Math.max(p1.y + c1.y0, p2.y + c2.y0)) + 2;
    if (oy <= 0) return null;
    return {
      ox,
      oy,
      midYDiff: (p2.y + (c2.y0 + c2.y1) / 2) - (p1.y + (c1.y0 + c1.y1) / 2),
    };
  };
  let best: { ox: number; oy: number; midYDiff: number } | null = null;
  const pick = (hit: { ox: number; oy: number; midYDiff: number } | null) => {
    if (hit && (!best || Math.min(hit.ox, hit.oy) > Math.min(best.ox, best.oy))) best = hit;
  };
  if (ia.word && ib.word) pick(boxesOverlap(ia.word, a, ib.word, b));
  if (ia.word && ia.word.hw > 32 && ib.glyph) pick(boxesOverlap(ia.word, a, ib.glyph, b));
  if (ib.word && ib.word.hw > 32 && ia.glyph) pick(boxesOverlap(ia.glyph, a, ib.word, b));
  return best;
}

/**
 * Where each mark starts the spacing pass, and the room it is held in first. Most start where
 * their device is, held in their room inset by half the gap. A room too small to hold its lamps
 * the gap apart (the guest bath: four lamps in a column 65 px wide) would only jam them against
 * its walls and spill them out in a scatter, so its lamps that stand closer than the gap start
 * instead in a zig-zag along the line they stand on, in their own order, every candle the gap
 * from its neighbours, the whole zig-zag inside the room where it fits. The spacing pass then
 * runs exactly as for any other marks.
 */
function crowdStarts(marks: readonly FloorMark[], g: FloorGeometry, gap: number): SpaceItem[] {
  const starts: SpaceItem[] = marks.map((mark) => ({
    x: mark.x,
    y: mark.y,
    room: inset(roomRect(g, mark.room), gap / 2),
    word: markWordClearance(mark),
    glyph: MARK_GLYPH_CLEARANCE[mark.kind],
  }));
  const rooms = [...new Set(marks.filter((m) => m.kind === 'lamp').map((m) => m.room))];
  for (const roomId of rooms) {
    const rect = roomRect(g, roomId);
    const held = inset(rect, gap / 2);
    if (!rect || !held) continue;
    const lamps = marks.map((m, i) => ({ m, i })).filter(({ m }) => m.kind === 'lamp' && m.room === roomId);
    // how many marks the gap apart the held room can take, on a square grid
    const room = (Math.floor(held.w / gap) + 1) * (Math.floor(held.h / gap) + 1);
    if (lamps.length <= room) continue;
    // the lamps standing closer than the gap, joined into chains
    const chain = lamps.map((_, k) => k);
    const top = (k: number): number => (chain[k] === k ? k : (chain[k] = top(chain[k]!)));
    for (let a = 0; a < lamps.length; a += 1) for (let b = a + 1; b < lamps.length; b += 1) {
      const pa = lamps[a]!.m; const pb = lamps[b]!.m;
      if (Math.hypot(pa.x - pb.x, pa.y - pb.y) < gap) chain[top(a)] = top(b);
    }
    const groups = new Map<number, typeof lamps>();
    lamps.forEach((lamp, k) => groups.set(top(k), [...(groups.get(top(k)) ?? []), lamp]));
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const xs = group.map(({ m }) => m.x); const ys = group.map(({ m }) => m.y);
      const tall = Math.max(...ys) - Math.min(...ys) >= Math.max(...xs) - Math.min(...xs);
      const along = (p: Point) => (tall ? p.y : p.x);
      group.sort((a, b) => along(a.m) - along(b.m) || (a.m.key < b.m.key ? -1 : 1));
      // step s along the line, offset d across it: neighbours sqrt(s^2 + 4d^2) apart, every other one 2s
      const s = gap / 2 + 1;
      const d = Math.sqrt(gap * gap - s * s) / 2 + 1;
      const half = (group.length - 1) / 2 * s;
      const mean = { x: xs.reduce((t, v) => t + v, 0) / xs.length, y: ys.reduce((t, v) => t + v, 0) / ys.length };
      const fit = (v: number, lo: number, hi: number, r: number) => clamp(v, lo + r + 4, hi - r - 4);
      const c0 = tall
        ? { x: fit(mean.x, rect.x, rect.x + rect.w, d), y: fit(mean.y, rect.y, rect.y + rect.h, half) }
        : { x: fit(mean.x, rect.x, rect.x + rect.w, half), y: fit(mean.y, rect.y, rect.y + rect.h, d) };
      const zigzag = (c: Point, flip: 1 | -1) => group.map((_, k) => {
        const a = (k - (group.length - 1) / 2) * s;
        const b = (k % 2 ? d : -d) * flip;
        return tall ? { x: c.x + b, y: c.y + a } : { x: c.x + a, y: c.y + b };
      });
      // The marks outside the zig-zag stay on their own placements when nothing crowds them, so it
      // slides along its line (inside the room) or swaps sides until it is clear of all of them;
      // failing that it stands where it was centred and the spacing pass parts what it must.
      const outside = marks.filter((o) => !group.some(({ m }) => m === o));
      const clear = (points: readonly Point[]) => points.every((p) => outside.every((o) => Math.hypot(o.x - p.x, o.y - p.y) >= gap + ROUNDING_MARGIN));
      const [alo, ahi] = tall ? [rect.y + half + 4, rect.y + rect.h - half - 4] : [rect.x + half + 4, rect.x + rect.w - half - 4];
      let points = zigzag(c0, 1);
      search: for (let step = 0; step <= Math.max(0, ahi - alo); step += 1) {
        for (const shift of step ? [step, -step] : [0]) {
          const v = (tall ? c0.y : c0.x) + shift;
          if (v < alo - 1e-9 || v > ahi + 1e-9) continue;
          const c = tall ? { x: c0.x, y: v } : { x: v, y: c0.y };
          for (const flip of [1, -1] as const) {
            const tried = zigzag(c, flip);
            if (clear(tried)) { points = tried; break search; }
          }
        }
      }
      const zx = points.map((p) => p.x); const zy = points.map((p) => p.y);
      const lo = { x: Math.min(held.x, ...zx), y: Math.min(held.y, ...zy) };
      const hi = { x: Math.max(held.x + held.w, ...zx), y: Math.max(held.y + held.h, ...zy) };
      const zone = { x: lo.x, y: lo.y, w: hi.x - lo.x, h: hi.y - lo.y };
      // each keeps its own placement as `home`: it starts away from it, so it is one that must move
      group.forEach(({ m, i }, k) => { starts[i] = { ...starts[i]!, ...points[k]!, room: zone, home: { x: m.x, y: m.y } }; });
    }
  }
  return starts;
}

/**
 * Rounding a centre to 0.1 px and holding it on the 0.1 px grid inside `bounds` moves it at most
 * 0.1 px on each axis, so a pair this much over the gap before rounding is still the gap apart
 * after (2 x 0.1 x sqrt 2 < 0.3).
 */
const ROUNDING_MARGIN = 0.3;

/**
 * Pushes points apart until no two sit closer than `gap`, moving only the points that must move
 * (review, 2026-11-23: the pass used to pull every mark into its room before asking whether
 * anything was too close, so a Keeper's placement by a wall moved with no neighbour near it).
 * A point stays exactly where it was given, unrounded and wherever its room is, when it starts on
 * its own placement (no `home`: crowdStarts gives one to a crowded room's lamps, which start away
 * from theirs), lies inside `bounds`, and no other point's placement (its `home`, else where it is
 * given) sits under `gap` from it. The rest must move: each first
 * stays inside its own room (when its room is wide enough to hold it), then, only if that cannot
 * work, anywhere in `bounds`, and is pushed off a staying point without moving it; when the push
 * still leaves a pair too close (a crowd jammed against an edge), each moving point too close to
 * one already settled takes the nearest free spot of a fine grid, inside its room if one is free
 * there, else anywhere in `bounds`. Deterministic: fixed order, fixed iteration cap, and
 * coincident points part along a fixed golden-angle direction.
 *
 * What it returns is what is drawn: a staying point as given, every moved centre rounded to
 * 0.1 px inside `bounds`, and all of them checked there, strictly. A floor that cannot hold them
 * all keeps the pairs it could not part, and closePairs names them; nothing is reported apart that
 * is drawn closer.
 */
export function spaceMarks(items: readonly SpaceItem[], gap: number, bounds: Rect): Point[] {
  const need = gap + ROUNDING_MARGIN;
  const inside = (p: Point) => p.x >= bounds.x && p.x <= bounds.x + bounds.w && p.y >= bounds.y && p.y <= bounds.y + bounds.h;
  const placed = (o: { x: number; y: number; home?: Point }) => o.home ?? o;
  const stays = items.map((p, i) => !p.home && inside(p)
    && items.every((o, j) => j === i || (
      Math.hypot(placed(o).x - p.x, placed(o).y - p.y) >= gap
      && !markBoxOverlap(p, p, placed(o), o)
    )));
  if (stays.every(Boolean)) return items.map((p) => ({ x: p.x, y: p.y }));
  const at = items.map((item, i) => (stays[i] ? { x: item.x, y: item.y } : clampInto({ x: item.x, y: item.y }, bounds)));
  // Clamping can bring two moving points together (two beyond one corner of a room land on that
  // corner), so every round clamps first and only then checks the gap: a round that moves nothing
  // has checked the points exactly where they will be drawn. A staying point is never clamped.
  const clampAll = (keepInRoom: boolean) => {
    for (let i = 0; i < at.length; i += 1) {
      if (stays[i]) continue;
      const room = keepInRoom ? items[i]!.room : null;
      at[i] = clampInto(clampInto(at[i]!, room ?? bounds), bounds);
    }
  };
  const limitFor = (i: number, keepInRoom: boolean): Rect => {
    const r = keepInRoom ? items[i]!.room : null;
    if (!r) return bounds;
    const x0 = Math.max(r.x, bounds.x);
    const y0 = Math.max(r.y, bounds.y);
    const x1 = Math.min(r.x + r.w, bounds.x + bounds.w);
    const y1 = Math.min(r.y + r.h, bounds.y + bounds.h);
    if (x1 < x0 || y1 < y0) {
      return { x: clamp((r.x + r.x + r.w) / 2, bounds.x, bounds.x + bounds.w), y: clamp((r.y + r.y + r.h) / 2, bounds.y, bounds.y + bounds.h), w: 0, h: 0 };
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  const relax = (keepInRoom: boolean) => {
    for (let round = 0; round < 400; round += 1) {
      clampAll(keepInRoom);
      let moved = false;
      for (let i = 0; i < at.length; i += 1) {
        for (let j = i + 1; j < at.length; j += 1) {
          // two staying points are already the gap apart, as given, and are drawn as given
          if (stays[i] && stays[j]) continue;
          const a = at[i]!; const b = at[j]!;
          let dx = b.x - a.x; let dy = b.y - a.y;
          let d = Math.hypot(dx, dy);
          if (d < need) {
            if (d < 0.001) { const angle = (i * 7 + j) * 2.39996; dx = Math.cos(angle); dy = Math.sin(angle); d = 1; }
            else { dx /= d; dy /= d; }
            // two moving points share the push; a moving point takes the whole push off a staying one
            const push = (need - d) / 2 + 0.6;
            const pa = stays[i] ? 0 : stays[j] ? push * 2 : push;
            const pb = stays[j] ? 0 : stays[i] ? push * 2 : push;
            a.x -= dx * pa; a.y -= dy * pa; b.x += dx * pb; b.y += dy * pb;
            moved = true;
            continue;
          }
          const wordHit = markBoxOverlap(a, items[i]!, b, items[j]!);
          if (!wordHit) continue;
          const { ox, oy, midYDiff } = wordHit;
          const ra = limitFor(i, keepInRoom);
          const rb = limitFor(j, keepInRoom);
          const dirY = Math.abs(midYDiff) >= 0.01 ? Math.sign(midYDiff) : 1;
          const pushY = oy / 2 + 0.6;
          const paY = stays[i] ? 0 : stays[j] ? pushY * 2 : pushY;
          const pbY = stays[j] ? 0 : stays[i] ? pushY * 2 : pushY;
          const nextAy = clamp(a.y - dirY * paY, ra.y, ra.y + ra.h);
          const nextBy = clamp(b.y + dirY * pbY, rb.y, rb.y + rb.h);
          const dyGain = Math.abs(nextBy - nextAy) - Math.abs(b.y - a.y);
          if (oy <= ox && dyGain > 0.25) {
            a.y = nextAy; b.y = nextBy;
            moved = true;
            continue;
          }
          const dirX = Math.abs(dx) >= 0.01 ? Math.sign(dx) : 1;
          const pushX = ox / 2 + 0.6;
          const paX = stays[i] ? 0 : stays[j] ? pushX * 2 : pushX;
          const pbX = stays[j] ? 0 : stays[i] ? pushX * 2 : pushX;
          const nextAx = clamp(a.x - dirX * paX, ra.x, ra.x + ra.w);
          const nextBx = clamp(b.x + dirX * pbX, rb.x, rb.x + rb.w);
          const dxGain = Math.abs(nextBx - nextAx) - Math.abs(b.x - a.x);
          if (dxGain > 0.25) {
            a.x = nextAx; b.x = nextBx;
            moved = true;
          } else if (dyGain > 0.25) {
            a.y = nextAy; b.y = nextBy;
            moved = true;
          }
        }
      }
      if (!moved) return;
    }
    clampAll(keepInRoom);
  };
  const grid = gridOf(bounds);
  const drawn = () => at.map((p, i) => (stays[i] ? p : grid.hold(p)));
  const hasWordCollisions = (points: readonly Point[]) => {
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        if (markBoxOverlap(points[i]!, items[i]!, points[j]!, items[j]!)) return true;
      }
    }
    return false;
  };
  const apart = (points: readonly Point[]) => closePairs(points.map((p, i) => ({ key: String(i), ...p })), gap).length === 0 && !hasWordCollisions(points);
  relax(true);
  let out = drawn();
  if (apart(out)) return out;
  relax(false);
  out = drawn();
  if (apart(out)) return out;
  return settle(out, items, gap, grid, stays);
}

/** The 0.1 px grid inside a rect: where a drawn centre may sit. */
function gridOf(rect: Rect) {
  const lo = { x: Math.ceil(rect.x * 10 - 1e-9) / 10, y: Math.ceil(rect.y * 10 - 1e-9) / 10 };
  const hi = { x: Math.floor((rect.x + rect.w) * 10 + 1e-9) / 10, y: Math.floor((rect.y + rect.h) * 10 + 1e-9) / 10 };
  /** Rounded to 0.1 px, then held on the grid (a rect under 0.1 px wide holds its rounded middle). */
  const hold = (p: Point): Point => ({ x: round(clamp(round(p.x), lo.x, hi.x)), y: round(clamp(round(p.y), lo.y, hi.y)) });
  return { lo, hi, hold };
}

/**
 * The last resort: the staying points settle first, where they are (they are the gap apart
 * already); then, in order, a point too close to one already settled moves to the nearest free
 * spot of a 4 px grid (inside its own room first), checked strictly against every settled point.
 * Each point is checked against every one settled before it, so the whole set holds the gap,
 * except a point with no free spot anywhere, which stays where it was and closePairs names it.
 */
function settle(start: readonly Point[], items: readonly SpaceItem[], gap: number, grid: ReturnType<typeof gridOf>, stays: readonly boolean[]): Point[] {
  const settled: { point: Point; item: SpaceItem }[] = start
    .map((point, i) => ({ point, item: items[i]! }))
    .filter((_, i) => stays[i]);
  const out: Point[] = [...start];
  const free = (p: Point, item: SpaceItem) => settled.every((o) => (
    Math.hypot(o.point.x - p.x, o.point.y - p.y) >= gap
    && !markBoxOverlap(p, item, o.point, o.item)
  ));
  const spots = (rect: Rect): Point[] => {
    const inner = gridOf(rect);
    const lo = { x: Math.max(inner.lo.x, grid.lo.x), y: Math.max(inner.lo.y, grid.lo.y) };
    const hi = { x: Math.min(inner.hi.x, grid.hi.x), y: Math.min(inner.hi.y, grid.hi.y) };
    if (hi.x < lo.x || hi.y < lo.y) return [];
    const axis = (a: number, b: number) => {
      const out: number[] = [];
      for (let v = a; v < b; v += 4) out.push(round(v));
      out.push(b);
      return out;
    };
    const ys = axis(lo.y, hi.y);
    return axis(lo.x, hi.x).flatMap((x) => ys.map((y) => ({ x, y })));
  };
  const everywhere = spots({ x: grid.lo.x, y: grid.lo.y, w: grid.hi.x - grid.lo.x, h: grid.hi.y - grid.lo.y });
  start.forEach((p, i) => {
    if (stays[i]) return;
    const item = items[i]!;
    if (free(p, item)) { settled.push({ point: p, item }); return; }
    const want = { x: item.x, y: item.y };
    const nearest = (candidates: readonly Point[]) => {
      let best: Point | null = null; let bestD = Infinity;
      for (const c of candidates) {
        const d = Math.hypot(c.x - want.x, c.y - want.y);
        if (d < bestD && free(c, item)) { best = c; bestD = d; }
      }
      return best;
    };
    const room = item.room;
    const spot = (room ? nearest(spots(room)) : null) ?? nearest(everywhere) ?? p;
    settled.push({ point: spot, item });
    out[i] = spot;
  });
  return out;
}

/** Every pair of points under `gap` apart, strictly (63.99 px is too close), or whose drawn status words overlap. */
export function closePairs(points: readonly { key: string; x: number; y: number; word?: WordClearance; glyph?: WordClearance }[], gap: number): { a: string; b: string; px: number }[] {
  const out: { a: string; b: string; px: number }[] = [];
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const pi = points[i]!;
      const pj = points[j]!;
      const d = Math.hypot(pi.x - pj.x, pi.y - pj.y);
      if (d < gap || markBoxOverlap(pi, pi, pj, pj) !== null) {
        out.push({ a: pi.key, b: pj.key, px: Math.floor(d * 100) / 100 });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------------ rooms: footprints, labels

export type FootPrint = { x: number; y: number; angle: number; step: number };
export type RoomPrints = { room: string; prints: FootPrint[] };

/**
 * A short walking trail, four prints, in each room the panel says someone is in. Never a name.
 * The prints are 11 x 18 px, half their first size (ISC-17), and the steps close up with them.
 *
 * They fall only on walkable floor (ISC-20; Alex, 2026-11-23: "there are footsteps on the master
 * bathroom counter. Footsteps should only be occurring on walkable paths"): every print inside its
 * room's walls, clear of every piece of furniture the plan inks in and of the front the painting
 * shows below it (planObstacles: beds, counters, vanities, tubs, toilets, sofas, tables, shelves;
 * the stairs and the landing are walked on), inside the painting's own open floor in the rooms
 * where it departs from the plan (PAINTED_WALKWAYS), and clear of each `avoid` box (the candles
 * and other marks, the names, the dogs as drawn). Among the trails that fit, the one standing
 * farthest from all of it wins, so the trail sits in the room's largest open patch. A room with no
 * run long enough for four gets three, then two, on that patch; a room with no open floor for two
 * gets none.
 */
export function roomFootprints(rooms: readonly MapRoom[], g: FloorGeometry, avoid: readonly Box[], spare: readonly Box[] = []): RoomPrints[] {
  return rooms.filter((room) => room.someone === true).flatMap((room) => {
    const rect = roomRect(g, room.id);
    const plan = planRoom(g, room.id);
    if (!rect || !plan) return [];
    const walls = plan.polygon.map((p) => canvasToFloor(g, p));
    const area = hullOf(walls);
    const near = (b: Box) => meets(b, grow(area, 24));
    const blocks = (g.rooms ? [] : planObstacles(g, plan.floor as 1 | 2)).filter((o) => near(o.box));
    const lanes = (PAINTED_WALKWAYS[room.id] ?? []).map((c) => hullOf(boxCorners(c).map((p) => canvasToFloor(g, p))));
    const inLane = (b: Box) => !lanes.length || lanes.some((l) => b.x0 >= l.x0 && b.x1 <= l.x1 && b.y0 >= l.y0 && b.y1 <= l.y1);
    const kept = avoid.filter(near).map((b) => grow(b, WALK_AVOID));
    const spared = spare.filter(near).map((b) => grow(b, WALK_AVOID));
    // The search below is the Map's dearest work (1.1 s of a fold on the wall's Pi, measured 2026-11-23):
    // a room's trail is computed once for the same room, placement and nearby boxes, then kept.
    const key = trailKey(room.id, g, kept, spared);
    const known = TRAILS.get(key);
    if (known !== undefined) return known;
    const found = searchTrail(rect, plan);
    if (TRAILS.size > 400) TRAILS.clear();
    TRAILS.set(key, found);
    return found;
    function searchTrail(rect: NonNullable<ReturnType<typeof roomRect>>, plan: NonNullable<(typeof PLAN_ROOMS)[string]>): RoomPrints[] {
    const reach = Math.max(10, Math.min(30, Math.min(rect.w, rect.h) * .14));
    const long = rect.w >= rect.h ? 0 : -90; // walk along the room's long side first
    const angles = [long, long + 180, long === 0 ? -90 : 0, long === 0 ? 90 : 180];
    const stepAt = Math.max(4, Math.min(12, Math.min(area.x1 - area.x0, area.y1 - area.y0) / 20));
    // Kept clear while a trail of its length still fits, most wanted first: a counter's depth south
    // of every north wall (northLedges: the painting the floor is traced from hangs its fixtures off
    // a room's north walls wider than the plan's boxes; the master bath's counter runs its whole
    // north wall, where the plan boxes only the sinks), the plan's door swings (open floor, but a
    // print on a door's arc reads as on the door), and `spare` (the room the layout keeps about
    // the dogs, wider than what they draw). A full trail beats a shorter one.
    const toFloor = (c: Box) => hullOf(boxCorners(c).map((p) => canvasToFloor(g, p)));
    const drawn = g.rooms ? [] : [northLedges(plan.polygon).map(toFloor), planDoorSwings(plan.floor as 1 | 2).map(toFloor).filter(near)];
    const wants = [...drawn, spared].filter((w) => w.length);
    const tries = [4, 3, 2].flatMap((count) => wants.map((_, k) => wants.slice(0, wants.length - k).flat()).concat([[]])
      .map((set) => ({ count, others: [...kept, ...set] })));
    for (const { count, others } of tries) {
      let best: FootPrint[] | null = null; let bestOpen = -Infinity;
      for (let y = area.y0 + stepAt / 2; y < area.y1; y += stepAt) {
        for (let x = area.x0 + stepAt / 2; x < area.x1; x += stepAt) {
          for (const angle of angles) {
            const prints = walkTrail({ x, y }, angle, reach, count);
            const boxes = prints.map(printBox);
            if (!boxes.every((b) => onFloor(b, walls) && inLane(b) && !blocks.some((o) => blocked(b, o)) && !others.some((o) => meets(b, o)))) continue;
            const open = Math.min(...boxes.map((b) => openRoom(b, walls, blocks, others)));
            if (open > bestOpen + 0.5) { best = prints; bestOpen = open; }
          }
        }
      }
      if (best) return [{ room: room.id, prints: best }];
    }
    return [];
    }
  });
}

/** Every trail found, by room, placement and the boxes near it (roomFootprints). */
const TRAILS = new Map<string, RoomPrints[]>();
const r1 = (v: number) => Math.round(v * 10) / 10;
function trailKey(room: string, g: FloorGeometry, kept: readonly Box[], spared: readonly Box[]): string {
  const boxes = (list: readonly Box[]) => list.map((b) => `${r1(b.x0)},${r1(b.y0)},${r1(b.x1)},${r1(b.y1)}`).join(';');
  // an uploaded room's box can move under the same id
  const own = g.rooms?.[room]?.crop;
  return `${room}${own ? `@${own.x},${own.y},${own.w},${own.h}` : ''}|${g.turn}|${r1(g.s * 1000)}|${r1(g.ox)}|${r1(g.oy)}|${r1(g.width)}|${r1(g.height)}|${boxes(kept)}|${boxes(spared)}`;
}

/** The prints as WallMapFloor.tsx draws them (.wmf-print): 11 x 18 px about the spot, turned by `angle`. */
const PRINT_W = 11; const PRINT_H = 18;
/** Room kept between a print and its room's walls, the plan's furniture, and each `avoid` box. */
const WALK_WALL = 5; const WALK_FURNITURE = 3; const WALK_AVOID = 2;
/** A painted counter's depth off a north wall, shading included (the master bath's, read off ink-f2.webp), in metres. */
const WALK_LEDGE_M = 1.1;
/** How far the open-floor score looks: past this, every spot is open enough. */
const WALK_ENOUGH = 60;
/**
 * Where the painting puts its furniture somewhere the plan does not, the open floor read off the
 * painting itself (ink-f1.webp, ink-f2.webp over a canvas grid, 2026-11-23), in plan-canvas
 * pixels: a print in one of these rooms stands wholly inside one of its walkways. The study's desk
 * and chair are painted south of the archive's open band, where the plan has open floor; the guest
 * bath's toilet is painted at its north end, the plan's at its south; the pantry is painted full of
 * shelves but for the floor inside its door; the dining room's bay is painted with deep windows.
 */
const PAINTED_WALKWAYS: Record<string, readonly Box[]> = {};

/** `count` prints about `c`, walking toward `angle`, the full trail's steps and its side to side. */
function walkTrail(c: Point, angle: number, reach: number, count: number): FootPrint[] {
  const rad = angle * Math.PI / 180;
  return Array.from({ length: count }, (_, step) => {
    const along = (step - (count - 1) / 2) / 1.5 * reach;
    const side = step % 2 ? 4 : -4;
    return {
      x: round(c.x + Math.cos(rad) * along - Math.sin(rad) * side),
      y: round(c.y + Math.sin(rad) * along + Math.cos(rad) * side),
      angle: angle + 90 + (step % 2 ? 8 : -8),
      step,
    };
  });
}

/** The box a turned print covers on the floor. */
function printBox(p: FootPrint): Box {
  const r = p.angle * Math.PI / 180; const c = Math.abs(Math.cos(r)); const s = Math.abs(Math.sin(r));
  const hw = (PRINT_W * c + PRINT_H * s) / 2; const hh = (PRINT_W * s + PRINT_H * c) / 2;
  return { x0: p.x - hw, y0: p.y - hh, x1: p.x + hw, y1: p.y + hh };
}

/** A print box, with WALK_WALL px about it, wholly inside the room's walls. */
function onFloor(b: Box, walls: readonly Point[]): boolean {
  const k = grow(b, WALK_WALL);
  const c = boxCorners(k);
  if (!c.every((p) => insidePolygon(p, walls))) return false;
  if (walls.some((p) => p.x > k.x0 && p.x < k.x1 && p.y > k.y0 && p.y < k.y1)) return false;
  return !walls.some((a, i) => segmentMeetsBox(a, walls[(i + 1) % walls.length]!, k));
}

/** A piece of the plan's furniture ink, as the floor box sees it: its bounding box, and for a closed outline (the kitchen's L counter) the outline itself. */
type PlanObstacle = { box: Box; outline?: Point[] };

function blocked(b: Box, o: PlanObstacle): boolean {
  const k = grow(b, WALK_FURNITURE);
  if (!meets(k, o.box)) return false;
  if (!o.outline) return true;
  const poly = o.outline; const c = boxCorners(k);
  return c.some((p) => insidePolygon(p, poly))
    || poly.some((p) => p.x > k.x0 && p.x < k.x1 && p.y > k.y0 && p.y < k.y1)
    || poly.some((a, i) => segmentMeetsBox(a, poly[(i + 1) % poly.length]!, k));
}

/** How much open floor stands about a print: its distance to the nearest wall, furniture or `avoid` box, up to WALK_ENOUGH. */
function openRoom(b: Box, walls: readonly Point[], blocks: readonly PlanObstacle[], others: readonly Box[]): number {
  let room = WALK_ENOUGH;
  for (const o of [...others, ...blocks.map((x) => x.box)]) room = Math.min(room, boxDistance(b, o));
  walls.forEach((a, i) => { room = Math.min(room, segmentBoxDistance(a, walls[(i + 1) % walls.length]!, b)); });
  return room;
}

/**
 * Every furniture stroke the plan inks on a floor (PLAN_INK, tone 'furniture'), in floor-box pixels,
 * stroke width included. The plan draws a piece from its own `translate() rotate()` group, so each
 * piece is found again in MAP_PLAN.furniture by that centre; the stairs and the landing are left
 * out, because they are walked on.
 */
function planObstacles(g: FloorGeometry, floor: 1 | 2): PlanObstacle[] {
  return planFurniture(floor).map(({ points, width, closed }) => {
    const pts = points.map((p) => canvasToFloor(g, p));
    const box = grow(hullOf(pts), width * g.s / 2);
    return closed ? { box, outline: pts } : { box };
  });
}
const WALKED_KINDS = new Set(['stairs', 'landing']);
/** Each door's swing as the plan inks it (a quarter arc about its hinge), as the box over the hinge and both ends, in plan-canvas pixels. */
const DOOR_SWINGS: Partial<Record<1 | 2, Box[]>> = {};
function planDoorSwings(floor: 1 | 2): Box[] {
  const cached = DOOR_SWINGS[floor];
  if (cached) return cached;
  const out = PLAN_INK[floor].flatMap((shape) => {
    const m = shape.d?.match(/^M([-\d.]+) ([-\d.]+)A([-\d.]+) [-\d.]+ [-\d.]+ (\d) (\d) ([-\d.]+) ([-\d.]+)$/);
    if (!m) return [];
    const [x1, y1, r, large, sweep, x2, y2] = m.slice(1).map(Number) as [number, number, number, number, number, number, number];
    // the centre, from the SVG arc's endpoint form (a circle, no rotation)
    const hx = (x1 - x2) / 2; const hy = (y1 - y2) / 2; const d2 = hx * hx + hy * hy;
    const k = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, (r * r - d2) / d2));
    const c = { x: k * hy + (x1 + x2) / 2, y: -k * hx + (y1 + y2) / 2 };
    return [hullOf([{ x: x1, y: y1 }, { x: x2, y: y2 }, c])];
  });
  DOOR_SWINGS[floor] = out;
  return out;
}

/** A room's north walls (the room lies south of them), each with WALK_LEDGE_M of floor south of it, in plan-canvas pixels. */
function northLedges(polygon: readonly Point[]): Box[] {
  const deep = WALK_LEDGE_M * MAP_PLAN.canvas.scale;
  return polygon.flatMap((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    if (Math.abs(a.y - b.y) > .5 || Math.abs(a.x - b.x) < 1) return [];
    if (!insidePolygon({ x: (a.x + b.x) / 2, y: a.y + 1 }, polygon)) return [];
    return [{ x0: Math.min(a.x, b.x), y0: a.y, x1: Math.max(a.x, b.x), y1: a.y + deep }];
  });
}

/** The furniture strokes in plan-canvas pixels, read from PLAN_INK once per floor. */
const PLAN_FURNITURE: Partial<Record<1 | 2, { points: Point[]; width: number; closed: boolean }[]>> = {};
function planFurniture(floor: 1 | 2) {
  const cached = PLAN_FURNITURE[floor];
  if (cached) return cached;
  const walked = (MAP_PLAN.furniture[floor] as readonly { kind: string; x: number; z: number }[])
    .filter((f) => WALKED_KINDS.has(f.kind))
    .map((f) => ({ x: (f.x - MAP_PLAN.canvas.minX) * MAP_PLAN.canvas.scale, y: (f.z - MAP_PLAN.canvas.minZ) * MAP_PLAN.canvas.scale }));
  const pieces = new Map<string, { points: Point[]; width: number; closed: boolean }[]>();
  for (const shape of PLAN_INK[floor]) {
    if (shape.tone !== 'furniture') continue;
    const at = shape.transform?.match(/^translate\(([-\d.]+) ([-\d.]+)\)/);
    if (at && walked.some((w) => Math.abs(w.x - Number(at[1])) < .05 && Math.abs(w.y - Number(at[2])) < .05)) continue;
    const place = svgTransform(shape.transform ?? '');
    const points = shapePoints(shape).map(place);
    if (!points.length) continue;
    const key = at?.[0] ?? `shape ${pieces.size}`;
    pieces.set(key, [...(pieces.get(key) ?? []), { points, width: shape.w, closed: shape.tag === 'path' && /z/i.test(shape.d ?? '') }]);
  }
  const out = [...pieces.values()].flatMap((shapes) => {
    if (shapes.some((s) => s.closed)) return shapes; // an L outline: its own arms say where it stands
    const box = hullOf(shapes.flatMap((s) => s.points));
    return [...shapes, { points: boxCorners(paintedFront(box)), width: 0, closed: false }];
  });
  PLAN_FURNITURE[floor] = out;
  return out;
}

/**
 * The painting the floor is traced from is drawn from a little south of straight down, so every
 * piece shows its front below its plan box: the master bath's vanity has its sinks under the
 * plan's box and its drawers below them, and the girls' beds, the washers and the study's archive
 * reach down the same way. A piece therefore also holds PAINTED_FRONT_M of floor south of its box,
 * across its own width. Plan-canvas pixels in and out.
 */
function paintedFront(p: Box): Box {
  return { x0: p.x0, y0: p.y1, x1: p.x1, y1: p.y1 + PAINTED_FRONT_M * MAP_PLAN.canvas.scale };
}
const PAINTED_FRONT_M = .9;

/** The points that bound one plan shape in its own coordinates (a path's every coordinate pair, its curve controls included). */
function shapePoints(s: PlanInkShape): Point[] {
  if (s.tag === 'rect') {
    const x = s.x ?? 0; const y = s.y ?? 0; const w = s.width ?? 0; const h = s.height ?? 0;
    return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  }
  if (s.tag === 'circle' || s.tag === 'ellipse') {
    const cx = s.cx ?? 0; const cy = s.cy ?? 0; const rx = s.tag === 'circle' ? s.r ?? 0 : s.rx ?? 0; const ry = s.tag === 'circle' ? s.r ?? 0 : s.ry ?? 0;
    return [{ x: cx - rx, y: cy - ry }, { x: cx + rx, y: cy - ry }, { x: cx + rx, y: cy + ry }, { x: cx - rx, y: cy + ry }];
  }
  const nums = (s.d ?? '').match(/-?\d*\.?\d+(?:e-?\d+)?/gi)?.map(Number) ?? [];
  const out: Point[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) out.push({ x: nums[i]!, y: nums[i + 1]! });
  return out;
}

/** An SVG transform list of translate() and rotate() (the only two the plan uses), as a point map. */
function svgTransform(list: string): (p: Point) => Point {
  const steps = [...list.matchAll(/(translate|rotate)\(([^)]*)\)/g)].map(([, op, args]) => {
    const n = args!.trim().split(/[\s,]+/).map(Number);
    if (op === 'translate') return (p: Point) => ({ x: p.x + (n[0] ?? 0), y: p.y + (n[1] ?? 0) });
    const r = (n[0] ?? 0) * Math.PI / 180; const cx = n[1] ?? 0; const cy = n[2] ?? 0;
    return (p: Point) => ({ x: cx + (p.x - cx) * Math.cos(r) - (p.y - cy) * Math.sin(r), y: cy + (p.x - cx) * Math.sin(r) + (p.y - cy) * Math.cos(r) });
  });
  return (p) => steps.reduceRight((q, f) => f(q), p);
}

function hullOf(ps: readonly Point[]): Box {
  return { x0: Math.min(...ps.map((p) => p.x)), y0: Math.min(...ps.map((p) => p.y)), x1: Math.max(...ps.map((p) => p.x)), y1: Math.max(...ps.map((p) => p.y)) };
}
function boxCorners(b: Box): Point[] {
  return [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
}
function insidePolygon(p: Point, poly: readonly Point[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!; const b = poly[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}
/** A segment passing through a box's inside (Liang-Barsky). */
function segmentMeetsBox(a: Point, b: Point, k: Box): boolean {
  let t0 = 0; let t1 = 1; const dx = b.x - a.x; const dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - k.x0], [dx, k.x1 - a.x], [-dy, a.y - k.y0], [dy, k.y1 - a.y]] as const) {
    if (p === 0) { if (q <= 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t1 - t0 > 1e-9;
}
function boxDistance(a: Box, b: Box): number {
  return Math.hypot(Math.max(0, b.x0 - a.x1, a.x0 - b.x1), Math.max(0, b.y0 - a.y1, a.y0 - b.y1));
}
function segmentBoxDistance(a: Point, b: Point, k: Box): number {
  if (segmentMeetsBox(a, b, k)) return 0;
  const toSegment = (p: Point) => {
    const l = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t = l ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l)) : 0;
    return Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y));
  };
  const point = (p: Point) => Math.hypot(Math.max(0, k.x0 - p.x, p.x - k.x1), Math.max(0, k.y0 - p.y, p.y - k.y1));
  return Math.min(...boxCorners(k).map(toSegment), point(a), point(b));
}

export type LabelSize = 'big' | 'mid' | 'small';
/**
 * Rendered sizes of the room names and their temperatures: small enough that the drawing reads
 * first (ISC-17; Alex, 2026-11-23: "The room names are way too big"). ISC-11 as amended that day
 * lets these two, and only these, go down to WALL_MAP_MIN_NAME_PX.
 */
export const LABEL_PX: Record<LabelSize, number> = { big: 17, mid: 16, small: 15 };
export const TEMP_PX = 15;
/** Every other word on a floor (a speaker's word, the dogs' word) keeps the wall's WALL_MAP_MIN_TEXT_PX. */
export const BADGE_PX = 20;
export const RIBBON_PX = 18;
export const MARK_WORD_PX = 18;
for (const px of [...Object.values(LABEL_PX), TEMP_PX]) {
  if (px < WALL_MAP_MIN_NAME_PX) throw new Error(`a room name under ${WALL_MAP_MIN_NAME_PX} px`);
}
for (const px of [BADGE_PX, RIBBON_PX, MARK_WORD_PX]) {
  if (px < WALL_MAP_MIN_TEXT_PX) throw new Error(`a Map text size under ${WALL_MAP_MIN_TEXT_PX} px`);
}
/** The children's rooms, written in their own hand; with the kids switch off no room is. */
const GIRLS_ROOMS = new Set(HOUSE_KIDS_ROOMS);

export type RoomLabel = {
  room: string;
  /** The words, line by line. */
  lines: string[];
  size: LabelSize;
  /** Mixed-case italic hand (the girls' rooms, and a room too tight for capitals). */
  hand: boolean;
  rotate: boolean;
  temp: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
};

/** A rough width of a label line in P052, for fitting only (the rig measures the real thing). */
export function estimateWidth(text: string, size: LabelSize, hand: boolean): number {
  const px = LABEL_PX[size];
  if (hand) return text.length * px * .54;
  const spacing = size === 'small' ? .08 : .14;
  return text.length * px * (.72 + spacing);
}

/** The largest hand that fits each room, at the spot that clears the most marks (the mockup's rule). */
export function roomLabels(rooms: readonly MapRoom[], g: FloorGeometry, avoid: readonly { x: number; y: number; r: number }[]): RoomLabel[] {
  return rooms.flatMap((room) => {
    const rect = roomRect(g, room.id);
    const plan = planRoom(g, room.id);
    if (!rect || !plan) return [];
    const girl = GIRLS_ROOMS.has(room.id) && !kidsOff();
    const temp = typeof room.temp === 'number' && Number.isFinite(room.temp) ? `${Math.round(room.temp)}°` : null;
    const configs: [LabelSize, 1 | 2, boolean, boolean][] = []; // size, lines, hand, rotate
    if (rect.w > 190 && rect.h > 120) configs.push(['big', 1, girl, false]);
    configs.push(['mid', 1, girl, false], ['small', 1, girl, false], ['small', 2, girl, false], ['small', 1, true, false],
      ['small', 1, girl, true], ['small', 1, true, true], ['small', 2, true, false]);
    const centre = canvasToFloor(g, plan.center);
    const fitting: { label: RoomLabel; score: number }[] = [];
    let last: { label: RoomLabel; score: number } | null = null;
    for (const [size, count, hand, rotate] of configs) {
      const text = hand ? room.label : room.label.toUpperCase();
      const words = text.split(' ');
      const lines = count === 2 && words.length > 1 ? [words[0]!, words.slice(1).join(' ')] : [text];
      const lineH = LABEL_PX[size] * 1.05;
      const w = Math.max(...lines.map((line) => estimateWidth(line, size, hand)), temp ? temp.length * TEMP_PX * .6 : 0);
      const h = lines.length * lineH + (temp ? TEMP_PX * 1.05 + 3 : 0);
      const [bw, bh] = rotate ? [h, w] : [w, h];
      const placed = placeLabel({ room: room.id, lines, size, hand, rotate, temp, x: 0, y: 0, w: bw, h: bh }, rect, centre, avoid);
      last = placed;
      if (bw <= rect.w - 10 && bh <= rect.h - 6) fitting.push(placed);
    }
    // the largest hand that fits and clears every mark; failing that, the fitting one that overlaps least
    const pick = fitting.find((f) => f.score < 50)
      ?? fitting.reduce<{ label: RoomLabel; score: number } | null>((best, f) => (!best || f.score < best.score ? f : best), null)
      ?? last!;
    const { label } = pick;
    return [{ ...label, x: round(label.x), y: round(label.y), w: round(label.w), h: round(label.h) }];
  });
}

/**
 * How far a room name's ribbon reaches past the layout's label box (RoomLabel w, h), in px, as
 * WallMapFloor.tsx and wall-map-floor.css draw it: the body's 2 px side padding plus an 8 px tail
 * each side (ISC-17: the ribbons shrank with the names), and its 1.5 px rule plus the tails' 3 px
 * drop below (8 kept, to spare). A mark keeps 28 px from the box, so its centre never sits under a
 * ribbon.
 */
export const RIBBON_REACH_X = 10;
export const RIBBON_REACH_Y = 8;

export type Box = { x0: number; y0: number; x1: number; y1: number };
export const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
/** A mark's drawn glyph (glyphs.tsx: 46 x 56 at most) around its centre. */
export const markBox = (m: Point): Box => ({ x0: m.x - 23, y0: m.y - 28, x1: m.x + 23, y1: m.y + 28 });
/**
 * The glyph each kind draws today (wall-map-floor.css: a candle's or a switch's .wmf-gl 26 x 32,
 * the eye 28 x 19, the gramophone's 40 px ring plus a speaker's no-wrap status word such as
 * `"out of reach"` beneath it): what prints, dogs, and moved names keep clear of.
 */
const GLYPH_BOX: Record<FloorMarkKind, { w: number; h: number }> = {
  lamp: { w: 26, h: 32 }, switch: { w: 26, h: 32 }, camera: { w: 28, h: 19 }, media: { w: 116, h: 60 },
  // like a speaker, a mark with a word under it
  lock: { w: 116, h: 60 }, garage: { w: 116, h: 60 }, fan: { w: 116, h: 60 }, climate: { w: 116, h: 60 },
};
export const glyphBox = (m: Point & { kind: FloorMarkKind }): Box => {
  const { w, h } = GLYPH_BOX[m.kind];
  return { x0: m.x - w / 2, y0: m.y - h / 2, x1: m.x + w / 2, y1: m.y + h / 2 };
};
export const labelBox = (l: RoomLabel): Box => ({ x0: l.x - l.w / 2, y0: l.y - l.h / 2, x1: l.x + l.w / 2, y1: l.y + l.h / 2 });

/**
 * Where a ribbon's two tails would lie on the floor (a rotated name turns its left tail to the
 * bottom and its right tail to the top), with 4 px to spare for the real width of the lettering.
 */
export function ribbonTailBoxes(l: RoomLabel): Record<'left' | 'right', Box> {
  const reach = RIBBON_REACH_X + 4; const drop = RIBBON_REACH_Y - 2 + 4;
  const { x0, y0, x1, y1 } = labelBox(l);
  if (l.rotate) {
    return {
      left: { x0: x0 - 4, y0: y1, x1: x1 + drop, y1: y1 + reach },
      right: { x0: x0 - 4, y0: y0 - reach, x1: x1 + drop, y1: y0 },
    };
  }
  return {
    left: { x0: x0 - reach, y0: y0 - 4, x1: x0, y1: y1 + drop },
    right: { x0: x1, y0: y0 - 4, x1: x1 + reach, y1: y1 + drop },
  };
}

/** Everything a name inks on the floor: its label box and both its tails, as one box. */
function inkBox(l: RoomLabel): Box {
  const body = labelBox(l); const { left, right } = ribbonTailBoxes(l);
  return {
    x0: Math.min(body.x0, left.x0, right.x0), y0: Math.min(body.y0, left.y0, right.y0),
    x1: Math.max(body.x1, left.x1, right.x1), y1: Math.max(body.y1, left.y1, right.y1),
  };
}
const grow = (b: Box, by: number): Box => ({ x0: b.x0 - by, y0: b.y0 - by, x1: b.x1 + by, y1: b.y1 + by });

/**
 * A room whose name still sits on one of the marks once clearLabels has stepped them aside (the
 * guest bath: four candles filling a room 65 px wide, with nowhere to step) has its name lettered
 * just outside its own walls instead (placeBeside). A candle is never moved off, or hidden, for a
 * name; a room with no such spot keeps its name where it was.
 */
export function nameBeside(labels: RoomLabel[], marks: readonly FloorMark[], g: FloorGeometry, others: readonly { x: number; y: number; r: number }[]): void {
  labels.forEach((label, i) => {
    if (!marks.some((m) => overlapsLabel(m, label))) return;
    const rect = roomRect(g, label.room);
    if (!rect) return;
    for (const [j, moved] of placeBeside(i, labels, rect, g, marks, others)) labels[j] = moved;
  });
}

/** What a name beside its room keeps clear of everything else it could touch, in px. */
const BESIDE_SPARE = 4;

/**
 * The nearest spot just outside a room's walls (above, then below, then either side, its middle
 * first) where everything the room's name inks (its ribbon, both tails and its temperature) keeps
 * BESIDE_SPARE clear of every mark's drawn glyph, the prints and the dogs, and the floor's edge.
 * Another room's name in the way may step to another spot inside its own room (placeLabel's spots,
 * nearest first) that keeps the same clearances; when it cannot, the spot is not taken. Returns
 * the names to change, by index: none when there is no such spot.
 */
function placeBeside(i: number, labels: readonly RoomLabel[], rect: Rect, g: FloorGeometry, marks: readonly FloorMark[], others: readonly { x: number; y: number; r: number }[]): [number, RoomLabel][] {
  const label = labels[i]!;
  const gap = BESIDE_SPARE;
  const fixed: Box[] = [
    ...marks.map((m) => markBox(m)),
    ...marks.map((m) => glyphBox(m)),
    ...others.map((o) => ({ x0: o.x - o.r, y0: o.y - o.r, x1: o.x + o.r, y1: o.y + o.r })),
  ];
  const clear = (l: RoomLabel, names: readonly RoomLabel[]) => {
    const ink = grow(inkBox(l), gap);
    if (ink.x0 < 0 || ink.y0 < 0 || ink.x1 > g.width || ink.y1 > g.height) return false;
    return !fixed.some((b) => meets(ink, b)) && !names.some((n) => meets(ink, inkBox(n)));
  };
  const at0 = inkBox({ ...label, x: 0, y: 0 });
  const along = [.5, .3, .7, .15, .85];
  const spots: Point[] = [
    ...along.map((f) => ({ x: rect.x + rect.w * f, y: rect.y - at0.y1 - gap })),
    ...along.map((f) => ({ x: rect.x + rect.w * f, y: rect.y + rect.h - at0.y0 + gap })),
    ...along.map((f) => ({ x: rect.x - at0.x1 - gap, y: rect.y + rect.h * f })),
    ...along.map((f) => ({ x: rect.x + rect.w - at0.x0 + gap, y: rect.y + rect.h * f })),
  ];
  for (const at of spots) {
    const spot = { ...label, x: round(at.x), y: round(at.y) };
    if (!clear(spot, [])) continue;
    const now = labels.map((l, j) => (j === i ? spot : l));
    const moves: [number, RoomLabel][] = [[i, spot]];
    let taken = true;
    for (let j = 0; j < now.length && taken; j += 1) {
      if (j === i || !meets(grow(inkBox(spot), gap), inkBox(now[j]!))) continue;
      const step = stepAside(now[j]!, g, (l) => clear(l, now.filter((_, k) => k !== j)));
      if (step) { now[j] = step; moves.push([j, step]); } else taken = false;
    }
    if (taken) return moves;
  }
  return [];
}

/** The nearest of placeLabel's spots inside a name's own room where `fits` holds, or null. */
function stepAside(label: RoomLabel, g: FloorGeometry, fits: (l: RoomLabel) => boolean): RoomLabel | null {
  const rect = roomRect(g, label.room);
  const plan = planRoom(g, label.room);
  if (!rect || !plan) return null;
  const centre = canvasToFloor(g, plan.center);
  for (const [dx, dy] of LABEL_OFFSETS) {
    const at = labelSpot(label, rect, centre, dx, dy);
    const spot = { ...label, x: round(at.x), y: round(at.y) };
    if (fits(spot)) return spot;
  }
  return null;
}

/** Where placeLabel tries a room's name, as fractions of the room from its centre, nearest first. */
const LABEL_OFFSETS: readonly (readonly [number, number])[] = [[0, 0], [0, -.28], [0, .28], [-.25, 0], [.25, 0], [0, -.38], [0, .38], [-.25, -.3], [.25, -.3], [-.25, .3], [.25, .3], [0, -.18], [0, .18],
  [-.4, 0], [.4, 0], [-.4, -.3], [.4, -.3], [-.4, .3], [.4, .3]];

/** One of those spots, held inside the room. */
function labelSpot(label: RoomLabel, rect: Rect, centre: Point, dx: number, dy: number): Point {
  const hw = label.w / 2; const hh = label.h / 2;
  return {
    x: clamp(centre.x + dx * rect.w, rect.x + hw + 4, rect.x + rect.w - hw - 4),
    y: clamp(centre.y + dy * rect.h, rect.y + hh + 2, rect.y + rect.h - hh - 2),
  };
}

function placeLabel(label: RoomLabel, rect: Rect, centre: Point, avoid: readonly { x: number; y: number; r: number }[]): { label: RoomLabel; score: number } {
  const hw = label.w / 2; const hh = label.h / 2;
  let best = centre; let bestScore = Infinity;
  for (const [dx, dy] of LABEL_OFFSETS) {
    const { x: cx, y: cy } = labelSpot(label, rect, centre, dx, dy);
    let score = Math.abs(dx) + Math.abs(dy);
    for (const o of avoid) {
      const ox = hw + o.r - Math.abs(o.x - cx); const oy = hh + o.r - Math.abs(o.y - cy);
      if (ox > 0 && oy > 0) score += 50 + ox * oy;
    }
    if (score < bestScore) { bestScore = score; best = { x: cx, y: cy }; }
  }
  return { label: { ...label, x: best.x, y: best.y }, score: bestScore };
}

// ------------------------------------------------------------------------ the dogs

export type DogSpot = { room: string; roomLabel: string; floor: 1 | 2; x: number; y: number; mode: 'awake' | 'resting' | 'den'; awake: boolean };

/**
 * Where the house says the dogs are on this floor ('den' is the living-room den, today's rule),
 * resting or awake. This is only where they are going: WallMapDogs.tsx draws how they get there.
 */
export function dogSpot(state: MapPanelBlock, floor: 1 | 2, g: FloorGeometry, avoid: readonly Box[], touch: readonly Box[] = [], prefer: Point | null = null): DogSpot | null {
  const dogs = state.dogs as { room: string | null; mode: 'awake' | 'resting' | 'den' } | undefined;
  if (!dogs) return null;
  const roomId = dogs.mode === 'den' ? HOUSE_DEN_ROOM : dogs.room;
  if (!roomId) return null;
  const room = state.floors.find((f) => f.floor === floor)?.rooms.find((r) => r.id === roomId);
  const rect = roomRect(g, roomId);
  if (!room || !rect || planRoom(g, roomId)?.floor !== floor) return null;
  // The dogs' glyph and the word ribbon under it are measured as boxes, not a point: with a candle
  // per lamp a room can be full of candles (ISC-16), and a candle must not stand on the ribbon.
  // What they draw (dogsDrawn) must touch none of `touch` (each mark's glyph, each name's ribbon);
  // among the spots where it touches none, the one whose wider berth keeps most clear of `avoid`
  // (each mark's whole button, each name) wins. A room with no such spot takes the one that
  // touches least. The old five spots first, then a finer grid, each kept inside the room's box
  // with the berth, then again with only what is drawn (a small room holds the dogs, not the berth).
  const fine = [.2, .35, .5, .65, .8].flatMap((fy) => [.2, .35, .5, .65, .8].map((fx) => [fx, fy]));
  const spots = [[.24, .3], [.76, .3], [.24, .72], [.76, .72], [.5, .5], ...fine];
  const within = (box: { w: number; top: number; bottom: number }) => spots.map(([fx, fy]) => ({
    x: clamp(rect.x + rect.w * fx!, rect.x + box.w / 2, rect.x + rect.w - box.w / 2),
    y: clamp(rect.y + rect.h * fy!, rect.y - box.top, rect.y + rect.h - box.bottom),
  }));
  const candidates = [
    ...(prefer ? [prefer] : []),
    ...within(DOGS_BOX), ...within({ w: DOGS_DRAWN.ribbon.w, top: DOGS_DRAWN.glyph.top, bottom: DOGS_DRAWN.ribbon.bottom }),
  ];
  const drawnGap = (c: Point) => dogsDrawn(c).reduce((min, b) => Math.min(min, ...touch.map((o) => boxGap(b, o))), Infinity);
  const score = (c: Point) => ({ clear: drawnGap(c) >= 0, drawn: drawnGap(c), berth: dogsClearance(c, avoid) });
  const better = (a: ReturnType<typeof score>, b: ReturnType<typeof score>) => (a.clear !== b.clear ? a.clear
    : a.clear ? a.berth > b.berth + 0.5 : a.drawn > b.drawn + 0.5);
  let best = candidates[0]!; let bestScore = score(best);
  for (const c of candidates.slice(1)) { const s = score(c); if (better(s, bestScore)) { best = c; bestScore = s; } }
  return { room: roomId, roomLabel: room.label, floor, x: round(best.x), y: round(best.y), mode: dogs.mode, awake: dogs.mode === 'awake' };
}

/**
 * The room the layout keeps for the dogs about their spot: 120 px wide, from 30 px above it to
 * 70 px below, the glyph and the ribbon under it as one berth (the review of 2026-11-23: two boxes
 * left the 6 px between them open, where the drawn ribbon starts). Since ISC-17 they are drawn
 * smaller inside it (wall-map-floor.css: a 72 x 36 glyph and the ribbon hung 22 px under the spot).
 */
const DOGS_BOX = { w: 120, top: -30, bottom: 70 } as const;
export function dogsBerth(c: Point): Box {
  return { x0: c.x - DOGS_BOX.w / 2, y0: c.y + DOGS_BOX.top, x1: c.x + DOGS_BOX.w / 2, y1: c.y + DOGS_BOX.bottom };
}
/**
 * What the dogs draw about their spot (wall-map-floor.css): the 72 x 36 glyph on it, and the word
 * ribbon from 22 px under it, about 28 px tall, its words at most about 94 px wide, held to 104.
 */
export const DOGS_DRAWN = { glyph: { w: 72, top: -18, bottom: 18 }, ribbon: { w: 104, top: 22, bottom: 52 } } as const;
export function dogsDrawn(c: Point): Box[] {
  return [DOGS_DRAWN.glyph, DOGS_DRAWN.ribbon].map((b) => ({ x0: c.x - b.w / 2, y0: c.y + b.top, x1: c.x + b.w / 2, y1: c.y + b.bottom }));
}
/** How far apart two boxes are, along the axis that parts them most; under 0 by how deep they overlap. */
function boxGap(a: Box, b: Box): number {
  return Math.max(b.x0 - a.x1, a.x0 - b.x1, b.y0 - a.y1, a.y0 - b.y1);
}
/** How near the nearest box comes to the dogs' berth at `c`. */
function dogsClearance(c: Point, others: readonly Box[]): number {
  const berth = dogsBerth(c);
  return others.reduce((min, o) => Math.min(min, boxGap(berth, o)), Infinity);
}
/** A mark's whole 64 px button, which the dogs keep off. */
const buttonBox = (m: Point, gap = WALL_MAP_MIN_MARK_GAP): Box => ({ x0: m.x - gap / 2, y0: m.y - gap / 2, x1: m.x + gap / 2, y1: m.y + gap / 2 });

// ------------------------------------------------------------------------ the whole floor

export type FloorLayout = {
  geometry: FloorGeometry;
  marks: FloorMark[];
  skipped: SkippedDevice[];
  tooClose: { a: string; b: string; px: number }[];
  prints: RoomPrints[];
  dogs: DogSpot | null;
  /** The dogs' real target across both floors (null only when unplaced), so floor-transfer state coordinates across floors. */
  dogsTarget: DogSpot | null;
  labels: RoomLabel[];
};

export function layoutFloor(state: MapPanelBlock, floor: 1 | 2, width: number, height: number, turn: FloorOrientation = 'upright'): FloorLayout {
  const uploaded = uploadedRooms(state);
  const geometry = { ...floorGeometry(width, height, turn), ...(uploaded ? { rooms: uploaded } : {}) };
  const rooms = state.floors.find((f) => f.floor === floor)?.rooms ?? [];
  const { marks, skipped } = floorMarks(state, floor, geometry);
  // Where the dogs would lie among the spaced marks, so the names and the prints leave them room,
  // and a mark stepping off a name never steps onto them.
  const first = dogSpot(state, floor, geometry, marks.map((m) => buttonBox(m)), marks.map((m) => markBox(m)));
  const firstBerth = first ? dogsBerth(first) : null;
  const firstPrints = roomFootprints(rooms, geometry, [...marks.map((m) => glyphBox(m)), ...(firstBerth ? [firstBerth] : [])]);
  const others = [
    ...firstPrints.flatMap((r) => r.prints.map((p) => ({ x: p.x, y: p.y, r: 10 }))),
    // the glyph, and the ribbon's whole width under it
    ...(first ? [{ x: first.x, y: first.y, r: 40 }, { x: first.x - 26, y: first.y + 37, r: 26 }, { x: first.x + 26, y: first.y + 37, r: 26 }] : []),
  ];
  const labels = roomLabels(rooms, geometry, [...marks.map((m) => ({ x: m.x, y: m.y, r: 30 })), ...others]);
  // A lone candle held at its exact Keeper spot (no neighbour crowding it) must never be moved
  // off by the name-clearing pass; `nameBeside` steps the room name aside instead.
  const loneCandles = marks.map((m, i) => (
    m.kind === 'lamp'
    && m.x === m.x0
    && m.y === m.y0
    && marks.every((o, j) => j === i || Math.hypot(o.x - m.x, o.y - m.y) >= WALL_MAP_MIN_MARK_GAP)
  ));
  clearLabels(marks, labels, geometry, WALL_MAP_MIN_MARK_GAP, firstBerth ? [firstBerth] : [], loneCandles);
  // after clearLabels, so a name only leaves its room when no mark could step off it
  nameBeside(labels, marks, geometry, others);
  // The dogs last (review, 2026-11-23): every mark has stopped moving and every name is placed, so
  // what they draw touches no mark's glyph and no name's ribbon, their berth kept as clear as the
  // room allows of each whole button; the spot the names left room for is tried first. A name
  // they still touch steps aside inside its own room where it can. Then the prints, clear of all.
  const glyphs = marks.map((m) => glyphBox(m));
  const dogs = dogSpot(state, floor, geometry, [...marks.map((m) => buttonBox(m)), ...labels.map(inkBox)], [...glyphs, ...labels.map(inkBox)], first);
  const otherFloor = floor === 1 ? 2 : 1;
  const dogsTarget = dogs ?? dogSpot(state, otherFloor, geometry, []);
  if (dogs) {
    const drawn = dogsDrawn(dogs);
    labels.forEach((label, i) => {
      if (!drawn.some((b) => meets(b, inkBox(label)))) return;
      const step = stepAside(label, geometry, (l) => !drawn.some((b) => meets(b, inkBox(l)))
        && !marks.some((m) => meets(markBox(m), inkBox(l)) || overlapsLabel(m, l))
        && !labels.some((o, j) => j !== i && meets(inkBox(o), inkBox(l))));
      if (step) labels[i] = step;
    });
  }
  const names = labels.map((l) => inkBox(l));
  const prints = roomFootprints(rooms, geometry, [...glyphs, ...(dogs ? dogsDrawn(dogs) : []), ...names], dogs ? [dogsBerth(dogs)] : []);
  return {
    geometry,
    marks,
    skipped,
    tooClose: closePairs(marks.map((m) => ({ key: m.key, x: m.x, y: m.y, word: markWordClearance(m), glyph: MARK_GLYPH_CLEARANCE[m.kind] })), WALL_MAP_MIN_MARK_GAP),
    prints,
    dogs,
    dogsTarget,
    labels,
  };
}

const MARK_R = 28;
const overlapsLabel = (p: Point, label: RoomLabel, r = MARK_R) =>
  Math.abs(p.x - label.x) < label.w / 2 + r && Math.abs(p.y - label.y) < label.h / 2 + r;

/**
 * A mark that would sit on its room's name steps off it, the least distance that works (the
 * mockup nudged the pantry candle the same way), staying in its room, never coming closer than
 * the gap to another mark, and never drawing its glyph on a `taken` box (the dogs' berth). A room
 * too small for both keeps the overlap. Marks flagged in `keep` (lone candles held at their
 * Keeper spot inside `layoutFloor`) stay put so `nameBeside` moves the room name instead.
 */
export function clearLabels(marks: FloorMark[], labels: readonly RoomLabel[], g: FloorGeometry, gap = WALL_MAP_MIN_MARK_GAP, taken: readonly Box[] = [], keep?: readonly boolean[]): void {
  const bounds = inset({ x: 0, y: 0, w: g.width, h: g.height }, gap / 2)!;
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-.7, -.7], [.7, -.7], [-.7, .7], [.7, .7]];
  const clearances = marks.map((m) => ({ word: markWordClearance(m), glyph: MARK_GLYPH_CLEARANCE[m.kind] }));
  marks.forEach((mark, i) => {
    if (keep?.[i] || !labels.some((label) => overlapsLabel(mark, label))) return;
    const room = inset(roomRect(g, mark.room), 4);
    for (let step = 6; step <= 84; step += 6) {
      for (const [dx, dy] of dirs) {
        // rounded first, so the gap below is checked exactly where the mark will be drawn
        const p = { x: round(mark.x + dx! * step), y: round(mark.y + dy! * step) };
        const inside = (r: Rect | null) => !r || (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
        if (!inside(bounds) || !inside(room)) continue;
        if (labels.some((label) => overlapsLabel(p, label))) continue;
        if (taken.some((box) => meets(markBox(p), box))) continue;
        if (marks.some((other, j) => j !== i && (Math.hypot(other.x - p.x, other.y - p.y) < gap || markBoxOverlap(p, clearances[i]!, other, clearances[j]!) !== null))) continue;
        mark.x = p.x; mark.y = p.y;
        return;
      }
    }
  });
}

// ------------------------------------------------------------------------ helpers

function inset(rect: Rect | null, by: number): Rect | null {
  if (!rect) return null;
  const w = Math.max(0, rect.w - by * 2); const h = Math.max(0, rect.h - by * 2);
  return { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h };
}
function clampInto(p: Point, rect: Rect | null): Point {
  if (!rect) return { ...p };
  return { x: clamp(p.x, rect.x, rect.x + rect.w), y: clamp(p.y, rect.y, rect.y + rect.h) };
}
function clamp(v: number, lo: number, hi: number) { return hi < lo ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi); }
function round(v: number) { return Math.round(v * 10) / 10; }
