/**
 * The parts of Google's sign-in that the Connections page (`connect.ts`) and
 * the command-line tool (`tools/calendar-auth.ts`) share: the link, PKCE, and
 * the address the browser lands on afterwards. No network here.
 */

import { createHash, randomBytes } from 'node:crypto';

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const DEFAULT_PORT = 8788;

/**
 * The loopback redirect. Google sends a Desktop client's sign-in back only to
 * the browser's own computer. The tool listens there; the page does not, so the
 * address fails to load and a parent copies it back.
 *
 * `127.0.0.1`, not `localhost`: a resolver may answer `::1` first, where the
 * tool is not listening.
 */
export const LOOPBACK_HOST = '127.0.0.1';

export function redirectUri(port: number = DEFAULT_PORT): string {
  return `http://${LOOPBACK_HOST}:${port}`;
}

export function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

export type Pkce = { verifier: string; challenge: string };

/** RFC 7636 S256. The verifier never leaves this process except in the exchange. */
export function pkcePair(random: (n: number) => Uint8Array = randomBytes): Pkce {
  const verifier = base64url(random(32));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

/**
 * The consent URL.
 *
 * `access_type=offline` is what makes Google issue a refresh token at all, and
 * `prompt=consent` is what makes it issue a NEW one even when this account has
 * consented before — without it a second run returns an access token and no
 * refresh token, which is the single most common way this flow "works" and
 * produces nothing usable.
 */
export function consentUrl(opts: { clientId: string; port: number; challenge: string; state: string; scope: string; loginHint?: string }): string {
  const url = new URL(AUTH_URL);
  url.searchParams.set('client_id', opts.clientId);
  url.searchParams.set('redirect_uri', redirectUri(opts.port));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', opts.scope);
  url.searchParams.set('code_challenge', opts.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('state', opts.state);
  // Which account Google offers first; the person can still pick another.
  if (opts.loginHint) url.searchParams.set('login_hint', opts.loginHint);
  return url.toString();
}

/** What an address the browser landed on turns out to be. */
export type RedirectOutcome =
  | { kind: 'waiting' }
  | { kind: 'mismatch' }
  | { kind: 'error'; error: string }
  | { kind: 'code'; code: string };

/**
 * Read one loopback address — STATE FIRST.
 *
 * `?error=` used to be honoured before the state was looked at, so anything
 * that could reach the listener could abort a mint in progress just by asking
 * for `/?error=whatever`. The state check is the whole point of the parameter,
 * so it goes first; and only a request that actually carries a `code` or an
 * `error` is treated as the redirect at all, because a browser will happily ask
 * the tool's listener for a favicon and that must not kill the flow.
 */
export function redirectOutcome(url: URL, state: string): RedirectOutcome {
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  if (!error && !code) return { kind: 'waiting' };
  if (url.searchParams.get('state') !== state) return { kind: 'mismatch' };
  if (error) return { kind: 'error', error };
  return { kind: 'code', code: code! };
}
