/**
 * What the Timer control offers (run ISA wall-kit F11,
 * ISC-95; approved mockup beats-8-timer.html): ten names, each with its kit
 * picture, and ten lengths. The names are the server's fixed list
 * (`server/modules/map/timer-start.ts`, TIMER_NAMES), word for word, held to it
 * by test/wall-touch-timer.test.tsx; the server refuses any other.
 */
import type { KitPlace } from '../kit/kit.ts';

export type TimerNameChoice = {
  /** The word sent to the house, as the family says it. */
  key: string;
  /** The word on the button. */
  word: string;
  /** Its kit picture. */
  picture: { place: KitPlace; name: string };
};

export const TIMER_NAME_CHOICES: readonly TimerNameChoice[] = [
  { key: 'dinner', word: 'Dinner', picture: { place: 'mark', name: 'dinner' } },
  { key: 'bath', word: 'Bath', picture: { place: 'task', name: 'bath' } },
  { key: 'homework', word: 'Homework', picture: { place: 'task', name: 'school' } },
  { key: 'piano', word: 'Piano', picture: { place: 'task', name: 'piano' } },
  { key: 'reading', word: 'Reading', picture: { place: 'task', name: 'book' } },
  { key: 'bedtime', word: 'Bedtime', picture: { place: 'task', name: 'bed' } },
  { key: 'laundry', word: 'Laundry', picture: { place: 'task', name: 'laundry' } },
  { key: 'tidy up', word: 'Tidy up', picture: { place: 'task', name: 'toys' } },
  { key: 'teeth', word: 'Teeth', picture: { place: 'task', name: 'teeth' } },
  { key: 'dogs', word: 'Dogs', picture: { place: 'task', name: 'dogs' } },
];

/** The preset lengths, in minutes: one tap each starts the timer. */
export const TIMER_LENGTHS: readonly number[] = [1, 3, 5, 10, 15, 20, 30, 45, 60, 120];

/** A typed length: at most three digits of minutes. */
export const TYPED_DIGITS = 3;
export const TYPED_MAX_MINUTES = 999;

/** A preset's number and its unit on its button: 5 "min", 1 "hour", 2 "hours". */
export function lengthParts(minutes: number): { value: number; unit: string } {
  if (minutes < 60) return { value: minutes, unit: 'min' };
  return { value: minutes / 60, unit: minutes === 60 ? 'hour' : 'hours' };
}

/** A length in words: "12 min", "1 hour", "2 hours". */
export function lengthWords(minutes: number): string {
  const { value, unit } = lengthParts(minutes);
  return `${value} ${unit}`;
}

/** The name's word for one key, or null. */
export const nameWord = (key: string | null): string | null => TIMER_NAME_CHOICES.find((choice) => choice.key === key)?.word ?? null;
