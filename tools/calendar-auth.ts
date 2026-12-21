/**
 * Mint a read-only Google Calendar refresh token, on a Mac, by hand.
 *
 *   bun tools/calendar-auth.ts --client-id … --client-secret …
 *   HOUSE_CALENDAR_CLIENT_ID=… HOUSE_CALENDAR_CLIENT_SECRET=… bun tools/calendar-auth.ts
 *
 * Run it TWICE — once signed into the family Google account, once into Alex's
 * business account — and paste the two refresh tokens into the server's
 * `burrow.service.d/calendar.conf`. It is a Mac tool on purpose: the loopback
 * redirect needs a browser, and the VM has neither one nor any business seeing
 * a consent screen.
 *
 * IT NEVER WRITES A FILE. Everything it learns is printed once, to a terminal
 * the operator is already looking at, and then it exits. No keychain entry, no
 * dotfile, nothing in the repository — the only durable home for these
 * credentials is the systemd drop-in the operator edits themselves.
 *
 * The scope it asks for is EXACTLY `calendar.readonly`, and the grant Google
 * returns is checked against `assertReadOnlyScope` — the same function the
 * server uses on every refresh, so the tool cannot mint a token the server
 * would then refuse.
 *
 * WALL MODE (run ISA wall-kit F7), signed in as the wall's
 * own Google account:
 *
 *   bun tools/calendar-auth.ts --wall --calendar <the family calendar id>
 *
 * asks for EXACTLY `calendar.events`, checks the grant with the server's own
 * `assertWallScope`, then asks Google the account's role on that calendar and
 * requires one that writes without managing sharing. Only then is the refresh
 * token printed. On any refusal it prints nothing secret and REVOKES NOTHING:
 * it says what to remove by hand. The client comes from the flags, else the
 * server's own order (`wallClientFrom`), and only the setting names are shown.
 */

import { createHash, randomBytes } from 'node:crypto';
import { sharedClientFrom, wallClientFrom } from '../server/modules/calendar/feeds.ts';
import {
  CALENDAR_API,
  EVENTS_URL,
  PRIMARY_URL,
  READONLY_SCOPE,
  TOKEN_URL,
  assertReadOnlyScope,
} from '../server/modules/calendar/google.ts';
import { WALL_ROLES, WALL_SCOPE, assertWallScope } from '../server/modules/calendar/write/writer.ts';

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const CALENDAR_LIST_URL = `${CALENDAR_API}/users/me/calendarList?maxResults=250&minAccessRole=reader`;
export const DEFAULT_PORT = 8788;

export type Mode = 'read' | 'wall';

export type Args = {
  clientId: string;
  clientSecret: string;
  port: number;
  /** Run anyway with stdout redirected. See `assertInteractive`. */
  allowPipe: boolean;
  /**
   * `--wall --calendar <id>`: the wall's own Google account (run ISA
   * wall-kit F7). Absent is the read mode, as before.
   */
  mode?: 'wall';
  calendar?: string;
  /** Which settings the client came from, by name only; never a value. */
  clientFrom?: string;
};

/** The one scope each mode asks Google for. */
export function scopeFor(mode: Mode): string {
  if (mode === 'read') return READONLY_SCOPE;
  if (mode === 'wall') return WALL_SCOPE;
  throw new Error(`no such mode: ${String(mode)}`);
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
 * The loopback redirect — the SAME literal `waitForCode` binds.
 *
 * `localhost` is whatever the resolver says it is, and on a dual-stack Mac that
 * is commonly `::1` first; `Bun.serve` binds `127.0.0.1`, so Google's redirect
 * would land on an address nothing is listening on and the flow would hang on
 * a browser error with nothing in the terminal to explain it. Google's loopback
 * rules accept both spellings for a Desktop client; only one of them is the
 * socket that is actually open.
 */
export const LOOPBACK_HOST = '127.0.0.1';

export function redirectUri(port: number): string {
  return `http://${LOOPBACK_HOST}:${port}`;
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
export function buildAuthUrl(opts: {
  clientId: string;
  port: number;
  challenge: string;
  state: string;
  mode?: Mode;
}): string {
  const url = new URL(AUTH_URL);
  url.searchParams.set('client_id', opts.clientId);
  url.searchParams.set('redirect_uri', redirectUri(opts.port));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopeFor(opts.mode ?? 'read'));
  url.searchParams.set('code_challenge', opts.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('state', opts.state);
  return url.toString();
}

export function tokenExchangeBody(opts: {
  code: string;
  verifier: string;
  clientId: string;
  clientSecret: string;
  port: number;
}): URLSearchParams {
  return new URLSearchParams({
    grant_type: 'authorization_code',
    code: opts.code,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    redirect_uri: redirectUri(opts.port),
    code_verifier: opts.verifier,
  });
}

export type Minted = { accessToken: string; refreshToken: string; scope: string };

/**
 * Read Google's answer, or say exactly what is missing.
 *
 * A response with no `refresh_token` is the failure worth naming loudly: it
 * means the account has an existing grant and `prompt=consent` did not reach
 * Google, and the fix is to revoke the app at myaccount.google.com and re-run.
 */
export function readTokenResponse(body: unknown, mode: Mode = 'read'): Minted {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Google did not return a JSON object');
  }
  const data = body as Record<string, unknown>;
  if (typeof data.error === 'string') {
    const detail = typeof data.error_description === 'string' ? `: ${data.error_description}` : '';
    throw new Error(`Google refused the exchange (${data.error}${detail})`);
  }
  const accessToken = data.access_token;
  if (typeof accessToken !== 'string' || accessToken === '') {
    throw new Error('Google returned no access token');
  }
  const refreshToken = data.refresh_token;
  if (typeof refreshToken !== 'string' || refreshToken === '') {
    // In wall mode the account signed in may be the family's, so the only advice is the wall-or-family help
    // `finishWall` adds; telling him to revoke could end the family feed's grant (review finding 8).
    throw new Error(mode === 'wall'
      ? 'Google returned no refresh token for this sign-in'
      : 'Google returned no refresh token — revoke the Burrow at myaccount.google.com/permissions and run this again');
  }
  return { accessToken, refreshToken, scope: mode === 'wall' ? assertWallScope(data.scope) : assertReadOnlyScope(data.scope) };
}

export function parseArgs(argv: string[], env: Record<string, string | undefined>): Args {
  const flag = (name: string): string | null => {
    const index = argv.indexOf(`--${name}`);
    if (index >= 0 && typeof argv[index + 1] === 'string') return argv[index + 1]!;
    const inline = argv.find((arg) => arg.startsWith(`--${name}=`));
    return inline ? inline.slice(name.length + 3) : null;
  };

  const wall = argv.includes('--wall');
  // The wall's client is resolved in the server's own order (`wallClientFrom`), after the flags.
  const fromEnv = wall ? wallClientFrom(env) : null;
  const shared = wall ? null : sharedClientFrom(env);
  const clientId = flag('client-id') ?? (wall ? fromEnv?.client.clientId : shared?.clientId) ?? '';
  const clientSecret = flag('client-secret') ?? (wall ? fromEnv?.client.clientSecret : shared?.clientSecret) ?? '';
  const port = Number(flag('port') ?? env.BURROW_CAL_AUTH_PORT ?? DEFAULT_PORT);
  const allowPipe = argv.includes('--allow-pipe');

  if (wall) {
    const calendar = flag('calendar');
    if (!calendar) throw new Error('--wall needs --calendar <the family calendar id>');
    if (calendar.trim().toLowerCase() === 'primary') throw new Error('--calendar must be the family calendar id, never "primary"');
    if (!clientId || !clientSecret) {
      throw new Error('need a Google OAuth (Desktop) client: --client-id … --client-secret …, or one of the pairs HOUSE_CALENDAR_CLIENT_ID, BURROW_CAL_WALL_CLIENT_ID, BURROW_CAL_FAMILY_CLIENT_ID with their _SECRET');
    }
    if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
      throw new Error(`--port must be a number between 1024 and 65535, not ${port}`);
    }
    // Each half named for where it really came from (review note: one flag is not "the flags").
    const idFrom = flag('client-id') ? 'the --client-id flag' : fromEnv!.names[0];
    const secretFrom = flag('client-secret') ? 'the --client-secret flag' : fromEnv!.names[1];
    const clientFrom = flag('client-id') && flag('client-secret') ? 'the --client-id and --client-secret flags' : `${idFrom} and ${secretFrom}`;
    return { clientId, clientSecret, port, allowPipe, mode: 'wall', calendar: calendar.trim(), clientFrom };
  }
  if (!clientId || !clientSecret) {
    throw new Error(
      'need a Google OAuth (Desktop) client: --client-id … --client-secret …, or HOUSE_CALENDAR_CLIENT_ID / HOUSE_CALENDAR_CLIENT_SECRET',
    );
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) {
    throw new Error(`--port must be a number between 1024 and 65535, not ${port}`);
  }
  return { clientId, clientSecret, port, allowPipe };
}

/**
 * Refuse to print a refresh token into something that is not a terminal.
 *
 * This tool's whole safety story is "printed once, to a terminal the operator
 * is already looking at, and then it exits" — no keychain entry, no dotfile,
 * nothing in the repository. Redirect stdout and that story is gone: the
 * refresh token, which is a permanent credential for a Google account, lands in
 * a log file, a CI transcript, a scrollback capture or an agent's tool output.
 * It still never writes a file; this is about where its OUTPUT goes.
 */
export function assertInteractive(opts: { isTty: boolean; allowPipe: boolean }): void {
  if (opts.isTty || opts.allowPipe) return;
  throw new Error(
    'refusing to run with stdout redirected: this prints a refresh token, which is a permanent ' +
      'credential, and it must not land in a log, a transcript or an agent tool call. Run it by ' +
      'hand in a terminal — or pass --allow-pipe if you truly mean to capture the output.',
  );
}

/** What a request to the loopback listener turns out to be. */
export type RedirectOutcome =
  | { kind: 'waiting' }
  | { kind: 'mismatch' }
  | { kind: 'error'; error: string }
  | { kind: 'code'; code: string };

/**
 * Read one loopback request — STATE FIRST.
 *
 * `?error=` used to be honoured before the state was looked at, so anything
 * that could reach the listener could abort a mint in progress just by asking
 * for `/?error=whatever`. The state check is the whole point of the parameter,
 * so it goes first; and only a request that actually carries a `code` or an
 * `error` is treated as the redirect at all, because a browser will happily ask
 * this server for a favicon and that must not kill the flow.
 */
export function redirectOutcome(url: URL, state: string): RedirectOutcome {
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  if (!error && !code) return { kind: 'waiting' };
  if (url.searchParams.get('state') !== state) return { kind: 'mismatch' };
  if (error) return { kind: 'error', error };
  return { kind: 'code', code: code! };
}

export type CalendarChoice = { id: string; summary: string; primary: boolean };

export function readCalendarList(body: unknown): CalendarChoice[] {
  if (!body || typeof body !== 'object') return [];
  const items = (body as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string') return [];
    return [{
      id: row.id,
      summary: typeof row.summary === 'string' ? row.summary : '(no name)',
      primary: row.primary === true,
    }];
  });
}

// ── the live flow, which belongs to the operator ─────────────────────────────

/** Wait on the loopback redirect for one authorization code, then stop listening. */
async function waitForCode(port: number, state: string): Promise<string> {
  let resolve!: (code: string) => void;
  let reject!: (error: Error) => void;
  const code = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const server = Bun.serve({
    port,
    hostname: LOOPBACK_HOST,
    fetch(req) {
      const outcome = redirectOutcome(new URL(req.url), state);
      switch (outcome.kind) {
        case 'waiting':
          return new Response('Waiting for Google…', { status: 400 });
        case 'mismatch':
          reject(new Error('the redirect carried the wrong state — start over'));
          return new Response('That redirect did not match. Check the terminal.', { status: 400 });
        case 'error':
          reject(new Error(`Google reported ${outcome.error}`));
          return new Response('Something went wrong. Check the terminal.', { status: 400 });
        case 'code':
          resolve(outcome.code);
          return new Response(
            'The Burrow has what it needs. Close this tab and look at the terminal.',
            { headers: { 'content-type': 'text/plain; charset=utf-8' } },
          );
      }
    },
  });

  try {
    return await code;
  } finally {
    server.stop(true);
  }
}

/** What the live flow touches: Google, the loopback listener and the terminal. Tests hand in fakes. */
export type MintIo = {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  waitForCode: (port: number, state: string) => Promise<string>;
  print: (line: string) => void;
};

/** The access proof the server runs too: the wall account's role on the family calendar. */
export function accessProofUrl(calendarId: string): string {
  return `${EVENTS_URL}/${encodeURIComponent(calendarId)}/events?maxResults=1&fields=accessRole`;
}

/**
 * Said on any refusal in wall mode. The tool never revokes anything itself: on
 * a shared project a revocation can end other grants for the same account.
 */
const WALL_REFUSED_HELP =
  'Nothing was printed that you need to keep, and nothing was revoked.\n' +
  'If you signed in as the WALL account: sign in as it at myaccount.google.com → Security →\n' +
  '  Your connections to third-party apps, and remove the Burrow there.\n' +
  'If you signed in as the FAMILY account: change nothing. The family feed\'s own key is untouched.';

/** The whole live flow after the gate, in both modes. The refresh token is printed only after every check passed. */
export async function runMint(args: Args, io: MintIo): Promise<void> {
  const mode: Mode = args.mode ?? 'read';
  const { verifier, challenge } = pkcePair();
  const state = base64url(randomBytes(16));
  const url = buildAuthUrl({ clientId: args.clientId, port: args.port, challenge, state, mode });

  if (mode === 'wall') io.print(`\nThe OAuth client comes from ${args.clientFrom}.`);
  io.print(`\nOpen this in a browser signed into ${mode === 'wall' ? "the WALL's own Google account" : 'the account you want to mirror'}:\n`);
  io.print(`  ${url}\n`);
  io.print(`Listening on ${redirectUri(args.port)} …`);

  const code = await io.waitForCode(args.port, state);

  const exchanged = await io.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: tokenExchangeBody({
      code,
      verifier,
      clientId: args.clientId,
      clientSecret: args.clientSecret,
      port: args.port,
    }).toString(),
  });
  if (mode === 'wall') return finishWall(args, io, await exchanged.json());
  const minted = readTokenResponse(await exchanged.json());

  const primary = await io.fetch(PRIMARY_URL, {
    headers: { authorization: `Bearer ${minted.accessToken}` },
  });
  const primaryBody = (await primary.json()) as { id?: unknown };
  const account = typeof primaryBody.id === 'string' ? primaryBody.id : '(unknown)';

  const list = await io.fetch(CALENDAR_LIST_URL, {
    headers: { authorization: `Bearer ${minted.accessToken}` },
  });
  const calendars = readCalendarList(await list.json());

  io.print('\n──────────────────────────────────────────────────────────────');
  io.print(`  account        ${account}`);
  io.print(`  granted scope  ${minted.scope}`);
  io.print(`  refresh token  ${minted.refreshToken}`);
  io.print('──────────────────────────────────────────────────────────────\n');
  io.print('Calendars this grant can read:\n');
  for (const cal of calendars) {
    io.print(`  ${cal.primary ? '*' : ' '} ${cal.summary}`);
    io.print(`      ${cal.id}`);
  }
  io.print(
    '\nPut the refresh token and the calendar id you want into the server:\n' +
      '  /etc/systemd/system/burrow.service.d/calendar.conf\n' +
      'Nothing was written to disk here.\n',
  );
}

/** Wall mode: the grant must be exactly calendar.events and the role one that writes without managing sharing. */
async function finishWall(args: Args, io: MintIo, body: unknown): Promise<void> {
  let minted: Minted;
  let role: unknown;
  try {
    minted = readTokenResponse(body, 'wall');
    const proof = await io.fetch(accessProofUrl(args.calendar!), { headers: { authorization: `Bearer ${minted.accessToken}` } });
    const answer = (await proof.json().catch(() => ({}))) as { accessRole?: unknown };
    role = proof.ok ? answer.accessRole : undefined;
    if (typeof role !== 'string' || !WALL_ROLES.includes(role)) {
      throw new Error(proof.ok
        ? `the account's role on that calendar is ${typeof role === 'string' ? role : 'unknown'}; share it with "Make changes (see private events as free/busy)", never one that manages sharing`
        : `Google refused this account on that calendar (${proof.status}); check the share and the calendar id`);
    }
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n\n${WALL_REFUSED_HELP}`);
  }
  io.print('\n──────────────────────────────────────────────────────────────');
  io.print(`  granted scope  ${minted.scope}`);
  io.print(`  role           ${role}${role === 'writer' ? '  (works; "writerWithoutPrivateAccess" is the narrower share)' : ''}`);
  io.print(`  refresh token  ${minted.refreshToken}`);
  io.print('──────────────────────────────────────────────────────────────\n');
  io.print(
    'Copy the refresh token, then on the server run:\n' +
      '  sudo bash ~/burrow/tools/calendar-write/wall-key.sh\n' +
      'Nothing was written to disk here.\n',
  );
}

async function main(): Promise<void> {
  const args = parseArgs(Bun.argv.slice(2), process.env);
  assertInteractive({ isTty: process.stdout.isTTY === true, allowPipe: args.allowPipe });
  await runMint(args, { fetch: (url, init) => fetch(url, init), waitForCode, print: (line) => console.log(line) });
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
