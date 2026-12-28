/** The words the Map uses for a lock, a garage door, a fan and a thermostat, on the phone and at the wall. */
import type { MapDevice, MapHomeControls } from '../api.ts';

export const HOME_KINDS = ['lock', 'garage', 'fan', 'climate'] as const;
export type HomeKind = (typeof HOME_KINDS)[number];
export const isHomeKind = (kind: string): kind is HomeKind => (HOME_KINDS as readonly string[]).includes(kind);

/** How each is drawn where there is no state to draw, such as the Keeper's lists. */
export const HOME_AT_REST: Record<HomeKind, string> = { lock: 'locked', garage: 'closed', fan: 'off', climate: 'off' };

type Shown = Pick<MapDevice, 'kind' | 'state' | 'extra'>;
const quiet = (state: string) => state === 'unavailable' || state === 'unknown';
export const degrees = (value: number): string => `${Math.round(value * 10) / 10}\u00b0`;

type FanSpeed = { word: string; percentage: number };
const SPEED_WORDS: Record<number, readonly string[]> = {
  1: ['On'], 2: ['Low', 'High'], 3: ['Low', 'Medium', 'High'], 4: ['Low', 'Medium', 'Medium high', 'High'],
};
/**
 * The speeds a card offers: each one the fan has, up to eight, or three across the range for a fan that turns freely
 * or does not say. Rounded down as Home Assistant rounds them (66, not 67: a three-speed fan reads 67 as its top speed).
 */
export function fanSpeeds(count: number | null): FanSpeed[] {
  const n = count !== null && count >= 1 && count <= 8 ? count : 3;
  return Array.from({ length: n }, (_, i) => ({ word: SPEED_WORDS[n]?.[i] ?? String(i + 1), percentage: Math.floor((i + 1) * 100 / n) }));
}
export function fanSpeed(percentage: number | null, count: number | null): FanSpeed | null {
  if (!percentage) return null;
  const speeds = fanSpeeds(count);
  return speeds.find((speed) => percentage <= speed.percentage + 1) ?? speeds.at(-1)!;
}

const MODE_WORDS: Record<string, string> = {
  off: 'Off', heat: 'Heat', cool: 'Cool', heat_cool: 'Heat and cool', auto: 'Auto', dry: 'Dry', fan_only: 'Fan only',
};
export const modeWord = (mode: string): string => MODE_WORDS[mode] ?? mode;

/** The word under the mark: a lock, a garage door or a fan by its state, a thermostat by the room's temperature. */
export function homeWord(device: Shown): string {
  if (quiet(device.state)) return 'out of reach';
  const home = device.extra?.home;
  if (home?.kind === 'climate') return home.current === null ? modeWord(device.state).toLowerCase() : degrees(home.current);
  return device.state;
}

/** What the thermostat is set to, or null when it is off or follows its own schedule. */
function aim(home: Extract<MapHomeControls, { kind: 'climate' }>): string | null {
  if (home.target !== null) return degrees(home.target);
  return home.low !== null && home.high !== null ? `${degrees(home.low)} to ${degrees(home.high)}` : null;
}

/** The card's first sentence. */
export function homeSays(device: Shown): string {
  const home = device.extra?.home;
  const { state } = device;
  if (quiet(state)) return 'It is out of reach.';
  if (home?.kind === 'climate') {
    const now = home.current === null ? '' : `It is ${degrees(home.current)} now. `;
    const set = state === 'off' ? null : aim(home);
    return `${now}${state === 'off' ? 'The thermostat is off.' : `Set to ${modeWord(state).toLowerCase()}${set ? `, ${set}` : ''}.`}`;
  }
  if (home?.kind === 'fan') {
    const speed = state === 'on' ? fanSpeed(home.percentage, home.speeds) : null;
    const at = !speed || speed.word === 'On' ? '' : /^\d/.test(speed.word) ? ` at speed ${speed.word}` : ` ${speed.word.toLowerCase()}`;
    return `The fan is ${state}${at}.`;
  }
  if (state === 'jammed') return 'The lock is jammed. Someone should look at it.';
  return `${home?.kind === 'garage' ? 'The garage door' : 'The door'} is ${state}.`;
}
