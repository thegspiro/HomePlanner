import { useLayoutEffect, type RefObject } from 'react';

/** The verse's type, largest first, down to the wall's 20 px floor (ISC-25, ISC-3). */
export const VERSE_SIZES = [26, 24, 22, 20] as const;

/**
 * The first size that fits; when none does, the floor, marked cut. Nothing is
 * cut while a smaller size would still fit.
 */
export function pickSize(sizes: readonly number[], fits: (size: number) => boolean): { size: number; cut: boolean } {
  for (const size of sizes) if (fits(size)) return { size, cut: false };
  return { size: sizes[sizes.length - 1]!, cut: true };
}

/**
 * Steps an element's type down until its text fits its own box, measured by
 * the browser after layout (the only place fit can be known). Runs again when
 * `text` changes, when `layout` (whatever else shares the box's card) changes,
 * and once the wall's face has loaded. A text that does not
 * fit even at the floor is marked `data-cut="true"`, which the stylesheet
 * clamps with an ellipsis.
 */
export function useFitText(ref: RefObject<HTMLElement | null>, sizes: readonly number[], text: string, layout = ''): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const fit = () => {
      element.removeAttribute('data-cut');
      element.style.removeProperty('-webkit-line-clamp');
      element.style.removeProperty('max-height');
      const { size, cut } = pickSize(sizes, (candidate) => {
        element.style.fontSize = `${candidate}px`;
        return element.scrollHeight <= element.clientHeight + 1 && element.scrollWidth <= element.clientWidth + 1;
      });
      element.style.fontSize = `${size}px`;
      if (!cut) return;
      // At the floor and still too long: end on a whole line with an ellipsis.
      const line = Number.parseFloat(getComputedStyle(element).lineHeight) || size * 1.26;
      const lines = Math.max(1, Math.floor(element.clientHeight / line));
      element.style.setProperty('-webkit-line-clamp', String(lines));
      // The clamp draws the ellipsis; the box must also end on that line, or the next one peeks out under it.
      element.style.maxHeight = `${lines * line}px`;
      element.setAttribute('data-cut', 'true');
    };
    fit();
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    return () => { live = false; };
  }, [ref, sizes, text, layout]);
}
