import { useEffect, useRef, useState } from 'react';
import { api, type StudyVerseOrder, type StudyVerseOrderRow } from '../../api.ts';
import { kept } from '../../kept.ts';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';
import { byKids, words as houseWords } from '../../words.ts';

/**
 * Verse order (P8b; ISA F7): the order everyone meets a deck's new verses in. Anki's
 * Reposition New Cards done once for the house (AB-53): a parent moves a verse up, down, to the
 * front, or to a numbered place, and each move saves as it is made (ISC-69, 70). Undo moves the
 * last one back. Parents only: anyone else is told so and sees no control.
 *
 * The days on each verse are for someone on the deck's number who starts today; a verse still
 * waiting for a parent's Save has no cards yet and is marked so in words.
 */

export type Moving = { verse: string; reference: string; from: number; to: number };

export type VerseOrderViewProps = {
  order: StudyVerseOrder;
  perDay: number;
  go: (to: string) => void;
  busy: boolean;
  /** The last move, which Undo takes back. */
  last: Moving | null;
  status: string;
  repositioning: string | null;
  place: string;
  onMove: (verse: StudyVerseOrderRow, to: number, how: string) => void;
  onUndo: () => void;
  onReposition: (verse: string | null) => void;
  onPlace: (value: string) => void;
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Arrow({ up }: { up: boolean }) {
  return (
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={up ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
    </svg>
  );
}

/** What verse order shows; pure, so the tests render it from a real server payload. */
export function VerseOrderView(p: VerseOrderViewProps) {
  const { order, perDay, go } = p;
  const deck = order.deck.name;
  const decks = REMEMBRALL_PATHS.decks();
  const head = (
    <div className="ak-page-head">
      <a className="ak-link ak-back" href={decks} onClick={goTo(go, decks)}>Decks</a>
      <p className="eyebrow">{deck}</p>
      <h1 className="ak-page-title">Verse order</h1>
    </div>
  );
  if (!order.may_change) {
    return (
      <section className="ak-page" aria-label="Verse order">
        {head}
        <section className="card ak-refuse">
          <p className="ak-refuse-line">{byKids('Only Daddy or Mommy can change the verse order.', 'Only a Keeper can change the verse order.')}</p>
          <p className="meta">You meet new verses in the order they set, at your daily number.</p>
        </section>
      </section>
    );
  }
  const verses = order.verses;
  const total = verses.reduce((n, v) => n + v.cards, 0);
  let start = 0;
  return (
    <section className="ak-page" aria-label="Verse order">
      {head}
      <p className="ak-ground-meta">
        {count(verses.length, 'verse', 'verses')} · {count(total, 'card', 'cards')}
        {perDay > 0 && ` · ${Math.ceil(total / perDay)} days at ${perDay} a day`}
      </p>
      <section className="card vo-note" aria-label="How the order works">
        <p className="vo-lead">Everyone meets new cards in this order, at their daily number.</p>
        <p>Top to bottom, one verse at a time; inside a verse, in its pile's order. {deck} gives <b>{perDay} new cards a day</b>.</p>
        {verses[0] && <p className="vo-next">Next new cards come from <b>{verses[0].reference}</b></p>}
      </section>
      <p className="ak-ground-meta vo-status" role="status">
        {p.status && <span>{p.status}</span>}
        {p.last && (
          <button className="ak-link" type="button" disabled={p.busy} onClick={p.onUndo}>Undo</button>
        )}
      </p>
      <section className="card vo-list" aria-label="Verses in order">
        <ol className="ak-list">
          {verses.map((v, i) => {
            const first = Math.floor(start / Math.max(perDay, 1)) + 1;
            const lastDay = Math.floor((start + v.cards - 1) / Math.max(perDay, 1)) + 1;
            start += v.cards;
            const days = v.cards === 0 || perDay === 0 ? null : first === lastDay ? `day ${first}` : `days ${first}–${lastDay}`;
            return (
              <li key={v.id} className={`ak-row vo-row${p.last?.verse === v.id ? ' is-moved' : ''}`}>
                <span className="ak-pos">{i + 1}</span>
                <div className="ak-title">
                  {v.reference}
                  {i === 0 && <span className="ak-tag">Next new cards</span>}
                  {p.last?.verse === v.id && <span className="ak-tag ok">Moved</span>}
                  {v.status === 'waiting' && <span className="ak-tag draft">Waiting for a parent</span>}
                  <span className="ak-sub">
                    <span className="vo-nw">{count(v.cards, 'card', 'cards')}</span>
                    {days && <> · <span className="vo-nw">{days}</span></>}
                  </span>
                </div>
                <div className="vo-move">
                  <button className="ak-btn vo-arrow" type="button" aria-label={`Move ${v.reference} up`} disabled={p.busy || i === 0} onClick={() => p.onMove(v, i - 1, 'moved')}>
                    <Arrow up />
                  </button>
                  <button
                    className="ak-btn vo-arrow"
                    type="button"
                    aria-label={`Move ${v.reference} down`}
                    disabled={p.busy || i === verses.length - 1}
                    onClick={() => p.onMove(v, i + 1, 'moved')}
                  >
                    <Arrow up={false} />
                  </button>
                </div>
                <div className="vo-acts">
                  {i > 0 && (
                    <button className="ak-link" type="button" aria-label={`Move ${v.reference} to front`} disabled={p.busy} onClick={() => p.onMove(v, 0, 'moved')}>
                      Move to front
                    </button>
                  )}
                  <button
                    className="ak-link"
                    type="button"
                    aria-label={`Reposition ${v.reference}`}
                    aria-expanded={p.repositioning === v.id}
                    onClick={() => p.onReposition(p.repositioning === v.id ? null : v.id)}
                  >
                    Reposition…
                  </button>
                </div>
                {p.repositioning === v.id && (
                  <form
                    className="vo-repos"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const n = Number(p.place);
                      if (Number.isInteger(n) && n >= 1 && n <= verses.length) p.onMove(v, n - 1, 'repositioned');
                    }}
                  >
                    <label htmlFor="vo-place">Start position</label>
                    <input className="ak-input" id="vo-place" type="number" inputMode="numeric" min={1} max={verses.length} value={p.place} onChange={(e) => p.onPlace(e.target.value)} />
                    <button className="ak-btn" type="submit" disabled={p.busy}>OK</button>
                    <button className="ak-link" type="button" onClick={() => p.onReposition(null)}>Cancel</button>
                    <p className="meta">1 to {verses.length}. The other verses keep their order around it.</p>
                  </form>
                )}
              </li>
            );
          })}
        </ol>
        {verses.length === 0 && <p className="ak-empty">{deck} has no verses yet.</p>}
      </section>
      <p className="ak-ground-meta">Moves save as you make them and apply to everyone who studies {deck}. Only parents can open this page.</p>
    </section>
  );
}

export function VerseOrder({ slug, go }: { slug: string; go: (to: string) => void }) {
  // The load reads the order and its per-day number together, so a remembered order shows only beside a remembered
  // number: half a seed would draw every verse's days at 0 a day.
  const [seeded] = useState(() => {
    const order = kept(() => api.studyVerseOrder(slug));
    const options = order ? kept(() => api.studyOptions(slug)) : undefined;
    return order && options ? { order, perDay: options.options.new_per_day } : null;
  });
  const [order, setOrder] = useState<StudyVerseOrder | null>(seeded?.order ?? null);
  const [perDay, setPerDay] = useState(seeded?.perDay ?? 0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<Moving | null>(null);
  const [status, setStatus] = useState('');
  const [repositioning, setRepositioning] = useState<string | null>(null);
  const [place, setPlace] = useState('');
  const live = useRef(true);

  function load() {
    setLoadFailed(false);
    Promise.all([api.studyVerseOrder(slug), api.studyOptions(slug)]).then(
      ([next, options]) => {
        if (!live.current) return;
        setOrder(next);
        setPerDay(options.options.new_per_day);
      },
      () => {
        if (live.current) setLoadFailed(true);
      },
    );
  }

  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
    };
  }, [slug]);

  function send(verse: string, reference: string, to: number, say: (moved: Moving) => string, undoing: boolean) {
    if (busy || !order) return;
    setBusy(true);
    api.studySetVerseOrder(slug, { verse_id: verse, to }).then(
      (moved) => {
        if (!live.current) return;
        setOrder({ ...order, verses: moved.verses });
        const m = { verse, reference, from: moved.from, to: moved.to };
        setLast(undoing || !moved.moved ? null : m);
        setStatus(say(m));
        setRepositioning(null);
        setBusy(false);
      },
      () => {
        if (!live.current) return;
        setStatus(`Not saved: that move did not reach ${houseWords().house.mid}. Try again.`);
        setBusy(false);
      },
    );
  }

  if (!order) {
    return (
      <section className="ak-page" aria-label="Verse order">
        {loadFailed ? (
          <p className="ak-failed" role="alert">
            The verse order did not load.{' '}
            <button className="ak-link" type="button" onClick={load}>Try again</button>
          </p>
        ) : (
          <p className="ak-loading" role="status">Opening the verse order</p>
        )}
      </section>
    );
  }
  return (
    <VerseOrderView
      order={order}
      perDay={perDay}
      go={go}
      busy={busy}
      last={last}
      status={status}
      repositioning={repositioning}
      place={place}
      onMove={(v, to, how) =>
        send(v.id, v.reference, to, (m) => `${m.reference} ${how} to ${m.to + 1}.${m.to === 0 ? " Everyone's next new cards come from it." : ''}`, false)
      }
      onUndo={() => last && send(last.verse, last.reference, last.from, () => 'Move undone.', true)}
      onReposition={(verse) => {
        setRepositioning(verse);
        const at = order.verses.findIndex((v) => v.id === verse);
        setPlace(at >= 0 ? String(at + 1) : '');
      }}
      onPlace={setPlace}
    />
  );
}
