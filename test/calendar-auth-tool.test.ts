import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { READONLY_SCOPE, WRITE_SCOPES } from '../server/modules/calendar/google.ts';
import {
  AUTH_URL,
  CALENDAR_LIST_URL,
  DEFAULT_PORT,
  accessProofUrl,
  assertInteractive,
  runMint,
  base64url,
  buildAuthUrl,
  parseArgs,
  pkcePair,
  readCalendarList,
  readTokenResponse,
  redirectOutcome,
  redirectUri,
  tokenExchangeBody,
} from '../tools/calendar-auth.ts';

/**
 * The mint tool's arithmetic, not its live flow.
 *
 * Standing up a real loopback server and driving a browser is the operator's
 * job, on their own Mac, once per account. What CAN be probed here is every
 * piece that decides whether the token that comes back is usable and read-only
 * — the PKCE pair, the consent URL, the exchange body, and the reading of
 * Google's answer.
 */
describe('the consent URL asks for exactly one scope', () => {
  test('PKCE is S256 over the verifier, base64url, and freshly random', () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(base64url(createHash('sha256').update(verifier).digest()));
    expect(verifier).not.toBe(challenge);

    // Deterministic bytes in, deterministic pair out — so the S256 relation is
    // being checked, not merely two random strings compared to themselves.
    const fixed = pkcePair(() => new Uint8Array(32).fill(7));
    expect(fixed.verifier).toBe(base64url(new Uint8Array(32).fill(7)));
    expect(fixed.challenge).toBe(
      base64url(createHash('sha256').update(fixed.verifier).digest()),
    );
    // Two live calls do not collide.
    expect(pkcePair().verifier).not.toBe(pkcePair().verifier);
  });

  test('the URL carries offline access, a forced consent, and the read-only scope alone', () => {
    const url = new URL(
      buildAuthUrl({ clientId: 'abc.apps.googleusercontent.com', port: 8788, challenge: 'CH', state: 'ST' }),
    );
    expect(url.origin + url.pathname).toBe(AUTH_URL);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'abc.apps.googleusercontent.com',
      redirect_uri: 'http://127.0.0.1:8788',
      response_type: 'code',
      scope: READONLY_SCOPE,
      code_challenge: 'CH',
      code_challenge_method: 'S256',
      // Without these two, a second run returns an access token and NO refresh
      // token — the single most common way this flow "works" and yields nothing.
      access_type: 'offline',
      prompt: 'consent',
      state: 'ST',
    });
    // One scope. Not a list, and never a writable one.
    expect(url.searchParams.get('scope')!.split(' ')).toEqual([READONLY_SCOPE]);
    for (const writable of WRITE_SCOPES) {
      expect(url.searchParams.getAll('scope')).not.toContain(writable);
    }
  });

  /**
   * The redirect and the listener must be the SAME literal.
   *
   * `Bun.serve` binds `127.0.0.1`, and `localhost` is whatever the resolver
   * says it is — on a dual-stack Mac it commonly resolves to `::1` first, so
   * Google's redirect lands on an address nothing is listening on and the flow
   * hangs on a browser error with no explanation. Google's loopback rules
   * accept both spellings for a Desktop client; only one of them is the socket
   * that is actually open.
   */
  test('the redirect is the same loopback literal the server binds', () => {
    expect(redirectUri(DEFAULT_PORT)).toBe(`http://127.0.0.1:${DEFAULT_PORT}`);
    expect(redirectUri(9000)).toBe('http://127.0.0.1:9000');
    expect(DEFAULT_PORT).toBe(8788);

    // …and the listener binds the SAME symbol, not a second literal that could
    // drift away from this one. Read off the file, so the claim is about the
    // code rather than about a value this test computed itself.
    const tool = readFileSync(join(import.meta.dir, '..', 'tools', 'calendar-auth.ts'), 'utf8');
    const oauth = readFileSync(join(import.meta.dir, '..', 'server', 'modules', 'calendar', 'oauth.ts'), 'utf8');
    expect(oauth).toContain("export const LOOPBACK_HOST = '127.0.0.1'");
    expect(oauth).not.toContain('http://localhost');
    expect(tool).toContain('hostname: LOOPBACK_HOST');
    expect(tool).not.toContain('http://localhost');
  });

  test('the exchange body is a PKCE authorization_code grant against the same redirect', () => {
    const body = tokenExchangeBody({
      code: '4/0Ab_code',
      verifier: 'v'.repeat(43),
      clientId: 'id',
      clientSecret: 'secret',
      port: 8788,
    });
    expect(Object.fromEntries(body)).toEqual({
      grant_type: 'authorization_code',
      code: '4/0Ab_code',
      client_id: 'id',
      client_secret: 'secret',
      redirect_uri: 'http://127.0.0.1:8788',
      code_verifier: 'v'.repeat(43),
    });
  });
});

describe("Google's answer is read, not assumed", () => {
  const ok = {
    access_token: 'ya29.access',
    refresh_token: '1//refresh',
    scope: READONLY_SCOPE,
    expires_in: 3599,
    token_type: 'Bearer',
  };

  test('a complete read-only response mints', () => {
    expect(readTokenResponse(ok)).toEqual({
      accessToken: 'ya29.access',
      refreshToken: '1//refresh',
      scope: READONLY_SCOPE,
    });
  });

  test('a missing refresh token names the fix rather than half-succeeding', () => {
    const { refresh_token, ...withoutRefresh } = ok;
    expect(refresh_token).toBeTruthy();
    expect(() => readTokenResponse(withoutRefresh)).toThrow(
      /revoke the Burrow at myaccount\.google\.com/,
    );
  });

  test('a write-capable grant is refused by the same check the server uses', () => {
    for (const writable of WRITE_SCOPES) {
      expect(() => readTokenResponse({ ...ok, scope: `${READONLY_SCOPE} ${writable}` })).toThrow(
        /can WRITE to Google Calendar/,
      );
    }
    expect(() => readTokenResponse({ ...ok, scope: undefined })).toThrow(
      /cannot be proven read-only/,
    );
  });

  test('an error payload, or no payload at all, is a message not a crash', () => {
    expect(() =>
      readTokenResponse({ error: 'invalid_grant', error_description: 'Bad Request' }),
    ).toThrow(/invalid_grant: Bad Request/);
    expect(() => readTokenResponse({ ...ok, access_token: '' })).toThrow(/no access token/);
    for (const junk of [null, undefined, 'a string', 42, []]) {
      expect(() => readTokenResponse(junk)).toThrow(/JSON object|refused|access token/);
    }
  });

  test('the calendar list is read defensively, and keeps the ids the operator must paste', () => {
    expect(
      readCalendarList({
        kind: 'calendar#calendarList',
        items: [
          { id: 'alex@example.com', summary: 'Alex', primary: true },
          { id: 'family@group.calendar.google.com', summary: 'The Reeds' },
          { id: 'no_summary@group.calendar.google.com' },
          { summary: 'no id at all' },
          null,
          'not an object',
        ],
      }),
    ).toEqual([
      { id: 'alex@example.com', summary: 'Alex', primary: true },
      { id: 'family@group.calendar.google.com', summary: 'The Reeds', primary: false },
      { id: 'no_summary@group.calendar.google.com', summary: '(no name)', primary: false },
    ]);
    for (const junk of [null, undefined, {}, { items: 'nope' }, 42]) {
      expect(readCalendarList(junk)).toEqual([]);
    }
    expect(CALENDAR_LIST_URL).toContain('users/me/calendarList');
    expect(CALENDAR_LIST_URL).toContain('minAccessRole=reader');
  });
});

describe('the tool takes its client from a flag or the environment', () => {
  test('flags win, the environment fills in, and a missing half is refused', () => {
    expect(parseArgs(['--client-id', 'flag-id', '--client-secret', 'flag-secret'], {})).toEqual({
      clientId: 'flag-id',
      clientSecret: 'flag-secret',
      port: DEFAULT_PORT,
      allowPipe: false,
    });
    expect(parseArgs(['--client-id=inline', '--client-secret=also'], {})).toEqual({
      clientId: 'inline',
      clientSecret: 'also',
      port: DEFAULT_PORT,
      allowPipe: false,
    });
    expect(
      parseArgs([], {
        BURROW_CAL_CLIENT_ID: 'env-id',
        BURROW_CAL_CLIENT_SECRET: 'env-secret',
      }),
    ).toEqual({
      clientId: 'env-id',
      clientSecret: 'env-secret',
      port: DEFAULT_PORT,
      allowPipe: false,
    });
    expect(
      parseArgs(['--client-id', 'flag-id'], {
        BURROW_CAL_CLIENT_ID: 'env-id',
        BURROW_CAL_CLIENT_SECRET: 'env-secret',
      }).clientId,
    ).toBe('flag-id');

    expect(() => parseArgs([], {})).toThrow(/Google OAuth \(Desktop\) client/);
    expect(() => parseArgs(['--client-id', 'only-half'], {})).toThrow(/client-secret/);
  });

  test('the port is validated rather than trusted', () => {
    expect(parseArgs(['--port', '9001'], {
      BURROW_CAL_CLIENT_ID: 'id',
      BURROW_CAL_CLIENT_SECRET: 'secret',
    }).port).toBe(9001);
    for (const port of ['0', '80', '70000', 'eight', '8788.5']) {
      expect(() =>
        parseArgs(['--port', port], {
          BURROW_CAL_CLIENT_ID: 'id',
          BURROW_CAL_CLIENT_SECRET: 'secret',
        }),
      ).toThrow(/--port must be a number/);
    }
  });
});

/**
 * The loopback listener answers a request from the whole machine, not only from
 * Google. Everything below is the arithmetic of deciding what a request IS.
 */
describe('the redirect is read state-first', () => {
  const STATE = 'the-real-state';

  test('an ?error= from the wrong state does not abort the mint', () => {
    // The hazard: anything that can reach 127.0.0.1:8788 could kill a mint in
    // progress with `/?error=access_denied`, and the operator would be told
    // Google refused something Google never saw.
    expect(redirectOutcome(new URL('http://127.0.0.1:8788/?error=access_denied'), STATE)).toEqual({
      kind: 'mismatch',
    });
    expect(
      redirectOutcome(new URL('http://127.0.0.1:8788/?error=access_denied&state=guessed'), STATE),
    ).toEqual({ kind: 'mismatch' });

    // Google's own refusal, carrying the state it was given, still lands.
    expect(
      redirectOutcome(
        new URL(`http://127.0.0.1:8788/?error=access_denied&state=${STATE}`),
        STATE,
      ),
    ).toEqual({ kind: 'error', error: 'access_denied' });
  });

  test('a code is taken only with the right state', () => {
    expect(
      redirectOutcome(new URL(`http://127.0.0.1:8788/?code=4%2F0Ab&state=${STATE}`), STATE),
    ).toEqual({ kind: 'code', code: '4/0Ab' });
    expect(
      redirectOutcome(new URL('http://127.0.0.1:8788/?code=4%2F0Ab&state=wrong'), STATE),
    ).toEqual({ kind: 'mismatch' });
    expect(redirectOutcome(new URL('http://127.0.0.1:8788/?code=4%2F0Ab'), STATE)).toEqual({
      kind: 'mismatch',
    });
  });

  test('a request that is not the redirect at all is simply waiting', () => {
    // A browser will ask this server for a favicon. That must not be read as a
    // state mismatch and kill the flow.
    for (const url of [
      'http://127.0.0.1:8788/',
      'http://127.0.0.1:8788/favicon.ico',
      `http://127.0.0.1:8788/?state=${STATE}`,
      'http://127.0.0.1:8788/?scope=whatever',
    ]) {
      expect({ url, outcome: redirectOutcome(new URL(url), STATE) }).toEqual({
        url,
        outcome: { kind: 'waiting' },
      });
    }
  });
});

/**
 * A refresh token is a permanent credential for a Google account, and this tool
 * prints one. "Never writes a file" is only half the promise — the other half
 * is that the one copy goes to a terminal a human is looking at.
 */
describe('the tool refuses to print a refresh token into a pipe', () => {
  test('no tty and no --allow-pipe is a refusal that says why', () => {
    expect(() => assertInteractive({ isTty: false, allowPipe: false })).toThrow(
      /refusing to run with stdout redirected/,
    );
    expect(() => assertInteractive({ isTty: false, allowPipe: false })).toThrow(
      /log, a transcript or an agent tool call/,
    );
  });

  test('a terminal runs, and --allow-pipe is the deliberate override', () => {
    expect(() => assertInteractive({ isTty: true, allowPipe: false })).not.toThrow();
    expect(() => assertInteractive({ isTty: false, allowPipe: true })).not.toThrow();
    expect(() => assertInteractive({ isTty: true, allowPipe: true })).not.toThrow();
    expect(parseArgs(['--allow-pipe'], { BURROW_CAL_CLIENT_ID: 'i', BURROW_CAL_CLIENT_SECRET: 's' }).allowPipe)
      .toBe(true);
  });

  test('main() runs the gate, and the tool still writes nothing', () => {
    const tool = readFileSync(join(import.meta.dir, '..', 'tools', 'calendar-auth.ts'), 'utf8');
    expect(tool).toContain(
      'assertInteractive({ isTty: process.stdout.isTTY === true, allowPipe: args.allowPipe });',
    );
    expect(tool).not.toMatch(/writeFileSync|Bun\.write|appendFileSync|security add-generic-password/);
  });
});

/**
 * Wall mode, driven through the real flow with fake I/O (run ISA
 * wall-kit F7, plan v3 section 17). Nothing reaches the
 * network, and the token reaches the terminal only after every check.
 */
describe('wall mode: exactly calendar.events, a role that writes, and nothing revoked', () => {
  const WALL = WRITE_SCOPES[1]!;
  const CAL = 'family-cal@group.calendar.google.com';
  const CANARY = '1//REFRESH-CANARY';
  const wallArgs = () => parseArgs(['--wall', '--calendar', CAL], { BURROW_CAL_WALL_CLIENT_ID: 'wid', BURROW_CAL_WALL_CLIENT_SECRET: 'wsec', BURROW_CAL_CLIENT_ID: 'sid', BURROW_CAL_CLIENT_SECRET: 'ssec' });

  async function run(args: ReturnType<typeof parseArgs>, token: Record<string, unknown>, role: unknown = 'writerWithoutPrivateAccess') {
    const urls: string[] = [];
    const printed: string[] = [];
    let error: unknown = null;
    const home = mkdtempSync(join(tmpdir(), 'burrow-mint-'));
    const savedHome = process.env.HOME;
    process.env.HOME = home;
    const cwd = readdirSync(process.cwd());
    try {
      await runMint(args, {
        waitForCode: async () => 'the-code',
        print: (line) => printed.push(line),
        fetch: async (url) => {
          urls.push(url);
          if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'at', refresh_token: CANARY, ...token });
          if (url === accessProofUrl(CAL)) return Response.json({ accessRole: role });
          if (url.endsWith('/calendars/primary')) return Response.json({ id: 'family@example.test' });
          return Response.json({ items: [{ id: CAL, summary: 'Family' }] });
        },
      });
    } catch (e) {
      error = e;
    } finally {
      process.env.HOME = savedHome;
    }
    expect(readdirSync(home)).toEqual([]);
    expect(readdirSync(process.cwd())).toEqual(cwd);
    rmSync(home, { recursive: true, force: true });
    return { urls, text: printed.join('\n'), error };
  }

  test('parseArgs: the calendar is required and never "primary"; the client comes in the server\'s order, named only', () => {
    expect(wallArgs()).toMatchObject({ mode: 'wall', calendar: CAL, clientId: 'wid', clientSecret: 'wsec', clientFrom: 'BURROW_CAL_WALL_CLIENT_ID and BURROW_CAL_WALL_CLIENT_SECRET' });
    expect(parseArgs(['--wall', '--calendar', CAL], { BURROW_CAL_FAMILY_CLIENT_ID: 'f', BURROW_CAL_FAMILY_CLIENT_SECRET: 'fs', BURROW_CAL_CLIENT_ID: 's', BURROW_CAL_CLIENT_SECRET: 'ss' }).clientId).toBe('f');
    expect(() => parseArgs(['--wall'], { BURROW_CAL_CLIENT_ID: 'i', BURROW_CAL_CLIENT_SECRET: 's' })).toThrow(/--calendar/);
    expect(() => parseArgs(['--wall', '--calendar', 'PRIMARY'], { BURROW_CAL_CLIENT_ID: 'i', BURROW_CAL_CLIENT_SECRET: 's' })).toThrow(/never "primary"/);
    expect(() => parseArgs(['--wall', '--calendar', CAL], { BURROW_CAL_WALL_CLIENT_ID: 'half' })).toThrow(/OAuth \(Desktop\) client/);
  });

  test('a good grant and role: the URL asked for calendar.events alone, and the token is printed after the scope and role', async () => {
    const { urls, text, error } = await run(wallArgs(), { scope: WALL });
    expect(error).toBeNull();
    const auth = new URL(text.split('\n').find((line) => line.includes('accounts.google.com'))!.trim());
    expect(auth.searchParams.get('scope')!.split(' ')).toEqual([WALL]);
    expect(urls).toEqual(['https://oauth2.googleapis.com/token', accessProofUrl(CAL)]);
    expect(text.indexOf('writerWithoutPrivateAccess')).toBeLessThan(text.indexOf(CANARY));
    expect(text).toContain('BURROW_CAL_WALL_CLIENT_ID and BURROW_CAL_WALL_CLIENT_SECRET');
    expect(text).not.toContain('wsec');
    // The lead's correction: "writer" works too, and the tool says the narrower share exists.
    expect((await run(wallArgs(), { scope: WALL }, 'writer')).text).toContain('writerWithoutPrivateAccess" is the narrower share');
  });

  test('an extra scope, the owner role, a reader or a refused proof: nothing secret printed, nothing revoked, no file', async () => {
    const cases: [Record<string, unknown>, unknown][] = [[{ scope: `${WALL} ${READONLY_SCOPE}` }, 'writer'], [{ scope: WALL }, 'owner'], [{ scope: WALL }, 'reader'], [{ scope: WALL }, null]];
    for (const [token, role] of cases) {
      const { urls, text, error } = await run(wallArgs(), token, role);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('nothing was revoked');
      expect(text + (error as Error).message).not.toContain(CANARY);
      expect(urls.some((url) => /revoke/.test(url))).toBe(false);
    }
  });

  test('review 8: no refresh token in wall mode never says to revoke; it carries only the wall-or-family instruction', async () => {
    const { error } = await run(wallArgs(), { scope: WALL, refresh_token: undefined });
    const message = (error as Error).message;
    expect(message).toContain('no refresh token');
    expect(message).not.toMatch(/revoke the Burrow|myaccount\.google\.com\/permissions/);
    expect(message).toContain('If you signed in as the FAMILY account: change nothing');
  });

  test('the tool names where the client came from truthfully, half flags included', () => {
    const env = { BURROW_CAL_WALL_CLIENT_ID: 'wid', BURROW_CAL_WALL_CLIENT_SECRET: 'wsec' };
    expect(parseArgs(['--wall', '--calendar', CAL, '--client-id', 'fid', '--client-secret', 'fsec'], env).clientFrom).toBe('the --client-id and --client-secret flags');
    expect(parseArgs(['--wall', '--calendar', CAL, '--client-id', 'fid'], env).clientFrom).toBe('the --client-id flag and BURROW_CAL_WALL_CLIENT_SECRET');
    expect(parseArgs(['--wall', '--calendar', CAL, '--client-secret', 'fsec'], env).clientFrom).toBe('BURROW_CAL_WALL_CLIENT_ID and the --client-secret flag');
  });

  test('read mode runs the same flow as before: the read-only scope, the account and the calendar list', async () => {
    const args = parseArgs([], { BURROW_CAL_CLIENT_ID: 'i', BURROW_CAL_CLIENT_SECRET: 's' });
    const { urls, text, error } = await run(args, { scope: READONLY_SCOPE });
    expect(error).toBeNull();
    expect(urls).toEqual(['https://oauth2.googleapis.com/token', 'https://www.googleapis.com/calendar/v3/calendars/primary', CALENDAR_LIST_URL]);
    expect(text).toContain(CANARY);
    const refused = await run(args, { scope: `${READONLY_SCOPE} ${WALL}` });
    expect((refused.error as Error).message).toMatch(/can WRITE/);
    expect(refused.text).not.toContain(CANARY);
  });
});
