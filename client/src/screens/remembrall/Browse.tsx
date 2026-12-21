import { useEffect, useRef, useState } from 'react';
import { api, type StudyBrowse, type StudyBrowseDeck } from '../../api.ts';
import { kept } from '../../kept.ts';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';
import { words as houseWords } from '../../words.ts';

/**
 * Browse (P8b): every deck in the house, and the one control that starts or stops a
 * person studying it (ISC-17). A deck she studies carries the word Studying, never a colour alone.
 *
 * Each row also holds the doors that deck has: Add a verse on a verse deck and Add on a plain one,
 * for anyone who may write; Options, Verse order and Waiting for a parent for a parent only (the
 * server says who, per deck). With `?user=` a parent starts or stops a girl's deck for her; the
 * server decides whether this caller may name her.
 */

export type BrowseViewProps = {
  browse: StudyBrowse;
  user: string | null;
  go: (to: string) => void;
  /** The deck whose start or stop is on its way. */
  busy: string | null;
  failed: boolean;
  onStudying: (deck: StudyBrowseDeck, studying: boolean) => void;
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Door({ to, go, label }: { to: string; go: (to: string) => void; label: string }) {
  return (
    <a className="ak-link" href={to} onClick={goTo(go, to)}>
      {label}
    </a>
  );
}

/** What Browse shows; pure, so the tests render it from a real server payload. */
export function BrowseView(p: BrowseViewProps) {
  const { browse, go } = p;
  const decks = REMEMBRALL_PATHS.decks(p.user);
  return (
    <section className="ak-page" aria-label="Browse">
      <div className="ak-page-head">
        <a className="ak-link ak-back" href={decks} onClick={goTo(go, decks)}>Decks</a>
        <h1 className="ak-page-title">Browse</h1>
        <p className="ak-ground-meta">Every deck in the house. Start one to put it on the deck list.</p>
      </div>
      {p.failed && (
        <p className="ak-failed" role="alert">Not saved: that did not reach {houseWords().house.mid}. Press it again.</p>
      )}
      <section className="card ak-browse" aria-label="Decks in the house">
        {browse.decks.length === 0 ? (
          <p className="ak-empty">No decks in the house yet.</p>
        ) : (
          <ul className="ak-list">
            {browse.decks.map((d) => {
              const verses = d.kind === 'verses';
              const word = d.studying ? 'Stop studying' : 'Start studying';
              return (
                <li key={d.id} className="ak-row ak-browse-row">
                  <div className="ak-title">
                    {d.name}
                    {d.studying && <span className="ak-tag">Studying</span>}
                    <span className="ak-sub">
                      {count(d.cards, 'card', 'cards')} · {count(d.members, 'person studies it', 'people study it')}
                    </span>
                  </div>
                  <div className="ak-browse-doors">
                    {d.may_change_options && <Door go={go} to={REMEMBRALL_PATHS.options(d.slug)} label="Options" />}
                    {d.may_change_options && verses && <Door go={go} to={REMEMBRALL_PATHS.order(d.slug)} label="Verse order" />}
                    {browse.may_create_decks && <Door go={go} to={REMEMBRALL_PATHS.add(d.slug)} label={verses ? 'Add a verse' : 'Add'} />}
                    {d.may_change_options && verses && <Door go={go} to={REMEMBRALL_PATHS.waiting(d.slug)} label="Waiting for a parent" />}
                  </div>
                  <button
                    className="ak-btn ak-browse-start"
                    type="button"
                    aria-label={`${word} ${d.name}`}
                    disabled={p.busy !== null}
                    onClick={() => p.onStudying(d, !d.studying)}
                  >
                    {word}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </section>
  );
}

export function Browse({ go, user = null }: { go: (to: string) => void; user?: string | null }) {
  const [browse, setBrowse] = useState<StudyBrowse | null>(() => kept(() => api.studyBrowse(user)) ?? null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const live = useRef(true);

  function load() {
    setLoadFailed(false);
    return api.studyBrowse(user).then(
      (next) => {
        if (live.current) setBrowse(next);
      },
      () => {
        if (live.current) setLoadFailed(true);
      },
    );
  }

  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [user]);

  function studying(deck: StudyBrowseDeck, on: boolean) {
    if (busy !== null) return;
    setBusy(deck.slug);
    setFailed(false);
    api.studySetStudying(deck.slug, on, user).then(
      () => load().then(() => live.current && setBusy(null)),
      () => {
        if (!live.current) return;
        setBusy(null);
        setFailed(true);
      },
    );
  }

  if (!browse) {
    return (
      <section className="ak-page" aria-label="Browse">
        {loadFailed ? (
          <p className="ak-failed" role="alert">
            Browse did not load.{' '}
            <button className="ak-link" type="button" onClick={() => void load()}>Try again</button>
          </p>
        ) : (
          <p className="ak-loading" role="status">Opening Browse</p>
        )}
      </section>
    );
  }
  return <BrowseView browse={browse} user={user} go={go} busy={busy} failed={failed} onStudying={studying} />;
}
