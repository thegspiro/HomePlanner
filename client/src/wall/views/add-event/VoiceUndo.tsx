/**
 * The card that drops in when Pat adds an event by voice, with Undo (run ISA
 * wall-kit F7 ISC-63, F13 ISC-124; approved mockups
 * beats-1-home ?state=justset and beats-5-add-event ?state=saved): lane H's
 * file, mounted once by the shell (WallPage.tsx) over every view.
 *
 * It reads the panel's `voice_add`, which the shell reads again the moment
 * Pat's turn ends, so the event is on the wall within a read of her answer.
 * The card shows the event as the calendar now holds it, whose faces it wears
 * (the person mark, people/), and Undo with the seconds left in words and a
 * bar that drains. Its first draw tells the server it is shown; Undo removes
 * exactly that event, with no PIN, inside the wall's ten seconds, and a tap in
 * the card's first second does nothing (voice-undo.ts, UNDO_GUARD_MS). While it is
 * up it holds the wall, so a new build never reloads under it. A second voice
 * add that arrives while the card is up waits its turn (the desk). The state model
 * is voice-undo.ts; every value a handler needs is read at the tap, never
 * inside a state updater.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { WallPanel } from '../../contract.ts';
import { useWallHold } from '../../hold.ts';
import { EventPeople } from '../../people/EventPeople.tsx';
import { useTimersFront } from '../../timers/Timers.tsx';
import { wallCalls } from './calls.ts';
import { eventWhen, readAnswer } from './flow.ts';
import {
  EMPTY_DESK, deskCard, deskShifted, deskTicked, drainShare, offerArrived, secondsLeft, shownRefused, undoAnswered, undoLabel, undoTapped, type VoiceDesk, type VoiceUndo,
} from './voice-undo.ts';
import './wall-voice-undo.css';

export const READY: boolean = true;

/** The title's type, largest first, on one line while it fits. */
export const VOICE_TITLE_SIZES = [60, 54, 48, 44] as const;
/** Then on two lines, and at the very last on three: the longest title (120 letters) fits three at 34 px. */
export const VOICE_TITLE_WRAPPED = [[2, 44], [2, 38], [3, 34]] as const;
/** wall-voice-undo.css's line height for the title. */
const TITLE_LINE = 1.2;

/** Steps the title down until it fits one line; a title still too long goes on two lines, then three, never cut short. */
function useTitleFit(ref: React.RefObject<HTMLElement | null>, text: string) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const fit = () => {
      element.removeAttribute('data-lines');
      for (const size of VOICE_TITLE_SIZES) {
        element.style.setProperty('font-size', `${size}px`);
        if (element.scrollWidth <= element.clientWidth + 1) return;
      }
      for (const [lines, size] of VOICE_TITLE_WRAPPED) {
        element.setAttribute('data-lines', String(lines));
        element.style.setProperty('font-size', `${size}px`);
        if (element.offsetHeight <= lines * size * TITLE_LINE + 2) return;
      }
    };
    fit();
    let live = true;
    void document.fonts?.ready.then(() => { if (live) fit(); });
    return () => { live = false; };
  }, [ref, text]);
}

/** The two requests the card makes; the shell's are the wall's own (calls.ts), a test hands in its own. */
export type VoiceUndoCalls = {
  shown: (id: string) => Promise<unknown>;
  undo: (id: string) => Promise<{ state: string; words: string }>;
};
const WALL_CALLS: VoiceUndoCalls = { shown: wallCalls.shown, undo: wallCalls.undo };

/** A refusal's HTTP status, when the request reached the Burrow and it said no. */
const refusal = (error: unknown): number | null => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : null;
};

export function VoiceUndoLayer({ panel, reload, calls = WALL_CALLS }: { panel: WallPanel | null; reload: () => Promise<void>; calls?: VoiceUndoCalls }) {
  const { alarm } = useTimersFront();
  const offer = panel?.blocks.calendar?.voice_add ?? null;
  const [desk, setDesk] = useState<VoiceDesk>(EMPTY_DESK);
  const [now, setNow] = useState(() => Date.now());
  const told = useRef(new Set<string>());
  const coveredAt = useRef<number | null>(alarm ? Date.now() : null);
  const alarmRef = useRef(alarm);
  alarmRef.current = alarm;

  // Pause the active card and hold new arrivals while a timer alarm covers the screen.
  useEffect(() => {
    const at = Date.now();
    if (alarm) {
      if (coveredAt.current === null) {
        coveredAt.current = at;
        setNow(at);
      }
      return;
    }
    const started = coveredAt.current;
    if (started !== null) {
      coveredAt.current = null;
      const pausedMs = Math.max(0, at - started);
      if (pausedMs > 0) setDesk((current) => deskShifted(current, pausedMs));
      setNow(at);
    }
  }, [alarm]);

  // A new offer opens the card once no alarm covers it, or waits its turn behind the one that is up (review S6).
  useEffect(() => {
    if (!offer || alarm) return;
    const at = Date.now();
    setNow(at);
    setDesk((current) => offerArrived(current, offer, at));
  }, [offer?.id, alarm]);

  // The first draw of each offer's card tells the server it is shown, once (and never while covered by an alarm).
  const openId = !alarm && desk.card.kind === 'open' ? desk.card.offer.id : null;
  useEffect(() => {
    if (!openId || told.current.has(openId)) return;
    told.current.add(openId);
    calls.shown(openId).catch((error: unknown) => {
      if (refusal(error) !== null) setDesk((current) => shownRefused(current, openId));
    });
  }, [openId]);

  // One clock while the card is up and uncovered.
  const up = desk.card.kind !== 'none';
  useEffect(() => {
    if (!up || alarm) return;
    const timer = window.setInterval(() => {
      if (!alarmRef.current) setNow(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [up, alarm]);
  useEffect(() => {
    if (alarm) return;
    setDesk((current) => deskTicked(current, now));
  }, [now, alarm]);

  useWallHold(up, 'undo what Pat just added');

  // Read at the tap: the card as this render holds it, and the time.
  const undo = async () => {
    const at = Date.now();
    const card = desk.card;
    if (card.kind !== 'open' || undoTapped(card, at) === card) return;
    const id = card.offer.id;
    setDesk((current) => deskCard(current, id, (shown) => undoTapped(shown, at)));
    let answer: { state: string; words: string } | null = null;
    try {
      answer = await calls.undo(id);
    } catch (error) {
      answer = readAnswer((error as { body?: unknown } | null)?.body);
    }
    const done = Date.now();
    if (alarmRef.current && coveredAt.current !== null) coveredAt.current = done;
    setNow(done);
    setDesk((current) => deskCard(current, id, (shown) => undoAnswered(shown, answer, done)));
    void reload();
  };

  if (desk.card.kind === 'none') return null;
  const viewNow = alarm && coveredAt.current !== null ? coveredAt.current : now;
  return <VoiceUndoCard state={desk.card} now={viewNow} onUndo={() => void undo()} />;
}

/** The card itself, a function of its props, so each state can be drawn and checked directly. */
export function VoiceUndoCard({ state, now, onUndo }: { state: Exclude<VoiceUndo, { kind: 'none' }>; now: number; onUndo: () => void }) {
  const event = state.offer.event;
  const title = useRef<HTMLElement>(null);
  useTitleFit(title, event.title);
  const left = secondsLeft(state, now);
  const undone = state.kind === 'answered' && state.result === 'undone';
  const label = undoLabel(state);
  return (
    <div className="wall-voice-undo" data-voice-undo={state.kind} data-undone={undone ? 'true' : undefined} role="status" aria-live="polite">
      <span className="wall-voice-undo-label">{label}</span>
      <div className="wall-voice-undo-row">
        <span className="wall-voice-undo-faces"><EventPeople title={event.title} past={false} /></span>
        <div className="wall-voice-undo-what">
          <b ref={title} className="wall-voice-undo-title" data-struck={undone ? 'true' : undefined}>{event.title}</b>
          <span className="wall-voice-undo-when">{eventWhen(event)}</span>
        </div>
      </div>
      <div className="wall-voice-undo-foot">
        {state.kind === 'answered' ? <span className="wall-voice-undo-words">{state.words}</span>
          : state.kind === 'kept' ? <span className="wall-voice-undo-words">Saved for good. It is on the week and the month, and on everyone's phones within a minute.</span>
            : <span className="wall-voice-undo-words">Said to Pat just now. Tap Undo if she heard it wrong.</span>}
        {state.kind === 'open' || state.kind === 'busy' ? (
          <div className="wall-voice-undo-act">
            <button type="button" className="wall-voice-undo-btn" data-voice-undo-button="" disabled={state.kind === 'busy'} onClick={onUndo}>
              <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M17 11L7 21l10 10" /><path d="M8 21h20a11 11 0 0 1 0 22h-8" /></svg>
              {state.kind === 'busy' ? 'Removing…' : 'Undo'}
            </button>
            <small>{state.kind === 'busy' ? 'Taking it off the calendar' : `Undo for ${left} more second${left === 1 ? '' : 's'}`}</small>
            <i className="wall-voice-undo-drain" aria-hidden="true" style={{ transform: `scaleX(${drainShare(state, now)})` }} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
