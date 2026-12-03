/**
 * Adding an event at the wall, the rules (run ISA wall-kit
 * F7: ISC-61, ISC-62, ISC-64, ISC-68, ISC-117, ISC-141, ISC-146; approved
 * mockup beats-5-add-event). Pure, with no DOM and no request, so the tests
 * drive every step: what the sheet sends, what each answer says, and when a
 * step may be left.
 *
 * The client reads an answer's `state`, never its HTTP status: a save Google
 * refused answers 200 with `not_saved`, and a lost one answers 202.
 */
import { dayAfter, dayWords, timeWords, DEFAULT_TIME, type WallTime } from '../../kit/pickers.ts';
import { words as houseWords } from '../../../words.ts';

/** The four steps of the approved mockup, in order. */
export const STEPS = ['who', 'what', 'day', 'time'] as const;
export type Step = (typeof STEPS)[number];
export const STEP_NAMES: Readonly<Record<Step, string>> = { who: 'Who', what: 'What', day: 'Day', time: 'Time' };

/** The wall adds up to sixty days ahead: the mirror's far edge, the server's own limit. */
export const DAYS_AHEAD = 60;
/** The server's longest title. */
export const TITLE_MAX = 120;
/** Undo stands this long after a save is shown (the mockup's bar). */
export const UNDO_SECONDS = 10;

export type Draft = { title: string; day: string | null; time: WallTime };
export const EMPTY_DRAFT: Draft = { title: '', day: null, time: DEFAULT_TIME };

/** A step's word on its tab: "done", "now" or "next". Told in words, never by colour alone. */
export function stepState(step: Step, now: Step): 'done' | 'now' | 'next' {
  const at = STEPS.indexOf(step);
  const here = STEPS.indexOf(now);
  return at < here ? 'done' : at === here ? 'now' : 'next';
}

const DAY_MINUTES = 24 * 60;

/** A timed event must end on its own day: the server takes a start and an end on one day (00:00 to 23:59). */
export function timeFits(time: WallTime): boolean {
  return time.allDay || time.start + time.length < DAY_MINUTES;
}

/** Why the sheet cannot go on from a step, in words, or null. */
export function blocked(step: Step, draft: Draft, today: string): string | null {
  if (step === 'what') {
    if (draft.title.trim() === '') return 'Type what it is first.';
    if (Array.from(draft.title.trim()).length > TITLE_MAX) return `A title is at most ${TITLE_MAX} letters.`;
  }
  if (step === 'day') {
    if (!draft.day) return 'Pick a day first.';
    if (draft.day < today || draft.day > dayAfter(today, DAYS_AHEAD)) return `Pick today or a day up to ${DAYS_AHEAD} days ahead.`;
  }
  if (step === 'time' && !timeFits(draft.time)) return 'That ends after midnight. Pick an earlier time or a shorter length.';
  return null;
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The event fields the server reads (`readEventFields`), from a finished draft. */
export function eventBody(draft: Draft): { title: string; day: string; all_day: boolean; start?: string; end?: string } {
  const base = { title: draft.title.trim(), day: draft.day ?? '' };
  if (draft.time.allDay) return { ...base, all_day: true };
  return { ...base, all_day: false, start: hhmm(draft.time.start), end: hhmm(draft.time.start + draft.time.length) };
}

/** "Saturday 28 November · 6:30 – 7:30 PM", or the part not chosen yet in words. */
export function whenWords(draft: Draft, step: Step): string {
  if (!draft.day) return 'Which day and what time? · not yet';
  const time = STEPS.indexOf(step) < STEPS.indexOf('time') ? 'time not yet' : timeWords(draft.time);
  return `${dayWords(draft.day)} · ${time}`;
}

/** One sheet's key, made once and sent with every try of that save, so a retry makes one event. */
export function newSheetKey(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
  const bytes = random(new Uint8Array(18));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return Array.from(bytes, (byte) => alphabet[byte & 63]).join('');
}

/** An event as the wall's reads send it: the month's shape. */
export type WallEvent = {
  id: string;
  title: string;
  all_day: boolean;
  start: string | null;
  end: string | null;
  start_date: string | null;
  end_date: string | null;
  days: string[];
  start_label: string | null;
  end_label: string | null;
  added_by?: { name: string } | null;
};

export type SaveState = 'saved' | 'not_sure' | 'not_saved' | 'removed' | 'changed' | 'gone' | 'not_changed' | 'not_removed';
export type Answer = { state: SaveState; id: string; words: string; event?: WallEvent };

const STATES: readonly SaveState[] = ['saved', 'not_sure', 'not_saved', 'removed', 'changed', 'gone', 'not_changed', 'not_removed'];

/** An answer's body, if it is one; a refusal's body carries the same shape (409, 429). */
export function readAnswer(value: unknown): Answer | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  if (!STATES.includes(body.state as SaveState) || typeof body.id !== 'string' || typeof body.words !== 'string') return null;
  return body as Answer;
}

/**
 * What a failed request means for the sheet: an answer the server sent with a
 * refusing status, or words. A 403 is the PIN (timed out, or not the adder's
 * or a parent's). Any other 4xx was refused before anything was written, so
 * nothing changed. With no answer at all, or a 5xx, the write may have landed:
 * that is `lost`, said as "not sure yet" and checked again with the same key,
 * never as "nothing changed" (ISA line 3931).
 */
export function failureOf(error: unknown): Answer | { pin: string } | { words: string } | { lost: true } {
  const failed = error as { status?: unknown; body?: unknown; message?: unknown } | null;
  const answer = readAnswer(failed?.body);
  if (answer) return answer;
  if (failed?.status === 403) {
    const message = typeof failed.message === 'string' && failed.message ? failed.message : 'Enter your PIN again.';
    return { pin: /PIN/.test(message) ? 'Your PIN timed out. Enter it again.' : `${message[0]!.toUpperCase()}${message.slice(1)}.` };
  }
  if (typeof failed?.status !== 'number' || failed.status >= 500) return { lost: true };
  return { words: `The wall could not reach ${houseWords().house.mid}. Nothing changed.` };
}

/** A lost answer's words: it may have happened, so it is never told as fact, and Check again sends the same one. */
export const LOST_WORDS: Readonly<Record<'add' | 'change' | 'remove', string>> = {
  get add() { return `The wall lost ${houseWords().house.mid}'s answer, so it may be on the calendar. Check again: it is never added twice.`; },
  get change() { return `The wall lost ${houseWords().house.mid}'s answer, so it may have changed. Check again.`; },
  get remove() { return `The wall lost ${houseWords().house.mid}'s answer, so it may be off the calendar. Check again.`; },
};

/** Which kind of screen an answer ends on. */
export function outcomeOf(state: SaveState): 'good' | 'unsure' | 'refused' {
  if (state === 'saved' || state === 'changed' || state === 'removed' || state === 'gone') return 'good';
  if (state === 'not_sure') return 'unsure';
  return 'refused';
}

/** The big line of a result screen, in words. */
export const HEADLINES: Readonly<Record<SaveState, string>> = {
  saved: 'Added',
  changed: 'Changed',
  removed: 'Removed',
  gone: 'Already gone',
  not_sure: 'Not sure yet',
  not_saved: 'Not saved',
  not_changed: 'Not changed',
  not_removed: 'Not removed',
};

/** "6:30 PM" to minutes after midnight, or null. */
export function minutesOf(label: string | null): number | null {
  const found = /^(\d{1,2}):(\d{2})\s?([AP])M$/i.exec(label?.trim() ?? '');
  if (!found) return null;
  const hour = Number(found[1]) % 12 + (found[3]!.toUpperCase() === 'P' ? 12 : 0);
  return hour * 60 + Number(found[2]);
}

/** A change starts from the event as it is: its title, its first day, and its time. */
export function draftOf(event: WallEvent): Draft {
  const day = event.all_day ? event.start_date : event.days[0] ?? null;
  if (event.all_day) return { title: event.title, day, time: { ...DEFAULT_TIME, allDay: true } };
  const start = minutesOf(event.start_label);
  const end = minutesOf(event.end_label);
  if (start === null) return { title: event.title, day, time: DEFAULT_TIME };
  const length = end !== null && end > start ? end - start : DEFAULT_TIME.length;
  return { title: event.title, day, time: { allDay: false, start, length } };
}

/** The event card's "when" for an event the wall already holds. */
export function eventWhen(event: WallEvent): string {
  const first = event.all_day ? event.start_date : event.days[0];
  const day = first ? dayWords(first) : '';
  if (event.all_day) return `${day} · all day`;
  return `${day} · ${event.start_label ?? ''}${event.end_label ? ` – ${event.end_label}` : ''}`;
}
