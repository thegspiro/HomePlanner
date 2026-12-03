/** HTTP helpers. One error envelope, one JSON shape, used by core and modules alike. */

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = 'error',
  ) {
    super(message);
  }
}

export const badRequest = (m: string) => new HttpError(400, m, 'bad_request');
export const unauthorized = (m = 'who are you?') => new HttpError(401, m, 'unauthorized');
export const forbidden = (m = 'not allowed') => new HttpError(403, m, 'forbidden');
export const notFound = (m = 'no such thing') => new HttpError(404, m, 'not_found');
export const tooMany = (m: string) => new HttpError(429, m, 'too_many');

export function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(init.headers ?? {}),
    },
  });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    return json({ error: err.code, message: err.message }, { status: err.status });
  }
  console.error('[burrow] unhandled', err);
  return json({ error: 'internal', message: 'something broke in here' }, { status: 500 });
}

/**
 * Match `/api/m/scriptorium/decks/:slug/cards` style patterns.
 * Returns the captured params, or null when the pattern does not match.
 */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split('/').filter(Boolean);
  const a = path.split('/').filter(Boolean);
  if (p.length !== a.length) return null;
  const out: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const seg = p[i]!;
    const got = a[i]!;
    if (seg.startsWith(':')) { try { out[seg.slice(1)] = decodeURIComponent(got); } catch (error) { if (error instanceof URIError) return null; throw error; } }
    else if (seg !== got) return null;
  }
  return out;
}
