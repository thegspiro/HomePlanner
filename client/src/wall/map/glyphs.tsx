/**
 * The wall Map's hand-drawn marks, from the approved mockup (mockups/previews/wall-map-v1.html,
 * Alex's yes 2026-11-21). Every state is told by SHAPE, never by colour alone (Alex is
 * colourblind): a lit candle has a flame and rays, a sleeping one a snuffed wick; a shut eye
 * has lashes and no iris; resting dogs lie down with a "z", awake ones sit up.
 * No colour lives here: every fill and stroke is a class the floor's CSS gives a token.
 */
import { useId, type ReactElement } from 'react';

/** The footprint, the mockup's PRINT path (viewBox 0 0 9 15). */
export const PRINT_PATH = 'M4.5 0.8c1.8 0 3 1.7 3 3.9 0 1.7-.9 2.8-1.6 3.4-.5.5-.9 1-.9 1.9h-1c0-.9-.4-1.4-.9-1.9C2.4 7.5 1.5 6.4 1.5 4.7c0-2.2 1.2-3.9 3-3.9zM3.4 11.2h2.2c.5 0 .9.4.9 1s-.6 2-2 2-2-1.4-2-2 .4-1 .9-1z';

export type CandleState = 'on' | 'off' | 'na';

function Flame({ left, top }: { left: number; top: number }): ReactElement {
  return (
    <span className="wmf-flame" style={{ left, top }} aria-hidden="true">
      <svg viewBox="0 0 20 30">
        <path className="wmf-flame-outer" d="M10 1C14 8 19 13 19 19a9 9 0 0 1-18 0C1 13 6 8 10 1z" />
        <path className="wmf-flame-inner" d="M10 13c2 3 4 5 4 8a4 4 0 0 1-8 0c0-3 2-5 4-8z" />
      </svg>
    </span>
  );
}

function Smoke({ left }: { left: number }): ReactElement {
  return (
    <span className="wmf-smoke" style={{ left }} aria-hidden="true">
      <svg viewBox="0 0 22 36"><path d="M11 34c-6-6 6-10 0-16s6-10 0-16" /></svg>
    </span>
  );
}

/** One lamp: a candle. Lit = flame and rays; asleep = snuffed wick and a puff of smoke; out of reach = dashed. */
export function CandleGlyph({ state }: { state: CandleState }): ReactElement {
  return (
    <span className={`wmf-gl wmf-candle is-${state}`} aria-hidden="true">
      <span className="wmf-halo" />
      <svg viewBox="0 0 46 56">
        {state === 'on' ? <path className="wmf-rays" d="M23 -16v-6M8 -6l-5-4M38 -6l5-4M3 8h-6M43 8h6" /> : null}
        <ellipse className="wmf-dish" cx="23" cy="50" rx="19" ry="5.5" />
        <rect className="wmf-stick" x="14" y="16" width="18" height="34" rx="2.5" />
        <path className="wmf-wick" d="M23 16v-6" />
        {state === 'off' ? <path className="wmf-snuff" d="M17 8l12 -6" /> : null}
      </svg>
      {/* centred on the wick of the 18 x 22 candle (wall-map-floor.css .wmf-gl, .wmf-flame 8 px, .wmf-smoke 10 px; ISC-18) */}
      {state === 'on' ? <Flame left={5} top={-6} /> : null}
      {state === 'off' ? <Smoke left={4} /> : null}
    </span>
  );
}

/** A switch that is not a lamp: a lever, up for on, down for off. */
export function SwitchGlyph({ on, reachable }: { on: boolean; reachable: boolean }): ReactElement {
  return (
    <span className={`wmf-gl wmf-switch is-${reachable ? (on ? 'on' : 'off') : 'na'}`} aria-hidden="true">
      <svg viewBox="0 0 46 56">
        <rect className="wmf-plate" x="9" y="6" width="28" height="44" rx="4" />
        <circle className="wmf-pivot" cx="23" cy="28" r="4" />
        <path className="wmf-lever" d={on ? 'M23 28V10' : 'M23 28V46'} />
        <circle className="wmf-knob" cx="23" cy={on ? 10 : 46} r="4.5" />
      </svg>
    </span>
  );
}

/** A camera: an eye that looks about; shut, with lashes, when the camera cannot be reached. */
export function EyeGlyph({ open }: { open: boolean }): ReactElement {
  return (
    <span className={`wmf-gl wmf-eye is-${open ? 'open' : 'shut'}`} aria-hidden="true">
      <svg viewBox="0 0 50 34">
        {open ? (
          <>
            <path className="wmf-lid" d="M2 17Q25 -3 48 17Q25 37 2 17Z" />
            <circle className="wmf-iris" cx="25" cy="17" r="7" />
          </>
        ) : <path className="wmf-shut" d="M3 15Q25 30 47 15M10 21l-3 6M18 24l-1 6M26 25v6M34 24l1 6M42 21l3 6" />}
      </svg>
    </span>
  );
}

/** A music note, drawn (not a font glyph, so the Pi's P052 never needs one). */
function Note({ step }: { step: number }): ReactElement {
  return (
    <span className={`wmf-note wmf-note-${step}`} aria-hidden="true">
      <svg viewBox="0 0 16 22"><path d="M6 17V3l8-2v12" /><ellipse cx="4" cy="17" rx="3.6" ry="2.8" /><ellipse cx="12" cy="13" rx="3.6" ry="2.8" /></svg>
    </span>
  );
}

/** A speaker or TV: a gramophone; notes rise from it while it plays. */
export function GramophoneGlyph({ playing }: { playing: boolean }): ReactElement {
  return (
    <span className={`wmf-gl wmf-gramophone${playing ? ' is-playing' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 54 54">
        <rect x="8" y="34" width="26" height="14" rx="2" />
        <circle cx="15" cy="41" r="2" />
        <path d="M24 34V22q0-8 8-10" />
        <path className="wmf-bell" d="M30 12q10-12 20-6q4 10-8 16q-6 3-12-10z" />
      </svg>
      {playing ? [0, 1, 2].map((step) => <Note key={step} step={step} />) : null}
    </span>
  );
}

// ------------------------------------------------------------------------ the dogs (run ISA ISC-21)
// Biscuit, a fawn pug, and Pip, a blue merle miniature Australian Shepherd. They
// are etched in the floors' iron-gall ink and told by line and pattern, never by colour: the pug's
// pale short coat is bare paper with a few fine ticks, her mask and folded ears solid ink, her tail
// a curl; the Aussie's merle is fine hatching under solid ink patches, her blaze, ruff and feet are
// left as paper, her copper points are a stipple of the fine ink, and her light eye is an open ring.
// One viewBox unit is half a CSS pixel: the pair is drawn in 144 x 72 inside the 72 x 36 box the
// layout keeps (marks.ts DOGS_DRAWN). Every fill and stroke is a class wall-map-dogs.css gives a token.

/**
 * Parallel hatching across a box, as one path: the merle's grey. The figure clips it to her own
 * outline. Pure arithmetic on fixed numbers, so the strokes are the same on every render.
 */
function hatch(x0: number, y0: number, x1: number, y1: number, gap: number, slope: number): string {
  const out: string[] = [];
  const f = (n: number) => Math.round(n * 10) / 10;
  // lines y = y1 + slope * (x - x0) - c, stepped by `gap` vertically until they leave the box
  const span = (y1 - y0) + Math.abs(slope) * (x1 - x0);
  for (let c = gap / 2; c < span; c += gap) {
    const ya = slope < 0 ? y1 - c + Math.abs(slope) * (x1 - x0) : y1 - c;
    out.push(`M${f(x0)} ${f(ya)}L${f(x1)} ${f(ya + slope * (x1 - x0))}`);
  }
  return out.join('');
}

/**
 * An even stipple across a box, as one path of dots: the fawn's light tan. Rows are staggered and
 * each dot nudged by a fixed hash of its place, so the tone reads hand-dotted, not a grid, and is
 * the same on every render.
 */
function dots(x0: number, y0: number, x1: number, y1: number, gap: number): string {
  const out: string[] = [];
  const f = (n: number) => Math.round(n * 10) / 10;
  let row = 0;
  for (let y = y0 + gap / 2; y < y1; y += gap * 0.87, row++) {
    for (let x = x0 + (row % 2 ? gap / 2 : 0); x < x1; x += gap) {
      const n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
      const j = (n - Math.floor(n)) - 0.5;
      // a dot is a zero-length stroke with a round cap (wall-map-dogs.css .wmd-tone)
      out.push(`M${f(x + j * gap * 0.5)} ${f(y - j * gap * 0.4)}h0`);
    }
  }
  return out.join('');
}

/** A stipple: small dots of the fine ink at the given points (her copper points). */
function Stipple({ at }: { at: readonly (readonly [number, number])[] }): ReactElement {
  return <g className="wmd-dot">{at.map(([x, y]) => <circle key={`${x},${y}`} cx={x} cy={y} r={0.85} />)}</g>;
}

/** One clip per figure: the tone is drawn across a box and kept inside her own outline. */
function Clipped({ outline, className, d }: { outline: readonly string[]; className: string; d: string }): ReactElement {
  const clip = useId();
  return (
    <>
      <clipPath id={clip}>{outline.map((p) => <path key={p} d={p} />)}</clipPath>
      <path className={className} clipPath={`url(#${clip})`} d={d} />
    </>
  );
}

/**
 * Pip's merle: grey hatching clipped to her outline, crossed again in a few marbled zones,
 * under ragged patches of solid ink.
 */
function Merle({ outline, box, deep, patches }: { outline: readonly string[]; box: readonly [number, number, number, number]; deep: readonly string[]; patches: readonly string[] }): ReactElement {
  return (
    <>
      <Clipped outline={outline} className="wmd-hatch" d={hatch(...box, 2.7, -0.75)} />
      <Clipped outline={deep} className="wmd-hatch" d={hatch(...box, 2.7, 0.9)} />
      {patches.map((d) => <path key={d} className="wmd-solid" d={d} />)}
    </>
  );
}

/** Biscuit sitting up, facing Pip (right): round head, short snout in a black mask, folded ears, a curled tail. */
function BiscuitSitting(): ReactElement {
  const body = 'M33 31C25 33 16 38 13 48C10 56 9 64 12 70L56 70C57 62 57 54 58 47C59 41 57 36 53 34Z';
  const edge = 'M33 31C25 33 16 38 13 48C10 56 9 64 12 70L56 70C57 62 57 54 58 47C59 41 57 36 53 34'; // the outline as seen: it ends under the head
  const head = 'M32 28C29 18 35 8 45 8C52 8 57 12 58 17C61 17 63 20 63 23C63 27 61 30 57 31C54 34 48 36 42 35C37 34 33 32 32 28Z';
  return (
    <g className="wmd-dog wmd-biscuit" data-dog="Biscuit">
      <title>Biscuit</title>
      <path className="wmd-under" d={body} />
      <path className="wmd-under" d={head} />
      {/* the fawn's short coat: a light even stipple (her tan, against Pip's white left bare), shade under the belly */}
      <Clipped outline={[body, head]} className="wmd-tone" d={dots(6, 6, 64, 72, 3.4)} />
      <path className="wmd-fine" d="M19 64l3-3M23 66l3-3M27 67l3-3M37 66l3-3M41 66l3-3" />
      <path className="wmd-line" d={edge} />
      <path className="wmd-line" d="M17 52C24 47 33 51 34 60C34 66 31 69 28 70M34 66C38 66 42 67 43 70M48 70L49 50" />
      <path className="wmd-fine" d="M51 70v-2M53.5 70v-2M38 34q4.5 2.5 9 0" />
      {/* the tail, curled tight over the hip */}
      <path className="wmd-line" d="M15 44C9 43 7 36 12 34C16 32 19 36 16 39C14 40 13 38 14 37" />
      <path className="wmd-line" d={head} />
      {/* the black mask over the snout and eyes; the folded ear; the wrinkles */}
      <path className="wmd-solid" d="M53 11.5C56 13 58 15 58 17C61 17 63 20 63 23C63 27 61 30 57 31C55 33 52 34 49 34C47 31 46 27 47 23C47 19 49 15 53 11.5Z" />
      <path className="wmd-solid" d="M34 14C36 10 41 9 43.5 11C42 14 39 17 36 19C35 17 34 16 34 14Z" />
      <path className="wmd-fine" d="M44.5 13q3-1.6 6 0M45.5 16q2.5-1.4 5 0" />
      <path className="wmd-paper-line" d="M57 21.5q2.5-1.6 5 0M58 25q2-1 4 0" />
      <circle className="wmd-eye" cx={52.5} cy={18.5} r={3.3} />
      <circle className="wmd-solid" cx={53.4} cy={18.8} r={2} />
    </g>
  );
}

/** Pip sitting up, facing Biscuit (left): ears folded at the tips, merle, white blaze, collar and feet, copper points. */
function PipSitting(): ReactElement {
  const body = 'M110 27C114 28 117 29 120 31q2 0 3 2q2 0 3 2.5q2 .5 2.5 2.5C131 41 134 46 136 51q2 1 1.5 3q1.5 2 1 4C138 66 136 70 130 70L85 70C85 64 86 59 88 55C85 53 86 50 86 50C83 47 85 44 85 44C83 41 84 38 84 38C82 35 85 30 92 28Z';
  const edge = body.slice(0, -1); // the outline as seen: it ends under the head
  const head = 'M111 26C112 16 107 8 100 8C95 8 92 10 90.5 13.5C87 13.5 84 14 81.5 15C79.5 15.5 79 18 79.5 20.5C80 23 83 25 87 25.5C90 27 92 28 95 29C101 31 107 31 111 26Z';
  return (
    <g className="wmd-dog wmd-pip" data-dog="Pip">
      <title>Pip</title>
      <path className="wmd-under" d={body} />
      <path className="wmd-under" d={head} />
      <Merle outline={[body, head]} box={[78, 0, 142, 72]} deep={[
        'M116 38C121 37 127 39 129 43C130 47 126 49 122 47C118 47 115 43 116 38Z',
        'M120 52C125 51 130 55 130 60C129 64 124 64 121 61C118 59 118 55 120 52Z',
        'M101 15C104 14 108 17 108 21C107 25 103 25 101 22Z',
      ]} patches={[
        'M113 32C116 31 118 33 121 33C123 35 121 38 118 37C116 39 113 38 112 36C111 34 112 33 113 32Z',
        'M124 41C127 40 129 43 131 45C133 48 130 50 128 48C126 49 123 46 124 43Z',
        'M129 54C132 53 135 56 134 59C133 61 130 60 129 58C127 57 128 55 129 54Z',
        'M114 44C117 43 119 46 118 48C116 50 113 49 113 47Z',
        'M119 58C121 57 123 59 122 61C121 63 118 62 118 60Z',
        'M100 10C104 10 106 13 105 16C104 19 101 19 99.5 17C98.5 15 98.5 12 100 10Z',
      ]} />
      {/* the white collar, ruff and chest, the blaze and muzzle, the feet: left as paper */}
      <path className="wmd-paper" d="M95 29C101 31 107 31 111 27C114 31 114 36 110 40C106 46 100 52 96 56L88 56C86 54 87 52 87 52C84 50 86 47 86 47C83 45 85 42 85 42C83 39 85 36 85 36C83 33 87 29 95 29Z" />
      <path className="wmd-paper" d="M97 8.5C94 9 92 11 90.5 13.5C87 13.5 84 14 81.5 15C79.5 15.5 79 18 79.5 20.5C80 23 83 25 87 25.5C87.5 22 88.5 18 91 15C93 12 95 10 97 8.5Z" />
      <path className="wmd-paper" d="M84.5 70L85.5 65L94 65L94 70ZM101 70C101 67 104 66 108 66C111 66 113 68 113 70Z" />
      <path className="wmd-fine" d="M90 35l2 2M89 41l2 2M91 47l2 2M98 38l1 2.5M103 34l1 2.5" />
      {/* copper points: the cheek, the eyebrow, the legs above the white feet */}
      <Stipple at={[[90, 19.5], [92, 21], [94, 19.5], [91, 23], [93.5, 23.5], [96, 22], [95.5, 25.5], [92.5, 12.5], [94.5, 12], [87, 59], [89.5, 60.5], [92, 59], [88.5, 62.5], [91, 63], [104, 63.5], [107, 63], [110, 64.5]]} />
      <path className="wmd-line" d={edge} />
      <path className="wmd-line" d="M94 70L95 57M112 50C120 46 129 52 129 60C129 66 126 69 122 70M101 70C101 67 104 66 108 66C111 66 113 68 113 70" />
      <path className="wmd-fine" d="M88 70v-2M90.5 70v-2M105 70v-2M108 70v-2M126 37l2.5-1.5M120 32l2-2" />
      <path className="wmd-line" d={head} />
      {/* ears up, the tips folded forward */}
      <path className="wmd-under" d="M99.5 11.5C100 8 101.5 5.5 103.5 4C105.5 3.5 107.5 4.5 108.5 6C109 8 109 10 108.5 12" />
      <path className="wmd-line" d="M99.5 11.5C100 8 101.5 5.5 103.5 4C105.5 3.5 107.5 4.5 108.5 6C109 8 109 10 108.5 12" />
      <path className="wmd-solid" d="M103.5 4C105.5 3.5 107.5 4.5 108.5 6C106 7 102.5 8.5 99.8 10C100.8 7.5 102 5.5 103.5 4Z" />
      <circle className="wmd-solid" cx={80.4} cy={16.6} r={1.8} />
      <path className="wmd-fine" d="M81 21.5q4 1.8 8.5 1.2" />
      {/* her light eye: an open ring with a small pupil */}
      <circle className="wmd-eye" cx={94} cy={14.5} r={2.4} />
      <circle className="wmd-solid" cx={93.5} cy={14.5} r={1} />
    </g>
  );
}

/** Biscuit lying down, chin on her paws, eyes shut. */
function BiscuitLying(): ReactElement {
  const body = 'M8 70C3 63 6 53 14 48C22 43 36 42 46 46L50 70Z';
  const edge = 'M46 46C36 42 22 43 14 48C6 53 3 63 8 70L50 70'; // the outline as seen: it ends under the head
  const head = 'M43 55C42 46 49 40 56 41C61 42 64 45 65 49C68 50 70 53 69 57C69 61 66 63 62 64C58 67 52 68 48 66C45 63 43 59 43 55Z';
  const paws = 'M47 70C49 66 57 65 63 67C67 67 70 68 70 70Z';
  return (
    <g className="wmd-dog wmd-biscuit" data-dog="Biscuit">
      <title>Biscuit</title>
      <path className="wmd-under" d={body} />
      <path className="wmd-under" d={paws} />
      <Clipped outline={[body, paws]} className="wmd-tone" d={dots(4, 38, 72, 72, 3.4)} />
      <path className="wmd-fine" d="M13 66l3-3M18 67l3-3M23 68l3-3M37 67l3-3" />
      <path className="wmd-line" d={edge} />
      <path className="wmd-line" d="M13 66C15 58 23 54 31 57C35 60 35 66 33 70" />
      <path className="wmd-line" d="M13 50C7 47 7 40 12 39C16 38 18 42 15 44C13 45 12 43 13 42" />
      <path className="wmd-line" d={paws} />
      <path className="wmd-fine" d="M64 70v-2M67 70v-1.5" />
      <path className="wmd-under" d={head} />
      <Clipped outline={[head]} className="wmd-tone" d={dots(40, 38, 72, 72, 3.4)} />
      <path className="wmd-line" d={head} />
      <path className="wmd-solid" d="M57 42C61 43 64 45 65 49C68 50 70 53 69 57C69 61 66 63 62 64C58 67 54 67 51 66C50 60 51 52 54 46Z" />
      <path className="wmd-solid" d="M45 47C46 43 50 41 53 42C51 45 49 48 46 50C45 49 45 48 45 47Z" />
      <path className="wmd-fine" d="M52 45q2.5-1.4 5 0" />
      {/* the shut eye and the snout's wrinkle, paper lines on the mask */}
      <path className="wmd-paper-line" d="M55.5 52q2.5 2 5 0M64 52q2-1.2 4 0" />
    </g>
  );
}

/** Pip lying down, chin on her white paws, eyes shut. */
function PipLying(): ReactElement {
  const body = 'M138 70C143 63 142 53 134 48q-1-2-3-2q-1-2-3.5-2C122 43 110 42 100 45L96 70Z';
  const head = 'M106 53C106 46 101 42 96 42C92 42 90 44 89.5 46.5C86 46.5 83 47 80.5 48C78.5 48.5 78 51 78.5 53.5C79 56 82 58 86 58.5C90 60.5 93 62 97 62.5C102 62 106 58 106 53Z';
  const paws = 'M102 70L76 70C75 67 77 64 81 65L102 65Z';
  return (
    <g className="wmd-dog wmd-pip" data-dog="Pip">
      <title>Pip</title>
      <path className="wmd-under" d={body} />
      <path className="wmd-under" d={paws} />
      <path className="wmd-under" d={head} />
      <Merle outline={[body, head]} box={[76, 36, 144, 72]} deep={[
        'M112 49C117 47 123 48 125 52C126 56 121 58 117 57C113 57 110 53 112 49Z',
        'M126 57C130 56 135 58 135 62C134 66 129 66 127 64C125 62 125 59 126 57Z',
      ]} patches={[
        'M110 46C113 45 116 46 118 48C119 50 116 52 114 51C112 52 109 50 109 48Z',
        'M123 49C126 48 129 50 131 52C132 55 129 56 127 55C125 56 122 53 123 51Z',
        'M116 57C119 56 121 59 120 61C118 63 115 62 115 60Z',
        'M133 57C136 57 138 60 136 62C134 63 132 61 133 57Z',
        'M127 63C129 62 131 64 130 66C128 67 126 65 127 63Z',
      ]} />
      {/* collar and ruff, blaze and muzzle, and paws left as paper */}
      <path className="wmd-paper" d="M97 62.5C102 62 106 58 106 53C109 55 111 59 110 63C109 67 107 69 106 70L96 70C96 67 97 65 97 62.5Z" />
      <path className="wmd-paper" d="M96.5 42.5C93 43 91 44.5 89.5 46.5C86 46.5 83 47 80.5 48C78.5 48.5 78 51 78.5 53.5C79 56 82 58 86 58.5C86.5 55 87.5 51 90 48C92 46 94 44 96.5 42.5Z" />
      <path className="wmd-paper" d={paws} />
      <path className="wmd-fine" d="M100 66l1.5 2M104 64l1.5 2" />
      <Stipple at={[[89, 54], [91, 56], [93, 54.5], [90, 58.5], [93, 59], [95.5, 57], [92.5, 46], [94.5, 45.5], [88, 64], [92, 64.3], [96, 64]]} />
      {/* the outline as seen: back, rump and ground; its front ends under the head and the ruff */}
      <path className="wmd-line" d="M100 45C110 42 122 43 127.5 44q2.5 0 3.5 2q2 0 3 2C142 53 143 63 138 70L96 70" />
      <path className="wmd-line" d="M130 70C132 62 126 55 118 56C112 57 110 63 112 70" />
      <path className="wmd-line" d="M100 65L81 65C77 64 75 67 76 70L96 70" />
      <path className="wmd-fine" d="M80 70v-2M83 70v-2M140 57l3 .5M139.5 62l3 0M118 43l1.5-2" />
      <path className="wmd-line" d={head} />
      {/* ears up, the tips folded forward */}
      <path className="wmd-under" d="M97.5 45C98 42 99.5 39.5 101.5 38C103.5 37.5 105.5 38.5 106.5 40C107 42 107 44 106.5 46" />
      <path className="wmd-line" d="M97.5 45C98 42 99.5 39.5 101.5 38C103.5 37.5 105.5 38.5 106.5 40C107 42 107 44 106.5 46" />
      <path className="wmd-solid" d="M101.5 38C103.5 37.5 105.5 38.5 106.5 40C104 41 100.5 42.5 97.8 44C98.8 41.5 100 39.5 101.5 38Z" />
      <circle className="wmd-solid" cx={79.4} cy={49.6} r={1.6} />
      <path className="wmd-fine" d="M80 54.5q4 1.8 8.5 1.2" />
      {/* the shut eye */}
      <path className="wmd-line wmd-lid" d="M92.5 47.5q2 1.6 4 0" />
    </g>
  );
}

/**
 * The two dogs, Biscuit (left) and Pip (right), facing each other. Resting: both lying down, chin
 * on paws, eyes shut, breathing, with a "z". Awake: both sitting up, eyes open.
 */
export function DogsGlyph({ awake }: { awake: boolean }): ReactElement {
  return (
    <span className={`wmf-dogs-gl is-${awake ? 'awake' : 'resting'}`} aria-hidden="true">
      <svg viewBox="0 0 144 72">
        {awake ? <><BiscuitSitting /><PipSitting /></> : <><BiscuitLying /><PipLying /></>}
      </svg>
      {awake ? null : (
        <>
          <span className="wmf-zz wmf-zz-0">z</span>
          <span className="wmf-zz wmf-zz-1">z</span>
        </>
      )}
    </span>
  );
}

/** One footprint. */
export function PrintGlyph(): ReactElement {
  return <svg viewBox="0 0 9 15" aria-hidden="true"><path d={PRINT_PATH} /></svg>;
}

/** The pending ring a mark wears while its command is out: a dashed circle that turns (shape, not colour). */
export function PendingRing(): ReactElement {
  return (
    <span className="wmf-pending" aria-hidden="true">
      <svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="29" /></svg>
    </span>
  );
}
