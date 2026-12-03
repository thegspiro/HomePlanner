/**
 * The Timer control, driven (run ISA wall-kit F11, ISC-95,
 * ISC-96, ISC-128): the header's button, and the sheet it opens over the whole
 * board (drawn into the stage, under the timers' list, Pat and the done card).
 *
 * A start goes to the server and nowhere else. The page keeps no timer of its
 * own: when the house has started it, the voice service's feed tells the
 * wall's timers (`../timers/`), which draw the "Timer set" card, the pill, the
 * list and the done card exactly as for a spoken timer.
 *
 * While the sheet is open it holds the wall (`useWallHold`), so no new build
 * reloads under a finger; every touch restarts that hold and the sheet's idle
 * wait, and a sheet nobody touches for WALL_IDLE_MS closes by itself.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWallHold } from '../hold.ts';
import { useTimersInHeader } from '../timers/Timers.tsx';
import { useTimersStartLocal } from "../timers/Timers.tsx";
import { WALL_IDLE_MS } from '../views/auto-view.ts';
import { sendTimerStart, type TimerSend } from './calls.ts';
import { CLOSED, timerAnswer, timerTap, type TimerSheetState, type TimerTap } from './flow.ts';
import { TimerButtonView, TimerSheetView } from './TimerSheet.tsx';

export function TimerStartControl({ send = sendTimerStart }: { send?: TimerSend }) {
  const beside = useTimersInHeader();
  const startLocal = useTimersStartLocal();
  const [state, setState] = useState<TimerSheetState>(CLOSED);
  const [stage, setStage] = useState<HTMLElement | null>(null);
  const [touches, setTouches] = useState(0);
  // A start on its way, set at the tap itself so a second tap before the next draw sends nothing.
  const sending = useRef(false);

  useWallHold(state.open, 'timer-start', touches);

  useEffect(() => {
    if (!state.open || state.sending) return undefined;
    const id = window.setTimeout(() => setState(CLOSED), WALL_IDLE_MS);
    return () => window.clearTimeout(id);
  }, [state.open, state.sending, touches]);

  const tap = (input: TimerTap) => {
    // Read at the tap, from this draw: nothing below reads the tap or a ref inside a state updater.
    if (sending.current && input.kind !== 'close') return;
    const step = timerTap(state, input);
    setState(step.state);
    setTouches((count) => count + 1);
    if (input.kind === 'close') sending.current = false;
    const asked = step.start;
    if (!asked) return;
    sending.current = true;
    void send(asked).then((answer) => {
      sending.current = false;
      if (answer.ok) startLocal(asked);
      setState((current) => timerAnswer(current, answer));
    });
  };

  return (
    <>
      <TimerButtonView beside={beside} onOpen={(found) => { setStage(found); tap({ kind: 'open' }); }} />
      {state.open && stage
        ? createPortal(<TimerSheetView state={state} onTap={tap} onTouch={() => setTouches((count) => count + 1)} />, stage)
        : null}
    </>
  );
}
