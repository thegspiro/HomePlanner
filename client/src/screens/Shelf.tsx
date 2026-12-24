import { type CSSProperties, type Dispatch, type SetStateAction, useEffect, useState } from 'react';
import {
  api,
  formatDeckStudy,
  isRefusal,
  type Deck,
  type DeckStudy,
  type LadderPassage,
  type MemorySets,
  type Person,
  type ScriptoriumWidget,
  waitingLine,
} from '../api.ts';
import { kept, keptPage } from '../kept.ts';
import { TickGuard, tapPoint, type TapPoint } from '../tick.ts';
import { Masthead, plural } from '../ui.tsx';
import { inMemoryWords, memoryWords } from '../words.ts';

/**
 * The shelf: every deck in the house.
 *
 * One shared pool — anybody can make a deck and everybody can see it. What is
 * per-person is whether you STUDY it, which is one tap. Without that, Maya's
 * chemistry cards would turn up in Eli's queue.
 */
export function Shelf({ go, me }: { go: (href: string) => void; me: Person }) {
  const [decks, setDecks] = useState<Deck[] | null>(() => kept(() => api.decks()) ?? null);
  const [study, setStudy] = useState<ScriptoriumWidget | null>(() => {
    const widget = keptPage(() => api.home())?.value.widgets.scriptorium;
    return widget && widget.mode === undefined ? widget : null;
  });
  const [ladder, setLadder] = useState<LadderPassage[]>(() => kept(() => api.ladder(me.id))?.ladder ?? []);
  const [making, setMaking] = useState(false);
  const [name, setName] = useState('');
  // Which set a new deck joins; asked only while every set is in use, since otherwise it joins the one that is.
  const [sets, setSets] = useState<MemorySets['sets']>([]);
  const [set, setSet] = useState('verses');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [orderError, setOrderError] = useState('');
  const [busyOrders, setBusyOrders] = useState<ReadonlySet<string>>(() => new Set());
  // The study pill is a tick (smooth pass, CONTRACT.md §11): one key per deck, so a double tap at one spot sends one write
  // (ISC-63) and only the pill tapped wears the in-flight cue (ISC-59). Its writes are absolute, so they need no order.
  // It paints ahead (TICK_AHEAD): `painted` holds the state a saving pill shows, so the guard's unpaint puts the pill back
  // whether or not a re-read lands. The row changes lists when the save is answered, so the pill stays under the finger
  // and its words (`studyNotes`, one line per deck, in the row) show where the tap was.
  const [, rerenderStudy] = useState(0);
  const [studyGuard] = useState(() => new TickGuard(() => rerenderStudy((n) => n + 1)));
  const studyKey = (deck: Pick<Deck, 'id'>) => `shelf:study:${deck.id}`;
  const [painted, setPainted] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [studyNotes, setStudyNotes] = useState<ReadonlyMap<string, string>>(() => new Map());

  const [deckLoader] = useState(() => makeLatestDeckLoader(() => api.decks(), setDecks));
  const load = deckLoader.load;
  const [loadStudy] = useState(() => makeLatestStudyLoader(
    async () => { const widget = (await api.home()).widgets.scriptorium; return widget && widget.mode === undefined ? widget : null; },
    setStudy,
  ));
  const [loadLadder] = useState(() => makeLatestLadderLoader(async () => {
    // The shelf is a personal surface: ask for MY ladder explicitly. A bare
    // ladder() returns every person's rows to an admin (the Keeper's Desk
    // contract), which rendered each growing verse once per family member.
    const session = await api.session();
    return session.user ? (await api.ladder(session.user.id)).ladder : [];
  }, setLadder));
  useEffect(() => {
    void load();
    void loadStudy();
    void loadLadder();
  }, []);

  function startMaking() {
    setMaking(true);
    if (memoryWords().set !== 'all') return;
    api.memorySets().then((answer) => setSets(answer.sets)).catch((err: unknown) => setNote(err instanceof Error ? err.message : 'the sets did not load'));
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const made = await api.createDeck(name.trim(), undefined, sets.length > 0 ? set : undefined);
      setName('');
      setMaking(false);
      go(`/decks/${made.slug}`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'that did not work');
    } finally {
      setBusy(false);
    }
  }

  async function toggle(deck: Deck, at?: TapPoint) {
    const wanted = deck.studying ? 0 : 1;
    await studyGuard.run({
      key: studyKey(deck),
      type: 'shelf-study',
      at,
      // The pill shows the new state at the tap, as it always has; the guard takes it down if the save fails.
      ahead: {
        paint: () => setPainted((held) => withEntry(held, deck.id, wanted)),
        unpaint: () => setPainted((held) => withoutEntry(held, deck.id)),
      },
      write: async () => {
        setStudyNotes((notes) => withoutEntry(notes, deck.id));
        try {
          await api.study(deck.slug, wanted === 1);
          return true;
        } finally {
          void load();
          void loadStudy();
          void loadLadder();
        }
      },
      // Plain words in the deck's own row, where the tap was: a failure (the pill is already back), or a save still out.
      failed: (words) => setStudyNotes((notes) => withEntry(notes, deck.id, words)),
      // Saved, on time or late, while the key still saves: the row takes its new list from the save itself, the paint
      // hands over to it, and any late notice goes. The re-reads above confirm it; a deck loader applies only its
      // newest read, and every save sends one after it answers, so the last read applied follows every save.
      landed: () => {
        setDecks((ds) => ds?.map((d) => (d.id === deck.id ? { ...d, studying: wanted } : d)) ?? null);
        setPainted((held) => withoutEntry(held, deck.id));
        setStudyNotes((notes) => withoutEntry(notes, deck.id));
      },
    });
  }

  async function toggleOrder(deck: Deck) {
    if (!mayToggleDeckOrder(busyOrders, deck)) return;
    setBusyOrders((current) => new Set(current).add(deck.id));
    setOrderError('');
    try {
      await saveDeckOrder(deck, setDecks, deckLoader.invalidate);
      void loadLadder();
      void loadStudy();
    } catch (err) {
      setOrderError(err instanceof Error ? err.message : 'That setting did not save.');
    } finally {
      setBusyOrders((current) => {
        const next = new Set(current);
        next.delete(deck.id);
        return next;
      });
    }
  }

  const studying = decks?.filter((d) => d.studying) ?? [];
  const rest = decks?.filter((d) => !d.studying) ?? [];

  return (
    <div className="touch scripture-page">
      <Masthead title="The Remembrall" sub="every deck in the house" />

      <div className="pad stack">
        {study && study.mode !== 'anki' ? (
          <div>
            <p className="label">Today's studying</p>
            <div className="card rm-picker">
              <button
                className="cta"
                type="button"
                onClick={() => go('/review')}
                disabled={study.due === 0}
              >
                Study everything
              </button>
              <DeckStudyRows decks={study.decks} go={go} />
            </div>
          </div>
        ) : null}

        <GrowingPassages passages={ladder} />

        {studying.length ? (
          <div>
            <p className="label">You're studying</p>
            <div className="card">
              {studying.map((d, i) => (
                <DeckRow key={d.id} deck={d} me={me} ladder={ladder} first={i === 0} go={go} toggle={toggle} toggleOrder={toggleOrder} orderBusy={busyOrders.has(d.id)} studySaving={studyGuard.saving(studyKey(d))} studyShown={painted.get(d.id)} studyNote={studyNotes.get(d.id)} />
              ))}
            </div>
          </div>
        ) : null}

        {rest.length ? (
          <div>
            <p className="label">Also in the house</p>
            <div className="card">
              {rest.map((d, i) => (
                <DeckRow key={d.id} deck={d} me={me} ladder={ladder} first={i === 0} go={go} toggle={toggle} toggleOrder={toggleOrder} orderBusy={busyOrders.has(d.id)} studySaving={studyGuard.saving(studyKey(d))} studyShown={painted.get(d.id)} studyNote={studyNotes.get(d.id)} />
              ))}
            </div>
          </div>
        ) : null}

        {orderError ? <p className="notice" role="alert">{orderError}</p> : null}

        {decks && decks.length === 0 ? (
          <div className="card">
            <p className="meta" style={{ textAlign: 'center', margin: 0 }}>
              No decks yet. Make the first one.
            </p>
          </div>
        ) : null}

        {making ? (
          <form className="card" onSubmit={create}>
            <p className="label">A new deck</p>
            <input
              className="field"
              autoFocus
              placeholder="what is it about?"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
            />
            {sets.length > 0 ? (
              <label className="rm-deck-set">
                <span className="label">Part of</span>
                <select className="field" value={set} onChange={(e) => setSet(e.target.value)}>
                  {sets.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
                </select>
              </label>
            ) : null}
            <div style={{ height: 12 }} />
            <button className="cta" type="submit" disabled={busy || !name.trim()}>Make it</button>
            <div style={{ height: 8 }} />
            <button className="cta quiet" type="button" onClick={() => { setMaking(false); setNote(''); }}>
              Never mind
            </button>
            {note ? <p className="notice">{note}</p> : null}
          </form>
        ) : (
          <div className="rm-shelf-actions">
            <button className="cta" onClick={startMaking}>＋ New deck</button>
            <button className="cta quiet" onClick={() => go('/remembrall/stats')}>
              How it is going
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

type GrowingPassage = Pick<
  LadderPassage,
  'passage_key' | 'reference' | 'level' | 'max_level' | 'started'
> & {
  rungs?: Pick<LadderPassage['rungs'][number], 'index' | 'status'>[];
};

type GrowingSegmentStyle = CSSProperties & {
  '--rm-growing-fill': `${number}%`;
};

/**
 * How far up a verse's ladder she is.
 *
 * Since tracked issue there is nothing to average: a verse is ONE row with one
 * level, so progress is `level / max_level` and each segment is a rung, filled
 * or not. The old per-band card fractions are gone with the cards they counted.
 *
 * Level 0 is the read-through — met, but not yet climbing — and reads as an
 * empty bar, which is the truth.
 */
export function growingLevelProgress(
  passage: Pick<GrowingPassage, 'level' | 'max_level'>,
) {
  const validMax = Number.isInteger(passage.max_level) && passage.max_level > 0;
  const validLevel =
    validMax &&
    Number.isInteger(passage.level) &&
    passage.level >= 0 &&
    passage.level <= passage.max_level;

  const safeMax = validMax ? passage.max_level : 0;
  const safeLevel = validLevel ? passage.level : 0;
  const segmentFills: number[] = Array.from(
    { length: safeMax },
    (_, index) => (index < safeLevel ? 100 : 0),
  );
  const levelUnits = segmentFills.reduce((sum, fill) => sum + fill, 0) / 100;
  const percent =
    safeMax === 0 ? 0 : Math.round((levelUnits / safeMax) * 10_000) / 100;
  return { levelUnits, segmentFills, percent };
}

/** Met at all, and not yet at the top of its ladder. */
export function isGrowing(
  passage: Pick<GrowingPassage, 'started' | 'level' | 'max_level'>,
): boolean {
  return passage.started && passage.level < passage.max_level;
}

export function GrowingPassages({
  passages,
}: {
  passages: GrowingPassage[];
}) {
  const growing = passages.filter(isGrowing);
  if (growing.length === 0) return null;
  return (
    <section className="card rm-growing-passages" aria-labelledby="rm-growing-heading">
      <p className="label" id="rm-growing-heading">{inMemoryWords('Verses growing now')}</p>
      <ul>
        {growing.map((passage) => {
          const progress = growingLevelProgress(passage);
          const progressText =
            `Level ${passage.level} of ${passage.max_level} — growing; ` +
            `${progress.percent}% filled`;
          return (
            <li key={passage.passage_key}>
              <span className="rm-growing-reference">{passage.reference}</span>
              <span
                className="rm-growing-progress"
                role="progressbar"
                aria-label={`${passage.reference} ladder progress`}
                aria-valuemin={0}
                aria-valuenow={progress.percent}
                aria-valuemax={100}
                aria-valuetext={progressText}
              >
                <span className="rm-growing-track">
                  {progress.segmentFills.map((fill, index) => (
                    <span
                      className="rm-growing-segment"
                      aria-hidden="true"
                      style={{
                        '--rm-growing-fill': `${fill}%`,
                      } as GrowingSegmentStyle}
                      key={index + 1}
                    />
                  ))}
                </span>
                <span className="rm-growing-marker">{progressText}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function deckReviewHref(deckId: string): string {
  return `/review?deck=${encodeURIComponent(deckId)}`;
}

export function DeckStudyRows({
  decks,
  go,
}: {
  decks: DeckStudy[];
  go: (href: string) => void;
}) {
  if (decks.length === 0) return null;
  return (
    <div className="rm-deck-list">
      {decks.map((deck) => (
        <button
          className="rm-deck-row"
          type="button"
          key={deck.id}
          onClick={() => go(deckReviewHref(deck.id))}
          aria-label={`${deck.name} — ${formatDeckStudy(deck)}`}
        >
          <span className="name">{`${deck.name} — `}</span>
          <span className="meta">{formatDeckStudy(deck)}</span>
        </button>
      ))}
    </div>
  );
}

type DeckSetter = Dispatch<SetStateAction<Deck[] | null>>;

export async function saveDeckOrder(
  deck: Deck, setDecks: DeckSetter, invalidate: () => void,
): Promise<void> {
  const response = await api.updateDeckOrder(deck.slug, !deck.learn_in_order);
  invalidate();
  setDecks((current) => current?.map((row) => row.id === response.id
    ? { ...row, learn_in_order: response.learn_in_order }
    : row) ?? null);
}

export function makeLatestDeckLoader(read: () => Promise<Deck[]>, show: DeckSetter) {
  let latest = 0;
  return {
    load: async () => {
      const request = ++latest;
      try {
        const decks = await read();
        if (request === latest) show(decks);
      } catch (error) {
        // A failed re-read keeps the decks on screen (smooth pass CONTRACT.md §7.1 step 3, ISC-36); the empty shelf
        // shows only when there was nothing to keep, as before. A refused one takes them down (ruling iv, ISC-94).
        if (request === latest) show(isRefusal(error) ? [] : (current) => current ?? []);
      }
    },
    invalidate: () => { latest++; },
  };
}

export function mayToggleDeckOrder(busy: ReadonlySet<string>, deck: Pick<Deck, 'id'>): boolean {
  return !busy.has(deck.id);
}

export function makeLatestLadderLoader(
  read: () => Promise<LadderPassage[]>,
  show: (ladder: LadderPassage[]) => void,
): () => Promise<void> {
  let latest = 0;
  return async () => {
    const request = ++latest;
    try {
      const ladder = await read();
      if (request === latest) show(ladder);
    } catch (error) {
      // The waiting lines on screen stay (CONTRACT.md §7.1 step 3, ISC-36); with nothing on screen the state is
      // already the empty list this branch used to set. A refused re-read takes them down (ruling iv, ISC-94).
      if (isRefusal(error) && request === latest) show([]);
    }
  };
}

export function makeLatestStudyLoader(
  read: () => Promise<ScriptoriumWidget | null>,
  show: (study: ScriptoriumWidget | null) => void,
): () => Promise<void> {
  let latest = 0;
  return async () => {
    const request = ++latest;
    try {
      const study = await read();
      if (request === latest) show(study);
    } catch (error) {
      // The counts on screen stay (CONTRACT.md §7.1 step 3, ISC-36); with nothing on screen the state is already the
      // null this branch used to set. A refused re-read takes them down (ruling iv, ISC-94).
      if (isRefusal(error) && request === latest) show(null);
    }
  };
}

export function DeckRow({
  deck, me, ladder, first, go, toggle, toggleOrder, orderBusy = false, studySaving = false, studyShown, studyNote,
}: {
  deck: Deck; me: Person; ladder: LadderPassage[]; first: boolean;
  go: (h: string) => void; toggle: (d: Deck, at?: TapPoint) => void;
  toggleOrder: (d: Deck) => void; orderBusy?: boolean;
  /** This deck's study pill is saving: it alone wears the in-flight cue. */
  studySaving?: boolean;
  /** What the pill shows while its save is out (painted ahead); otherwise the deck's own `studying`. */
  studyShown?: number;
  /** Plain words about this deck's study save, shown in the row. */
  studyNote?: string;
}) {
  const studyOn = !!(studyShown ?? deck.studying);
  const next = deck.studying && deck.learn_in_order
    ? ladder.find((passage) => passage.deck.id === deck.id && passage.waiting_for)
    : undefined;
  return (
    <>
      {first ? null : <div className="divider" />}
      <div className="rm-deck-choice">
        <div className="row">
        <div className="grow" onClick={() => go(`/decks/${deck.slug}`)} style={{ cursor: 'pointer' }}>
          <div className="name">{deck.name}</div>
          {next?.waiting_for ? (
            <div className="rm-order-next">Next: {next.reference}. {waitingLine(next.waiting_for)}</div>
          ) : null}
          <div className="meta">
            {plural(deck.notes, 'card')} · {plural(deck.members, 'person', 'people')} studying
          </div>
        </div>
        </div>
        <div className="rm-deck-actions">
        <button
          className={`pill rm-membership ${studyOn ? 'done' : ''}`}
          onClick={(event) => toggle(deck, tapPoint(event))}
          style={{ cursor: 'pointer' }}
          aria-pressed={studyOn}
          data-saving={studySaving ? '' : undefined}
        >
          {studyOn ? 'studying' : 'add to mine'}
        </button>
      {me.role === 'admin' ? (
        <div className="rm-order-control">
          <button
            className="rm-order-switch"
            type="button"
            aria-pressed={deck.learn_in_order}
            disabled={orderBusy}
            onClick={() => toggleOrder(deck)}
          >In order: {deck.learn_in_order ? 'On' : 'Off'}</button>
          {deck.learn_in_order ? (
            <p>Parts open one at a time. The next opens when the one before is halfway learned.</p>
          ) : null}
        </div>
      ) : null}
        {studyNote ? <p className="rm-study-note" role="alert">{studyNote}</p> : null}
        </div>
      </div>
    </>
  );
}

function withEntry<V>(map: ReadonlyMap<string, V>, key: string, value: V): ReadonlyMap<string, V> {
  return new Map(map).set(key, value);
}

function withoutEntry<V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}
