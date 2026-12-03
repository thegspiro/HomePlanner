import { useEffect, useRef, useState } from 'react';
import { api, type StudyDeckList, type StudyListAction } from '../../api.ts';
import { kept } from '../../kept.ts';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';

/**
 * The deck list, the new Remembrall's front door (P8a): Anki's deck browser in the
 * Burrow's look. One row per deck the person studies with its New, Learn and Due numbers under
 * Anki's column words (ISC-12, 13); one tap on a row opens its first card (ISC-15). Anki's actions
 * sit where Anki has them (ISC-16): Browse and Stats in the top bar, Create Deck beneath the list
 * (Import File joins it once milestone 2's importer exists, never as a dead button). The server
 * lists the actions by id and label; the screen chooses the route for each id it knows.
 */

/** Where each top-bar action the server lists goes. An id this screen does not know is not drawn. */
const TOP_ROUTES: Record<string, (user: string | null) => string> = {
  browse: (user) => REMEMBRALL_PATHS.browse(user),
  stats: () => REMEMBRALL_PATHS.stats(),
};

export type CreateDeckState = { name: string; error: string | null; sending: boolean };

export type DeckListViewProps = {
  list: StudyDeckList;
  user: string | null;
  go: (to: string) => void;
  creating: CreateDeckState | null;
  onCreateOpen: () => void;
  onCreateName: (name: string) => void;
  onCreateSend: () => void;
  onCreateCancel: () => void;
};

/** What the deck list shows; pure, so the tests render it from a real server payload. */
export function DeckListView(p: DeckListViewProps) {
  const { list, user, go } = p;
  const top = list.actions.top.filter((a) => TOP_ROUTES[a.id]);
  const below = list.actions.below.filter((a) => a.id === 'create_deck' && list.may_create_decks);
  const [deckWord, ...numberWords] = list.columns;
  const numberKeys = ['new', 'learn', 'due'] as const;
  return (
    <section className="ak-decks-screen" aria-label="Remembrall">
      <h1 className="pvisually-hidden">Remembrall</h1>
      {top.length > 0 && (
        <nav className="ak-topbar" aria-label="Remembrall">
          {top.map((a: StudyListAction) => {
            const to = TOP_ROUTES[a.id]!(user);
            return (
              <a key={a.id} className="ak-link" href={to} onClick={goTo(go, to)} data-action={a.id}>
                {a.label}
              </a>
            );
          })}
        </nav>
      )}
      {list.empty ? (
        <section className="card ak-empty-wrap" aria-label="Decks">
          <p className="ak-empty">
            {list.empty.text}{' '}
            <a href={REMEMBRALL_PATHS.browse(user)} onClick={goTo(go, REMEMBRALL_PATHS.browse(user))}>{list.empty.link}</a>{' '}
            {list.empty.after}
          </p>
        </section>
      ) : (
        <section className="card ak-decklist" aria-label="Decks">
          <table className="ak-decks">
            <thead>
              <tr>
                <th scope="col">{deckWord}</th>
                {numberWords.map((w) => (
                  <th key={w} scope="col" className="ak-n">{w}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.decks.map((d) => {
                const to = REMEMBRALL_PATHS.study(d.slug, user);
                const done = d.counts.new + d.counts.learn + d.counts.due === 0;
                return (
                  <tr key={d.id} className={`ak-deck${done ? ' is-done' : ''}`}>
                    <td>
                      <a className="ak-deck-name" href={to} onClick={goTo(go, to)}>{d.name}</a>
                    </td>
                    {numberKeys.map((k, i) => (
                      <td key={k} className={`ak-n${d.counts[k] ? '' : ' is-zero'}`}>
                        <span className="pvisually-hidden">{numberWords[i]} </span>
                        {d.counts[k]}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
      {below.length > 0 && (
        <div className="ak-actions">
          {p.creating ? (
            <form
              className="card ak-create"
              onSubmit={(e) => {
                e.preventDefault();
                p.onCreateSend();
              }}
            >
              <label className="ak-field-label" htmlFor="ak-new-deck">New deck name</label>
              <input
                id="ak-new-deck"
                className="ak-input wide"
                value={p.creating.name}
                maxLength={80}
                autoComplete="off"
                onChange={(e) => p.onCreateName(e.target.value)}
              />
              {p.creating.error && <p className="ak-create-error" role="alert">{p.creating.error}</p>}
              <div className="ak-form-foot">
                <button className="ak-btn" type="button" onClick={p.onCreateCancel} disabled={p.creating.sending}>Cancel</button>
                <button className="ak-btn primary" type="submit" disabled={p.creating.sending || !p.creating.name.trim()}>OK</button>
              </div>
            </form>
          ) : (
            below.map((a) => (
              <button key={a.id} className="ak-btn" type="button" onClick={p.onCreateOpen} data-action={a.id}>
                {a.label}
              </button>
            ))
          )}
        </div>
      )}
    </section>
  );
}

export function DeckList({ go, user = null }: { go: (to: string) => void; user?: string | null }) {
  const [list, setList] = useState<StudyDeckList | null>(() => kept(() => api.studyDecks(user)) ?? null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState<CreateDeckState | null>(null);
  const live = useRef(true);

  function load() {
    setFailed(false);
    api.studyDecks(user).then(
      (next) => {
        if (live.current) setList(next);
      },
      () => {
        if (live.current) setFailed(true);
      },
    );
  }

  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
    };
  }, [user]);

  function create() {
    if (!creating || creating.sending || !creating.name.trim()) return;
    const name = creating.name.trim();
    setCreating({ ...creating, sending: true, error: null });
    api.studyCreateDeck(name).then(
      () => {
        if (!live.current) return;
        setCreating(null);
        load();
      },
      (error: unknown) => {
        if (!live.current) return;
        // The server's words ("there is already a deck by that name"), as a sentence.
        const raw = error instanceof Error && error.message ? error.message : 'the deck was not made';
        const said = `${raw[0]!.toUpperCase()}${raw.slice(1)}${/[.!?]$/.test(raw) ? '' : '.'}`;
        setCreating({ name, sending: false, error: said });
      },
    );
  }

  if (!list) {
    return (
      <section className="ak-decks-screen" aria-label="Remembrall">
        {failed ? (
          <p className="ak-failed" role="alert">
            The decks did not load.{' '}
            <button className="ak-link" type="button" onClick={load}>Try again</button>
          </p>
        ) : (
          <p className="ak-loading" role="status">Opening the decks</p>
        )}
      </section>
    );
  }

  return (
    <DeckListView
      list={list}
      user={user}
      go={go}
      creating={creating}
      onCreateOpen={() => setCreating({ name: '', error: null, sending: false })}
      onCreateName={(name) => setCreating({ name, error: null, sending: false })}
      onCreateSend={create}
      onCreateCancel={() => setCreating(null)}
    />
  );
}
