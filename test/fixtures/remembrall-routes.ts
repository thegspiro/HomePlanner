import { createApp } from '../../server/app.ts';
import { COOKIE, mintToken } from '../../server/auth.ts';
import { rid, sha256 } from '../../server/lib/ids.ts';
import { seedUsers, userId } from '../../server/seed.ts';
import { switchOn } from './remembrall-answers.ts';

/**
 * The real app, for the study-route tests (P5): every request goes through the router,
 * its scope check, the module's grown-up gate and the handler, exactly as the screen's will. The
 * family is seeded; the new card store is empty; the switch is off until a test turns it on.
 *
 * `call` takes a person (a signed-in session) or a token, and returns the status and the JSON.
 */

export const ALEX = userId('Alex');
export const SAM = userId('Sam');
export const MAYA = userId('Maya');
export const LEO = userId('Leo');
export const NORA = userId('Nora');

export type Caller = string | { token: string };
export type Reply = { status: number; body: any };

export function routeHouse(options: { switched?: boolean } = {}) {
  const app = createApp(':memory:');
  const db = app.db;
  seedUsers(db);
  if (options.switched ?? true) switchOn(db, new Date(Date.now() - 40 * 86_400_000).toISOString());
  const cookies = new Map<string, string>();
  function cookie(who: string): string {
    if (!cookies.has(who)) {
      const raw = rid('session');
      db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(
        sha256(raw),
        who,
        new Date().toISOString(),
        '2099-01-01T00:00:00Z',
      );
      cookies.set(who, `${COOKIE}=${raw}`);
    }
    return cookies.get(who)!;
  }
  async function call(who: Caller, method: string, path: string, body?: unknown): Promise<Reply> {
    const headers: Record<string, string> = { host: 'burrow.local', origin: 'http://burrow.local', 'content-type': 'application/json' };
    if (typeof who === 'string') headers.cookie = cookie(who);
    else headers.authorization = `Bearer ${who.token}`;
    const response = await app.fetch(
      new Request(`http://burrow.local/api/m/scriptorium${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }
  /** A bound agent token with these scopes. */
  function token(person: string, scopes: string[], name = `fixture agent ${scopes.join(' ')}`): { token: string; id: string } {
    const minted = mintToken(db, name, scopes, person);
    return { token: minted.token, id: minted.id };
  }
  return { app, db, call, token };
}

/** Every row of the new store's tables, for "nothing was written" checks. */
export function studyRowCounts(db: ReturnType<typeof routeHouse>['db']): Record<string, number> {
  const tables = db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'scriptorium\\_%' ESCAPE '\\' ORDER BY name")
    .all()
    .map((r) => r.name);
  return Object.fromEntries(tables.map((t) => [t, db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n]));
}
