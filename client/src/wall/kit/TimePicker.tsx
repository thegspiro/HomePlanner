/**
 * The wall's time picker (run ISA wall-kit ISC-61, ISC-119;
 * approved mockup beats-5-add-event, the "Time" step): a gold-ringed clock
 * face 620 px across whose twelve hours are buttons 100 px round, the quarter
 * hours and AM or PM as tiles 120 px tall, All day, and how long the event
 * lasts. Every control is an HTML button; the face and its hands are drawn
 * behind them and take no touch.
 *
 * The time is the holder's (`value`, `onChange`), as a `WallTime`. The hour
 * chosen is told by the hands pointing at it and its filled ring, a minute, a
 * half of the day or a length by a tick, and the whole time is written out in
 * words under the tiles; with All day on, the clock is set aside and says so.
 */
import type { CSSProperties } from 'react';
import { KitIcon } from './KitIcon.tsx';
import {
  clockWords, handAngles, hourSpot, LENGTHS, lengthWords, QUARTERS, timeParts, timeWords, withHalf, withHour, withMinute,
  type DayHalf, type WallTime,
} from './pickers.ts';
import './wall-kit.css';

/** The room the picker takes on the stage, in px: the mockup's panel under the event card. */
export const TIME_PICKER_BOX = { width: 1832, height: 668 } as const;

/** How far each hour sits from the face's centre, in px: the mockup's ring of numbers. */
export const HOUR_RADIUS = 222;

const HALVES: readonly { half: DayHalf; words: string }[] = [
  { half: 'AM', words: 'morning' },
  { half: 'PM', words: 'afternoon, evening' },
];

export type TimePickerProps = {
  value: WallTime;
  onChange: (next: WallTime) => void;
  /** The lengths offered, in minutes; an empty list leaves out "How long". */
  lengths?: readonly number[];
  /** False leaves out All day. */
  allDay?: boolean;
};

export function TimePicker({ value, onChange, lengths = LENGTHS, allDay = true }: TimePickerProps) {
  const validStart = Number.isFinite(value.start);
  const parts = validStart ? timeParts(value.start) : null;
  const hour = parts?.hour ?? null;
  const minute = parts?.minute ?? null;
  const half = parts?.half ?? null;
  const angles = validStart ? handAngles(value.start) : { hour: 0, minute: 0 };
  const off = allDay && value.allDay;
  const choice = (on: boolean, extra = '') => `wall-kit-chip${extra}${on ? ' is-on' : ''}`;
  return (
    <div className={`wall-kit-time${off ? ' is-all-day' : ''}`} role="group" aria-label="What time">
      <div className="wall-kit-clock">
        <span className="wall-kit-ask">Tap the hour</span>
        <div className="wall-kit-dial">
          <div className="wall-kit-face">
            <i className="wall-kit-hand is-hour" style={{ rotate: `${angles.hour}deg` } as CSSProperties} />
            <i className="wall-kit-hand is-minute" style={{ rotate: `${angles.minute}deg` } as CSSProperties} />
            <i className="wall-kit-cap" />
            {Array.from({ length: 12 }, (_, index) => index + 1).map((each) => {
              const spot = hourSpot(each, HOUR_RADIUS);
              return (
                <button
                  key={each}
                  type="button"
                  className={`wall-kit-hour${parts !== null && each === hour ? ' is-on' : ''}`}
                  style={{ left: `calc(50% + ${spot.x}px)`, top: `calc(50% + ${spot.y}px)` }}
                  data-hour={each}
                  aria-pressed={parts !== null && each === hour}
                  aria-label={`${each} o'clock`}
                  disabled={off}
                  onClick={() => onChange(withHour(value, each))}
                >
                  {each}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="wall-kit-time-mid">
        <span className="wall-kit-ask">Minutes</span>
        <div className="wall-kit-tiles">
          {QUARTERS.map((each) => (
            <button key={each} type="button" className={choice(parts !== null && each === minute, ' is-big')} data-minute={each} aria-pressed={parts !== null && each === minute} disabled={off} onClick={() => onChange(withMinute(value, each))}>
              {parts !== null && each === minute ? <KitIcon name="tick" /> : null}
              <span>:{String(each).padStart(2, '0')}</span>
            </button>
          ))}
        </div>
        <span className="wall-kit-ask">AM or PM</span>
        <div className="wall-kit-tiles">
          {HALVES.map((each) => (
            <button key={each.half} type="button" className={choice(parts !== null && each.half === half, ' is-big')} data-half={each.half} aria-pressed={parts !== null && each.half === half} disabled={off} onClick={() => onChange(withHalf(value, each.half))}>
              {parts !== null && each.half === half ? <KitIcon name="tick" /> : null}
              <span>{each.half}<small>{each.words}</small></span>
            </button>
          ))}
        </div>
        <p className="wall-kit-time-words" aria-live="polite">
          {off ? 'All day: the clock is not needed.' : !validStart ? '' : lengths.length ? `${timeWords({ ...value, allDay: false })} · ${lengthWords(value.length)}` : `Starts ${clockWords(value.start)}`}
        </p>
      </div>
      <div className="wall-kit-time-side">
        {allDay ? (
          <>
            <span className="wall-kit-ask">Or</span>
            <button type="button" className={`wall-kit-all-day${off ? ' is-on' : ''}`} aria-pressed={off} onClick={() => onChange({ ...value, allDay: !off })}>
              <i className="wall-kit-box">{off ? <KitIcon name="tick" /> : null}</i>
              <span><b>All day</b><small>{off ? 'on: a band across the top of the day' : 'no time: a band across the top of the day'}</small></span>
            </button>
          </>
        ) : null}
        {lengths.length ? (
          <>
            <span className="wall-kit-ask">How long</span>
            <div className="wall-kit-lengths">
              {lengths.map((each) => (
                <button key={each} type="button" className={choice(each === value.length)} data-length={each} aria-pressed={each === value.length} disabled={off} onClick={() => onChange({ ...value, length: each })}>
                  {each === value.length ? <KitIcon name="tick" /> : null}
                  <span>{lengthWords(each)}</span>
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
