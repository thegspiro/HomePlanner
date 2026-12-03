/**
 * The Timer control's two looks (run ISA wall-kit F11,
 * ISC-95; approved mockups beats-1-home.html, the header's TIMER, and
 * beats-8-timer.html, the sheet it opens). Plain functions of their props with
 * no hooks, so every piece and every tap can be checked directly.
 *
 * - The header button: the wide TIMER when no timer runs; a round 80 px
 *   button with a plus once timers sit in the header beside it.
 * - The sheet over the board: "Name it, if you like" (ten names, each with its
 *   kit picture), "How long" (ten lengths, each a small dial filled to its
 *   length), and "Or type it" on the wall's number pad with START.
 *
 * The chosen name is told by a thicker rim, a lift, a tick badge and the words
 * at the top ("Dinner chosen"), never by colour alone. A refusal is said in
 * words beside a "!" mark. Touch surfaces are HTML buttons; the dials are
 * pictures inside them.
 */
import type { ReactNode } from 'react';
import { KitPicture } from '../kit/KitPicture.tsx';
import { NumberPad } from '../kit/NumberPad.tsx';
import { problemWords, typedMinutes, type TimerSheetState, type TimerTap } from './flow.ts';
import { lengthParts, nameWord, TIMER_LENGTHS, TIMER_NAME_CHOICES, TYPED_DIGITS, TYPED_MAX_MINUTES } from './presets.ts';
import './wall-timer-start.css';

/** The header's button: wide while the header has no timers, round beside them. */
export function TimerButtonView({ beside, onOpen }: { beside: boolean; onOpen: (stage: HTMLElement | null) => void }) {
  return (
    <button
      type="button"
      className="wall-ts-button"
      data-timer-start="button"
      data-beside={beside ? 'true' : undefined}
      aria-label="Start a timer"
      // The stage is found at the tap, from the button itself: the sheet is drawn over the whole board.
      onClick={(event) => onOpen(event.currentTarget.closest<HTMLElement>('[data-wall="stage"]'))}
    >
      <KitPicture place="mark" name="timer" on="ground" size={beside ? 48 : 52} />
      {beside ? <i className="wall-ts-plus" aria-hidden="true">+</i> : <b>TIMER</b>}
    </button>
  );
}

/** A small clock face filled to a length: a share of one hour, and a dashed rim past the hour (the mockup's dial). */
export function LengthDial({ minutes }: { minutes: number }) {
  const share = Math.min(minutes, 60) / 60;
  const angle = share * 2 * Math.PI;
  const r = 25;
  const c = 31;
  const x = (c + r * Math.sin(angle)).toFixed(2);
  const y = (c - r * Math.cos(angle)).toFixed(2);
  const ticks = [0, 90, 180, 270].map((deg) => {
    const t = (deg * Math.PI) / 180;
    return <line key={deg} className="wall-ts-dial-tick" x1={c + 21 * Math.sin(t)} y1={c - 21 * Math.cos(t)} x2={c + 27 * Math.sin(t)} y2={c - 27 * Math.cos(t)} />;
  });
  return (
    <svg className="wall-ts-dial" viewBox="0 0 62 62" aria-hidden="true">
      <circle className="wall-ts-dial-face" cx={c} cy={c} r={r + 3} />
      {share >= 1
        ? <circle className="wall-ts-dial-fill" cx={c} cy={c} r={r} />
        : <path className="wall-ts-dial-fill" d={`M${c} ${c}L${c} ${c - r}A${r} ${r} 0 ${share > 0.5 ? 1 : 0} 1 ${x} ${y}Z`} />}
      {ticks}
      {minutes > 60 ? <circle className="wall-ts-dial-more" cx={c} cy={c} r={r + 3} /> : null}
    </svg>
  );
}

export type TimerSheetViewProps = {
  state: TimerSheetState;
  onTap: (tap: TimerTap) => void;
  /** Any touch on the sheet: the idle wait and the wall's hold start again. */
  onTouch: () => void;
};

/** The words at the top: what two taps do, what a chosen name does, or what is happening. */
export function sheetHow(state: TimerSheetState): string {
  const name = nameWord(state.name);
  if (state.sending) return name ? `Starting the ${name.toLowerCase()} timer` : 'Starting the timer';
  return name ? `${name} chosen: now a length, and it starts` : 'two taps: pick a length and it starts';
}

/** The words under "How long". */
export function lengthHint(state: TimerSheetState): string {
  const name = nameWord(state.name);
  return name ? `tap one and the ${name.toLowerCase()} timer starts` : 'tap one and it starts';
}

/** What START says: the timer it starts, or what it needs first. */
export function startWords(state: TimerSheetState): { go: boolean; line: string } {
  const minutes = typedMinutes(state.typed);
  const name = nameWord(state.name);
  if (minutes === null) return { go: false, line: 'type the minutes first' };
  return { go: true, line: `${name ? `${name} timer` : 'Timer'} · ${minutes} min` };
}

/** The voice line under START: the timer by its name, as Pat knows it. */
export function voiceLine(state: TimerSheetState): ReactNode {
  const name = nameWord(state.name);
  return <>It rings out loud, and Pat knows it:<br />“Hey Pat, cancel the {name ? `${name.toLowerCase()} ` : ''}timer”</>;
}

export function TimerSheetView({ state, onTap, onTouch }: TimerSheetViewProps) {
  const start = startWords(state);
  const resting = state.sending;
  return (
    <div className="wall-ts" data-timer-start="layer">
      <button type="button" className="wall-ts-scrim" data-timer-start="scrim" data-no-press="" aria-label="Close the timer sheet" onClick={() => onTap({ kind: 'close' })} />
      <section className="wall-ts-sheet" data-timer-start="sheet" role="dialog" aria-modal="true" aria-label="Start a timer" onPointerDown={onTouch}>
        <div className="wall-ts-head">
          <h1 className="wall-ts-title">
            <KitPicture place="mark" name="timer" on="card" size={60} />
            <span>Start a timer</span>
            {state.problem
              ? <em className="wall-ts-problem" role="alert" data-timer-start="problem"><span className="wall-ts-problem-mark" aria-hidden="true">!</span>{problemWords(state.problem)}</em>
              : <em data-timer-start="how" aria-live="polite">{sheetHow(state)}</em>}
          </h1>
          <button type="button" className="wall-ts-close" data-timer-start="close" onClick={() => onTap({ kind: 'close' })}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19" /></svg>
            Close
          </button>
        </div>
        <div className="wall-ts-body">
          <div className="wall-ts-left">
            <div className="wall-ts-step"><i>1</i>Name it <em>if you like</em></div>
            <div className="wall-ts-grid" data-timer-start="names">
              {TIMER_NAME_CHOICES.map((choice) => {
                const on = state.name === choice.key;
                return (
                  <button key={choice.key} type="button" className="wall-ts-name" data-timer-start="name" data-name={choice.key} aria-pressed={on} disabled={resting} onClick={() => onTap({ kind: 'name', key: choice.key })}>
                    <KitPicture place={choice.picture.place} name={choice.picture.name} on="card" size={66} />
                    <b>{choice.word}</b>
                    {on ? <span className="wall-ts-tick" aria-hidden="true" /> : null}
                  </button>
                );
              })}
            </div>
            <div className="wall-ts-gap" />
            <div className="wall-ts-step"><i>2</i>How long <em data-timer-start="length-hint">{lengthHint(state)}</em></div>
            <div className="wall-ts-grid" data-timer-start="lengths">
              {TIMER_LENGTHS.map((minutes) => {
                const { value, unit } = lengthParts(minutes);
                return (
                  <button key={minutes} type="button" className="wall-ts-length" data-timer-start="length" data-minutes={minutes} aria-label={`${value} ${unit}`} disabled={resting} onClick={() => onTap({ kind: 'length', minutes })}>
                    <LengthDial minutes={minutes} />
                    <b>{value}<small>{unit}</small></b>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="wall-ts-right">
            <NumberPad
              kind="number"
              length={TYPED_DIGITS}
              max={TYPED_MAX_MINUTES}
              value={state.typed}
              onChange={(value) => onTap({ kind: 'typed', value })}
              heading={<span className="wall-ts-step">Or type it <em>in minutes</em></span>}
              unit="min"
              disabled={resting}
            />
            <button type="button" className="wall-ts-start" data-timer-start="start" data-go={start.go ? 'true' : undefined} disabled={!start.go || resting} onClick={() => onTap({ kind: 'start-typed' })}>
              <b>START</b>
              <span>{start.line}</span>
            </button>
            <p className="wall-ts-hint">{voiceLine(state)}</p>
          </div>
        </div>
      </section>
    </div>
  );
}
