import { useEffect, useState } from 'react';
import type { PensievePanelBlock, PensieveSlide } from '../api.ts';
import { namesLine, pensieveSrc, staleLine, statusLine } from '../pensieve.ts';
import '../pensieve.css';

/** One memory at a time; the next one after thirty seconds (wall mockup A). */
export const PENSIEVE_TURN_MS = 30_000;

/** The slides the wall may draw: only the panel's own Pensieve routes. */
export function wallSlides(block: PensievePanelBlock | null | undefined): PensieveSlide[] {
  if (!block) return [];
  return block.slides.filter((slide) => pensieveSrc(slide.src)?.startsWith('/api/panel/m/pensieve/'));
}

/** Each year that has a slide, oldest first, once. */
export function wallYears(slides: readonly PensieveSlide[]): number[] {
  return [...new Set(slides.map((slide) => slide.year))].sort((a, b) => a - b);
}

/**
 * The Pensieve on the kitchen wall (wall mockup A, C30): the photo in a cream
 * frame, its gallery label beside it — the year large, how long ago, who and
 * where — and a row of year chips under it with the current year marked by a
 * dot AND a ring AND `aria-current`, never by colour alone. The wall has no
 * login and nothing here writes.
 *
 * With `onOpen` the photo's frame is one control for the pane's current photo
 * (run ISA burrow-wall-memories, ISC-2 and ISC-4), by the home card's rule:
 * Open is offered exactly when a tap would open something. The control is
 * switched on, with its word "Open", once the current photo has loaded, and a
 * tap opens that photo. While the photo is on its way, and after it would not
 * load, the control is switched off and the word is away. The frame is the
 * same element either way, so the pictures in it are never taken down in the
 * middle of a turn, and it adds no height to the pane. During the turn the
 * pane has already moved to the incoming photo, and so has the control:
 * nothing is read off the pictures as they cross.
 *
 * The frame sits on the ground, so its words take `--on-*`.
 *
 * This is the pane as drawn from what it is handed, with no state of its own;
 * `PensieveWallSection` below is the one the wall mounts.
 */
export type PensieveWallPaneProps = {
  block: PensievePanelBlock | null | undefined;
  index: number;
  now?: Date;
  /** Open the memories viewer on the photo at this address. */
  onOpen?: (src: string) => void;
  /** The addresses of the pictures that have loaded. */
  loaded?: ReadonlySet<string>;
  onLoaded?: (src: string) => void;
  onFailed?: (src: string) => void;
};

export function PensieveWallPane({ block, index, now = new Date(), onOpen, loaded, onLoaded, onFailed }: PensieveWallPaneProps) {
  if (!block) return null;
  const slides = wallSlides(block);
  const line = statusLine(block.status, slides.length > 0);
  const stale = staleLine(block.status, block.asOf, now);
  if (line) {
    return (
      <section className="pv-panel" aria-label="The Pensieve">
        <p className="pv-eyebrow">The Pensieve · on this day</p>
        <p className="pv-wall-line" data-pensieve-status={block.status}>{line}</p>
      </section>
    );
  }
  const at = ((index % slides.length) + slides.length) % slides.length;
  const current = slides[at]!;
  const who = namesLine(current.people);
  const ready = loaded?.has(current.src) === true;
  const photos = slides.map((slide, position) => (
    <img
      key={`${slide.src}:${position}`}
      className={position === at ? 'on' : undefined}
      src={slide.src}
      alt=""
      decoding="async"
      onLoad={() => onLoaded?.(slide.src)}
      onError={() => onFailed?.(slide.src)}
    />
  ));
  return (
    <section className="pv-panel" aria-label="The Pensieve">
      <div className="pv-one-row">
        {onOpen ? (
          <button
            type="button"
            className="pv-one pv-open"
            data-pensieve-open=""
            disabled={!ready}
            aria-label={`On this day, ${current.year}, ${current.ago}. Open the day's photos.`}
            onClick={() => onOpen(current.src)}
          >
            {photos}
            {ready ? <span className="pv-open-word">Open</span> : null}
          </button>
        ) : <div className="pv-one">{photos}</div>}
        <div className="pv-capside" aria-live="off">
          <p className="pv-eyebrow">The Pensieve · on this day</p>
          <div className="pv-yr">{current.year}</div>
          <div className="pv-k">{current.ago}</div>
          <div className="pv-t">{who || 'The Family'}</div>
          {current.place ? <div className="pv-s">{current.place}</div> : null}
          {stale ? <div className="pv-wall-asof">{stale}</div> : null}
        </div>
      </div>
      <ul className="pv-yearrow" aria-label="Years with photos from this day">
        {wallYears(slides).map((year) => (
          <li key={year} className={year === current.year ? 'on' : undefined} aria-current={year === current.year ? 'true' : undefined}>
            {year}
          </li>
        ))}
        <li className="pv-turns">turns every 30 s</li>
      </ul>
    </section>
  );
}

/** The Pensieve pane the wall mounts: the pane above, keeping for itself which of its pictures have loaded. */
export function PensieveWallSection(props: Omit<PensieveWallPaneProps, 'loaded' | 'onLoaded' | 'onFailed'>) {
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(() => new Set());
  const onLoaded = (src: string) => setLoaded((known) => (known.has(src) ? known : new Set(known).add(src)));
  const onFailed = (src: string) => setLoaded((known) => {
    if (!known.has(src)) return known;
    const next = new Set(known);
    next.delete(src);
    return next;
  });
  return <PensieveWallPane {...props} loaded={loaded} onFailed={onFailed} onLoaded={onLoaded} />;
}

/** The wall's clock for the Pensieve: one step every thirty seconds while there is more than one slide. */
export function usePensieveTurn(count: number): number {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (count < 2) return;
    const timer = window.setInterval(() => setIndex((value) => value + 1), PENSIEVE_TURN_MS);
    return () => window.clearInterval(timer);
  }, [count]);
  return index;
}
