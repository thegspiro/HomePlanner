import { useEffect, useRef, useState } from 'react';
import { api, type StudyCardActionId, type StudyCounts, type StudyGrade, type StudyNext } from '../../api.ts';
import { CardFace, type Side } from './CardFace.tsx';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';
import { words as houseWords } from '../../words.ts';

/**
 * The study screen of the new Remembrall (P8a): Anki's reviewer, in the Burrow's look.
 *
 * - The front shows one button, Show Answer (ISC-20); the back shows Again, Hard, Good and Easy in
 *   that order, each with the time the server says that grade brings the card back (ISC-21, 22).
 * - The deck's three numbers stay on screen, each carrying its word, New, Learn or Due (ISC-23, 24);
 *   the current card's number is underlined, as Anki underlines it, never told by colour.
 * - When nothing is left today the screen reads Anki's line exactly (ISC-25).
 * - The screen holds only the deck's name, the numbers, the card, Show Answer or the grades, Edit for
 *   whoever may edit the card, Undo and More (ISC-32). Nothing on it asks for typing (ISC-90).
 * - Keys as in Anki: Space shows the answer and, on the back, is Good; 1 to 4 grade (ISC-27).
 * - One answer id per card shown (ISC-125): a second tap sends nothing while the first is out, and
 *   a retry sends the same id, so a double tap or a retried save is still one answer (ISC-33).
 * - A save that fails keeps the same card and says so, with Try again (ISC-34).
 */

export const CONGRATULATIONS = 'Congratulations! You have finished this deck for now.';

type Failure =
  | { what: 'load' }
  | { what: 'answer'; rating: StudyGrade }
  | { what: 'act'; action: StudyCardActionId; days?: number }
  | { what: 'undo' };

export const FAILURE_WORDS: Record<Failure['what'], string> = {
  load: 'The cards did not load.',
  get answer() { return `Not saved: your answer did not reach ${houseWords().house.mid}.`; },
  get act() { return `Not saved: that did not reach ${houseWords().house.mid}.`; },
  get undo() { return `Undo did not reach ${houseWords().house.mid}.`; },
};

/** Anki's Set Due Date question; the Burrow takes a whole number of days. */
export const SET_DUE_QUESTION = 'Show card in how many days?\n0 = today';

/** An answer id the server accepts (`[A-Za-z0-9_.:-]{8,128}`); random enough on the house's plain-HTTP origin. */
export function newAnswerId(): string {
  const bytes = new Uint8Array(16);
  const random = (globalThis as { crypto?: Crypto }).crypto;
  if (random && typeof random.getRandomValues === 'function') random.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return `ans-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const QUEUE_COUNT = { new: 'new', learning: 'learn', review: 'due' } as const;

/** The three numbers, each with its word (ISC-24). `current` is underlined, as Anki underlines it. */
export function StudyCountsLine({ counts, current }: { counts: StudyCounts; current: keyof StudyCounts | null }) {
  const one = (k: keyof StudyCounts, word: string) => (
    <li className={`ak-count${current === k ? ' is-current' : ''}`} data-q={k} aria-current={current === k ? 'true' : undefined}>
      <b>{counts[k]}</b>
      {word}
    </li>
  );
  return (
    <ul className="ak-counts" aria-label="Cards left today">
      {one('new', 'New')}
      {one('learn', 'Learn')}
      {one('due', 'Due')}
    </ul>
  );
}

export type StudyViewProps = {
  view: StudyNext;
  side: Side;
  pending: boolean;
  failed: Failure | null;
  menu: boolean;
  decks: string;
  onReveal: () => void;
  onGrade: (rating: StudyGrade) => void;
  onUndo: () => void;
  onEdit: () => void;
  onMenu: () => void;
  onAct: (action: StudyCardActionId) => void;
  onRetry: () => void;
  onDecks: (e: { preventDefault(): void }) => void;
};

/** What the study screen shows; pure, so the tests render it without a browser. */
export function StudyView(p: StudyViewProps) {
  const { view, side, pending, failed } = p;
  const card = view.card;
  const failure = failed && (
    <p className="ak-failed" role="alert">
      {FAILURE_WORDS[failed.what]}{' '}
      <button className="ak-link" type="button" onClick={p.onRetry} disabled={pending}>Try again</button>
    </p>
  );
  const undo = (
    <button className="ak-link" type="button" onClick={p.onUndo} disabled={pending || view.undo < 1} title="Undo (Z)" aria-keyshortcuts="z">
      Undo
    </button>
  );

  if (!card) {
    return (
      <section className="ak-study" aria-label={view.deck.name}>
        <div className="ak-study-top">
          <a className="ak-link" href={p.decks} onClick={p.onDecks}>Decks</a>
          <p className="ak-study-deck">{view.deck.name}</p>
        </div>
        <div className="card ak-congrats">
          <p className="ak-congrats-line">{CONGRATULATIONS}</p>
        </div>
        {(failure || view.undo > 0) && (
          <div className="ak-bar">
            {failure}
            <div className="ak-tray">{undo}</div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="ak-study" aria-label={view.deck.name}>
      <div className="ak-study-top">
        <p className="ak-study-deck">{view.deck.name}</p>
        <StudyCountsLine counts={view.counts} current={QUEUE_COUNT[card.queue]} />
      </div>
      <CardFace card={card} side={side} />
      <div className="ak-bar">
        {failure}
        {side === 'front' ? (
          <button className="ak-btn primary ak-show" type="button" onClick={p.onReveal} disabled={pending} title="Show Answer (Space)" aria-keyshortcuts="Space">
            Show Answer
          </button>
        ) : (
          <div className="ak-grades" role="group" aria-label="Grade this card">
            {card.buttons.map((b) => (
              <button
                key={b.rating}
                className="ak-grade"
                type="button"
                data-ease={b.rating}
                disabled={pending}
                onClick={() => p.onGrade(b.rating)}
                title={`${b.label} (${b.rating})`}
                aria-keyshortcuts={String(b.rating)}
              >
                <span className="ak-time">{b.time}</span>
                <span className="ak-ease">{b.label}</span>
              </button>
            ))}
          </div>
        )}
        <div className="ak-tray">
          <div className="ak-tray-side">
            {undo}
            {view.may_edit && (
              <button className="ak-link" type="button" onClick={p.onEdit} disabled={pending} title="Edit (E)" aria-keyshortcuts="e">
                Edit
              </button>
            )}
          </div>
          <div className="ak-more">
            <button className="ak-link" type="button" onClick={p.onMenu} disabled={pending} aria-haspopup="menu" aria-expanded={p.menu}>
              More
            </button>
            {p.menu && (
              <ul className="ak-menu" role="menu" aria-label="Card actions">
                {view.more.map((a) => (
                  <li key={a.id} role="none">
                    <button type="button" role="menuitem" disabled={pending} onClick={() => p.onAct(a.id)}>
                      {a.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Keys the screen leaves alone: anything typed into a field. */
function typing(target: EventTarget | null): boolean {
  const el = target as Element | null;
  return !!el && typeof el.closest === 'function' && el.closest('input, textarea, select, [contenteditable]') !== null;
}

export function Study({ slug, user = null, go }: { slug: string; user?: string | null; go: (to: string) => void }) {
  const [view, setView] = useState<StudyNext | null>(null);
  const [side, setSide] = useState<Side>('front');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<Failure | null>(null);
  const [menu, setMenu] = useState(false);
  // Set at once, before any re-render: a second tap in the same moment finds the screen busy.
  const busy = useRef(false);
  // What is on screen right now. A tap that reaches a handler from an older render (the card it
  // grades has already gone) finds a different card or side here and sends nothing.
  const shown = useRef<{ answerId: string; at: number; cardId: string | null; side: Side }>({ answerId: '', at: 0, cardId: null, side: 'front' });
  const live = useRef(true);
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  const decks = REMEMBRALL_PATHS.decks(user);

  /** A card (or the congratulations line) comes on screen: a new showing, a new answer id. */
  function show(next: StudyNext) {
    shown.current = { answerId: newAnswerId(), at: Date.now(), cardId: next.card?.id ?? null, side: 'front' };
    setView(next);
    setSide('front');
    setMenu(false);
    setFailed(null);
  }

  function send<T>(failure: Failure, request: () => Promise<T>, done: (reply: T) => void) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setFailed(null);
    let sent: Promise<T>;
    try {
      sent = request();
    } catch (error) {
      sent = Promise.reject(error);
    }
    sent.then(
      (reply) => {
        busy.current = false;
        if (!live.current) return;
        setPending(false);
        done(reply);
      },
      () => {
        busy.current = false;
        if (!live.current) return;
        setPending(false);
        setFailed(failure);
      },
    );
  }

  const load = () => send({ what: 'load' }, () => api.studyNext(slug, user), show);

  function reveal() {
    if (!view?.card || side !== 'front' || busy.current || shown.current.cardId !== view.card.id) return;
    shown.current.side = 'back';
    setSide('back');
    setMenu(false);
  }

  function grade(rating: StudyGrade) {
    const card = view?.card;
    if (!card || side !== 'back' || shown.current.cardId !== card.id || shown.current.side !== 'back') return;
    const { answerId, at } = shown.current;
    send(
      { what: 'answer', rating },
      () => api.studyAnswer({ card_id: card.id, rating, answer_id: answerId, duration_ms: Math.max(0, Math.round(Date.now() - at)) }, user),
      (reply) => show(reply.next),
    );
  }

  function undo() {
    if (!view || view.undo < 1) return;
    send({ what: 'undo' }, () => api.studyUndo(user), (reply) => {
      if (reply.next && reply.next.deck.slug === slug) show(reply.next);
      else load();
    });
  }

  function act(action: StudyCardActionId, days?: number) {
    const card = view?.card;
    if (!card) return;
    if (action === 'set_due' && days === undefined) {
      const said = typeof window !== 'undefined' && typeof window.prompt === 'function' ? window.prompt(SET_DUE_QUESTION, '1') : null;
      if (said === null) return;
      const n = Number(said.trim());
      if (!said.trim() || !Number.isInteger(n) || n < 0) return;
      days = n;
    }
    setMenu(false);
    send({ what: 'act', action, days }, () => api.studyCardAct(card.id, action, days, user), (reply) => show(reply.next));
  }

  function retry() {
    if (!failed) return;
    if (failed.what === 'load') load();
    else if (failed.what === 'answer') grade(failed.rating);
    else if (failed.what === 'act') act(failed.action, failed.days);
    else undo();
  }

  function edit() {
    if (view?.card && view.may_edit) go(REMEMBRALL_PATHS.edit(view.card.note_id, slug));
  }

  keys.current = (e) => {
    if (e.defaultPrevented || e.altKey || e.repeat || typing(e.target)) return;
    const key = e.key;
    if ((key === 'z' || key === 'Z') && !e.shiftKey) {
      e.preventDefault();
      undo();
      return;
    }
    if (e.metaKey || e.ctrlKey) return;
    if (key === 'Escape') {
      if (menu) setMenu(false);
      else go(decks);
      return;
    }
    if (!view?.card) return;
    if (key === ' ') {
      e.preventDefault();
      if (side === 'front') reveal();
      else grade(3);
      return;
    }
    if (side === 'back' && (key === '1' || key === '2' || key === '3' || key === '4')) {
      e.preventDefault();
      grade(Number(key) as StudyGrade);
      return;
    }
    if ((key === 'e' || key === 'E') && view.may_edit) {
      e.preventDefault();
      edit();
    }
  };

  useEffect(() => {
    live.current = true;
    load();
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', onKey);
    return () => {
      live.current = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [slug, user]);

  if (!view) {
    return (
      <section className="ak-study" aria-label="Study">
        {failed ? (
          <p className="ak-failed" role="alert">
            {FAILURE_WORDS.load}{' '}
            <button className="ak-link" type="button" onClick={retry} disabled={pending}>Try again</button>
          </p>
        ) : (
          <p className="ak-loading" role="status">Opening the deck</p>
        )}
      </section>
    );
  }

  return (
    <StudyView
      view={view}
      side={side}
      pending={pending}
      failed={failed}
      menu={menu}
      decks={decks}
      onReveal={reveal}
      onGrade={grade}
      onUndo={undo}
      onEdit={edit}
      onMenu={() => setMenu(!menu)}
      onAct={(a) => act(a)}
      onRetry={retry}
      onDecks={goTo(go, decks)}
    />
  );
}
