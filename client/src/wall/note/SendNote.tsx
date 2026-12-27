/**
 * The note board's Send (design docs/superpowers/specs/2026-12-22-note-to-morning-slip-design.md;
 * approved mockup of 2026-12-22): a copy of the note, printed on someone's slip.
 *
 * The button sits in the board's bar; the sheet lies over the whole stage in the
 * Print sheet's style. The house sends the note it holds, so the button waits until
 * nothing is owed. While the sheet is open it holds the wall, and every touch starts
 * that hold again; the board's own idle return closes both. The board under it is inert
 * meanwhile, so no key reaches a covered Undo or Clear; Pat and the timers, which sit
 * over the sheet, stay live.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NotePerson } from '../../api.ts';
import { useWallHold } from '../hold.ts';
import { PersonMark } from '../people/PersonMark.tsx';
import '../print/wall-print.css';
import type { NoteBoardState } from './board.ts';
import { newNoteId, type NoteStroke } from './ink.ts';
import { NoteMark } from './marks.tsx';
import { NoteSheet } from './NoteSheet.tsx';
import { askHouse, type SendCall } from './send-calls.ts';
import { answered, offFor, offWords, printingWords, sentWords, slipWords, workingWords, type SendAsk, type SendState, type SendTo } from './send-flow.ts';
import { sendWords } from './words.ts';

const CLOSED: SendState = { step: 'closed' };

/** Make the part of `stage` that holds `opener` inert. Returns the undo, which gives focus back to `opener`. */
function coverBoard(stage: HTMLElement, opener: HTMLElement): () => void {
  const board = [...stage.children].find((child) => child.contains(opener)) as HTMLElement;
  board.inert = true;
  return () => {
    board.inert = false;
    opener.focus();
  };
}

export function SendNote({ note, ask = askHouse }: { note: Pick<NoteBoardState, 'strokes' | 'owed'>; ask?: SendCall }) {
  const [state, setState] = useState<SendState>(CLOSED);
  const [stage, setStage] = useState<HTMLElement | null>(null);
  const [touches, setTouches] = useState(0);
  /** The question the sheet waits on; an answer to any other (one closed away) is dropped. */
  const asked = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  const open = state.step !== 'closed';
  useWallHold(open, 'sending the note', touches);
  useLayoutEffect(() => (open && stage ? coverBoard(stage, button.current!) : undefined), [open, stage]);

  const run = (next: SendAsk) => {
    const mine = asked.current + 1;
    asked.current = mine;
    setState({ step: 'working', ask: next });
    void ask(next).then((answer) => {
      if (asked.current === mine) setState(answered(next, answer));
    });
  };
  const close = () => {
    asked.current += 1;
    setState(CLOSED);
  };
  const words = sendWords(note);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="wall-note-act"
        data-note-send=""
        disabled={!words.can}
        onClick={(event) => {
          const found = event.currentTarget.closest<HTMLElement>('[data-wall="stage"]');
          setStage(found);
          run({ kind: 'load' });
        }}
      >
        <NoteMark kind="send" />
        <span><b>SEND</b><small>{words.sub}</small></span>
      </button>
      {open && stage
        ? createPortal(<SendSheet state={state} strokes={note.strokes} onAsk={run} onState={setState} onClose={close} onTouch={() => setTouches(touches + 1)} />, stage)
        : null}
    </>
  );
}

export type SendSheetProps = {
  state: SendState;
  strokes: readonly NoteStroke[];
  onAsk: (ask: SendAsk) => void;
  onState: (state: SendState) => void;
  onClose: () => void;
  onTouch: () => void;
};

type Act = { label: string; run: () => void; main?: boolean };

function Answer({ who, title, body, acts }: { who?: NotePerson | null; title: string; body?: string | null; acts: Act[] }) {
  return (
    <div className="wall-pr-answer" data-send="answer" aria-live="polite">
      {who ? <span className="wall-pr-face" aria-hidden="true"><PersonMark shape="avatar" id={who.user_id} glyph="" /></span> : null}
      <h2>{title}</h2>
      {body ? <p>{body}</p> : null}
      {acts.length ? (
        <div className="wall-note-send-acts">
          {acts.map((act) => (
            <button key={act.label} type="button" className={act.main ? 'wall-pr-done' : 'wall-pr-done wall-note-send-other'} onClick={act.run}>{act.label}</button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The most buttons the picker holds: two rows of six. */
const PLACES = 12;

function Picker({ people, strokes, onPick, onClose }: { people: readonly NotePerson[]; strokes: readonly NoteStroke[]; onPick: (to: SendTo) => void; onClose: () => void }) {
  // Up to five people and Everyone stand beside the note; a bigger household takes the note's room.
  const many = people.length > 5;
  // One too big for two rows is shown in pages, with Everyone and the page button on each.
  const paged = people.length + 1 > PLACES;
  const size = paged ? PLACES - 2 : people.length;
  const pages = Math.ceil(people.length / size) || 1;
  const [page, setPage] = useState(0);
  const from = Math.min(page, pages - 1) * size;
  return (
    <>
      <div className="wall-pr-head">
        <h1 className="wall-pr-title">Who is it for?<em>it prints on their morning slip</em></h1>
        <button type="button" className="wall-pr-close" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" /></svg>
          Cancel
        </button>
      </div>
      <div className="wall-note-send-pick" data-many={many ? '' : undefined}>
        {many ? null : (
          <div className="wall-note-send-copy">
            <span className="wall-note-send-mini"><NoteSheet strokes={strokes} className="wall-note-ink" /></span>
            <p>The note stays on the wall too.</p>
          </div>
        )}
        <div className="wall-note-send-people">
          {people.slice(from, from + size).map((person) => (
            <button key={person.user_id} type="button" className="wall-pr-person" data-send-to={person.user_id} onClick={() => onPick({ kind: 'person', person })}>
              <span className="wall-pr-face" aria-hidden="true"><PersonMark shape="avatar" id={person.user_id} glyph="" /></span>
              <b>{person.name}</b>
              <small>{slipWords(person)}</small>
            </button>
          ))}
          {people.length > 1 ? (
            <button type="button" className="wall-pr-person" data-send-to="everyone" onClick={() => onPick({ kind: 'everyone', people })}>
              <span className="wall-pr-face" aria-hidden="true"><span className="wall-kring"><b>{people.length}</b></span></span>
              <b>Everyone</b>
              <small>a copy each</small>
            </button>
          ) : null}
          {paged ? (
            <button type="button" className="wall-pr-person" data-send-more="" onClick={() => setPage((from / size + 1) % pages)}>
              <b>More</b>
              <small>{`page ${from / size + 1} of ${pages}`}</small>
            </button>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** The sheet over the board. */
export function SendSheet({ state, strokes, onAsk, onState, onClose, onTouch }: SendSheetProps) {
  const sheet = useRef<HTMLElement>(null);
  // Each step replaces the buttons, so the keyboard starts again at the sheet.
  useEffect(() => sheet.current?.focus(), [state.step]);
  if (state.step === 'closed') return null;
  const face = (to: SendTo) => (to.kind === 'person' ? to.person : null);
  const done: Act = { label: 'Done', run: onClose, main: true };
  let body;
  switch (state.step) {
    case 'working':
      body = <Answer title={workingWords(state.ask)} acts={[]} />;
      break;
    case 'pick':
      body = (
        <Picker
          people={state.people}
          strokes={strokes}
          onClose={onClose}
          onPick={(to) => (offFor(to).length ? onState({ step: 'off', to }) : onAsk({ kind: 'send', id: newNoteId(), to, now: false }))}
        />
      );
      break;
    case 'off': {
      const { to } = state;
      const send = (now: boolean) => onAsk({ kind: 'send', id: newNoteId(), to, now });
      body = (
        <Answer
          who={face(to)}
          {...offWords(to)}
          acts={[{ label: 'Cancel', run: onClose }, { label: 'Print it later', run: () => send(false) }, { label: 'Print it now', run: () => send(true), main: true }]}
        />
      );
      break;
    }
    case 'sent': {
      const { id, to } = state;
      body = (
        <Answer
          who={face(to)}
          {...sentWords(to)}
          acts={[{ label: 'Take it back', run: () => onAsk({ kind: 'back', id }) }, { label: 'Print it now', run: () => onAsk({ kind: 'now', id, to }) }, done]}
        />
      );
      break;
    }
    case 'printing':
      body = <Answer who={face(state.to)} title={printingWords(state.to)} body="If the printer is off, it waits and prints when it's back on." acts={[done]} />;
      break;
    case 'back':
      body = <Answer title="The note was taken back" body="It won't print. It's still on the wall." acts={[done]} />;
      break;
    case 'failed': {
      const { again, reason } = state;
      body = (
        <Answer
          title={again ? "The house didn't answer" : "That didn't work"}
          body={reason}
          acts={again ? [{ label: 'Close', run: onClose }, { label: 'Try again', run: () => onAsk(again), main: true }] : [{ label: 'Close', run: onClose, main: true }]}
        />
      );
      break;
    }
  }
  return (
    <div className="wall-pr" data-send="layer" onPointerDown={onTouch}>
      <button type="button" className="wall-pr-scrim" data-no-press="" aria-label="Close the send sheet" onClick={onClose} />
      <section ref={sheet} tabIndex={-1} className="wall-pr-sheet wall-note-send-sheet" role="dialog" aria-modal="true" aria-label="Send the note to someone's slip">{body}</section>
    </div>
  );
}
