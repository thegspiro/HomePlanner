import { useEffect, useRef, useState } from 'react';
import { api, type CardAction, type DayCounts, type GuidedView, type QueueCard } from '../api.ts';
import { opensGuided } from '../guided-review.ts';
import { GuidedReview, GuidedLoadError } from './GuidedReview.tsx';
import { CardFace, isUsableScramble } from '../CardFace.tsx';
import { Masthead } from '../ui.tsx';
import { Icon } from '../icons.tsx';
import { inMemoryWords, words as houseWords } from '../words.ts';

type Rating = 1 | 2 | 3 | 4;
/** 0 is "I read it" — only ever sent from the read rung. */
type Answer = 0 | Rating;
export type ScrambleState = Record<string, number[]>;
export type ScrambleAction =
  | {
      type: 'place';
      cardId: string;
      index: number;
      slipCount: number;
    }
  | { type: 'return'; cardId: string; index: number }
  | { type: 'reset' };
export type ScrambleMove = Exclude<ScrambleAction, { type: 'reset' }>;
export type ScrambleFocus = { cardId: string; index: number } | null;

export function resetScrambleState(): ScrambleState {
  return {};
}

export function scrambleReducer(
  current: ScrambleState,
  action: ScrambleAction,
): ScrambleState {
  if (action.type === 'reset') return resetScrambleState();
  const placed = current[action.cardId] ?? [];
  if (action.type === 'place') {
    if (
      !Number.isInteger(action.index) ||
      action.index < 0 ||
      action.index >= action.slipCount ||
      placed.includes(action.index)
    ) {
      return current;
    }
    return { ...current, [action.cardId]: [...placed, action.index] };
  }
  if (!placed.includes(action.index)) return current;
  return {
    ...current,
    [action.cardId]: placed.filter((index) => index !== action.index),
  };
}

export function ReviewGrades({
  previews,
  busy,
  onAnswer,
}: {
  previews: QueueCard['previews'];
  busy: boolean;
  onAnswer: (rating: Rating) => void;
}) {
  return (
    <div className="grades">
      <button type="button" onClick={() => onAnswer(1)} disabled={busy}>
        Again<span>{previews.again}</span>
      </button>
      <button type="button" onClick={() => onAnswer(2)} disabled={busy}>
        Hard<span>{previews.hard}</span>
      </button>
      <button
        type="button"
        className="good"
        onClick={() => onAnswer(3)}
        disabled={busy}
      >
        Good<span>{previews.good}</span>
      </button>
      <button type="button" onClick={() => onAnswer(4)} disabled={busy}>
        Easy<span>{previews.easy}</span>
      </button>
    </div>
  );
}

/** The complete stateless work seam exercised by the scramble integration test. */
export function ReviewCard({
  card,
  shown,
  busy,
  scrambleOrder,
  scrambleFocus,
  onScrambleAction,
  onReveal,
  onAnswer,
}: {
  card: QueueCard;
  shown: boolean;
  busy: boolean;
  scrambleOrder: number[];
  scrambleFocus: ScrambleFocus;
  onScrambleAction: (action: ScrambleMove) => void;
  onReveal: () => void;
  onAnswer: (rating: Answer) => void;
}) {
  const rendered = card.render;
  const reading = rendered.mode === 'read';
  const unavailable =
    rendered.mode === 'scramble' && !isUsableScramble(rendered);
  const face = (
    <CardFace
      card={rendered}
      shown={shown}
      captionExtra={
        card.leech ? <span className="tricky">a tricky one</span> : null
      }
      scrambleOrder={scrambleOrder}
      scrambleFocusIndex={
        scrambleFocus?.cardId === card.card_id
          ? scrambleFocus.index
          : undefined
      }
      onScramblePlace={
        rendered.mode === 'scramble'
          ? (index) =>
              onScrambleAction({
                type: 'place',
                cardId: card.card_id,
                index,
                slipCount: rendered.slips?.length ?? 0,
              })
          : undefined
      }
      onScrambleReturn={
        rendered.mode === 'scramble'
          ? (index) =>
              onScrambleAction({
                type: 'return',
                cardId: card.card_id,
                index,
              })
          : undefined
      }
    />
  );

  // The bottom rung of a verse's ladder asks nothing, so there is nothing to
  // reveal and nothing to grade: she reads the passage whole and says she is
  // ready. One full-width button, and the answer it sends is rating 0.
  if (reading) {
    return (
      <>
        <div className="work">{face}</div>
        <div style={{ height: 16 }} />
        <button
          className="cta"
          type="button"
          aria-label="Ready"
          disabled={busy}
          onClick={() => onAnswer(0)}
        >
          Ready
        </button>
      </>
    );
  }

  return (
    <>
      <div className="work">
        {face}
        {shown ? (
          ReviewGrades({ previews: card.previews, busy, onAnswer })
        ) : null}
      </div>

      {!shown && !unavailable ? (
        <>
          <div style={{ height: 16 }} />
          <button
            className="cta"
            type="button"
            aria-label="Reveal answer"
            onClick={onReveal}
          >
            Reveal
          </button>
        </>
      ) : shown ? (
        <>
          <div style={{ height: 12 }} />
          <p className="work-caption">Mastered when it survives three weeks away.</p>
        </>
      ) : null}
    </>
  );
}

export function ReviewMasthead({
  sub,
  onLeave,
}: {
  sub: string;
  onLeave: () => void;
}) {
  return (
    <div className="review-masthead">
      <button
        type="button"
        className="review-leave"
        aria-label={`Back to ${houseWords().house.mid}`}
        onClick={onLeave}
      >
        <Icon name="arrowLeft" />
      </button>
      <Masthead title="The Remembrall" sub={sub} />
      <span className="review-masthead-balance" aria-hidden="true" />
    </div>
  );
}

/**
 * The Remembrall's work surface.
 *
 * Deliberately the one screen in The Burrow with no ornament on it: no corner
 * flourishes, no gold rules inside the card, nothing competing with the verse.
 *
 * Everything added in phase 2 sits OUTSIDE the card for that reason — undo, the
 * card menu and the day's news are all on the ground below it, in ground ink.
 */
export function Review({ onLeave }: { onLeave: () => void }) {
  const deckId = reviewDeckId(window.location.search);
  const cardsOnly = new URLSearchParams(window.location.search).get('cards') === '1';
  const [guided, setGuided] = useState<GuidedView | null>(null);
  const [guidedAllowance, setGuidedAllowance] = useState(10);
  const [loadError, setLoadError] = useState(false);
  const [cards, setCards] = useState<QueueCard[] | null>(null);
  const [day, setDay] = useState<DayCounts | null>(null);
  const [at, setAt] = useState(0);
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState(0);
  const [menu, setMenu] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scrambles, setScrambles] = useState<ScrambleState>(() =>
    resetScrambleState(),
  );
  const [scrambleFocus, setScrambleFocus] = useState<ScrambleFocus>(null);
  const started = useRef(Date.now());

  function load(reset = false) {
    setLoadError(false);
    return api
      .queue(40, deckId)
      .then(async (q) => {
        // A global task may belong to another deck. Check the actual verse
        // inventory so an empty ordinary-card deck still gets its old screen.
        const hasVerses = q.guided && !cardsOnly
          ? (await api.ladder(q.user)).ladder.some(passage => !deckId || passage.deck.id === deckId)
          : false;
        const guidedScreen = opensGuided(q, deckId, cardsOnly, hasVerses);
        if (guidedScreen) setGuidedAllowance((await api.guidedPrefs()).guided_minutes);
        setCards(q.cards);
        setDay(q.day);
        setGuided(guidedScreen ? q.guided! : null);
        if (reset) {
          setAt(0);
          setShown(false);
          setScrambles(resetScrambleState());
          setScrambleFocus(null);
          started.current = Date.now();
        }
      })
      .catch(() => setLoadError(true));
  }

  useEffect(() => {
    void load(true);
  }, [deckId, cardsOnly]);

  const card = cards?.[at];

  /**
   * Answer the prompt on screen.
   *
   * Since tracked issue the queue is REFETCHED after every answer rather than
   * walked with an index, because the server genuinely re-orders it: a verse
   * just answered sinks below every other verse (the gap rule), and a verse
   * that climbs a rung comes back later in the same sitting at a harder
   * prompt. Walking a stale list would serve her the same verse twice in a
   * row — which is the whole complaint this change answers.
   *
   * `done` keeps counting locally, because it is a count of HER answers in
   * this sitting and no refetch can tell us that.
   *
   * A verse is answered by note; a card by id. `card.kind` decides, and
   * nothing else does — `/cards/:id/act` refuses a verse outright.
   */
  async function answer(rating: Answer) {
    if (!card || busy) return;
    const spent = Date.now() - started.current;
    const answered = card;
    setBusy(true);
    setShown(false);
    setMenu(false);
    setSaid(null);
    setScrambles(resetScrambleState());
    setScrambleFocus(null);
    setDone((d) => d + 1);
    started.current = Date.now();
    try {
      await api.review(
        answered.kind === 'verse' ? { note_id: answered.note_id } : answered.card_id,
        rating,
        spent,
      );
    } catch {
      /* The schedule is server-side; a dropped write simply leaves it due. */
    }
    try {
      await load(true);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Take back the last answer.
   *
   * The whole queue is refetched rather than patched, because undoing an answer
   * also releases the passage's other cards — the session genuinely changes
   * shape, and pretending otherwise would show her a stale list.
   */
  async function undo() {
    if (busy) return;
    setBusy(true);
    try {
      const out = await api.undo();
      if (out.undone) {
        setDone((d) => Math.max(0, d - 1));
        setSaid('took that back');
        await load(true);
      } else {
        setSaid('nothing to take back');
      }
    } catch {
      setSaid('that did not go through');
    } finally {
      setBusy(false);
    }
  }

  /**
   * Put this away, bring it back later, start it over.
   *
   * These now happen to the VERSE when a verse is on screen, because that is
   * what holds the schedule — and `/cards/:id/act` refuses a verse card
   * outright, so picking the wrong route is an error, not a near miss.
   */
  async function act(action: CardAction, days?: number) {
    if (!card || busy) return;
    setBusy(true);
    setMenu(false);
    try {
      if (card.kind === 'verse') {
        await api.verseAct(card.note_id, action, days);
      } else {
        await api.cardAct(card.card_id, action, days);
      }
      setSaid(
        action === 'bury'
          ? 'back tomorrow'
          : action === 'suspend'
            ? 'put away'
            : action === 'forget'
              ? 'starting over'
              : 'moved',
      );
      await load(true);
    } catch {
      setSaid('that did not go through');
    } finally {
      setBusy(false);
    }
  }

  if (loadError) return <GuidedLoadError onLeave={onLeave} onRetry={() => void load(true)} />;
  if (guided) return <GuidedReview key={deckId ?? 'all'} initial={guided} deckId={deckId}
    allowance={guidedAllowance} hasCards={!!cards?.length} onLeave={onLeave} onModeChanged={() => void load(true)} />;

  if (cards === null) {
    return (
      <div className="app"><div className="weave" /><div className="inner touch">
        <ReviewMasthead onLeave={onLeave} sub="opening the book" />
      </div></div>
    );
  }

  if (!card) {
    return (
      <div className="app">
        <div className="weave" />
        <div className="inner touch">
          <ReviewMasthead onLeave={onLeave} sub={done ? 'that is the lot' : 'nothing due'} />
          <div className="done-mark">
            <p className="big">{done ? `${done} done.` : 'Nothing due today.'}</p>
            <p className="sub">{restingLine(done, day, deckId)}</p>
          </div>
          <div className="pad">
            {done > 0 ? (
              <>
                <button className="cta quiet" onClick={undo} disabled={busy}>↶ Undo the last one</button>
                <div style={{ height: 10 }} />
              </>
            ) : null}
            <button className="cta" onClick={onLeave}>Back to {houseWords().house.mid}</button>
          </div>
        </div>
      </div>
    );
  }

  const total = cards.length;
  const placed = scrambles[card.card_id] ?? [];

  return (
    <div className="app">
      <div className="weave" />
      <div className="inner touch">
        {/*
          The queue is refetched after every answer, so `at` is 0 again each
          time and cannot count her through the day. What she has answered is
          `done`, and what the day looks like from here is that plus what is
          still queued.
        */}
        <ReviewMasthead onLeave={onLeave} sub={reviewSub(card, done, done + total)} />

        {/*
          Once per sitting, before her first answer — for the same reason: `at`
          is 0 on every card now, and a gentle welcome repeated forty times is
          not gentle.
        */}
        {day?.catchingUp && day.backlog > 0 && done === 0 ? (
          // A child back after a fortnight meets a manageable number and a
          // sentence that does not read as a telling-off. The scheduler is
          // allowed to be behind; she should not be made to feel it.
          <p className="work-caption catchup">
            You have been away — here is a gentle start. {day.backlog} more are waiting, and they
            will come a few at a time.
          </p>
        ) : null}

        <div style={{ height: 16 }} />
        <div className="pad">
          <ReviewCard
            card={card}
            shown={shown}
            busy={busy}
            scrambleOrder={placed}
            scrambleFocus={scrambleFocus}
            onScrambleAction={(action) => {
              const nextFocus = {
                cardId: action.cardId,
                index: action.index,
              };
              setScrambleFocus(nextFocus);
              setScrambles((current) => scrambleReducer(current, action));
            }}
            onReveal={() => setShown(true)}
            onAnswer={(rating) => void answer(rating)}
          />

          {/* On the ground, outside the card — the work surface stays clean. */}
          <div className="tray">
            <button className="quietly" onClick={undo} disabled={busy || done === 0}>↶ Undo</button>
            <span className="grow" />
            {said ? <span className="whisper">{said}</span> : null}
            <button className="quietly" onClick={() => setMenu((m) => !m)} disabled={busy} aria-pressed={menu}>
              ⋯ More
            </button>
          </div>

          {menu ? (
            <div className="tray options">
              <button className="quietly" onClick={() => act('bury')}>Not today</button>
              <button className="quietly" onClick={() => act('due', 0)}>Tonight</button>
              <button className="quietly" onClick={() => act('due', 7)}>Next week</button>
              <button className="quietly" onClick={() => act('suspend')}>Put away</button>
              <button className="quietly" onClick={() => act('forget')}>Start over</button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * What to say when the queue is empty.
 *
 * "Nothing due" is true and unhelpful when forty cards are actually waiting
 * behind a ceiling. Say which kind of empty it is.
 */
export function reviewDeckId(search: string): string | undefined {
  return new URLSearchParams(search).get('deck')?.trim() || undefined;
}

/**
 * What the masthead says under "The Remembrall".
 *
 * A card still counts its way through the day's list, because that is what a
 * card is: one of N things to get through. A VERSE cannot honestly say that —
 * the queue is refetched and re-ordered after every answer, and the same verse
 * comes back a rung higher, so "3 of 11" would be a different 11 each time.
 * What is true and steady for a verse is where she stands on its ladder.
 */
export function reviewSub(
  card: Pick<QueueCard, 'deck' | 'kind' | 'level' | 'max_level'>,
  /** How many she has already answered in this sitting. */
  answered: number,
  /** Those plus what is still queued — what the day looks like from here. */
  total: number,
): string {
  return card.kind === 'verse'
    ? `${card.deck} · Level ${card.level} of ${card.max_level}`
    : `${card.deck} · ${answered + 1} of ${total}`;
}

export function restingLine(
  done: number,
  day: DayCounts | null,
  deckId?: string,
): string {
  if (deckId && day?.budgetSpent) {
    return 'The day\'s studying is done. The rest keeps till tomorrow.';
  }
  if (day && day.backlog > 0) {
    return `${day.backlog} more are still waiting. They will come to you a few at a time — no rush.`;
  }
  if (day && day.growing > 0) {
    return inMemoryWords('Some verses are still growing. Their next levels will come when they are ready.');
  }
  if (day && day.waiting > 0) {
    return 'The rest of today\'s passages are resting until tomorrow, so you meet them fresh.';
  }
  return done ? 'Come back tomorrow — the rest is resting.' : 'Everything is resting until it is ready.';
}
