/**
 * One day's forecast mark with its high and low (run ISA
 * wall-kit F3, ISC-31): lane D3's file, drawn by the Week
 * page, the Month page and the front page (lanes C and F import it). `on`
 * says whether it sits on a cream card (--ink*) or the jewel ground (--on-*).
 *
 * Three sizes, each the approved mockup's:
 * - `week` (the default, beats-2-week): the mark, the high over the low;
 * - `month` (beats-10-month): a small mark, the high then the low on one line;
 * - `line` (the Month day sheet and the front page): the mark, the sky in a
 *   word, "high 54°, low 47°".
 * The high is always first and heavier; `line` says which is which in words.
 *
 * A day the forecast does not hold draws nothing; a day gone by is never in
 * it (the server sends today on), and a forecast the wall has held over two
 * hours on its own clock (`now`, against `forecast_at`) draws nothing for any
 * day (ISC-32). The mark is a fixed box holding the kit's painted `wx/<mark>`
 * for its ground, drawn by KitPicture at the box's size; a kit without it, or a
 * sky with no mark, leaves the box empty, never a glyph. Everything comes from
 * the panel the wall already read and the Burrow's own kit files.
 */
import type { MapWeather } from '../../api.ts';
import { KitPicture } from '../kit/KitPicture.tsx';
import type { KitLists } from '../kit/kit.ts';
import { forecastFor } from './sky.ts';
import './wall-weather.css';

export const READY: boolean = true;

export type DayForecastSize = 'week' | 'month' | 'line';
/** `now` is the wall's clock, for the forecast's age; `kit` is the kit's lists, a test's own in a test. */
export type DayForecastProps = { weather: MapWeather | undefined; day: string; now: Date; on: 'card' | 'ground'; size?: DayForecastSize; kit?: KitLists };

/** The mark's box at each size, in CSS px (wall-weather.css). */
export const DAY_MARK_PX: Readonly<Record<DayForecastSize, number>> = { week: 44, month: 34, line: 48 };

export function DayForecast({ weather, day, now, on, size = 'week', kit }: DayForecastProps) {
  const sky = forecastFor(weather, day, now);
  if (!sky) return null;
  const range = [sky.high ? `high ${sky.high}` : null, sky.low ? `low ${sky.low}` : null].filter(Boolean).join(', ');
  return (
    <span className="wall-dwx" data-size={size} data-on={on} role="img" aria-label={sky.label}>
      <span className="wall-dwx-mark" data-mark={sky.mark ?? undefined} aria-hidden="true">
        {sky.mark ? <KitPicture place="wx" name={sky.mark} on={on} size={DAY_MARK_PX[size]} kit={kit} /> : null}
      </span>
      {size === 'line'
        ? (
          <span className="wall-dwx-line" aria-hidden="true">
            {sky.word ? <b>{sky.word}</b> : null}
            {sky.word && range ? ', ' : ''}
            {range}
          </span>
        )
        : (
          <span className="wall-dwx-nums" aria-hidden="true">
            {sky.high ? <b>{sky.high}</b> : null}
            {sky.low ? <small>{sky.high ? sky.low : `Low ${sky.low}`}</small> : null}
          </span>
        )}
    </span>
  );
}
