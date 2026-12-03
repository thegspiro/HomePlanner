/**
 * The Add page's requests (run ISA wall-kit F7), each through
 * the app's one `call`, so the api object is unchanged. The PIN opens a Tasks
 * wall session (`/api/panel/m/tasks/open`), the session rides in its own header,
 * and every calendar write is a route the server fences to the wall's networks.
 */
import { call } from '../../../api.ts';
import type { Answer, WallEvent } from './flow.ts';

export type WallPerson = { id: string; name: string; initial: string; parent: boolean };
export type PinAnswer =
  | { state: 'open'; wall_session: string; parent: boolean; user_id: string }
  | { state: 'wrong_pin' | 'wait'; wait_seconds: number };

const BASE = '/api/panel/m/calendar/wall';
const session = (token: string) => ({ 'X-Burrow-Wall-Session': token });
const json = (body: unknown, token: string): RequestInit =>
  ({ headers: { 'content-type': 'application/json', ...session(token) }, body: JSON.stringify(body) });

export const wallCalls = {
  people: () => call<{ people: WallPerson[] }>(`${BASE}/people`),
  added: () => call<{ events: WallEvent[] }>(`${BASE}/events`),
  openPin: (userId: string, pin: string) =>
    call<PinAnswer>('/api/panel/m/tasks/open', { method: 'POST', body: JSON.stringify({ user_id: userId, pin }) }),
  /** Keeps the PIN's session open while someone is using the sheet; it carries no decision, so nothing is audited. */
  touch: (token: string) => call<{ expires_in: number }>('/api/panel/m/tasks/touch', { method: 'POST', headers: session(token) }),
  close: (token: string) => call<{ ok: true }>('/api/panel/m/tasks/close', { method: 'DELETE', headers: session(token) }),
  add: (token: string, body: Record<string, unknown>) => call<Answer>(`${BASE}/events`, { method: 'POST', ...json(body, token) }),
  change: (token: string, id: string, body: Record<string, unknown>) =>
    call<Answer>(`${BASE}/events/${encodeURIComponent(id)}`, { method: 'PATCH', ...json(body, token) }),
  remove: (token: string, id: string) =>
    call<Answer>(`${BASE}/events/${encodeURIComponent(id)}`, { method: 'DELETE', headers: session(token) }),
  /** Pat's voice add (H3): the wall drew its Undo bar. No PIN; the server starts its 12 seconds from the first call. */
  shown: (id: string) => call<{ id: string; until: string }>(`${BASE}/events/${encodeURIComponent(id)}/shown`, { method: 'POST' }),
  /** Undo of Pat's voice add, inside its window. No PIN: Undo is the voice add's guard. */
  undo: (id: string) => call<Answer>(`${BASE}/events/${encodeURIComponent(id)}/undo`, { method: 'POST' }),
};
