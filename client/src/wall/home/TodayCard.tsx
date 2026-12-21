import { useContext, useLayoutEffect, useRef } from 'react';
import type { CalendarDayView } from '../../api.ts';
import { feedColor, feedOf } from '../../calendar-feed.ts';
import { todayCard, TODAY_BUDGET, TODAY_ROW_PX } from './today.ts';
import { TODAY_BUDGET_WITH_DINNER, TODAY_ROW_PX_WITH_PEOPLE, WallPlacesShown, type WallPlaceId } from './places.ts';
import { EventPeople } from '../people/EventPeople.tsx';
import { useWallPeople } from '../people/faces.tsx';
import { ownersOf, workOf } from '../people/match.ts';

const NEXT_SIZES = [46, 42, 38, 34] as const;
const LATER_SIZES = [46, 42, 38, 34, 30, 28] as const;
const PAST_SIZES = [33, 30, 28, 26, 24] as const;

/**
 * Steps each title's type down until it fits its line, measured after layout.
 * The next event is fitted first, and no later or all-day title may be drawn
 * larger than it, so "Next up" is always the card's largest type (ISC-14).
 * A title too long even at its floor ends in an ellipsis.
 */
function useTitleFit(card: React.RefObject<HTMLElement | null>, key: string) {
  useLayoutEffect(() => {
    const root = card.current;
    if (!root) return;
    const fitOne = (element: HTMLElement, sizes: readonly number[], cap: number) => {
      for (const size of sizes) {
        if (size > cap) continue;
        element.style.fontSize = `${size}px`;
        if (element.scrollWidth <= element.clientWidth + 1) return size;
      }
      return Number.parseFloat(element.style.fontSize) || sizes[sizes.length - 1]!;
    };
    const fit = () => {
      const next = root.querySelector<HTMLElement>('[data-today-row="next"] [data-today-title]');
      const cap = next ? fitOne(next, NEXT_SIZES, Infinity) : Infinity;
      for (const element of root.querySelectorAll<HTMLElement>('[data-today-row="later"] [data-today-title], [data-today-row="allday"] [data-today-title]')) fitOne(element, LATER_SIZES, cap);
      for (const element of root.querySelectorAll<HTMLElement>('[data-today-row="past"] [data-today-title]')) fitOne(element, PAST_SIZES, Infinity);
    };
    fit();
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    return () => { live = false; };
  }, [card, key]);
}

const NOTICE_SUFFIX = /^(.*?)( calendar (?:is not connected|is paused|has not synced yet|last checked .+))$/;

function splitNotice(line: string): [string, string | null] {
  const match = NOTICE_SUFFIX.exec(line);
  return match ? [match[1]!, match[2]!] : [line, null];
}

/**
 * TODAY on the home board: the day's events in time order, the past ones
 * struck through and smaller, the next one marked "Next up" in words, all-day
 * ones first, and the calendar's own health in words (ISC-14 to ISC-16,
 * ISC-90, ISC-91). The card is cream, so its words take the --ink scale.
 *
 * Two places wait on it (places.ts): each row's faces between its time and
 * its title (lane C), and tonight's dinner over its foot (lane D10, drawn by
 * the board; the card leaves it the room only on a day the board draws it).
 * While their lanes are off neither is drawn and the card is as it was.
 */
export function TodayCard({ calendar, now, places: named }: {
  calendar: CalendarDayView | null | undefined;
  now: Date;
  /** The places drawn: the home board's for today (WallPlacesShown), unless a test names them. */
  places?: readonly WallPlaceId[];
}) {
  const ref = useRef<HTMLElement>(null);
  const shown = useContext(WallPlacesShown);
  const places = named ?? shown;
  const family = useWallPeople();
  const people = places.includes('people');
  const dinnerOn = places.includes('dinner');
  const card = calendar
    ? todayCard(calendar, now, dinnerOn ? TODAY_BUDGET_WITH_DINNER : TODAY_BUDGET, people ? TODAY_ROW_PX_WITH_PEOPLE : TODAY_ROW_PX)
    : null;
  useTitleFit(ref, card ? card.rows.map((row) => `${row.id}:${row.kind}:${row.flag ?? ''}:${row.title}`).join('|') : '');
  return (
    <section ref={ref} className="wall-card wall-today" data-wall-card="today" aria-label="Today">
      <h2 className="wall-label">Today {card?.count ? <em>{card.count}</em> : null}</h2>
      {!card ? <p className="wall-today-empty">The calendar is not on the wall</p> : (
        <>
          {card.rows.map((row) => (
            <div key={row.id} className={`wall-ev wall-ev-${row.kind}${row.kind === 'later' && row.time === 'Now' ? ' wall-ev-now' : ''}`} data-today-row={row.kind} data-cal-color={feedColor(calendar?.feeds, feedOf(row.id))}>
              <time>{row.time}</time>
              {people ? <span className="wall-place" data-place="people"><EventPeople title={row.title} past={row.kind === 'past'} work={workOf(calendar, row.id)} owners={ownersOf(calendar, row.id, family)} /></span> : null}
              <b>
                {row.flag ? <small>{row.flag}</small> : null}
                {row.kind === 'past'
                  ? <s data-today-title="">{row.title}</s>
                  : <span data-today-title="">{row.title}</span>}
              </b>
            </div>
          ))}
          {card.more ? <p className="wall-today-more" data-today-more="">{card.more}</p> : null}
          {card.empty ? <p className="wall-today-empty">{card.empty}</p> : null}
          {card.notices.length ? (
            <div className="wall-today-notices" role="status">
              {card.notices.map((line) => {
                const [name, status] = splitNotice(line);
                return (
                  <p key={line} className="wall-today-notice" data-today-notice="">
                    <span className="wall-today-notice-line">
                      <span className="wall-today-notice-name">{name}</span>
                      {status ? <span className="wall-today-notice-status">{status}</span> : null}
                    </span>
                  </p>
                );
              })}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
