import type { DB } from '../../../db.ts';
import { namePeople } from '../../../lib/guests.ts';
import { dayOf, tz } from '../../calendar/time.ts';
import { remembrallWaiting } from './habit.ts';
import { OWN_ANSWER_SQL } from './answer.ts';
import { ANSWER_CAP_MS } from './routes.ts';

/**
 * The wall panel's Remembrall after the switch (P10b): read from the new card store
 * only, in the shape the panel has always drawn (`Progress` in client/src/api.ts), so the wall
 * screen needs no change.
 *
 * - **due**: what waits for her today, the sum of her deck list's New, Learn and Due (the Today
 *   line's number, ISC-18).
 * - **studied_today**: the answers she pressed herself on her own cards today and their minutes
 *   (an answer a parent or an agent pressed for her is theirs, ISC-111, ISC-116).
 * - **mastered** ("Known by heart"): her cards whose interval has reached 21 days, the line Anki
 *   draws between young and mature cards.
 */
export const MATURE_DAYS = 21;

export function studyPanel(db: DB, at: Date) {
  // guests: filtered by helper: the wall panel's family roster, named through namePeople for the bare wall
  const people = namePeople(db, db.query<{ id: string; name: string; glyph: string }, []>("SELECT id,name,glyph FROM users WHERE role <> 'guest' AND disabled_at IS NULL AND EXISTS (SELECT 1 FROM scriptorium_deck_members m WHERE m.user_id = users.id) ORDER BY sort,name").all(), null);
  const clock = { now: at.getTime(), zone: tz() };
  const today = dayOf(at.getTime(), tz());
  return people.map((p) => {
    const own = db
      // The parents' page's own rule: each answer counts up to ANSWER_CAP_MS, her own presses only.
      .query<{ n: number; ms: number | null }, [number, string, string]>(
        `SELECT COUNT(*) AS n, SUM(MIN(COALESCE(a.duration_ms, 0), ?1)) AS ms FROM scriptorium_answers a
          WHERE a.user_id = ?2 AND a.day = ?3 AND a.undone_at IS NULL AND ${OWN_ANSWER_SQL}`,
      )
      .get(ANSWER_CAP_MS, p.id, today)!;
    const mature = db
      .query<{ n: number }, [string, number]>(
        `SELECT COUNT(*) AS n FROM scriptorium_card_state s
           JOIN scriptorium_cards c ON c.id = s.card_id AND c.empty = 0
          WHERE s.user_id = ? AND s.type = 2 AND s.interval_days >= ?`,
      )
      .get(p.id, MATURE_DAYS)!.n;
    return {
      id: p.id,
      name: p.name,
      glyph: p.glyph,
      due: remembrallWaiting(db, p.id, clock).waiting,
      mastered: mature,
      studied_today: { reviews: own.n, minutes: Math.round(((own.ms ?? 0) / 60_000) * 100) / 100 },
    };
  });
}

/** One live family verse a week for the wall to sit under, in the decks' verse order. */
export function studyVerseOfTheWeek(db: DB, at: Date): { reference: string; text: string } | null {
  const verses = db
    .query<{ reference: string; text: string }, []>(
      `SELECT v.reference, v.text FROM scriptorium_verses v
         JOIN scriptorium_decks d ON d.id = v.deck_id
        WHERE v.status = 'live'
        ORDER BY d.sort, d.name, v.position, v.id`,
    )
    .all();
  if (verses.length === 0) return null;
  const week = Math.floor(at.getTime() / (7 * 86_400_000));
  const pick = verses[week % verses.length]!;
  return { reference: pick.reference, text: pick.text };
}
