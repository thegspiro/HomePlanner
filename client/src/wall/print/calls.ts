/**
 * The wall Print sheet's requests, through the app's one `call`: POST /api/panel/print/request with a person's id, or
 * POST /api/panel/print/groceries. The server answers the job it queued, or the one already waiting.
 */
import { call, type PrintJob } from '../../api.ts';
import type { PrintAnswer, PrintWhat } from './flow.ts';

export const PRINT_REQUEST_URL = '/api/panel/print/request';

export const PRINT_GROCERIES_URL = '/api/panel/print/groceries';

export type PrintSend = (what: PrintWhat) => Promise<PrintAnswer>;

export const sendPrintRequest: PrintSend = async (what) => {
  try {
    const job = await (what === 'groceries'
      ? call<PrintJob>(PRINT_GROCERIES_URL, { method: 'POST' })
      : call<PrintJob>(PRINT_REQUEST_URL, { method: 'POST', body: JSON.stringify({ user_id: what.id }) }));
    return { ok: true, job };
  } catch (error) {
    return { ok: false, reason: error instanceof Error && error.message ? error.message : null };
  }
};
