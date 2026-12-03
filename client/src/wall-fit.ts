/**
 * THE WALL FITS ITS SCREEN (Pensieve C30, 2026-10-31).
 *
 * Since 2026-11-21 (ISA Phase 55) the kitchen wall is one 1920x1080 screen hung
 * wide, drawn as a fixed stage scaled to the window, so nothing calls
 * `applyWallFit` on the whole page any more. `fitZoom` lives on: each pane behind
 * the wall's doors fits itself with it (`wall/views/WallFit.tsx`). What follows
 * is the rule as it was written for the tall screen that wall replaced.
 *
 * The kitchen wall was a 1200×1920 screen nobody scrolls. How tall its blocks
 * are depends on the day (a long verse, five Telly rows, six task cards), so
 * a layout that fit on 10/28's data ran 170 px past the bottom on 10/31's.
 * Instead of trimming blocks every time the content grows, the wall measures
 * itself and zooms its inner page down just enough to fit. On a day that
 * already fits, nothing changes (zoom stays 1).
 */

/** Never shrink text below this; a wall that would need more scrolls instead of going unreadable. */
export const WALL_MIN_ZOOM = 0.75;

/** The zoom that makes `natural` px of page fit in `available` px, between WALL_MIN_ZOOM and 1. */
export function fitZoom(natural: number, available: number, floor = WALL_MIN_ZOOM): number {
  if (!(natural > 0) || !(available > 0) || natural <= available) return 1;
  return Math.max(floor, Math.floor((available / natural) * 1000) / 1000);
}

/**
 * Zoom `inner` so the document fits the window. Runs synchronously (call it
 * from a layout effect, before paint): measure at zoom 1, apply the fit, and
 * measure once more, because a narrower page can rewrap differently.
 */
export function applyWallFit(inner: HTMLElement, doc: Document = document, win: Window = window): number {
  const page = doc.documentElement;
  const available = win.innerHeight;
  inner.style.zoom = '1';
  let zoom = fitZoom(page.scrollHeight, available);
  if (zoom === 1) {
    inner.style.removeProperty('zoom');
    return 1;
  }
  inner.style.zoom = String(zoom);
  const after = page.scrollHeight;
  if (after > available && zoom > WALL_MIN_ZOOM) {
    zoom = Math.max(WALL_MIN_ZOOM, Math.floor(zoom * (available / after) * 1000) / 1000);
    inner.style.zoom = String(zoom);
  }
  return zoom;
}
