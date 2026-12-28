/**
 * The card for a lock, a garage door, a fan or a thermostat: its state in words and what this screen may do with
 * it. One set of controls in two dresses, the signed-in Map's and the kitchen wall's.
 *
 * Unlocking a door and opening the garage are never one tap: the button asks, and only "Yes" sends. The server asks
 * for the same confirmation, and decides who may open at all (`may_open`), so this card is not what keeps a door shut.
 */
import { useEffect, useState, type MouseEvent, type ReactElement, type Ref } from 'react';
import type { MapDevice, MapHomeCommand, MapHomeControls } from '../api.ts';
import { degrees, fanSpeed, fanSpeeds, homeSays, modeWord, type HomeKind } from './map-home-device.ts';
import { mapRoomFlapKey } from './Map.tsx';

type ControlsProps = {
  device: MapDevice;
  busy: boolean;
  wall?: boolean;
  /** The confirm starts open: for a test, or a drawing of it. */
  asking?: boolean;
  onCommand: (command: MapHomeCommand) => void;
};

/** How long a door this card opened, and that still says it is shut, offers Stop. */
const JUST_OPENED_MS = 30_000;
const NO_OPEN = 'Opening it needs an adult, signed in on their own phone.';

function Thermostat({ home, off, busy, className, onCommand }: {
  home: Extract<MapHomeControls, { kind: 'climate' }>;
  off: boolean;
  busy: boolean;
  className: string;
  onCommand: (command: MapHomeCommand) => void;
}): ReactElement | null {
  const range = home.target === null && home.low !== null && home.high !== null;
  const held = range ? { low: home.low!, high: home.high! } : home.target !== null ? { low: home.target, high: home.target } : null;
  const [draft, setDraft] = useState<{ low: number; high: number } | null>(null);
  if (!held || off) return null;
  const shown = draft ?? held;
  const move = (side: 'low' | 'high' | 'both', by: 1 | -1) => {
    const next = (value: number) => Math.round(Math.min(home.max, Math.max(home.min, value + by * home.step)) * 10) / 10;
    const wanted = { low: side === 'high' ? shown.low : next(shown.low), high: side === 'low' ? shown.high : next(shown.high) };
    if (wanted.low <= wanted.high) setDraft(wanted);
  };
  const row = (side: 'low' | 'high' | 'both', value: number, label: string) => (
    <div className="map-home-temp" role="group" aria-label={label}>
      {side === 'both' ? null : <span>{label}</span>}
      <button type="button" className={className} disabled={busy} aria-label={`${label}: cooler`} onClick={() => move(side, -1)}>&minus;</button>
      <output>{degrees(value)}</output>
      <button type="button" className={className} disabled={busy} aria-label={`${label}: warmer`} onClick={() => move(side, 1)}>+</button>
    </div>
  );
  const changed = draft !== null && (draft.low !== held.low || draft.high !== held.high);
  return (
    <div className="map-home-aim">
      <div>
        {range ? <>{row('low', shown.low, 'Heat to')}{row('high', shown.high, 'Cool to')}</> : row('both', shown.high, 'Temperature')}
      </div>
      <button type="button" className={className} disabled={busy || !changed} data-map-home="temperature"
        onClick={() => {
          onCommand(range ? { action: 'temperature', low: shown.low, high: shown.high } : { action: 'temperature', temperature: shown.high });
          setDraft(null);
        }}>Set</button>
    </div>
  );
}

export function MapHomeControlsView({ device, busy, wall = false, asking = false, onCommand }: ControlsProps): ReactElement | null {
  const [confirming, setConfirming] = useState(asking);
  // Counted up as each "Yes, open it" is sent, so each has its own time, and back to 0 once the door leaves its closed
  // end: Stop on a door at rest there is one more press on a one-button opener, which opens it.
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (!opened) return;
    if (device.state !== 'closed') { setOpened(0); return; }
    const timer = setTimeout(() => setOpened(0), JUST_OPENED_MS);
    return () => clearTimeout(timer);
  }, [opened, device.state]);
  // The key that asks, and the ones that answer, are gone once pressed: the card they sit in takes the focus first, so
  // Escape still closes it.
  const ask = (event: MouseEvent<HTMLButtonElement>, next: boolean) => {
    event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
    setConfirming(next);
  };
  const home = device.extra?.home;
  const quiet = device.state === 'unavailable' || device.state === 'unknown';
  if (!home || quiet) return null;
  const className = wall ? 'wall-map-card-ctrl' : 'map-media-action';
  const button = (label: string, command: MapHomeCommand, pressed?: boolean, held = busy) => (
    <button key={label} type="button" className={className} disabled={held} aria-pressed={pressed} data-map-home={command.action}
      onClick={() => onCommand(command)}>{label}</button>
  );
  const rowClass = `map-home-row${wall ? ' is-wall' : ''}`;

  if (home.kind === 'fan') {
    const speed = device.state === 'on' ? fanSpeed(home.percentage, home.speeds) : null;
    return (
      <div className={rowClass} role="group" aria-label="Fan">
        {button('Off', { action: 'off' }, device.state === 'off')}
        {home.can_set_speed
          ? fanSpeeds(home.speeds).map(({ word, percentage }) => button(word, { action: 'speed', percentage }, speed?.word === word))
          : button('On', { action: 'on' }, device.state === 'on')}
      </div>
    );
  }
  if (home.kind === 'climate') {
    return (
      <div className={`map-home-climate${wall ? ' is-wall' : ''}`}>
        {/* Keyed by the mode: a temperature not yet set belongs to the mode it was chosen in. */}
        <Thermostat key={device.state} home={home} off={device.state === 'off'} busy={busy} className={className} onCommand={onCommand} />
        {home.modes.length ? (
          <div className={rowClass} role="group" aria-label="Mode">
            {home.modes.map((mode) => button(modeWord(mode), { action: 'mode', mode }, mode === device.state))}
          </div>
        ) : null}
      </div>
    );
  }

  const lock = home.kind === 'lock';
  const { state } = device;
  // Anything but surely shut can be shut, and anything but surely open can be opened: a jammed lock offers both.
  const canShut = lock ? state !== 'locked' && state !== 'locking' : home.can_close && state !== 'closed' && state !== 'closing';
  const canOpen = lock ? !['unlocked', 'unlocking', 'open', 'opening'].includes(state) : home.can_open && state !== 'open' && state !== 'opening';
  // Many garage doors report only open and closed, so Stop does not wait to be told the door is moving, nor for the
  // command that set it moving to be answered. A door that is shut has none unless this card is just opening it.
  const canStop = !lock && home.can_stop && (state !== 'closed' || opened > 0);
  const open: MapHomeCommand = { action: lock ? 'unlock' : 'open', confirmed: true };
  if (confirming && canOpen && home.may_open) {
    return (
      <div className={`map-home-confirm${wall ? ' is-wall' : ''}`} role="alertdialog" aria-label={`${lock ? 'Unlock' : 'Open'} ${device.display_name}?`}>
        <p>{lock ? 'Unlock' : 'Open'} {device.display_name} now?</p>
        <div className={rowClass}>
          <button type="button" className={className} disabled={busy} data-map-home={open.action} onClick={(event) => { ask(event, false); setOpened((n) => n + 1); onCommand(open); }}>
            {lock ? 'Yes, unlock it' : 'Yes, open it'}
          </button>
          <button type="button" className={className} disabled={busy} data-map-home="keep" onClick={(event) => ask(event, false)}>
            {lock ? 'Keep it locked' : 'Keep it closed'}
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      <div className={rowClass} role="group" aria-label={lock ? 'Lock' : 'Garage door'}>
        {canShut ? button(lock ? 'Lock it' : 'Close the garage', { action: lock ? 'lock' : 'close' }) : null}
        {canStop ? button('Stop it', { action: 'stop', ...(state === 'closed' ? { confirmed: true } : {}) }, undefined, false) : null}
        {canOpen && home.may_open ? (
          <button type="button" className={className} disabled={busy} data-map-home="ask" onClick={(event) => ask(event, true)}>
            {lock ? 'Unlock…' : 'Open the garage…'}
          </button>
        ) : null}
      </div>
      {canOpen && !home.may_open ? <p className={wall ? 'wall-remote-note' : 'map-remote-note'}>{NO_OPEN}</p> : null}
    </>
  );
}

const KICKER: Record<HomeKind, string> = { lock: 'the lock', garage: 'the garage door', fan: 'the fan', climate: 'the thermostat' };

/** The signed-in Map's card, over the map as the TV remote is. */
export function MapHomeModalView({ device, busy, problem, dialogRef, onCommand, onClose, asking }: ControlsProps & {
  problem?: string;
  dialogRef?: Ref<HTMLElement>;
  onClose: () => void;
}): ReactElement {
  return (
    <div className="map-remote-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialogRef} className="map-remote-modal map-home-modal" role="dialog" aria-modal="true" aria-labelledby="map-home-title"
        tabIndex={-1} onKeyDown={(event) => mapRoomFlapKey(event, onClose)}>
        <button className="map-remote-modal-close" type="button" aria-label={`Close ${device.display_name}`} onClick={onClose}>Close ×</button>
        <p className="map-remote-modal-kicker">{KICKER[device.kind as HomeKind]}</p>
        <h2 id="map-home-title">{device.display_name}</h2>
        <p className="map-home-says" role="status">{homeSays(device)}</p>
        <MapHomeControlsView device={device} busy={busy} asking={asking} onCommand={onCommand} />
        {problem ? <p className="map-remote-problem" role="alert">{problem}</p> : null}
      </section>
    </div>
  );
}
