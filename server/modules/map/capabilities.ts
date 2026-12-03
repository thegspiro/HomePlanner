import type { HAState } from '../../ha.ts';

const LIGHT_MODES = new Set(['brightness', 'color_temp', 'hs', 'xy', 'rgb', 'rgbw', 'rgbww', 'white']);
const COLOR_MODES = new Set(['hs', 'xy', 'rgb', 'rgbw', 'rgbww']);
const MEDIA_VOLUME_SET = 4;
const MEDIA_VOLUME_MUTE = 8;
const MEDIA_TURN_ON = 128;
const MEDIA_TURN_OFF = 256;

const boundedNumber = (value: unknown, min: number, max: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;

const boundedInteger = (value: unknown, min: number, max: number): number | null =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max ? Number(value) : null;

function lightModes(state: HAState | undefined): string[] {
  const raw = state?.attributes.supported_color_modes;
  if (!Array.isArray(raw) || raw.length > 16) return [];
  return [...new Set(raw.filter((mode): mode is string => typeof mode === 'string' && LIGHT_MODES.has(mode)))];
}

export function lightControlExtra(state: HAState | undefined) {
  const modes = lightModes(state);
  const min = boundedInteger(state?.attributes.min_color_temp_kelvin, 1_000, 10_000);
  const max = boundedInteger(state?.attributes.max_color_temp_kelvin, 1_000, 10_000);
  const rgb = state?.attributes.rgb_color;
  const rgbColor = Array.isArray(rgb) && rgb.length === 3
    && rgb.every(value => Number.isInteger(value) && value >= 0 && value <= 255)
    ? rgb as [number, number, number]
    : null;
  return {
    brightness: boundedInteger(state?.attributes.brightness, 1, 255),
    rgb_color: rgbColor,
    color_temp_kelvin: boundedInteger(state?.attributes.color_temp_kelvin, 1_000, 10_000),
    capabilities: {
      power: true,
      brightness: modes.some(mode => LIGHT_MODES.has(mode)),
      rgb_color: modes.some(mode => COLOR_MODES.has(mode)),
      color_temp_kelvin: modes.includes('color_temp'),
      min_color_temp_kelvin: min !== null && max !== null && min <= max ? min : null,
      max_color_temp_kelvin: min !== null && max !== null && min <= max ? max : null,
    },
  };
}

export function mediaControlExtra(state: HAState | undefined) {
  const supported = typeof state?.attributes.supported_features === 'number'
    && Number.isSafeInteger(state.attributes.supported_features)
    && state.attributes.supported_features >= 0
    ? state.attributes.supported_features
    : 0;
  return {
    volume_level: boundedNumber(state?.attributes.volume_level, 0, 1),
    is_volume_muted: typeof state?.attributes.is_volume_muted === 'boolean'
      ? state.attributes.is_volume_muted
      : null,
    capabilities: {
      power_on: (supported & MEDIA_TURN_ON) !== 0,
      power_off: (supported & MEDIA_TURN_OFF) !== 0,
      volume_level: (supported & MEDIA_VOLUME_SET) !== 0,
      is_volume_muted: (supported & MEDIA_VOLUME_MUTE) !== 0,
    },
  };
}
