/**
 * The wall Print control's two looks (spec docs/superpowers/specs/2026-12-09-daily-printout-ui-design.md §4; approved
 * mockup var/mockup-printer.html). Plain functions of their props with no hooks of their own beyond the person mark's,
 * so every piece can be checked directly.
 *
 * - The header button: 80 by 80 and round, a printer drawn in the ground's ink.
 * - The sheet over the board: "Print whose day?" with everyone the wall names, then the answer in the same sheet.
 *
 * Touch surfaces are HTML buttons; the drawings inside them are pictures only.
 */
import type { WallPerson } from '../../api.ts';
import { PersonMark } from '../people/PersonMark.tsx';
import type { PrintPerson, PrintSheetState, PrintTap } from './flow.ts';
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

/** The header's button. The stage is found at the tap, from the button itself: the sheet covers the whole board. */
export function PrintButtonView({ onOpen }: { onOpen: (stage: HTMLElement | null) => void }) {
  return (
    <button
      type="button"
      className="wall-pr-button"
      data-print="button"
      aria-label="Print someone's day"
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
  onTap: (tap: PrintTap) => void;
  /** Any touch on the sheet: the idle wait and the wall's hold start again. */
  onTouch: () => void;
};

function Answer({ person, title, body, action, onTap }: { person: PrintPerson | null; title: string; body: string | null; action: string | null; onTap: (tap: PrintTap) => void }) {
  return (
    <div className="wall-pr-answer" data-print="answer" aria-live="polite">
      {person ? <span className="wall-pr-face" aria-hidden="true"><PersonMark shape="avatar" id={person.id} glyph="" /></span> : null}
      <h2>{title}</h2>
      {body ? <p>{body}</p> : null}
      {action ? <button type="button" className="wall-pr-done" data-print="done" onClick={() => onTap({ kind: 'close' })}>{action}</button> : null}
    </div>
  );
}

/** The sheet over the board, or nothing while it is closed. */
export function PrintSheetView({ state, people, onTap, onTouch }: PrintSheetViewProps) {
  if (!state.open) return null;
  let body;
  if (state.step === 'pick') {
    body = (
      <>
        <div className="wall-pr-head">
          <h1 className="wall-pr-title">Print whose day?<em>one tap and it prints</em></h1>
          <button type="button" className="wall-pr-close" data-print="close" onClick={() => onTap({ kind: 'close' })}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" /></svg>
            Cancel
          </button>
        </div>
        <div className="wall-pr-grid">
          {people.map((person) => (
            <button
              key={person.id}
              type="button"
              className="wall-pr-person"
              data-print-person={person.id}
              onClick={() => onTap({ kind: 'pick', person: { id: person.id, name: person.name } })}
            >
              <span className="wall-pr-face" aria-hidden="true"><PersonMark shape="avatar" id={person.id} glyph="" /></span>
              <b>{person.name}</b>
            </button>
          ))}
        </div>
      </>
    );
  } else if (state.step === 'sending') {
    body = <Answer person={state.person} title={`Sending ${state.person.name}'s day`} body={null} action={null} onTap={onTap} />;
  } else if (state.step === 'sent') {
    body = <Answer person={state.person} title={`${state.person.name}'s day is on its way`} body="If the printer is off, it waits and prints when it's back on." action="Done" onTap={onTap} />;
  } else if (state.step === 'waiting') {
    body = <Answer person={state.person} title={`${state.person.name}'s slip is already waiting`} body="It prints as soon as the printer takes it." action="Done" onTap={onTap} />;
  } else if (state.step === 'failed') {
    body = <Answer person={null} title="That didn't reach the house" body={state.reason} action="Close" onTap={onTap} />;
  }
  return (
    <div className="wall-pr" data-print="layer" onPointerDown={onTouch}>
      <button type="button" className="wall-pr-scrim" data-print="scrim" data-no-press="" aria-label="Close the print sheet" onClick={() => onTap({ kind: 'close' })} />
      <section className="wall-pr-sheet" data-print="sheet" role="dialog" aria-modal="true" aria-label="Print someone's day">
        {body}
      </section>
    </div>
  );
}
