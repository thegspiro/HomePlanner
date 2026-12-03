/**
 * What the Week page and its controls in THE DAY's bar share (run ISA
 * wall-kit F2, ISC-17, ISC-18, ISC-26): which week shows
 * (weeks from this one) and whose (the person filter). WallDayDoor draws the
 * page and its bar controls as two parts with no props in common, so they
 * share this one small store.
 *
 * It lives exactly as long as the page: the page empties it when it is first
 * drawn and again when it goes, and the page goes whenever the door does, so
 * returning home, by the Home control or the wall's idle return, always comes
 * back to everyone's week, this week (ISC-18).
 */
import { useSyncExternalStore } from 'react';

export type WeekState = {
  /** Weeks from this one: 0 is this week, -1 the week before. */
  offset: number;
  /** The person filter: a family member's id, or null for everyone. */
  person: string | null;
};

export const WEEK_START: WeekState = Object.freeze({ offset: 0, person: null });

export type WeekStore = {
  get: () => WeekState;
  set: (next: Partial<WeekState>) => void;
  /** Back to everyone's week, this week. */
  reset: () => void;
  subscribe: (listener: () => void) => () => void;
};

export function createWeekStore(): WeekStore {
  let state: WeekState = WEEK_START;
  const listeners = new Set<() => void>();
  const tell = () => { for (const listener of [...listeners]) listener(); };
  return {
    get: () => state,
    set(next) {
      const merged = { ...state, ...next };
      if (merged.offset === state.offset && merged.person === state.person) return;
      state = merged;
      tell();
    },
    reset() {
      if (state === WEEK_START) return;
      state = WEEK_START;
      tell();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** The wall's one Week page store. */
export const weekStore = createWeekStore();

export function useWeekState(store: WeekStore = weekStore): WeekState {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
