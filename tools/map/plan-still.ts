// Writes the Map's still plan layer, client/public/map/plan-still-f{1,2}.svg, from PLAN_INK
// (run ISA burrow-wall-map ISC-22). usage: bun tools/map/plan-still.ts
import { fileURLToPath } from 'node:url';
import { inkTokens, planStillSvg } from '../../client/src/wall/map/plan-still.ts';

// a real filesystem path, so a checkout under a folder with a space in its name still works (review, 2026-11-23)
const root = fileURLToPath(new URL('../../', import.meta.url));
const ink = inkTokens(await Bun.file(`${root}design/tokens.css`).text());
for (const floor of [1, 2] as const) {
  const out = `${root}client/public/map/plan-still-f${floor}.svg`;
  await Bun.write(out, planStillSvg(floor, ink));
  console.log(out);
}
