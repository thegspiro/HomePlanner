/**
 * The wall's number pad (run ISA wall-kit ISC-61, ISC-119;
 * approved mockup beats-5-add-event, the "Who" step): a cream card with a
 * heading, what has been typed, and twelve keys 200 by 92 px (1 to 9, Clear,
 * 0, Back). As a PIN pad it shows four dots, filled or open, and the count in
 * words, and calls `onComplete` the moment the fourth digit lands; as a number
 * pad (a timer's minutes, Koin) it shows the digits and a word for the unit.
 *
 * The digits are the holder's (`value`, `onChange`): the pad never checks a
 * PIN, it only collects one. A digit it cannot take says why in words. While
 * `disabled` every key is off and the holder's heading says why ("Tap your
 * face first", the pad resting after wrong PINs).
 */
import { useState, type ReactNode } from 'react';
import { KitIcon } from './KitIcon.tsx';
import { PAD_KEYS, padComplete, padRefusalWords, pinWords, PIN_LENGTH, pressPad, type PadKey, type PadKind, type PadRefusal, type PadRule } from './keys.ts';
import './wall-kit.css';

/** The room the pad's card takes on the stage, in px: the mockup's PIN card. */
export const NUMBER_PAD_BOX = { width: 842, height: 668 } as const;

export type NumberPadProps = {
  value: string;
  onChange: (next: string) => void;
  /** 'pin' (the default) shows dots and completes at its length; 'number' shows the digits. */
  kind?: PadKind;
  /** The most digits: 4 for a PIN unless the holder says. */
  length?: number;
  /** A number pad's largest number. */
  max?: number;
  /** The card's heading, in words: "Sam, your PIN", "How many minutes?". */
  heading: ReactNode;
  /** A number's unit, shown after it: "minutes", "Koin". */
  unit?: string;
  /** The line at the card's foot: "After 5 wrong PINs the pad rests for 5 minutes." */
  note?: ReactNode;
  disabled?: boolean;
  /** A PIN's fourth digit has landed: called once, at that tap, with the whole PIN. */
  onComplete?: (value: string) => void;
};

export function NumberPad({ value, onChange, kind = 'pin', length, max, onComplete, ...shown }: NumberPadProps) {
  const rule: PadRule = { kind, length: length ?? (kind === 'pin' ? PIN_LENGTH : 4), max };
  const [refused, setRefused] = useState<PadRefusal>(null);
  // The value is read at the tap, from this render; nothing is read inside a state updater.
  const press = (key: PadKey) => {
    const next = pressPad(value, key, rule);
    setRefused(next.refused);
    if (next.value === value) return;
    onChange(next.value);
    if (padComplete(next.value, rule)) onComplete?.(next.value);
  };
  return <NumberPadView {...shown} value={value} rule={rule} refused={refused} onPress={press} />;
}

export type NumberPadViewProps = Pick<NumberPadProps, 'heading' | 'unit' | 'note' | 'disabled'> & {
  value: string;
  rule: PadRule;
  refused: PadRefusal;
  onPress: (key: PadKey) => void;
};

export function NumberPadView({ value, rule, refused, heading, unit, note, disabled = false, onPress }: NumberPadViewProps) {
  const said = padRefusalWords(refused, rule);
  return (
    <div className="wall-kit-pad" role="group" aria-label={typeof heading === 'string' ? heading : 'Number pad'} data-kind={rule.kind}>
      <h2 className="wall-kit-pad-head">{heading}</h2>
      {rule.kind === 'pin' ? (
        <div className="wall-kit-dots" role="img" aria-label={pinWords(value, rule.length)}>
          {Array.from({ length: rule.length }, (_, index) => <i key={index} className={index < value.length ? 'is-on' : undefined} />)}
        </div>
      ) : (
        <p className="wall-kit-number" aria-live="polite">
          <b>{value === '' ? '0' : value}</b>
          {unit ? <span>{unit}</span> : null}
        </p>
      )}
      <div className="wall-kit-pad-keys">
        {PAD_KEYS.map((key) => (
          key.kind === 'digit' ? (
            <button key={key.digit} type="button" className="wall-kit-pad-key" data-key={key.digit} disabled={disabled} onClick={() => onPress(key)}>{key.digit}</button>
          ) : key.kind === 'clear' ? (
            <button key="clear" type="button" className="wall-kit-pad-key is-word" data-key="clear" aria-label="Clear every digit" disabled={disabled} onClick={() => onPress(key)}>Clear</button>
          ) : (
            <button key="back" type="button" className="wall-kit-pad-key is-word" data-key="back" aria-label="Back one digit" disabled={disabled} onClick={() => onPress(key)}>
              <KitIcon name="delete" />Back
            </button>
          )
        ))}
      </div>
      <p className="wall-kit-pad-note" aria-live="polite">{said ?? note ?? null}</p>
    </div>
  );
}
