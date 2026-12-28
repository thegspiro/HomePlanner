/**
 * The home board's Print button (spec docs/superpowers/specs/2026-12-09-daily-printout-ui-design.md §4): lane P's
 * file, in the header's print place (home/places.ts, WALL_PLACES.print) right after the Timer control. Anyone at the
 * wall prints someone's day, or the grocery list, in two taps: the button, then a face or the basket.
 *
 * While the sheet is open it holds the wall (`useWallHold`), so no new build reloads under a finger; every touch
 * restarts that hold and the sheet's idle wait, and a sheet nobody touches for WALL_IDLE_MS closes by itself. A new
 * slip's answer closes after SENT_CLOSE_MS; a failure stays until Close.
 *
 * While READY is false the header gives it no place and it draws nothing.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWallHold } from '../hold.ts';
import { useWallPeople } from '../people/faces.tsx';
import { WALL_IDLE_MS } from '../views/auto-view.ts';
import { sendPrintRequest, type PrintSend } from './calls.ts';
import { CLOSED, printAnswered, printTap, SENT_CLOSE_MS, type PrintSheetState, type PrintTap } from './flow.ts';
import { PrintButtonView, PrintSheetView } from './PrintSheet.tsx';

export const READY: boolean = true;

export function PrintControl({ ready = READY, send = sendPrintRequest, groceries }: { ready?: boolean; send?: PrintSend; groceries?: number }) {
  return ready ? <PrintStartControl send={send} groceries={groceries} /> : null;
}

function PrintStartControl({ send, groceries }: { send: PrintSend; groceries?: number }) {
  const people = useWallPeople();
  const [state, setState] = useState<PrintSheetState>(CLOSED);
  const [stage, setStage] = useState<HTMLElement | null>(null);
  const [touches, setTouches] = useState(0);
  // A request on its way, set at the tap itself so a second tap before the next draw sends nothing.
  const sending = useRef(false);
  // The request the sheet is waiting for; an answer to any other (one closed away) is dropped.
  const current = useRef<number | null>(null);

  useWallHold(state.open, 'print', touches);

  useEffect(() => {
    if (!state.open || state.step === 'sending' || state.step === 'failed') return undefined;
    const wait = state.step === 'sent' ? SENT_CLOSE_MS : WALL_IDLE_MS;
    const id = window.setTimeout(() => setState(CLOSED), wait);
    return () => window.clearTimeout(id);
  }, [state, touches]);

  const tap = (input: PrintTap) => {
    // Read at the tap, from this draw: nothing below reads the tap or a ref inside a state updater.
    if (sending.current && input.kind !== 'close') return;
    const step = printTap(state, input);
    setState(step.state);
    setTouches((count) => count + 1);
    if (input.kind === 'close') { sending.current = false; current.current = null; }
    const what = step.send;
    const ask = step.ask;
    if (!what || ask === null) return;
    sending.current = true;
    current.current = ask;
    const tappedAt = Date.now();
    void send(what).then((answer) => {
      if (current.current !== ask) return;
      sending.current = false;
      setState((now) => printAnswered(now, answer, tappedAt, ask));
    });
  };

  return (
    <>
      <PrintButtonView onOpen={(found) => { setStage(found); tap({ kind: 'open' }); }} />
      {state.open && stage
        ? createPortal(<PrintSheetView state={state} people={people} groceries={groceries} onTap={tap} onTouch={() => setTouches((count) => count + 1)} />, stage)
        : null}
    </>
  );
}
