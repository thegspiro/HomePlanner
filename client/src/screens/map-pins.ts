import { MAP_PLAN } from '../../../server/modules/map/plan.ts';

export type MapPinInput = {
  id: string;
  x: number;
  y: number;
  interactive: boolean;
  box?: { left: number; top: number; right: number; bottom: number };
};

export type MapPinGap = {
  x: number;
  y: number;
};

export type MapPinOffset = {
  x: number;
  y: number;
};

export type MapPinBounds = {
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  targetSize?: number;
};

/** Preserve saved centres; only real overlaps may nudge within their room. */
export function fitMapPins(pins: readonly MapPinInput[], bounds: MapPinBounds): Map<string, MapPinOffset> | null {
  const offsets = new Map<string, MapPinOffset>();
  const placed: { x: number; y: number }[] = [];
  const targetSize = Math.max(44, bounds.targetSize ?? 44);
  if (![bounds.width, bounds.height, bounds.left, bounds.top, bounds.right, bounds.bottom, targetSize].every(Number.isFinite)
    || bounds.width <= 0 || bounds.height <= 0) return null;
  if (bounds.right - bounds.left < targetSize || bounds.bottom - bounds.top < targetSize) return null;
  type Point = { x: number; y: number };
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  // A pin without finite coordinates has no saved spot; it must not block every nudge.
  const inputs = pins.filter((p) => p.interactive && Number.isFinite(p.x) && Number.isFinite(p.y)).map((pin) => ({
    pin, origin: { x: pin.x * bounds.width / 100, y: pin.y * bounds.height / 100 },
  })).sort((a, b) => a.pin.x - b.pin.x || a.pin.y - b.pin.y
    || (a.pin.id < b.pin.id ? -1 : a.pin.id > b.pin.id ? 1 : 0));
  const isolated = inputs.filter((a) => !inputs.some((b) => a !== b && distance(a.origin, b.origin) < targetSize));
  const isolatedSet = new Set(isolated);
  const epsilon = 1e-7;
  for (const { pin, origin } of [...isolated, ...inputs.filter((p) => !isolatedSet.has(p))]) {
    let point = origin;
    if (placed.some((other) => distance(origin, other) < targetSize)) {
      const left = Math.max(bounds.left, pin.box ? pin.box.left * bounds.width / 100 : bounds.left);
      const right = Math.min(bounds.right, pin.box ? pin.box.right * bounds.width / 100 : bounds.right);
      const top = Math.max(bounds.top, pin.box ? pin.box.top * bounds.height / 100 : bounds.top);
      const bottom = Math.min(bounds.bottom, pin.box ? pin.box.bottom * bounds.height / 100 : bounds.bottom);
      const candidates: Point[] = [];
      const clampX = (x: number) => Math.max(left, Math.min(right, x));
      const clampY = (y: number) => Math.max(top, Math.min(bottom, y));
      for (const x of [left, right]) candidates.push({ x, y: clampY(origin.y) });
      for (const y of [top, bottom]) candidates.push({ x: clampX(origin.x), y });
      for (const x of [left, right]) for (const y of [top, bottom]) candidates.push({ x, y });
      // A nearest clear point is on a circle or box edge: its nearest radial
      // point, an edge projection, or an intersection of those boundaries.
      for (const [index, other] of placed.entries()) {
        const d = distance(origin, other);
        if (d > 0) candidates.push({
          x: other.x + (origin.x - other.x) * targetSize / d,
          y: other.y + (origin.y - other.y) * targetSize / d,
        });
        else for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
          candidates.push({ x: other.x + dx! * targetSize, y: other.y + dy! * targetSize });
        }
        for (const x of [left, right]) {
          const h2 = targetSize ** 2 - (x - other.x) ** 2;
          if (h2 >= 0) for (const sign of [-1, 1]) candidates.push({ x, y: other.y + sign * Math.sqrt(h2) });
        }
        for (const y of [top, bottom]) {
          const h2 = targetSize ** 2 - (y - other.y) ** 2;
          if (h2 >= 0) for (const sign of [-1, 1]) candidates.push({ x: other.x + sign * Math.sqrt(h2), y });
        }
        for (const second of placed.slice(index + 1)) {
          const gap = distance(other, second);
          if (gap === 0 || gap > 2 * targetSize) continue;
          const h = Math.sqrt(Math.max(0, targetSize ** 2 - (gap / 2) ** 2));
          for (const sign of [-1, 1]) candidates.push({
            x: (other.x + second.x) / 2 + sign * (second.y - other.y) / gap * h,
            y: (other.y + second.y) / 2 - sign * (second.x - other.x) / gap * h,
          });
        }
      }
      const free = candidates.filter((p) => left <= right && top <= bottom
        && p.x >= left - epsilon && p.x <= right + epsilon && p.y >= top - epsilon && p.y <= bottom + epsilon
        && distance(p, origin) <= targetSize + epsilon
        && placed.every((other) => distance(p, other) >= targetSize - epsilon))
        .sort((a, b) => distance(a, origin) - distance(b, origin) || b.x - a.x || b.y - a.y)[0];
      if (free) point = free;
    }
    placed.push(point);
    offsets.set(pin.id, { x: point.x - origin.x, y: point.y - origin.y });
  }
  return offsets;
}

export const MAP_PIN_FAN_RADIUS = 24;

// The 44px touch target at the nominal 610px floor and 830px room widths.
// Height follows the generated canvas or each room's own crop aspect.
export const MAP_FLOOR_PIN_GAP: MapPinGap = {
  x: 44 / 610 * 100,
  y: 44 / (610 * MAP_PLAN.canvas.height / MAP_PLAN.canvas.width) * 100,
};
export function roomPinGap(crop: { w: number; h: number }): MapPinGap {
  return { x: 44 / 830 * 100, y: 44 / (830 * crop.h / crop.w) * 100 };
}

function pinsCollide(a: MapPinInput, b: MapPinInput, gap: MapPinGap): boolean {
  const dx = (a.x - b.x) / gap.x;
  const dy = (a.y - b.y) / gap.y;
  return dx ** 2 + dy ** 2 < 1;
}

function roundToTwo(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function fanMapPins(
  pins: readonly MapPinInput[],
  gap: MapPinGap,
  radius = MAP_PIN_FAN_RADIUS,
): Map<string, MapPinOffset> {
  const candidates = pins
    .filter((pin) => pin.interactive)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const remaining = new Set(candidates.map((_, index) => index));
  const offsets = new Map<string, MapPinOffset>();

  for (let start = 0; start < candidates.length; start += 1) {
    if (!remaining.delete(start)) continue;

    const members: MapPinInput[] = [];
    const pending = [start];
    while (pending.length > 0) {
      const current = pending.pop()!;
      members.push(candidates[current]!);

      for (const other of remaining) {
        if (!pinsCollide(candidates[current]!, candidates[other]!, gap)) continue;
        remaining.delete(other);
        pending.push(other);
      }
    }

    if (members.length < 2) continue;
    // Order by POSITION, then id: the leftmost pin takes the leftward slot
    // (theta = pi), so a pair fans AWAY from each other instead of by id
    // order. Found on live 2026-08-24: the Living Room TV light sits to the
    // right of the Apple TV, and id order ('light' < 'media') pushed the light
    // left INTO the TV, leaving a 6px overlap.
    members.sort((a, b) => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    // A 24px radius clears a pair (48px apart) but not a ring of three or
    // more: adjacent members of an n-ring sit 2R*sin(pi/n) apart, so the
    // radius grows until that chord clears the 44px touch floor.
    const chord = 2 * Math.sin(Math.PI / members.length);
    const fanRadius = members.length > 2 ? Math.max(radius, Math.ceil(44 / chord) + 1) : radius;

    for (const [index, member] of members.entries()) {
      const theta = Math.PI + (2 * Math.PI * index) / members.length;
      offsets.set(member.id, {
        x: roundToTwo(fanRadius * Math.cos(theta)),
        y: roundToTwo(fanRadius * Math.sin(theta)),
      });
    }
  }

  return offsets;
}
