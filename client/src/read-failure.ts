// What a failed read says about the thing it asked for (smooth pass fix8). A level an opened thing holds is
// forgotten only on an answer that says the thing is gone or not hers: a refusal (401, 403), a not-found (404) or a
// gone (410). A network failure, a timeout or a 5xx says nothing about the thing: the level and what is on screen stay,
// plain words say it could not be read, and the next tap tries again.
import { isRefusal } from './api.ts';

/** The HTTP status a failed read carried, if any (api.ts's ApiError and the Tasks transport both carry `status`). */
function statusOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

/** True when the failure is an answer that the thing is gone or not hers; false for a failure to reach the server. */
export function saysGone(error: unknown): boolean {
  if (isRefusal(error)) return true;
  const status = statusOf(error);
  return status === 401 || status === 403 || status === 404 || status === 410;
}
