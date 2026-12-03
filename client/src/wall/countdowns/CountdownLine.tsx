/**
 * The nearest countdown on the home board (run ISA wall-kit
 * F4, ISC-37, ISC-38, ISC-106): lane D4's file, at the foot of the Tasks card
 * in its countdown place (home/places.ts, WALL_PLACES.countdown, 496 by 62),
 * turning through the others when there are several.
 *
 * The approved mockup (beats-1-home.html): the countdown mark, the name with a
 * dot after it, fitted from 32 px down to 26 px on one line and, when it is
 * still too long, set on two lines (the mockup's fitTitle; here at 22 px so
 * two lines sit inside the fixed place), the time left in words at 32 px, and where there are several, a
 * dot for each with the one shown drawn long, or "2 of 9" in words past five.
 * Which one is shown is said by its shape and in its spoken label, never by
 * colour alone. A birthday's name is the house's ("Leo's birthday"): the
 * house never sends an age or a year.
 *
 * The mark is the kit's painted `mark/countdown` for a cream card, drawn by
 * KitPicture in its 46 px box; when the kit holds no such picture the box
 * stays empty, never a glyph. The words say what the line is, so nothing
 * rests on the picture.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CalendarCountdown } from '../../api.ts';
import { houseDay } from '../home/header.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import type { KitLists } from '../kit/kit.ts';
import { comingCountdowns, LINE_PX, MAX_DOTS, NAME_SIZES, NAME_TWO_LINES_PX, ofWords, shownIndex, turn, TURN_EVERY_MS } from './countdowns.ts';
import './wall-countdowns.css';

export const READY: boolean = true;

/** `kit` is the kit's lists, a test's own in a test. */
export type CountdownLineProps = { countdowns: CalendarCountdown[] | undefined; now: Date; kit?: KitLists };

/**
 * Steps the name's type down until it fits its line, measured after layout and again once the fonts are in.
 * A name too long for one line at the smallest step goes on two lines (`data-lines="2"`, wall-countdowns.css).
 */
function useNameFit(name: React.RefObject<HTMLElement | null>, text: string) {
  useLayoutEffect(() => {
    const element = name.current;
    if (!element) return;
    const fit = () => {
      element.removeAttribute('data-lines');
      for (const size of NAME_SIZES) {
        element.style.fontSize = `${size}px`;
        if (element.scrollWidth <= element.clientWidth + 1) return;
      }
      element.style.fontSize = `${NAME_TWO_LINES_PX}px`;
      element.setAttribute('data-lines', '2');
    };
    fit();
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    return () => { live = false; };
  }, [name, text]);
}

/** One countdown on the line, with where it is among several. Pure, so a test and the front page can draw it. */
export function CountdownView({ countdown, index, count, nameRef, kit }: {
  countdown: CalendarCountdown;
  index: number;
  count: number;
  nameRef?: React.Ref<HTMLElement>;
  kit?: KitLists;
}) {
  const where = count > 1 ? `, ${ofWords(index, count)}` : '';
  return (
    <p className="wall-countdown" data-countdown={countdown.id} aria-label={`${countdown.label}: ${countdown.words}${where}`}>
      <span className="wall-countdown-mark" aria-hidden="true"><KitPicture place="mark" name="countdown" on="card" size={LINE_PX.mark} kit={kit} /></span>
      <b ref={nameRef} className="wall-countdown-name" aria-hidden="true">{countdown.label} ·</b>
      <strong className="wall-countdown-left" aria-hidden="true">{countdown.words}</strong>
      {count > MAX_DOTS ? (
        <span className="wall-countdown-of" aria-hidden="true">{ofWords(index, count)}</span>
      ) : count > 1 ? (
        <span className="wall-countdown-dots" aria-hidden="true">
          {Array.from({ length: count }, (_, at) => <i key={at} data-shown={at === index ? 'true' : undefined} />)}
        </span>
      ) : null}
    </p>
  );
}

export function CountdownLine({ countdowns, now, kit }: CountdownLineProps) {
  const list = comingCountdowns(countdowns, houseDay(now));
  const ids = list.map((entry) => entry.id).join('|');
  const [shownId, setShownId] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  // The list as last drawn, for the turn: it is worked out from the header's house day, never a clock read here.
  const drawn = useRef(list);
  drawn.current = list;
  const index = shownIndex(list, shownId);
  const shown = list[index] ?? null;
  useNameFit(ref, shown ? `${shown.id}:${shown.label}` : '');

  // Turn through them while there are several; a new list keeps the one shown while it is still there.
  useEffect(() => {
    if (list.length < 2) return;
    const timer = setInterval(() => {
      // Read the ref here, at the tick, and hand the updater a local: an updater never reads a mutable ref.
      const latest = drawn.current;
      setShownId((current) => turn(latest, current));
    }, TURN_EVERY_MS);
    return () => clearInterval(timer);
    // `ids` names the list; the turn reads the list as last drawn.
  }, [ids]);

  if (!shown) return null;
  return <CountdownView countdown={shown} index={index} count={list.length} nameRef={ref} kit={kit} />;
}
