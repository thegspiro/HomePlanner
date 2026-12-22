/** The wall's requests for sending its note to a slip (server/printer/notes.ts), through the app's one `call`. */
import { call, type NotePerson } from '../../api.ts';
import { toId, type SendAnswer, type SendAsk } from './send-flow.ts';

export const NOTES_URL = '/api/panel/print/notes';
/** How long the wall waits for an answer before it says the house was not heard. */
const ANSWER_WITHIN = 15_000;

export type SendCall = (ask: SendAsk) => Promise<SendAnswer>;

export function askRequest(ask: SendAsk): { path: string; body: Record<string, unknown> | null } {
  switch (ask.kind) {
    case 'load': return { path: NOTES_URL, body: null };
    case 'send': return { path: NOTES_URL, body: { id: ask.id, to: toId(ask.to), now: ask.now } };
    case 'now': return { path: `${NOTES_URL}/${ask.id}/now`, body: {} };
    case 'back': return { path: `${NOTES_URL}/${ask.id}/back`, body: {} };
  }
}

export const askHouse: SendCall = async (ask) => {
  const { path, body } = askRequest(ask);
  try {
    const answer = await call<{ people?: NotePerson[] }>(path, {
      signal: AbortSignal.timeout(ANSWER_WITHIN),
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    return { ok: true, people: Array.isArray(answer.people) ? answer.people : [] };
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    // Only the house's own words are shown: a lost link's error is the browser's.
    if (typeof status === 'number') return { ok: false, status, reason: error instanceof Error && error.message ? error.message : null };
    return { ok: false, status: null, reason: null };
  }
};
