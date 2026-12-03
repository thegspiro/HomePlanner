import type { BurrowModule, DailyHabitsCtx, ProvidedHabit } from './module.ts';

/**
 * The seam between Tasks and the modules that keep a daily habit themselves (the contract's
 * `dailyHabits` hook; the Remembrall task P9).
 *
 * Tasks cannot import the registry: the registry imports Tasks, and a cycle there leaves the
 * registry's array half built. So the registry hands this file a reader of itself when it is
 * built (`server/modules/index.ts`), and Tasks asks here. Deleting a module's registry line takes
 * its habit with it, as every other part of the contract does.
 */

let registered: () => readonly BurrowModule[] = () => [];

/** Called once by the registry, with the registry itself. */
export function habitsFrom(modules: () => readonly BurrowModule[]): void {
  registered = modules;
}

/** Every id a provided habit carries starts here; no task id can (tasks are `task_…`). */
export const PROVIDED_PREFIX = 'provided:';

export function isProvidedHabit(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith(PROVIDED_PREFIX);
}

/** The habits the registered modules keep for this person on this day, in registry order. */
export function providedHabits(ctx: DailyHabitsCtx): ProvidedHabit[] {
  return registered().flatMap((m) => (m.dailyHabits?.(ctx) ?? []).filter((h) => isProvidedHabit(h.id)));
}
