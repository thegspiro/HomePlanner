/** Room-name text boxes on the Map screen's SVG label layer, in plan canvas
 * pixels, from the rendered FloorPlan markup and the real app.css cascade. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { FloorPlan } from '../client/src/screens/Map.tsx';
import { MAP_PLAN } from '../server/modules/map/plan.ts';
import { ROOMS } from '../server/modules/map/rooms.ts';
import { ROOM_ART } from '../server/modules/map/roomart.ts';

type Point = { x: number; y: number };
const root = join(import.meta.dir, '..');

// Advance widths in em, measured 2026-09-29 in headless Chrome (canvas
// measureText at 1000px) on the macOS system fonts. Each entry is the widest
// of the stack's installed fonts, so a label's sum is an upper bound on its
// kerned width; it was checked against 31 whole-label measurements.
// Display labels: Iowan Old Style, Palatino, Georgia (text-transform: uppercase).
const DISPLAY_EM: Record<string, number> = {
  A: .778, B: .654, C: .709, D: .781, E: .654, F: .6, G: .764, H: .833, I: .39,
  J: .518, K: .727, L: .611, M: .946, N: .832, O: .802, P: .61, Q: .802, R: .704,
  S: .562, T: .631, U: .788, V: .723, W: 1.038, X: .711, Y: .667, Z: .667, ' ': .278,
};
// Scribbles: Bradley Hand, Chalkboard SE, Marker Felt (written as-is).
const HAND_EM: Record<string, number> = {
  A: .727, B: .685, C: .629, D: .646, E: .621, F: .565, G: .749, H: .758, I: .444,
  J: .551, K: .755, L: .637, M: .93, N: .781, O: .726, P: .58, Q: .761, R: .762,
  S: .743, T: .612, U: .737, V: .654, W: .988, X: .656, Y: .681, Z: .907,
  a: .536, b: .56, c: .493, d: .567, e: .526, f: .433, g: .6, h: .544, i: .328,
  j: .388, k: .626, l: .327, m: .901, n: .67, o: .488, p: .529, q: .603, r: .438,
  s: .454, t: .458, u: .618, v: .494, w: .721, x: .557, y: .661, z: .556, ' ': .383,
};
// Measured ink extents of the same fonts: display caps reach .46em above and
// .29em below a middle baseline (boxed at +/-.5em); hand scribbles reach .831em
// above and .399em below their alphabetic baseline, with .062em left bearing.
const DISPLAY_HALF_HEIGHT = .5;
const HAND_ASCENT = .85, HAND_DESCENT = .4, HAND_LEFT = .07;

/** Upper-bound advance of a printed name in em, without letter spacing. */
export function textWidthEm(text: string, scribble: boolean): number {
  const em = scribble ? HAND_EM : DISPLAY_EM;
  return [...(scribble ? text : text.toUpperCase())].reduce((sum, char) => {
    const width = em[char];
    if (width === undefined) throw new Error(`Unmeasured glyph "${char}" in "${text}"`);
    return sum + width;
  }, 0);
}

type CssRule = { selectors: string[]; maxWidth: number | null; media: string | null; decls: Record<string, string> };

export function cssRules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  const block = (from: number) => {
    let depth = 0;
    for (let i = from; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) return i;
    }
    throw new Error('Unbalanced app.css');
  };
  const walk = (start: number, end: number, media: string | null) => {
    let at = start;
    while (at < end) {
      const open = text.indexOf('{', at);
      if (open < 0 || open >= end) break;
      const prelude = text.slice(at, open).trim();
      const close = block(open);
      if (prelude.startsWith('@media')) walk(open + 1, close, prelude);
      else if (!prelude.startsWith('@')) {
        const decls = Object.fromEntries(text.slice(open + 1, close).split(';')
          .map((decl) => decl.split(':')).filter((pair) => pair.length >= 2)
          .map(([name, ...value]) => [name!.trim(), value.join(':').trim()]));
        const max = media?.match(/^@media\s*\(max-width:\s*(\d+)px\)$/);
        rules.push({ selectors: prelude.split(',').map((s) => s.trim()), media,
          maxWidth: max ? Number(max[1]) : null, decls });
      }
      at = close + 1;
    }
  };
  walk(0, text.length, null);
  return rules;
}

const LABEL_PROPS = ['font-size', 'letter-spacing', 'stroke-width'] as const;
type LabelStyle = Record<(typeof LABEL_PROPS)[number], number>;

/** Single-class selectors only; anything that could out-rank them for these
 * properties on the SVG layer is refused instead of silently ignored. */
export function labelStyles(css: string, classes: readonly string[]) {
  const rules = cssRules(css);
  const relevant = rules.filter((rule) => rule.selectors.some((selector) => {
    const parts = selector.match(/^(\.[\w-]+)+$/) ? selector.slice(1).split('.') : null;
    return parts?.some((part) => classes.includes(part));
  }) && LABEL_PROPS.some((prop) => prop in rule.decls));
  for (const rule of relevant) {
    if (rule.media && rule.maxWidth === null) throw new Error(`Unsupported label media: ${rule.media}`);
    for (const selector of rule.selectors) {
      const parts = selector.slice(1).split('.');
      if (parts.length > 1 && parts.every((part) => classes.includes(part)))
        throw new Error(`Compound label selector sets a size: ${selector}`);
    }
  }
  const widths = [...new Set(relevant.map((rule) => rule.maxWidth).filter((w): w is number => w !== null))];
  const viewports = [Infinity, ...widths.sort((a, b) => b - a)];
  return viewports.map((viewport) => {
    const style: Partial<Record<string, string>> = {};
    for (const rule of relevant) {
      if (rule.maxWidth !== null && viewport > rule.maxWidth) continue;
      if (!rule.selectors.some((selector) => /^\.[\w-]+$/.test(selector) && classes.includes(selector.slice(1)))) continue;
      for (const prop of LABEL_PROPS) if (rule.decls[prop]) style[prop] = rule.decls[prop];
    }
    const size = Number(style['font-size']?.match(/^([\d.]+)px$/)?.[1]);
    const length = (value: string | undefined) => {
      const match = value?.match(/^(-?[\d.]+)(px|em)$/);
      if (!match) return 0;
      return Number(match[1]) * (match[2] === 'em' ? size : 1);
    };
    if (!Number.isFinite(size) || size <= 0) throw new Error(`No font size for ${classes.join('.')}`);
    return { viewport, style: { 'font-size': size, 'letter-spacing': length(style['letter-spacing']),
      'stroke-width': length(style['stroke-width']) } as LabelStyle };
  });
}

export type LabelBox = {
  floor: 1 | 2; room: string | null; text: string; kind: 'room' | 'scribble'; viewport: number;
  fontSize: number; corners: Point[]; center: Point; width: number; height: number;
};

export type LabelSpec = {
  floor: 1 | 2; room: string | null; classes: readonly string[];
  lines: readonly { dy: number; text: string }[]; x: number; y: number; angle: number;
};

/** One printed name's box at every viewport the label CSS distinguishes. */
export function labelBox(spec: LabelSpec, css: string): LabelBox[] {
  const { floor, room, classes, lines, x, y, angle } = spec;
  const scribble = classes.includes('map-scribble');
  const text = lines.map((line) => line.text).join(' ');
  return labelStyles(css, classes).map(({ viewport, style }) => {
    const size = style['font-size'], halo = style['stroke-width'] / 2;
    const advance = (line: string) => textWidthEm(line, scribble) * size + [...line].length * style['letter-spacing'];
    const width = Math.max(...lines.map((line) => advance(line.text)));
    let left: number, right: number, top: number, bottom: number;
    if (scribble) {
      left = -HAND_LEFT * size; right = width;
      top = -HAND_ASCENT * size; bottom = HAND_DESCENT * size;
    } else {
      let offset = 0;
      const centers = lines.map((line) => (offset += line.dy * size));
      left = -width / 2; right = width / 2;
      top = Math.min(...centers) - DISPLAY_HALF_HEIGHT * size;
      bottom = Math.max(...centers) + DISPLAY_HALF_HEIGHT * size;
    }
    left -= halo; right += halo; top -= halo; bottom += halo;
    const radians = angle * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians);
    const turn = (dx: number, dy: number) => ({ x: x + dx * cos - dy * sin, y: y + dx * sin + dy * cos });
    return { floor, room, text, kind: scribble ? 'scribble' as const : 'room' as const, viewport, fontSize: size,
      corners: [turn(left, top), turn(right, top), turn(right, bottom), turn(left, bottom)],
      center: turn((left + right) / 2, (top + bottom) / 2), width: right - left, height: bottom - top };
  });
}

const decode = (value: string) => value.replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

/** Everything the Map screen's SVG label layer prints. Room names are the
 * painted-floor labels plus the two scribbles that name Entry and the hallway
 * (which print no label); other scribbles name doors and things (room null). */
export function mapLabelBoxes(css = readFileSync(join(root, 'client/src/app.css'), 'utf8')): LabelBox[] {
  const boxes: LabelBox[] = [];
  for (const floor of [1, 2] as const) {
    const rooms = ROOMS.filter((room) => room.floor === floor);
    const html = renderToStaticMarkup(FloorPlan({
      floor: { floor, rooms: rooms.map(({ id, label, cx, cy }) => ({ id, label, cx, cy })), devices: [] } as never,
      dogs: { room: null, at: null, mode: 'den' } as never,
      floors: [] as never,
      roomArt: ROOM_ART as never,
      renderLabelsAsHtml: false,
      busyDevices: new Set<string>(),
      activeMediaId: null,
      snapshotEntityId: null,
    }));
    const layer = html.match(/<svg class="map-label-layer"[\s\S]*?<\/svg>/)?.[0];
    if (!layer) throw new Error(`No SVG label layer on floor ${floor}`);
    const texts = [...layer.matchAll(/<text class="([^"]+)" x="(-?[\d.]+)" y="(-?[\d.]+)"(?: transform="rotate\((-?[\d.]+) (-?[\d.]+) (-?[\d.]+)\)")?[^>]*>([\s\S]*?)<\/text>/g)];
    for (const match of texts) {
      const classes = match[1]!.split(' ');
      const tspans = [...match[7]!.matchAll(/<tspan[^>]*dy="(-?[\d.]+)em"[^>]*>([^<]*)<\/tspan>/g)];
      const lines = tspans.length
        ? tspans.map((tspan) => ({ dy: Number(tspan[1]), text: decode(tspan[2]!) }))
        : [{ dy: 0, text: decode(match[7]!) }];
      const text = lines.map((line) => line.text).join(' ');
      const scribble = classes.includes('map-scribble');
      let room: string | null;
      if (scribble) room = ({ entry: 'entry', hallway: 'hallway' } as Record<string, string>)[text] ?? null;
      else {
        const found = rooms.filter((candidate) => candidate.label.toLowerCase() === text.toLowerCase());
        if (found.length !== 1) throw new Error(`Floor ${floor} label "${text}" matches ${found.length} rooms`);
        room = found[0]!.id;
      }
      boxes.push(...labelBox({ floor, room, lines, classes, x: Number(match[2]), y: Number(match[3]),
        angle: Number(match[4] ?? 0) }, css));
    }
  }
  return boxes;
}

const toSegment = (p: Point, a: Point, b: Point) => {
  const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
};
export const pointInside = (p: Point, polygon: readonly Point[]) => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
};
const inBox = (p: Point, corners: readonly Point[]) => {
  const [a, b, , d] = corners as [Point, Point, Point, Point];
  const ux = b.x - a.x, uy = b.y - a.y, vx = d.x - a.x, vy = d.y - a.y;
  const u = ((p.x - a.x) * ux + (p.y - a.y) * uy) / (ux * ux + uy * uy);
  const v = ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy);
  return u >= 0 && u <= 1 && v >= 0 && v <= 1;
};
const perimeter = (corners: readonly Point[], step = 1) => corners.flatMap((a, i) => {
  const b = corners[(i + 1) % corners.length]!;
  const count = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
  return Array.from({ length: count }, (_, k) => ({ x: a.x + (b.x - a.x) * k / count, y: a.y + (b.y - a.y) * k / count }));
});

export type Segment = { id: string; a: Point; b: Point };
/** Drawn walls and railings of a floor's line plan, plus the stroke's half width. */
export function planWalls(floor: 1 | 2): { segments: Segment[]; halfWidth: number } {
  const svg = readFileSync(join(root, `client/public/map/plan/f${floor}.svg`), 'utf8');
  const segments = [...svg.matchAll(/<path data-(?:wall|rail-center)="([^"]+)" d="M(-?[\d.]+) (-?[\d.]+)L(-?[\d.]+) (-?[\d.]+)"\/>/g)]
    .map((m) => ({ id: m[1]!, a: { x: +m[2]!, y: +m[3]! }, b: { x: +m[4]!, y: +m[5]! } }));
  const stroke = svg.match(/<g fill="none" stroke="#2d2923" stroke-width="([\d.]+)"/);
  if (!stroke || segments.length === 0) throw new Error(`No drawn walls on floor ${floor}`);
  return { segments, halfWidth: Number(stroke[1]) / 2 };
}

/** Where a label box leaves its room polygon or comes within `clear` px of a
 * room edge or a drawn wall/railing. An empty list means it sits clear. */
export function labelProblems(box: LabelBox, clear: number, walls: Segment[]): string[] {
  if (!box.room) throw new Error(`"${box.text}" names no room`);
  const polygon = MAP_PLAN.rooms[box.room as keyof typeof MAP_PLAN.rooms].polygon;
  const problems = new Set<string>();
  const edges = polygon.map((a, i) => ({ id: 'room edge', a, b: polygon[(i + 1) % polygon.length]! }));
  for (const p of perimeter(box.corners)) {
    if (!pointInside(p, polygon)) problems.add('outside its room');
    for (const edge of edges) if (toSegment(p, edge.a, edge.b) < clear) problems.add('on a room edge');
    for (const wall of walls) if (toSegment(p, wall.a, wall.b) < clear) problems.add(`on wall ${wall.id}`);
  }
  for (const vertex of polygon) if (inBox(vertex, box.corners)) problems.add('covers a room corner');
  for (const wall of walls) for (const p of perimeter([wall.a, wall.b], 1))
    if (inBox(p, box.corners)) problems.add(`covers wall ${wall.id}`);
  return [...problems];
}

type Footprint = { id: string; kind: string; x: number; z: number; w: number; d: number; yaw?: number;
  westWidth?: number; southDepth?: number };
/** Inside a footprint; L-shaped pieces (pantry shelves, the kitchen counter)
 * cover only their west and south legs, not their whole bounding box. */
export function onFurniture(floor: 1 | 2, item: Footprint, x: number, z: number): boolean {
  const angle = (floor === 1 ? item.yaw ?? 0 : 0) * Math.PI / 180;
  const dx = x - item.x, dz = z - item.z;
  const localX = dx * Math.cos(angle) - dz * Math.sin(angle);
  const localZ = dx * Math.sin(angle) + dz * Math.cos(angle);
  if (Math.abs(localX) > item.w / 2 || Math.abs(localZ) > item.d / 2) return false;
  if (item.westWidth === undefined || item.southDepth === undefined) return true;
  return localX <= -item.w / 2 + item.westWidth || localZ >= item.d / 2 - item.southDepth;
}
/** Furniture whose footprint the label box covers (open floor check). */
export function furnitureUnder(box: LabelBox): string[] {
  const { scale, minX, minZ } = MAP_PLAN.canvas;
  const hits = new Set<string>();
  const items = MAP_PLAN.furniture[box.floor] as readonly Footprint[];
  const [a, b, , d] = box.corners as [Point, Point, Point, Point];
  for (let i = 0; i <= 24; i++) for (let j = 0; j <= 8; j++) {
    const p = { x: a.x + (b.x - a.x) * i / 24 + (d.x - a.x) * j / 8, y: a.y + (b.y - a.y) * i / 24 + (d.y - a.y) * j / 8 };
    const world = { x: p.x / scale + minX, z: p.y / scale + minZ };
    for (const item of items) if (onFurniture(box.floor, item, world.x, world.z)) hits.add(item.id);
  }
  return [...hits];
}
