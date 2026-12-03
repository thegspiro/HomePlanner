/**
 * The Countdowns page's calls (run ISA wall-kit F4, ISC-35):
 * lane D4's file. Each change answers with the whole page, so a change is never
 * followed by a second read that could land out of order. The shape restates
 * `CountdownsPage` in server/modules/calendar/countdowns.ts;
 * test/wall-countdowns-page.test.tsx holds the two the same.
 */
import { call, type CalendarCountdown } from '../../api.ts';

export type CountdownsPage = {
  today: string;
  countdowns: (CalendarCountdown & {
    hidden: boolean;
    added_by: string | null;
    via: 'phone' | 'voice' | null;
  })[];
  events: { id: string; title: string; date: string }[];
};

const BASE = '/api/m/calendar/countdowns';
const send = (path: string, method: string, body?: unknown) =>
  call<CountdownsPage>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export const countdownsApi = {
  page: () => call<CountdownsPage>(BASE),
  /** Count down to an event on the calendar, by its id. */
  addEvent: (event: string) => send(BASE, 'POST', { event }),
  /** Count down to a name and a day, YYYY-MM-DD. */
  addDate: (name: string, day: string) => send(BASE, 'POST', { name, day }),
  /** Remove one a parent or Pat added. */
  remove: (id: string) => send(`${BASE}/${encodeURIComponent(id)}`, 'DELETE'),
  /** Hide one that came by itself, or show it on the wall again. */
  hide: (id: string) => send(`${BASE}/hidden/${encodeURIComponent(id)}`, 'PUT'),
  show: (id: string) => send(`${BASE}/hidden/${encodeURIComponent(id)}`, 'DELETE'),
};

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A YYYY-MM-DD day as the page's date tile shows it: "NOV" over "26". */
export function dayTile(day: string): { month: string; day: string } {
  const [, month, date] = day.split('-');
  return { month: MONTHS[Number(month) - 1] ?? '', day: String(Number(date)) };
}

/** A YYYY-MM-DD day in words: "Sat 19 Dec". Calendar arithmetic only, no zone. */
export function dayWords(day: string): string {
  const at = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(at.getTime())) return day;
  const month = MONTHS[at.getUTCMonth()]!;
  return `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()} ${month[0]}${month.slice(1).toLowerCase()}`;
}

/** The furthest day a countdown may count to, as the server allows it: 366 days after `today`. */
export function lastDay(today: string): string {
  const at = Date.parse(`${today}T12:00:00Z`);
  return Number.isNaN(at) ? today : new Date(at + 366 * 86_400_000).toISOString().slice(0, 10);
}

/** Who a row is from, in words: who added it, Pat, or that it came by itself. */
export function fromWords(row: CountdownsPage['countdowns'][number]): string {
  if (row.auto) return row.hidden ? 'comes by itself · hidden from the wall' : 'comes by itself';
  if (row.via === 'voice') return 'said to Pat';
  return row.added_by ? `added by ${row.added_by}` : 'added on a phone';
}
