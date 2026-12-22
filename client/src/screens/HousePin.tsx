import type { HouseSettings } from '../api.ts';

const PIN_CHOICES: { id: HouseSettings['pin']; label: string; note: string }[] = [
  { id: 'on', label: 'PIN on', note: 'Ticking a task on the wall asks for that person’s PIN.' },
  { id: 'off', label: 'PIN off', note: 'Tap a task on the wall to tick it. Everything else there still asks for a PIN.' },
];

/** The wall's PIN switch, offered only while kids are off, the only time it counts (server/lib/kids.ts, wallPinOff). */
export function PinChoice({ pin, disabled, onChoose }: { pin: HouseSettings['pin']; disabled: boolean; onChoose: (pin: HouseSettings['pin']) => void }) {
  return (
    <fieldset disabled={disabled} style={{ marginTop: 20 }}>
      <legend>PIN on the kitchen wall</legend>
      {PIN_CHOICES.map((choice) => (
        <label key={choice.id} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 44, padding: '6px 0' }}>
          <input type="radio" name="house-pin" value={choice.id} checked={pin === choice.id} onChange={() => onChoose(choice.id)} />
          <span>{choice.label}<br /><small>{choice.note}</small></span>
        </label>
      ))}
    </fieldset>
  );
}
