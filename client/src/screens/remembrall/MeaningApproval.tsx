import { useEffect, useRef, useState } from 'react';
import { api, type StudyDeckRef, type StudyMeaningDraft } from '../../api.ts';
import { kept } from '../../kept.ts';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';
import { problemOf } from './pile-edit.ts';
import { byKids, words as houseWords } from '../../words.ts';

/**
 * Waiting for a parent (P8c; ISA F6): the meaning questions the Burrow drafted when a verse
 * was added, for a parent to read, change, delete or approve. The screen halves of ISC-65 to ISC-67:
 *
 * - every draft shows marked Draft, with its question and answer as the card will show them (ISC-65);
 * - Approve is a parent's only (ISC-66); anyone else is told so and sees no question or answer, so no
 *   card is spoiled before it is studied;
 * - Edit changes the question and the answer before approval, and Delete asks once, then deletes (ISC-67).
 *
 * An approved draft becomes a New card at the end of its verse's pile (ISC-68, the server's).
 */

export function ruleLine(): string {
  return `${houseWords().house.name} drafted these when a verse was added. A draft is not in any deck number and nobody studies it until a parent approves it.`;
}
export const GIRL_LINE = 'Only Daddy or Mommy can approve a meaning card. Meaning cards join your deck after one of them reads it and says yes.';
export const EMPTY_LINE = 'No meaning cards are waiting for a parent.';
export const DELETE_QUESTION = 'Delete this draft? It will never be studied.';

export type Editing = { id: string; question: string; answer: string };

export type MeaningViewProps = {
  deck: StudyDeckRef;
  parent: boolean;
  drafts: StudyMeaningDraft[];
  approved: StudyMeaningDraft[];
  editing: Editing | null;
  confirming: string | null;
  pending: string | null;
  problem: { id: string | null; text: string } | null;
  decks: string;
  onEdit: (d: StudyMeaningDraft) => void;
  onEditing: (e: Editing) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDelete: (id: string) => void;
  onConfirmDelete: (id: string) => void;
  onKeep: () => void;
  onApprove: (id: string) => void;
  onDecks: (e: { preventDefault(): void }) => void;
  go: (to: string) => void;
};

/** A side's lines, line breaks kept, as plain text (never HTML). */
function lines(text: string, key: string) {
  return text.split('\n').flatMap((line, i) => (i === 0 ? [line] : [<br key={`${key}${i}`} />, line]));
}

/** Rows big enough to show a whole side at 320 px, so no answer is cut off. */
const rowsFor = (text: string, min: number) => Math.max(min, Math.ceil(text.length / 26) + 1);

function DraftItem(p: MeaningViewProps & { d: StudyMeaningDraft; n: number; of: number }) {
  const { d } = p;
  const busy = p.pending !== null;
  const editing = p.editing?.id === d.id ? p.editing : null;
  const problem = p.problem && p.problem.id === d.id ? p.problem.text : null;
  return (
    <li className="card ma-draft" data-id={d.id}>
      <div className="ma-draft-top">
        <span className="ma-n">{p.n} of {p.of}</span>
        <span className="ak-tag draft">Draft</span>
        {d.edited_by && <span className="ma-kind">Changed by a parent</span>}
      </div>
      {editing ? (
        <form
          className="ma-edit"
          aria-label="Change this draft"
          onSubmit={(e) => {
            e.preventDefault();
            p.onSaveEdit();
          }}
        >
          <div>
            <label htmlFor={`ma-q-${d.id}`}>Front</label>
            <textarea className="ak-input" id={`ma-q-${d.id}`} rows={rowsFor(editing.question, 2)} required value={editing.question} onChange={(e) => p.onEditing({ ...editing, question: e.target.value })} />
          </div>
          <div>
            <label htmlFor={`ma-a-${d.id}`}>Back</label>
            <textarea className="ak-input" id={`ma-a-${d.id}`} rows={rowsFor(editing.answer, 4)} required value={editing.answer} onChange={(e) => p.onEditing({ ...editing, answer: e.target.value })} />
          </div>
          {problem && <p className="pe-warn" role="alert">{problem}</p>}
          <div className="ma-edit-acts">
            <button className="ak-btn quiet" type="button" onClick={p.onCancelEdit}>Cancel</button>
            <button className="ak-btn primary" type="submit" disabled={busy || !editing.question.trim() || !editing.answer.trim()}>Save</button>
          </div>
        </form>
      ) : (
        <>
          <div className="ak-mini">
            <div className="ak-mini-front">
              {d.reference && <span className="ma-ref">{d.reference}</span>}
              <span className="ma-q">{d.question}</span>
            </div>
            <div className="ak-mini-back">{lines(d.answer, `${d.id}a`)}</div>
          </div>
          {problem && <p className="pe-warn" role="alert">{problem}</p>}
          {p.confirming === d.id ? (
            <div className="ma-confirm" role="group" aria-label="Delete this draft">
              <p>{DELETE_QUESTION}</p>
              <div className="ma-edit-acts">
                <button className="ak-btn primary" type="button" disabled={busy} onClick={() => p.onConfirmDelete(d.id)}>Delete</button>
                <button className="ak-btn quiet" type="button" onClick={p.onKeep}>Keep it</button>
              </div>
            </div>
          ) : (
            <div className="ma-acts">
              <button className="ak-btn" type="button" disabled={busy} onClick={() => p.onEdit(d)}>Edit</button>
              <button className="ak-btn" type="button" disabled={busy} onClick={() => p.onDelete(d.id)}>Delete</button>
              <button className="ak-btn primary" type="button" disabled={busy} onClick={() => p.onApprove(d.id)}>
                {p.pending === d.id ? 'Approving' : 'Approve'}
              </button>
            </div>
          )}
        </>
      )}
    </li>
  );
}

export function MeaningView(p: MeaningViewProps) {
  const head = (
    <>
      <a className="ak-link ma-back" href={p.decks} onClick={p.onDecks}>Decks</a>
      <header className="ma-head">
        <p className="ma-deck">{p.deck.name}</p>
        <h1>Waiting for a parent</h1>
      </header>
    </>
  );
  if (!p.parent) {
    return (
      <section className="ak-mean-screen" aria-label="Waiting for a parent">
        {head}
        <section className="card ma-empty" aria-label="Waiting">
          <p>{byKids(GIRL_LINE, 'Only a Keeper can approve a meaning card. Meaning cards join your deck after a Keeper reads it and says yes.')}</p>
          <a className="ak-btn" href={p.decks} onClick={p.onDecks}>Back to my decks</a>
        </section>
      </section>
    );
  }

  // The drafts by verse, in the deck's verse order (the order the server sends them).
  const verses: Array<{ reference: string; drafts: StudyMeaningDraft[] }> = [];
  for (const d of p.drafts) {
    const reference = d.reference ?? 'A verse';
    const last = verses[verses.length - 1];
    if (last && last.reference === reference) last.drafts.push(d);
    else verses.push({ reference, drafts: [d] });
  }
  const general = p.problem && p.problem.id === null ? p.problem.text : null;

  return (
    <section className="ak-mean-screen" aria-label="Waiting for a parent">
      {head}
      <p className="ma-rule">{ruleLine()}</p>
      {general && <p className="ak-failed" role="alert">{general}</p>}
      {verses.length === 0 && (
        <section className="card ma-empty" aria-label="Nothing waiting">
          <p>{EMPTY_LINE}</p>
          <p className="meta">When someone adds a verse, {houseWords().house.mid} drafts two to four questions about what it means. They wait here for a parent.</p>
          <a className="ak-btn" href={REMEMBRALL_PATHS.add(p.deck.slug)} onClick={goTo(p.go, REMEMBRALL_PATHS.add(p.deck.slug))}>Add a verse</a>
        </section>
      )}
      {verses.map((v) => (
        <section key={v.reference} className="ma-verse-group" aria-label={v.reference}>
          <h2 className="ma-section-title">{v.reference} · {v.drafts.length} waiting</h2>
          <ol className="ma-list">
            {v.drafts.map((d, i) => (
              <DraftItem key={d.id} {...p} d={d} n={i + 1} of={v.drafts.length} />
            ))}
          </ol>
        </section>
      ))}
      {p.approved.length > 0 && (
        <section aria-label="Approved">
          <h2 className="ma-section-title">Approved · {p.approved.length}</h2>
          <ul className="ma-list">
            {p.approved.map((d) => (
              <li key={d.id} className="card ma-done" data-id={d.id}>
                <span className="ak-tag ok">Approved</span>
                <span className="ma-q">{d.question}</span>
                <p className="ma-why">Now a New card in {d.reference ?? 'its verse'}’s pile, studied like the rest of its cards.</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

export function MeaningApproval({ slug, go }: { slug: string; go: (to: string) => void }) {
  // The seeds follow the load's own order: the deck from the remembered browse, then (a parent's deck only, as the
  // load asks only then) the remembered drafts. A seed the load will not read is never taken: it would be reported.
  const [seeded] = useState(() => {
    const d = kept(() => api.studyBrowse())?.decks.find((x) => x.slug === slug);
    if (!d) return null;
    const deck = { ref: { id: d.id, slug: d.slug, name: d.name }, parent: d.may_change_options };
    return { deck, drafts: d.may_change_options ? kept(() => api.studyMeaningDrafts(slug))?.drafts ?? null : [] };
  });
  const [deck, setDeck] = useState<{ ref: StudyDeckRef; parent: boolean } | null>(seeded?.deck ?? null);
  const [drafts, setDrafts] = useState<StudyMeaningDraft[] | null>(seeded?.drafts ?? null);
  const [approved, setApproved] = useState<StudyMeaningDraft[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<MeaningViewProps['problem']>(null);
  const [missing, setMissing] = useState<'deck' | 'load' | null>(null);
  const busy = useRef(false);
  const live = useRef(true);
  const decks = REMEMBRALL_PATHS.decks();

  function load() {
    setMissing(null);
    api.studyBrowse().then(
      (b) => {
        if (!live.current) return;
        const d = b.decks.find((x) => x.slug === slug);
        if (!d) {
          setMissing('deck');
          return;
        }
        const ref = { id: d.id, slug: d.slug, name: d.name };
        setDeck({ ref, parent: d.may_change_options });
        // Anyone but a parent is refused by the server; the screen does not ask.
        if (!d.may_change_options) {
          setDrafts([]);
          return;
        }
        api.studyMeaningDrafts(slug).then(
          (r) => live.current && setDrafts(r.drafts),
          () => live.current && setMissing('load'),
        );
      },
      () => live.current && setMissing('load'),
    );
  }

  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
    };
  }, [slug]);

  function send<T>(id: string, request: () => Promise<T>, done: (reply: T) => void) {
    if (busy.current) return;
    busy.current = true;
    setPending(id);
    setProblem(null);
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
        setPending(null);
        done(reply);
      },
      (error: unknown) => {
        busy.current = false;
        if (!live.current) return;
        setPending(null);
        setProblem({ id, text: problemOf(error) });
      },
    );
  }

  const others = (id: string) => (drafts ?? []).filter((d) => d.id !== id);

  function saveEdit() {
    if (!editing) return;
    const was = (drafts ?? []).find((d) => d.id === editing.id);
    if (!was) return;
    const change: { question?: string; answer?: string } = {};
    if (editing.question !== was.question) change.question = editing.question;
    if (editing.answer !== was.answer) change.answer = editing.answer;
    if (change.question === undefined && change.answer === undefined) {
      setEditing(null);
      return;
    }
    const id = editing.id;
    send(id, () => api.studyEditMeaningDraft(id, change), (d) => {
      setDrafts((drafts ?? []).map((x) => (x.id === id ? d : x)));
      setEditing(null);
    });
  }

  function confirmDelete(id: string) {
    send(id, () => api.studyDeleteMeaningDraft(id), () => {
      setDrafts(others(id));
      setConfirming(null);
    });
  }

  function approve(id: string) {
    send(id, () => api.studyApproveMeaningDraft(id), (r) => {
      setDrafts(others(id));
      setApproved([...approved, r.draft]);
      if (editing?.id === id) setEditing(null);
    });
  }

  if (missing === 'deck') {
    return (
      <section className="ak-mean-screen" aria-label="Waiting for a parent">
        <p className="ak-empty">There is no such deck.</p>
        <a className="ak-link" href={decks} onClick={goTo(go, decks)}>Decks</a>
      </section>
    );
  }
  if (!deck || drafts === null) {
    return (
      <section className="ak-mean-screen" aria-label="Waiting for a parent">
        {missing === 'load' ? (
          <p className="ak-failed" role="alert">
            The drafts did not load. <button className="ak-link" type="button" onClick={load}>Try again</button>
          </p>
        ) : (
          <p className="ak-loading" role="status">Opening the drafts</p>
        )}
      </section>
    );
  }

  return (
    <MeaningView
      deck={deck.ref}
      parent={deck.parent}
      drafts={drafts}
      approved={approved}
      editing={editing}
      confirming={confirming}
      pending={pending}
      problem={problem}
      decks={decks}
      onEdit={(d) => {
        setConfirming(null);
        setProblem(null);
        setEditing({ id: d.id, question: d.question, answer: d.answer });
      }}
      onEditing={setEditing}
      onSaveEdit={saveEdit}
      onCancelEdit={() => {
        setEditing(null);
        setProblem(null);
      }}
      onDelete={(id) => {
        setEditing(null);
        setConfirming(id);
      }}
      onConfirmDelete={confirmDelete}
      onKeep={() => setConfirming(null)}
      onApprove={approve}
      onDecks={goTo(go, decks)}
      go={go}
    />
  );
}
