/**
 * The wall's day picker (run ISA wall-kit ISC-61, ISC-119;
 * approved mockup beats-5-add-event, the "Day" step): two weeks of cream tiles,
 * Sunday first, each 246 px tall with its date at 64 px, plus Today and
 * Tomorrow, and Earlier and Later by two weeks. A tile shows what its holder
 * says about the day (`about`: "3 things on", a forecast mark), so the picker
 * itself reads nothing.
 *
 * The chosen day is the holder's (`value`, `onChange`); the picker keeps only
 * which two weeks show, and opens on the two weeks holding the chosen day.
 * Picked is told by the word PICKED with a tick and a heavier ring, today by
 * the word TODAY; a day gone by or past `last` cannot be picked and says
 * "past" or "too far" on its tile.
 */
import { useState, type ReactNode } from 'react';
import { KitIcon } from './KitIcon.tsx';
import { dayAfter, dayPage, pageOf, WEEK_HEADS } from './pickers.ts';
import './wall-kit.css';

/** The room the picker takes on the stage, in px: the mockup's panel under the event card. */
export const DAY_PICKER_BOX = { width: 1832, height: 668 } as const;

/** What a tile says about its day besides its date: a short line, and something drawn at its foot. */
export type DayAbout = { words?: string; foot?: ReactNode };

export type DayPickerProps = {
  /** The house's today (`wallToday`), YYYY-MM-DD. */
  today: string;
  value: string | null;
  onChange: (day: string) => void;
  /** The last day that may be picked, when the holder has one. */
  last?: string;
  about?: (day: string) => DayAbout | null;
  /** The question over the tiles; "Which day?" unless the holder says. */
  question?: string;
};

export function DayPicker({ today, value, onChange, last, about, question = 'Which day?' }: DayPickerProps) {
  const [page, setPage] = useState(() => (value ? pageOf(today, value) : 0));
  // A quick pick shows the two weeks it lands in; the value is read at the tap, never inside an updater.
  const pick = (day: string) => {
    setPage(pageOf(today, day));
    onChange(day);
  };
  return <DayPickerView today={today} value={value} page={page} last={last} about={about} question={question} onPick={pick} onPage={setPage} />;
}

export type DayPickerViewProps = Omit<DayPickerProps, 'onChange' | 'question'> & {
  page: number;
  question: string;
  onPick: (day: string) => void;
  onPage: (page: number) => void;
};

export function DayPickerView({ today, value, page, last, about, question, onPick, onPage }: DayPickerViewProps) {
  const shown = dayPage(today, page, last);
  const tomorrow = dayAfter(today, 1);
  const quick = (day: string, word: string) => (
    <button type="button" className={`wall-kit-bar-btn${value === day ? ' is-on' : ''}`} aria-pressed={value === day} disabled={!!last && day > last} onClick={() => onPick(day)}>
      <span>{word}</span>
    </button>
  );
  return (
    <div className="wall-kit-days" role="group" aria-label={question}>
      <div className="wall-kit-days-head">
        <span className="wall-kit-ask">{question}</span>
        {quick(today, 'Today')}
        {quick(tomorrow, 'Tomorrow')}
        <span className="wall-kit-range">{shown.range}</span>
        {shown.earlier ? (
          <button type="button" className="wall-kit-bar-btn" aria-label="Two weeks earlier" onClick={() => onPage(shown.page - 1)}>
            <KitIcon name="earlier" /><span>Earlier</span>
          </button>
        ) : null}
        {shown.later ? (
          <button type="button" className="wall-kit-bar-btn" aria-label="Two weeks later" onClick={() => onPage(shown.page + 1)}>
            <span>Later</span><KitIcon name="later" />
          </button>
        ) : null}
      </div>
      <div className="wall-kit-week-heads" aria-hidden="true">
        {WEEK_HEADS.map((head) => <span key={head}>{head}</span>)}
      </div>
      <div className="wall-kit-day-grid">
        {shown.tiles.map((tile) => {
          const picked = tile.day === value && !tile.shut;
          const said = tile.shut ? null : about?.(tile.day) ?? null;
          return (
            <button
              key={tile.day}
              type="button"
              className={`wall-kit-day${picked ? ' is-picked' : ''}${tile.top === 'TODAY' ? ' is-today' : ''}${tile.shut ? ' is-shut' : ''}`}
              data-day={tile.day}
              aria-pressed={picked}
              aria-label={`${tile.words}${tile.shut ? `, ${tile.shut}` : picked ? ', picked' : ''}`}
              disabled={!!tile.shut}
              onClick={() => onPick(tile.day)}
            >
              {picked ? <i className="wall-kit-picked"><KitIcon name="tick" />PICKED</i> : null}
              <span className="wall-kit-date"><b>{tile.date}</b>{tile.top ? <small>{tile.top}</small> : null}</span>
              {tile.shut ? <span className="wall-kit-day-words">{tile.shut}</span> : said?.words ? <span className="wall-kit-day-words">{said.words}</span> : null}
              {said?.foot ? <span className="wall-kit-day-foot">{said.foot}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
