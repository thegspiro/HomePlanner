/**
 * The kitchen wall's TV remote (run ISA burrow-wall-map ISC-23 to 27). Alex, 2026-11-24: "we don't
 * have TV control available like we do on the Marauders map on the phone." It is the phone's remote
 * (screens/Map.tsx MapRemoteCard) drawn for the wall: the same eight commands, sent through the
 * login-free panel route at kid level, styled as the wall's music card.
 *
 * Wall rules: P052 only, no emoji and no glyph font, so the arrows, Select and Play/Pause are drawn
 * as SVG and every button also carries its word for the screen reader; every button is at least
 * 64 px; no state by colour alone (a locked remote says so in words, and its buttons are disabled).
 * The pad sits beside Menu, Home and Play/Pause so the card stays short enough for the sheet
 * wherever wallMapCardAt puts it (its top is never lower than 420 px of 998).
 */
import type { ReactElement, Ref } from 'react';
import type { MapDevice, MapRemote, MapRemoteCommand } from '../../api.ts';

type PadCommand = Extract<MapRemoteCommand, 'up' | 'down' | 'left' | 'right' | 'select'>;

/** The 3x3 pad, corners empty, as the phone lays it out. */
export const WALL_REMOTE_PAD: readonly (PadCommand | null)[] = [
  null, 'up', null,
  'left', 'select', 'right',
  null, 'down', null,
];

const PAD_WORDS: Record<PadCommand, string> = {
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  select: 'Select',
};

/** One drawn arrow, pointing up; the others are the same path turned. */
const ARROW = 'M12 5 L20 17 L4 17 Z';
const TURN: Record<Exclude<PadCommand, 'select'>, number> = { up: 0, right: 90, down: 180, left: 270 };

function PadMark({ command }: { command: PadCommand }): ReactElement {
  return (
    <svg className="wall-remote-mark" viewBox="0 0 24 24" aria-hidden="true">
      {command === 'select'
        ? <circle cx="12" cy="12" r="6" />
        : <path d={ARROW} transform={`rotate(${TURN[command]} 12 12)`} />}
    </svg>
  );
}

function PlayPauseMark(): ReactElement {
  return (
    <svg className="wall-remote-mark" viewBox="0 0 32 24" aria-hidden="true">
      <path d="M3 4 L13 12 L3 20 Z" />
      <rect x="18" y="4" width="4" height="16" />
      <rect x="25" y="4" width="4" height="16" />
    </svg>
  );
}

/** The TV card's first sentence: what is on, in words. */
export function tvSays(device: MapDevice, remote: MapRemote): string {
  const playing = remote.now_playing;
  if (playing?.title) {
    const by = playing.artist ? `, by ${playing.artist}` : '';
    if (playing.state === 'paused') return `Paused: ${playing.title}${by}.`;
    return `Playing ${playing.title}${by}.`;
  }
  const state = device.state;
  if (state === 'off' || state === 'standby') return 'The TV is asleep. Home wakes it.';
  if (state === 'unavailable') return 'The TV is out of reach.';
  if (state === 'paused') return 'The TV is paused.';
  if (state === 'playing') return 'The TV is playing.';
  return 'The TV is on.';
}

export function WallMapRemoteCard({
  device,
  remote,
  busy,
  refusal,
  cardRef,
  onCommand,
  closeButton,
}: {
  device: MapDevice;
  remote: MapRemote;
  busy: boolean;
  /** The house's reason for a refused command, while it is held (ISC-27). */
  refusal: string;
  cardRef?: Ref<HTMLElement>;
  onCommand: (command: MapRemoteCommand) => void;
  closeButton: ReactElement;
}): ReactElement {
  const locked = !remote.may_drive;
  const disabled = busy || locked;
  const noteId = `wall-remote-note-${device.entity_id}`;
  const described = locked ? noteId : undefined;
  const button = (command: MapRemoteCommand, label: string, mark: ReactElement | string, cls: string) => (
    <button
      key={command}
      type="button"
      className={cls}
      aria-label={label}
      aria-describedby={described}
      disabled={disabled}
      data-wall-remote={command}
      onClick={() => onCommand(command)}
    >
      {mark}
    </button>
  );
  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      className="wall-map-card wall-remote"
      role="dialog"
      aria-modal="true"
      aria-label={`The remote for ${device.display_name}`}
      data-wall-map-card="remote"
    >
      <b>{device.display_name}</b>
      <p className="wall-map-card-says" aria-live="polite">{tvSays(device, remote)}</p>
      <div className="wall-remote-body">
        <div className="wall-remote-pad" role="group" aria-label="Arrows and Select">
          {WALL_REMOTE_PAD.map((command, index) => (
            command
              ? button(command, PAD_WORDS[command], <PadMark command={command} />, 'wall-remote-key')
              : <span key={`space-${index}`} className="wall-remote-space" aria-hidden="true" />
          ))}
        </div>
        <div className="wall-remote-side" role="group" aria-label="Menu, Home and Play or Pause">
          {button('menu', 'Menu', 'Menu', 'wall-remote-word')}
          {button('home', 'Home', 'Home', 'wall-remote-word')}
          {button('play_pause', 'Play or Pause', <><PlayPauseMark /><span>Play / Pause</span></>, 'wall-remote-word')}
        </div>
      </div>
      {locked ? <p className="wall-remote-note" id={noteId}>A grown-up keeps this remote. Ask the Keeper to let the wall drive it.</p> : null}
      {refusal ? <p className="wall-map-card-refusal" role="alert" data-wall-map-card-refusal="">{refusal}</p> : null}
      {closeButton}
    </section>
  );
}
