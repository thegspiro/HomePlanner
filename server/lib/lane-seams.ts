/**
 * THE LANE SEAMS (run ISA wall-kit, foundation A-R1).
 *
 * The wall-beats work is built by several lanes at once, and no two lanes edit
 * the same file. So a module that a lane will grow (calendar, pensieve, map)
 * has its seams cut once, here and in that module's `index.ts`, and each lane
 * fills in a stub file of its own. A stub exports `READY`, false until its lane
 * switches it on, and these helpers take nothing from a lane that is off: no
 * migration, no route, no panel field, no export file, no wall route. With
 * every lane off the module behaves byte for byte as it did before the seams.
 */

import type { ExportFile, PanelApiCtx } from '../module.ts';

/** A lane's stub: off until its builder sets `READY`. */
export type Lane = { readonly READY: boolean };

/** What a module's `panelApi` returns. */
export type PanelAnswer = Response | null | Promise<Response | null>;

/** A lane's list part (migrations, routes), or none while the lane is off. */
export function laneList<T>(lane: Lane, items: readonly T[]): T[] {
  return lane.READY ? [...items] : [];
}

/**
 * `base` with one key added for each lane that is on and has something to say.
 * A lane that is off is never asked, and one that answers `undefined` adds no
 * key, so the payload is exactly `base` until a lane fills its field in.
 */
export function withLaneFields<T extends object>(
  base: T,
  fields: readonly (readonly [key: string, lane: Lane, value: () => unknown])[],
): T {
  let out: T = base;
  for (const [key, lane, value] of fields) {
    if (!lane.READY) continue;
    const answer = value();
    if (answer !== undefined) out = { ...out, [key]: answer };
  }
  return out;
}

/** The first wall route that answers: the module's own first, then each lane that is on, in order. */
export async function firstPanelAnswer(
  ctx: PanelApiCtx,
  own: (ctx: PanelApiCtx) => PanelAnswer,
  lanes: readonly (readonly [lane: Lane, api: (ctx: PanelApiCtx) => PanelAnswer])[],
): Promise<Response | null> {
  const mine = await own(ctx);
  if (mine) return mine;
  for (const [lane, api] of lanes) {
    if (!lane.READY) continue;
    const answer = await api(ctx);
    if (answer) return answer;
  }
  return null;
}

/** The export files a lane reads back: exactly the paths it names, and none while it is off. */
export function laneFiles(files: readonly ExportFile[], lane: Lane, paths: readonly string[]): ExportFile[] {
  return lane.READY ? files.filter((file) => paths.includes(file.path)) : [];
}

/** The files no lane claimed, for the module's own reader or for a refusal. */
export function unclaimedFiles(files: readonly ExportFile[], claimed: readonly (readonly ExportFile[])[]): ExportFile[] {
  const taken = new Set(claimed.flat());
  return files.filter((file) => !taken.has(file));
}
