import { useRef, useState } from 'react';
import { api, type StudyDeckRef, type StudyNoteKind, type StudyNoteType } from '../../api.ts';
import { goTo, REMEMBRALL_PATHS } from './paths.ts';
import { problemOf } from './pile-edit.ts';

/**
 * Anki's Add, for a deck that is not a verses deck (P8c; ISC-64's screen half): the three
 * stock note types the server lists (Basic, Basic (and reversed card), Cloze), the type's fields as
 * typed text, and Add. As in Anki the type stays chosen and the fields empty after each Add. A Cloze
 * card's blanks are typed as Anki types them, `{{c1::...}}`, one card per number. Anyone may add.
 */

/** A field's name as the server reads it: Front, Back, Text, Extra → front, back, text, extra. */
export const fieldKey = (label: string) => label.toLowerCase();

export const CLOZE_HINT = 'Type {{c1::words}} around what a card hides. {{c2::...}} makes a second card.';

export type AddCardViewProps = {
  deck: StudyDeckRef;
  types: StudyNoteType[];
  kind: StudyNoteKind;
  values: Record<string, string>;
  pending: boolean;
  /** The last Add's outcome: how many cards it made, or the server's refusal. */
  said: { added: number } | { problem: string } | null;
  decks: string;
  onType: (kind: StudyNoteKind) => void;
  onField: (key: string, value: string) => void;
  onAdd: () => void;
  onDecks: (e: { preventDefault(): void }) => void;
};

export function AddCardView(p: AddCardViewProps) {
  const type = p.types.find((t) => t.kind === p.kind) ?? p.types[0];
  return (
    <section className="ak-add-screen" aria-label="Add">
      <header className="pe-head">
        <p className="pe-crumbs">
          <a href={p.decks} onClick={p.onDecks}>Decks</a> · {p.deck.name}
        </p>
        <h1>Add</h1>
      </header>
      <form
        className="card pe-add"
        aria-label="Add a card"
        onSubmit={(e) => {
          e.preventDefault();
          p.onAdd();
        }}
      >
        <div>
          <span className="pe-label" id="ak-add-type">Type</span>
          <div className="pe-types" role="group" aria-labelledby="ak-add-type">
            {p.types.map((t) => (
              <button key={t.kind} className="ak-btn pe-type" type="button" aria-pressed={t.kind === p.kind} onClick={() => p.onType(t.kind)}>
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="pe-label">Deck</span>
          <span className="pe-deck">{p.deck.name}</span>
        </div>
        {type && (
          <div className="pe-fieldrow two">
            {type.fields.map((label) => {
              const key = fieldKey(label);
              const id = `ak-add-${key}`;
              return (
                <div key={key}>
                  <label className="pe-label" htmlFor={id}>{label}</label>
                  <textarea className="ak-input" id={id} value={p.values[key] ?? ''} onChange={(e) => p.onField(key, e.target.value)} />
                </div>
              );
            })}
          </div>
        )}
        {type?.kind === 'cloze' && <p className="meta pe-hint">{CLOZE_HINT}</p>}
        {type?.kind === 'basic_reversed' && <p className="meta pe-hint">Makes two cards: Front to Back, and Back to Front.</p>}
        {p.said && 'problem' in p.said && <p className="pe-warn" role="alert">{p.said.problem}</p>}
        {p.said && 'added' in p.said && (
          <p className="pe-done" role="status">Added. {p.said.added} {p.said.added === 1 ? 'card' : 'cards'} in {p.deck.name}.</p>
        )}
        <div className="pe-add-foot">
          <button className="ak-btn primary" type="submit" disabled={p.pending}>Add</button>
        </div>
      </form>
    </section>
  );
}

export function AddCard({ deck, types, go }: { deck: StudyDeckRef; types: StudyNoteType[]; go: (to: string) => void }) {
  const [kind, setKind] = useState<StudyNoteKind>(types[0]?.kind ?? 'basic');
  const [values, setValues] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [said, setSaid] = useState<AddCardViewProps['said']>(null);
  const busy = useRef(false);
  const decks = REMEMBRALL_PATHS.decks();

  function add() {
    if (busy.current) return;
    const type = types.find((t) => t.kind === kind);
    if (!type) return;
    const fields: Record<string, string> = {};
    for (const label of type.fields) fields[fieldKey(label)] = values[fieldKey(label)] ?? '';
    busy.current = true;
    setPending(true);
    setSaid(null);
    api.studyAddNote(deck.slug, { kind, fields }).then(
      (note) => {
        busy.current = false;
        setPending(false);
        setValues({});
        setSaid({ added: note.cards.filter((c) => !c.empty).length });
      },
      (error: unknown) => {
        busy.current = false;
        setPending(false);
        setSaid({ problem: problemOf(error) });
      },
    );
  }

  return (
    <AddCardView
      deck={deck}
      types={types}
      kind={kind}
      values={values}
      pending={pending}
      said={said}
      decks={decks}
      onType={(k) => {
        setKind(k);
        setSaid(null);
      }}
      onField={(key, value) => setValues({ ...values, [key]: value })}
      onAdd={add}
      onDecks={goTo(go, decks)}
    />
  );
}
