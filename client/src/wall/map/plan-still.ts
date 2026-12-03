/**
 * The plan's still layer (run ISA burrow-wall-map ISC-22; Alex, 2026-11-23: "it is slow to open and
 * it's not smooth"). The wall's Pi took about 0.4 s to build all 608 plan strokes and drew the
 * draw-in near 20 fps inking each of them. Only the house's walls and windows ink in stroke by
 * stroke now; the furniture's hair lines and the stair rails are one picture,
 * /map/plan-still-f{n}.svg, painted once, coming in with the etch.
 *
 * The picture is made from PLAN_INK by `bun tools/map/plan-still.ts` and checked in;
 * test/wall-map-floor.test.tsx rebuilds it here and fails if the file stops matching.
 */
import { PLAN_INK, type PlanInkShape, type PlanInkTone } from './plan-ink.ts';

/** The ink's weight by tone (ISC-15): multiplies plan-ink.ts `w`. */
export const NIB: Record<PlanInkTone, number> = { wall: 1.2, window: .75, rail: .8, furniture: .45, faint: .4 };

/** The tones in the still picture; every other tone inks in, stroke by stroke. */
export const STILL_TONES: ReadonlySet<PlanInkTone> = new Set(['furniture', 'faint', 'rail']);

export const strokeWidth = (shape: PlanInkShape): number => Math.round(shape.w * NIB[shape.tone] * 1000) / 1000;

/** The same static waver the floor's own filter applies (WallMapFloor.tsx `waver`). */
export const WAVER = { baseFrequency: '0.022', numOctaves: 2, scale: 3.2, seed: (floor: 1 | 2) => floor * 7 + 3 } as const;

const esc = (v: string | number) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * The still layer as an SVG file. An image cannot read the page's tokens, so `ink` carries the two
 * values of --map-ink and --map-ink-fine (read from design/tokens.css by the tool and the test).
 */
export function planStillSvg(floor: 1 | 2, ink: { ink: string; fine: string }): string {
  const style = (tone: PlanInkTone, fill: boolean) => {
    if (tone === 'rail') return `stroke="${ink.ink}" fill="${fill ? ink.ink : 'none'}"`;
    return `stroke="${ink.fine}" stroke-opacity="${tone === 'faint' ? '.3' : '.4'}" fill="none"`;
  };
  const shapes = PLAN_INK[floor].filter((s) => STILL_TONES.has(s.tone)).map((s) => {
    const a = [`${style(s.tone, !!s.fill)} stroke-width="${strokeWidth(s)}"`];
    if (s.cap) a.push(`stroke-linecap="${esc(s.cap)}"`);
    if (s.transform) a.push(`transform="${esc(s.transform)}"`);
    const at = a.join(' ');
    if (s.tag === 'path') return `<path ${at} d="${esc(s.d!)}"/>`;
    if (s.tag === 'rect') return `<rect ${at} x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}"${s.rx !== undefined ? ` rx="${s.rx}"` : ''}${s.ry !== undefined ? ` ry="${s.ry}"` : ''}/>`;
    if (s.tag === 'circle') return `<circle ${at} cx="${s.cx}" cy="${s.cy}" r="${s.r}"/>`;
    return `<ellipse ${at} cx="${s.cx}" cy="${s.cy}" rx="${s.rx}" ry="${s.ry}"/>`;
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1067 1067" width="1067" height="1067">`,
    `<defs><filter id="w" x="-2%" y="-2%" width="104%" height="104%" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">`,
    `<feTurbulence type="fractalNoise" baseFrequency="${WAVER.baseFrequency}" numOctaves="${WAVER.numOctaves}" seed="${WAVER.seed(floor)}" result="n"/>`,
    `<feDisplacementMap in="SourceGraphic" in2="n" scale="${WAVER.scale}" xChannelSelector="R" yChannelSelector="G"/>`,
    `</filter></defs>`,
    `<g filter="url(#w)" stroke-linejoin="round">`,
    ...shapes,
    `</g></svg>`,
    '',
  ].join('\n');
}

/** --map-ink and --map-ink-fine from design/tokens.css's :root block. */
export function inkTokens(tokensCss: string): { ink: string; fine: string } {
  const root = tokensCss.slice(tokensCss.indexOf(':root {'), tokensCss.indexOf('}', tokensCss.indexOf(':root {')));
  const read = (name: string) => {
    const m = root.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6});`));
    if (!m) throw new Error(`design/tokens.css :root has no ${name}`);
    return m[1]!;
  };
  return { ink: read('--map-ink'), fine: read('--map-ink-fine') };
}
