/**
 * The wall Print sheet's one request, through the app's one `call`: POST /api/panel/print/request with the person's
 * id. The server answers the job it queued, or the job already waiting for that person from the wall.
 */
import { call, type PrintJob } from '../../api.ts';
import type { PrintAnswer } from './flow.ts';

export const PRINT_REQUEST_URL = '/api/panel/print/request';

export type PrintSend = (userId: string) => Promise<PrintAnswer>;

export const sendPrintRequest: PrintSend = async (userId) => {
  try {
    const job = await call<PrintJob>(PRINT_REQUEST_URL, { method: 'POST', body: JSON.stringify({ user_id: userId }) });
    return { ok: true, job };
  } catch (error) {
    return { ok: false, reason: error instanceof Error && error.message ? error.message : null };
  }
};
