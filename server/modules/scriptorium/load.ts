import type { DB } from '../../db.ts';
import { dayKey, weekday } from './day.ts';
import type { DayLoad } from './prefs.ts';
import { placeDue, shiftWindow } from './scheduler.ts';

/**
 * Which day a due date actually lands on, once the whole house is consulted.
 *
 * A LEAF on purpose. Both schedulers need it — `gradeCard` for a card and
 * `gradeVerse` for a verse — and the two live in files that already point at
 * each other. This repo has shipped one ESM import cycle that threw a TDZ at
 * boot and took every module with it (`server/actor.ts`, 2026-08-24); the fix
 * then was a leaf and the fix now is the same one.
 */

/**
 * How busy the whole house already is on each day in a window.
 *
 * One query rather than one per candidate day, and it counts everybody — the
 * entire point of #11 is that no single person's schedule can see the evening
 * where all the children have forty cards.
 *
 * BOTH schedules are counted. A verse's due date moved out of `review_state`
 * and into `verse_state` with #84, and counting only the old table would have
 * left the balancer blind to the family's scripture — which is most of what is
 * actually due on any given evening in this house.
 */
export function householdLoad(
  db: DB,
  centre: Date,
  window: number,
): Map<string, number> {
  const from = new Date(centre.getTime() - (window + 1) * 86_400_000).toISOString();
  const to = new Date(centre.getTime() + (window + 1) * 86_400_000).toISOString();
  const rows = db
    // guests: already filters guests: SQL restricts the household roster
    .query<{ due: string }, [string, string, string, string]>(
      `SELECT rs.due
         FROM review_state rs
         JOIN users u ON u.id = rs.user_id
        WHERE u.role <> 'guest' AND rs.suspended = 0 AND rs.due >= ?1 AND rs.due <= ?2
       UNION ALL
       SELECT vs.due
         FROM verse_state vs
         JOIN users u ON u.id = vs.user_id
        WHERE u.role <> 'guest' AND vs.suspended = 0 AND vs.due >= ?3 AND vs.due <= ?4`,
    )
    .all(from, to, from, to);
  const load = new Map<string, number>();
  for (const r of rows) {
    const k = dayKey(r.due);
    load.set(k, (load.get(k) ?? 0) + 1);
  }
  return load;
}

/**
 * FSRS said roughly when. This decides which day — see `placeDue`.
 *
 * A short interval is left exactly where FSRS put it: moving a one-day step
 * onto a quiet Thursday is not balancing, it is losing the step.
 */
export function balancedDue(
  db: DB,
  naiveDue: string,
  scheduledDays: number,
  easyDays: DayLoad[],
): string {
  const window = shiftWindow(scheduledDays);
  if (window <= 0) return naiveDue;
  const naive = new Date(naiveDue);
  const load = householdLoad(db, naive, window);
  return placeDue(naive, scheduledDays, easyDays, (k) => load.get(k) ?? 0, {
    dayKey,
    weekday,
  }).toISOString();
}
