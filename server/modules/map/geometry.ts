export type MapPoint = { x: number; y: number };

export function pointInPolygon(point: MapPoint, polygon: readonly MapPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Closest boundary point, nudged into the room so a pin cannot sit on a wall. */
export function clampToPolygon(point: MapPoint, polygon: readonly MapPoint[], center: MapPoint): MapPoint {
  if (pointInPolygon(point, polygon)) return point;
  let best = center, distance = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)));
    const candidate = { x: a.x + t * dx, y: a.y + t * dy };
    const d = (point.x - candidate.x) ** 2 + (point.y - candidate.y) ** 2;
    if (d < distance) { distance = d; best = candidate; }
  }
  // The room center is generated inside the polygon. Binary-search the
  // boundary-to-center segment, then step another pixel inward.
  let lo = 0, hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    const probe = { x: best.x + (center.x - best.x) * mid, y: best.y + (center.y - best.y) * mid };
    if (pointInPolygon(probe, polygon)) hi = mid;
    else lo = mid;
  }
  const t = Math.min(1, hi + 1 / Math.max(1, Math.hypot(center.x - best.x, center.y - best.y)));
  const clamped = { x: best.x + (center.x - best.x) * t, y: best.y + (center.y - best.y) * t };
  return pointInPolygon(clamped, polygon) ? clamped : center;
}
