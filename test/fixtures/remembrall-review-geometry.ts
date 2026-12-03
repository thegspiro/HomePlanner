/**
 * Browser measurements for The Remembrall's work surface. No inferred CSS
 * geometry — every number here comes from a real DOM rectangle.
 *
 * Two rungs matter and they are shaped differently: the read-through has ONE
 * full-width button and no grades, and a cloze rung has Reveal and then four
 * grade buttons. A gate that only ever saw one of them would pass while the
 * other overflowed.
 *
 * MEASURED 2026-09-11 in Chrome, through `remembrall-review-browser.tsx`
 * `?measure=1`, on Hebrews 1:3-4 (62 words, the longest passage the family
 * memorises). Zero failures at every row:
 *
 *   read  @390  height 872  overflow 0  Ready 358 × 46   back 44 × 44
 *   read  @820  height 722  overflow 0  Ready 488 × 46   back 44 × 44
 *   cloze @390  height 889  overflow 0  each grade 71.5 × 57.5
 *   cloze @820  height 739  overflow 0  each grade 104 × 57.5
 *
 * The tray's two `.quietly` buttons measure 81.35 × 36 and 80.07 × 36 at every
 * width — see `TRAY_TARGET_FLOOR`.
 */
export type ReviewGeometry = {
  width: number;
  height: number;
  overflow: number;
  /** `read` or `cloze` — which rung was on screen when this was measured. */
  rung: string;
  /** Buttons that answer or advance the card. The floor applies to these. */
  answerTargets: { label: string; width: number; height: number }[];
  /** Ground furniture below the card — the tray. Held to its own floor. */
  otherTargets: { label: string; width: number; height: number }[];
  /** Every visible text element rendering under 11px, named by `whereOf`. */
  smallText: { where: string; px: number }[];
  /** The smallest rendered font size anywhere in the measured region. */
  smallestFontPx: number;
  /** How many `.grades button` elements are on screen. */
  grades: number;
};

/**
 * The four places The Remembrall has always set type under 11px, each with the
 * pixel value its stylesheet declares.
 *
 * They all predate the verse ladder and none is a control's only label. Named
 * here rather than waved through, so a NEW piece of small text — or one of
 * these shrinking further — still fails the gate. The verse ladder CHANGED what
 * `subline` says ("Level 3 of 9") but not how big it is.
 */
export const LEGACY_SMALL_TEXT: Record<string, number> = {
  /** The reference above the verse, letterspaced small caps. */
  ref: 10.5,
  /** The masthead's second line, where the rung is named. */
  subline: 10.5,
  /** The tray's two quiet buttons under the card. */
  quietly: 10,
  /** The "1m / 6m / 10m / 4d" preview under a grade button. */
  'grades>span': 9,
};

/**
 * `.quietly` declares `min-height: 36px` with its own comment about a
 * seven-year-old's finger. It is shared ground furniture, older than this
 * screen, and it is the one control class that does not reach 44px.
 */
export const TRAY_TARGET_FLOOR = 36;

function labelOf(element: HTMLElement): string {
  return (
    element.getAttribute('aria-label') ??
    element.textContent?.trim().slice(0, 40) ??
    element.tagName
  );
}

/**
 * A stable name for a text element.
 *
 * Anything inside the grade row is named by the row, not by the button it sits
 * in — otherwise the Good button's own `good` class would give its interval
 * preview a different name from its three identical siblings.
 */
function whereOf(element: HTMLElement): string {
  if (element.closest('.grades')) return `grades>${element.tagName.toLowerCase()}`;
  if (element.className) return String(element.className);
  const chain: string[] = [element.tagName.toLowerCase()];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (parent.className) {
      chain.unshift(String(parent.className));
      break;
    }
    chain.unshift(parent.tagName.toLowerCase());
  }
  return chain.join('>');
}

export function measureReviewGeometry(doc: Document, rung: string): ReviewGeometry {
  const region = doc.querySelector<HTMLElement>('.inner')!;
  const buttons = [...region.querySelectorAll<HTMLElement>('button')].filter(
    (element) => element.checkVisibility(),
  );
  const measure = (element: HTMLElement) => {
    const { width, height } = element.getBoundingClientRect();
    return { label: labelOf(element), width, height };
  };
  const isAnswer = (element: HTMLElement) =>
    element.classList.contains('cta') ||
    element.closest('.grades') !== null ||
    element.classList.contains('review-leave');

  // Only elements whose OWN text is a direct child count — otherwise every
  // wrapper inherits its child's size and the smallest reading is attributed
  // to the wrong place.
  const texts = [...region.querySelectorAll<HTMLElement>('*')].filter(
    (element) =>
      element.checkVisibility() &&
      [...element.childNodes].some(
        (node) => node.nodeType === 3 && (node.textContent ?? '').trim().length > 0,
      ),
  );
  const fonts = texts.map((element) => ({
    where: whereOf(element),
    px: Number.parseFloat(doc.defaultView!.getComputedStyle(element).fontSize),
  }));

  return {
    width: doc.documentElement.clientWidth,
    height: region.getBoundingClientRect().height,
    overflow: doc.documentElement.scrollWidth - doc.documentElement.clientWidth,
    rung,
    answerTargets: buttons.filter(isAnswer).map(measure),
    otherTargets: buttons.filter((element) => !isAnswer(element)).map(measure),
    smallText: fonts.filter((row) => row.px < 11),
    smallestFontPx: fonts.length ? Math.min(...fonts.map((row) => row.px)) : 0,
    grades: region.querySelectorAll('.grades button').length,
  };
}

/**
 * The gate. It asserts a NON-EMPTY corpus first — three sweeps in this repo
 * have passed while looking at nothing.
 */
export function reviewGeometryFailures(row: ReviewGeometry): string[] {
  const failures: string[] = [];
  if (![320, 390, 430, 820].includes(row.width)) {
    failures.push(`Unexpected viewport: ${row.width}`);
  }
  if (!Number.isFinite(row.height) || row.height <= 0) {
    failures.push(`Height: ${row.height}`);
  }
  if (!Number.isFinite(row.overflow) || row.overflow > 0) {
    failures.push(`Horizontal overflow: ${row.overflow}`);
  }
  // The read rung is one button and no grades; a cloze rung reveals, then
  // offers four. Either shape with the wrong count is the defect this gate is
  // for — a read rung that grew grade buttons would ask a question it cannot.
  if (row.rung === 'read') {
    if (row.grades !== 0) failures.push(`Read rung shows ${row.grades} grade buttons`);
    if (row.answerTargets.length < 2) failures.push('Incomplete target corpus');
  } else {
    if (row.grades !== 4) failures.push(`Cloze rung shows ${row.grades} grade buttons`);
    if (row.answerTargets.length < 5) failures.push('Incomplete target corpus');
  }
  if (!Number.isFinite(row.smallestFontPx) || row.smallestFontPx <= 0) {
    failures.push(`No text measured: ${row.smallestFontPx}`);
  }
  // Nothing on this screen may set type under 11px except the three places
  // that always have, and none of those may shrink further.
  for (const text of row.smallText) {
    const allowed = LEGACY_SMALL_TEXT[text.where];
    if (allowed === undefined) {
      failures.push(`New text under 11px: ${text.where} at ${text.px}`);
    } else if (text.px < allowed) {
      failures.push(`Shrunk below its baseline: ${text.where} at ${text.px} < ${allowed}`);
    }
  }
  for (const target of row.answerTargets) {
    if (
      !Number.isFinite(target.width) ||
      !Number.isFinite(target.height) ||
      target.width < 44 ||
      target.height < 44
    ) {
      failures.push(`Small target: ${target.label} (${target.width} × ${target.height})`);
    }
  }
  for (const target of row.otherTargets) {
    if (
      !Number.isFinite(target.width) ||
      !Number.isFinite(target.height) ||
      target.width < TRAY_TARGET_FLOOR ||
      target.height < TRAY_TARGET_FLOOR
    ) {
      failures.push(`Small tray target: ${target.label} (${target.width} × ${target.height})`);
    }
  }
  return failures;
}
