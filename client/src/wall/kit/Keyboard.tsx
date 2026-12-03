/**
 * The wall's own keyboard (run ISA wall-kit ISC-61, ISC-119;
 * approved mockup beats-5-add-event, the "What" step). The wall has no
 * keyboard attached, so this is how a title is typed there: four rows of cream
 * keys 116 px tall across 1720 px, for a finger at arm's length.
 *
 * It is a block in the page's own flow, never a layer: the screen that holds
 * it puts the field being typed into above it, and nothing here can cover
 * that field (KEYBOARD_BOX is the room it takes). The text is the holder's
 * (`value`, `onChange`); the keyboard keeps only Shift and which layer shows.
 * Shift on is told by the word ON and a heavier keyline as well as by the
 * capitals on the keys; a full title says "full" on the space bar.
 */
import { useState } from 'react';
import { KitIcon } from './KitIcon.tsx';
import { KEY_EXTRAS, KEY_NAMES, KEY_ROWS, keyboardFull, pressKey, shiftOn, TYPE_MAX, type KeyLayer, type KeyPress, type ShiftChoice } from './keys.ts';
import './wall-kit.css';

/** The room the keyboard takes on the stage, in px: four rows of 116 with three gaps of 18. */
export const KEYBOARD_BOX = { width: 1720, height: 4 * 116 + 3 * 18 } as const;

export type KeyboardProps = {
  value: string;
  onChange: (next: string) => void;
  /** The most letters the text may hold; 60 unless the holder says. */
  max?: number;
  /** What the keys type into, said aloud: "Keyboard for the event's title". */
  label?: string;
};

export function Keyboard({ value, onChange, max = TYPE_MAX, label = 'Keyboard' }: KeyboardProps) {
  const [shift, setShift] = useState<ShiftChoice>(null);
  const [layer, setLayer] = useState<KeyLayer>('letters');
  // Every value is read here, at the tap, from this render; nothing is read inside a state updater.
  const press = (key: KeyPress) => {
    const next = pressKey({ value, shift, layer }, key, max);
    setShift(next.shift);
    setLayer(next.layer);
    if (next.value !== value) onChange(next.value);
  };
  return <KeyboardView value={value} shift={shiftOn({ value, shift })} layer={layer} max={max} label={label} onPress={press} />;
}

export type KeyboardViewProps = {
  value: string;
  shift: boolean;
  layer: KeyLayer;
  max: number;
  label: string;
  onPress: (key: KeyPress) => void;
};

/** The keys themselves, drawn from what the keyboard holds. */
export function KeyboardView({ value, shift, layer, max, label, onPress }: KeyboardViewProps) {
  const full = keyboardFull(value, max);
  const capitals = layer === 'letters' && shift;
  const [top, middle, bottom] = KEY_ROWS[layer];
  const char = (mark: string, extra = '') => (
    <button
      key={`${layer}-${mark}`}
      type="button"
      className={`wall-kit-key${extra}`}
      data-key={mark}
      aria-label={KEY_NAMES[mark]}
      disabled={full}
      onClick={() => onPress({ kind: 'char', char: mark })}
    >
      {capitals ? mark.toUpperCase() : mark}
    </button>
  );
  return (
    <div className="wall-kit-keyboard" role="group" aria-label={label} data-layer={layer}>
      {top!.map((mark) => char(mark))}
      {middle!.map((mark, index) => char(mark, index === 0 ? ' is-indent' : ''))}
      <button
        type="button"
        className={`wall-kit-key is-word is-wide${capitals ? ' is-on' : ''}`}
        data-key="shift"
        aria-pressed={capitals}
        aria-label={capitals ? 'Shift, on: the next letter is a capital' : 'Shift'}
        disabled={layer !== 'letters'}
        onClick={() => onPress({ kind: 'shift' })}
      >
        <KitIcon name="shift" />
        <span>{capitals ? 'ON' : 'shift'}</span>
      </button>
      {bottom!.map((mark) => char(mark))}
      <button type="button" className="wall-kit-key is-word is-wide" data-key="delete" aria-label="Delete the last letter" onClick={() => onPress({ kind: 'delete' })}>
        <KitIcon name="delete" />
        <span>delete</span>
      </button>
      <button type="button" className="wall-kit-key is-word is-wide" data-key="layer" aria-label={layer === 'letters' ? 'Numbers and marks' : 'Letters'} onClick={() => onPress({ kind: 'layer' })}>
        {layer === 'letters' ? '123' : 'ABC'}
      </button>
      {char(KEY_EXTRAS[0])}
      <button
        type="button"
        className="wall-kit-key is-space"
        data-key="space"
        aria-label={full ? `Full: ${max} letters is the most` : 'Space'}
        disabled={full}
        onClick={() => onPress({ kind: 'space' })}
      >
        {full ? `full · ${max} letters` : 'space'}
      </button>
      {char(KEY_EXTRAS[1])}
      {char(KEY_EXTRAS[2])}
    </div>
  );
}
