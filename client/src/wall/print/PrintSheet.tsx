/**
 * The wall Print control's two looks (spec docs/superpowers/specs/2026-12-09-daily-printout-ui-design.md §4; approved
 * mockup var/mockup-printer.html). Plain functions of their props with no hooks of their own beyond the person mark's,
 * so every piece can be checked directly.
 *
 * - The header button: 80 by 80 and round, a printer drawn in the ground's ink.
 * - The sheet over the board: "Print what?" with everyone the wall names and the grocery list, then the answer in the same sheet.
 *
 * Touch surfaces are HTML buttons; the drawings inside them are pictures only.
 */
import type { WallPerson } from '../../api.ts';
import { PersonMark } from '../people/PersonMark.tsx';
import type { PrintSheetState, PrintTap, PrintWhat } from './flow.ts';
import './wall-print.css';

/** The printer, stroked in whatever ink the button wears. */
function PrinterPicture() {
  return (
    <svg className="wall-pr-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M7 9V3.5h10V9" />
      <rect x="3.5" y="9" width="17" height="7.5" rx="1.5" />
      <path d="M7 14h10v6.5H7z" />
      <path d="M9.5 17h5" />
    </svg>
  );
}

/** A shopping basket, stroked in the card's ink. */
function BasketPicture() {
  return (
    <svg className="wall-pr-basket" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 9.5h18l-2 10.5H5z" />
      <path d="M7.5 9.5 10 4M16.5 9.5 14 4M9 13v4M12 13v4M15 13v4" />
    </svg>
  );
}

/** The header's button. The stage is found at the tap, from the button itself: the sheet covers the whole board. */
export function PrintButtonView({ onOpen }: { onOpen: (stage: HTMLElement | null) => void }) {
  return (
    <button
      type="button"
      className="wall-pr-button"
      data-print="button"
      aria-label="Print someone's day or the grocery list"
      onClick={(event) => onOpen(event.currentTarget.closest<HTMLElement>('[data-wall="stage"]'))}
    >
      <PrinterPicture />
    </button>
  );
}

export type PrintSheetViewProps = {
  state: PrintSheetState;
  /** Everyone the wall names, in family order. */
  people: readonly WallPerson[];
  /** How many things the grocery list needs; missing (no groceries on this wall) offers no list. */
  groceries?: number;
  onTap: (tap: PrintTap) => void;
  /** Any touch on the sheet: the idle wait and the wall's hold start again. */
  onTouch: () => void;
};

/** What the answers call it: "Maya's day", "The grocery list". */
const named = (what: PrintWhat) => (what === 'groceries' ? 'The grocery list' : `${what.name}'s day`);

function Answer({ what, title, body, action, onTap }: { what: PrintWhat | null; title: string; body: string | null; action: string | null; onTap: (tap: PrintTap) => void }) {
  return (
    <div className="wall-pr-answer" data-print="answer" aria-live="polite">
      {what ? <span className="wall-pr-face" aria-hidden="true">{what === 'groceries' ? <BasketPicture /> : <PersonMark shape="avatar" id={what.id} glyph="" />}</span> : null}
      <h2>{title}</h2>
      {body ? <p>{body}</p> : null}
      {action ? <button type="button" className="wall-pr-done" data-print="done" onClick={() => onTap({ kind: 'close' })}>{action}</button> : null}
    </div>
  );
}

/** The sheet over the board, or nothing while it is closed. */
export function PrintSheetView({ state, people, groceries, onTap, onTouch }: PrintSheetViewProps) {
  if (!state.open) return null;
  let body;
  if (state.step === 'pick') {
    const tiles = people.length + (groceries === undefined ? 0 : 1);
    body = (
      <>
        <div className="wall-pr-head">
          <h1 className="wall-pr-title">Print what?<em>one tap and it prints</em></h1>
          <button type="button" className="wall-pr-close" data-print="close" onClick={() => onTap({ kind: 'close' })}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" /></svg>
            Cancel
          </button>
        </div>
        <div className="wall-pr-grid" data-many={tiles > 10 ? 'all' : tiles > 8 ? 'most' : tiles > 4 ? 'more' : undefined}>
          {people.map((person) => (
            <button
              key={person.id}
              type="button"
              className="wall-pr-person"
              data-print-person={person.id}
              onClick={() => onTap({ kind: 'pick', what: { id: person.id, name: person.name } })}
            >
              <span className="wall-pr-face" aria-hidden="true"><PersonMark shape="avatar" id={person.id} glyph="" /></span>
              <b>{person.name}</b>
              <small>their day</small>
            </button>
          ))}
          {groceries === undefined ? null : (
            <button type="button" className="wall-pr-person" data-print-groceries="" disabled={groceries === 0} onClick={() => onTap({ kind: 'pick', what: 'groceries' })}>
              <span className="wall-pr-face" aria-hidden="true"><BasketPicture /></span>
              <b>Grocery list</b>
              <small>{groceries === 0 ? 'nothing on it' : `${groceries} ${groceries === 1 ? 'item' : 'items'}`}</small>
            </button>
          )}
        </div>
      </>
    );
  } else if (state.step === 'sending') {
    body = <Answer what={state.what} title={state.what === 'groceries' ? 'Sending the grocery list' : `Sending ${named(state.what)}`} body={null} action={null} onTap={onTap} />;
  } else if (state.step === 'sent') {
    body = <Answer what={state.what} title={`${named(state.what)} is on its way`} body="If the printer is off, it waits and prints when it's back on." action="Done" onTap={onTap} />;
  } else if (state.step === 'waiting') {
    body = <Answer what={state.what} title={`${state.what === 'groceries' ? named(state.what) : `${state.what.name}'s slip`} is already waiting`} body="It prints as soon as the printer takes it." action="Done" onTap={onTap} />;
  } else if (state.step === 'failed') {
    body = <Answer what={null} title="That didn't reach the house" body={state.reason} action="Close" onTap={onTap} />;
  }
  return (
    <div className="wall-pr" data-print="layer" onPointerDown={onTouch}>
      <button type="button" className="wall-pr-scrim" data-print="scrim" data-no-press="" aria-label="Close the print sheet" onClick={() => onTap({ kind: 'close' })} />
      <section className="wall-pr-sheet" data-print="sheet" role="dialog" aria-modal="true" aria-label="Print someone's day or the grocery list">
        {body}
      </section>
    </div>
  );
}
