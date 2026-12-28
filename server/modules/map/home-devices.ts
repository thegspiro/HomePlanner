/**
 * Locks, garage doors, fans and thermostats on the Map: what a screen may do with one, and the one Home Assistant
 * service a request turns into.
 *
 * Two rules keep a door shut, and both live here, not on the page:
 * - unlocking a lock and opening a garage door need `confirmed: true`, so no single press or stray request does it;
 * - they need an adult signed in as themselves (`mayOpen`). The kitchen wall has no login, and an agent's key can be
 *   talked into things, so neither may open; both may still lock and close.
 *
 * Service names, states and feature bits are Home Assistant's own (homeassistant/components/{lock,cover,fan,climate}).
 */
import type { Actor } from '../../auth.ts';
import type { HAState } from '../../ha.ts';
import { badRequest, forbidden } from '../../lib/http.ts';

export type HomeDeviceKind = 'lock' | 'garage' | 'fan' | 'climate';
export const HOME_DEVICE_KINDS: ReadonlySet<string> = new Set<HomeDeviceKind>(['lock', 'garage', 'fan', 'climate']);
export const isHomeDeviceKind = (kind: string): kind is HomeDeviceKind => HOME_DEVICE_KINDS.has(kind);

const COVER_OPEN = 1;
const COVER_CLOSE = 2;
const COVER_STOP = 8;
const FAN_SET_SPEED = 1;
const FAN_TURN_ON = 32;
const HVAC_MODES = new Set(['off', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only']);

/** May this person open a lock or a garage door from the Map? */
export const mayOpenDoors = (actor: Actor): boolean => actor.kind === 'user' && actor.user.role === 'admin';

const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const features = (state: HAState | undefined): number => {
  const value = state?.attributes.supported_features;
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
};

export type HomeControls =
  | { kind: 'lock'; may_open: boolean }
  | { kind: 'garage'; may_open: boolean; can_open: boolean; can_close: boolean; can_stop: boolean }
  | { kind: 'fan'; can_set_speed: boolean; percentage: number | null; speeds: number | null }
  | {
      kind: 'climate';
      current: number | null; target: number | null; low: number | null; high: number | null;
      min: number; max: number; step: number; modes: string[];
    };

function climate(state: HAState | undefined): Extract<HomeControls, { kind: 'climate' }> {
  const a = state?.attributes ?? {};
  const min = number(a.min_temp);
  const max = number(a.max_temp);
  // Without its limits a thermostat can be read and switched, but not set.
  const settable = min !== null && max !== null && min < max;
  const step = number(a.target_temp_step);
  return {
    kind: 'climate',
    current: number(a.current_temperature),
    target: settable ? number(a.temperature) : null,
    low: settable ? number(a.target_temp_low) : null,
    high: settable ? number(a.target_temp_high) : null,
    min: min ?? 0,
    max: max ?? 0,
    // Home Assistant leaves the step out when the device names none: whole degrees Fahrenheit, half degrees Celsius.
    step: step !== null && step > 0 ? step : (max ?? 0) > 45 ? 1 : 0.5,
    modes: Array.isArray(a.hvac_modes)
      ? [...new Set(a.hvac_modes.filter((mode): mode is string => typeof mode === 'string' && HVAC_MODES.has(mode)))]
      : [],
  };
}

export function homeControls(kind: HomeDeviceKind, state: HAState | undefined, mayOpen: boolean): HomeControls {
  if (kind === 'lock') return { kind, may_open: mayOpen };
  if (kind === 'garage') {
    const can = features(state);
    return { kind, may_open: mayOpen, can_open: (can & COVER_OPEN) !== 0, can_close: (can & COVER_CLOSE) !== 0, can_stop: (can & COVER_STOP) !== 0 };
  }
  if (kind === 'fan') {
    const percentage = number(state?.attributes.percentage);
    const step = number(state?.attributes.percentage_step);
    // Home Assistant's step is 100 / the number of speeds the fan has.
    const speeds = step !== null && step > 0 && step <= 100 ? Math.round(100 / step) : null;
    return { kind, can_set_speed: (features(state) & FAN_SET_SPEED) !== 0, percentage: percentage === null ? null : Math.min(100, Math.max(0, percentage)), speeds };
  }
  return climate(state);
}

export type HomeCommand = {
  domain: 'lock' | 'cover' | 'fan' | 'climate';
  service: string;
  data?: Record<string, unknown>;
  desiredState?: string;
  /** The words for the audit log. */
  said: Record<string, unknown>;
};

const REQUEST_KEYS = new Set(['entity_id', 'action', 'confirmed', 'percentage', 'mode', 'temperature', 'low', 'high', 'client_id', 'control_token']);

/** The service one request means, or a refusal in words. Nothing the caller sends reaches Home Assistant unchecked. */
export function homeCommand(kind: HomeDeviceKind, state: HAState | undefined, body: Record<string, unknown>, mayOpen: boolean): HomeCommand {
  if (Object.keys(body).some((key) => !REQUEST_KEYS.has(key))) throw badRequest('That control is not available.');
  const { action } = body;
  const controls = homeControls(kind, state, mayOpen);
  const opening = (what: string) => {
    if (!mayOpen) throw forbidden(`${what} needs an adult, signed in as themselves.`);
    if (body.confirmed !== true) throw badRequest(`${what} needs a yes first.`);
  };
  if (controls.kind === 'lock') {
    if (action === 'lock') return { domain: 'lock', service: 'lock', said: { action } };
    if (action === 'unlock') {
      opening('Unlocking');
      return { domain: 'lock', service: 'unlock', said: { action, confirmed: true } };
    }
  } else if (controls.kind === 'garage') {
    if (action === 'close' && controls.can_close) return { domain: 'cover', service: 'close_cover', said: { action } };
    // "Stop" to a door that is shut is a press on some one-button openers, which would open it: only who may open may send it.
    if (action === 'stop' && controls.can_stop && state?.state === 'closed' && !mayOpen) throw forbidden('Stopping a closed garage door needs an adult, signed in as themselves.');
    if (action === 'stop' && controls.can_stop) return { domain: 'cover', service: 'stop_cover', said: { action } };
    if (action === 'open' && controls.can_open) {
      opening('Opening the garage');
      return { domain: 'cover', service: 'open_cover', said: { action, confirmed: true } };
    }
  } else if (controls.kind === 'fan') {
    if (action === 'on' || action === 'off') return { domain: 'fan', service: `turn_${action}`, desiredState: action, said: { action } };
    if (action === 'speed' && controls.can_set_speed) {
      const { percentage } = body;
      if (!Number.isInteger(percentage) || Number(percentage) < 1 || Number(percentage) > 100) throw badRequest('A fan speed is 1 to 100.');
      // A fan with its own power switch (an MQTT one) keeps still when only its speed is set, so a fan that is off is
      // turned on at that speed.
      const service = state?.state === 'off' && (features(state) & FAN_TURN_ON) !== 0 ? 'turn_on' : 'set_percentage';
      return { domain: 'fan', service, data: { percentage }, desiredState: 'on', said: { action, percentage } };
    }
  } else {
    if (action === 'mode') {
      const { mode } = body;
      if (typeof mode !== 'string' || !controls.modes.includes(mode)) throw badRequest('That thermostat has no such mode.');
      return { domain: 'climate', service: 'set_hvac_mode', data: { hvac_mode: mode }, desiredState: mode, said: { action, mode } };
    }
    if (action === 'temperature') {
      const within = (value: unknown): value is number => number(value) !== null && Number(value) >= controls.min && Number(value) <= controls.max;
      const limits = `Choose a temperature from ${controls.min} to ${controls.max}.`;
      if (controls.target !== null && body.low === undefined && body.high === undefined) {
        if (!within(body.temperature)) throw badRequest(limits);
        return { domain: 'climate', service: 'set_temperature', data: { temperature: body.temperature }, said: { action, temperature: body.temperature } };
      }
      if (controls.target === null && controls.low !== null && controls.high !== null && body.temperature === undefined) {
        if (!within(body.low) || !within(body.high) || body.low > body.high) throw badRequest(limits);
        return { domain: 'climate', service: 'set_temperature', data: { target_temp_low: body.low, target_temp_high: body.high }, said: { action, low: body.low, high: body.high } };
      }
    }
  }
  throw badRequest('That control is not available.');
}
