/** Invented answers for every address the three pilots read (test/smooth-seed-adapters.test.ts). No family data. */
import type { Person } from '../../client/src/api.ts';
import { fetchWindow, monthOf, sundayOf, todayIn } from '../../client/src/screens/Calendar.tsx';

export const PILOT_ME: Person = { id: 'person-a', name: 'Synthetic Reader', username: 'synthetic', glyph: '✦', role: 'member', auth_kind: 'password' } as Person;

export function pilotAnswers(): Record<string, unknown> {
  const today = todayIn(null);
  const month = fetchWindow('month', monthOf(today), sundayOf(today));
  const week = fetchWindow('week', monthOf(today), sundayOf(today));
  const event = { id: 'family:e1', feed: 'family', title: 'Synthetic picnic', location: null, all_day: true, start: null, end: null,
    start_date: today, end_date: today, days: [today], start_label: null, end_label: null };
  const feed = { id: 'family', label: 'Family', person: null, state: 'connected', account_email: null, last_synced_at: null, last_error: null, stale: false };
  const range = (span: { from: string; to: string }) => ({ ...span, tz: 'America/Chicago', events: [event], synced_at: null, stale: false, feeds: [feed] });
  const events = (span: { from: string; to: string }) => `/api/m/calendar/events?from=${encodeURIComponent(span.from)}&to=${encodeURIComponent(span.to)}`;
  return {
    '/api/m/grocery/state': { viewer: { user_id: PILOT_ME.id }, items: [{ id: 'g1', name: 'Synthetic oats', qty_note: null, added_by_name: 'Synthetic Reader', requesters: [], created_at: '2026-11-12T10:00:00Z' }], history_names: [] },
    '/api/m/scriptorium/decks': [{ id: 'deck_syn', slug: 'synthetic-deck', name: 'Synthetic deck of verses', description: null, created_by: null, notes: 3, members: 1, studying: 1, learn_in_order: false }],
    '/api/home': { nav: [], widgets: { scriptorium: { due: 4, mastered: 0, verses: 1, studied_today: { reviews: 0, minutes: 0 }, decks: [{ id: 'deck_syn', name: 'Synthetic deck of verses', due: 4, fresh: 1 }] }, telly: { line: 'never kept' } } },
    [`/api/m/scriptorium/ladder?user=${PILOT_ME.id}`]: { ladder: [] },
    [events(month)]: range(month),
    [events(week)]: range(week),
  };
}
