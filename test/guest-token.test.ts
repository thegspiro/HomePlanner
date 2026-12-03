import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, setGrants } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';

/**
 * A GUEST CAN HOLD A TOKEN, AND ONLY FOR HER OWN ROOMS (Alex, 2026-11-02).
 *
 * Pat, the house's voice agent, is a guest account so she never reads as a
 * family member. Her token is minted only with scopes the guest holds today,
 * reads prayer requests the way a guest's own screen would (family tier and
 * her own, never adults-only or private), writes as herself, and goes silent
 * in a room the moment that room's grant is taken away.
 */

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-guest-token-'));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

type App = ReturnType<typeof createApp>;

function sessionFor(app: App, id: string): string {
  const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(sha256(raw), id, new Date().toISOString(), '2099-01-01T00:00:00.000Z', 'guest-token-test');
  return `${COOKIE}=${raw}`;
}

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; token?: string } = {}) {
  const headers: Record<string, string> = { origin: 'http://burrow.local', host: 'burrow.local' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const PAT_SCOPES = ['core:read', 'owlery:read', 'owlery:write', 'grocery:read', 'grocery:write'];

describe('guest-bound agent tokens', () => {
  test('mint takes only the guest’s own rooms; reads and writes stay a guest’s', async () => {
    const app = createApp(join(tmp, `${rid('guest-token')}.sqlite`));
    seedUsers(app.db);
    const alex = sessionFor(app, userId('Alex'));
    const pat = createUser(app.db, {
      name: 'Pat',
      username: 'pat.house',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🏠',
    });
    setGrants(app.db, pat.id, ['owlery', 'grocery']);

    const mint = (name: string, scopes: string[]) =>
      app.fetch(req('/api/admin/tokens', { method: 'POST', cookie: alex, body: { name, scopes, user_id: pat.id } }));

    // A room she was never granted, and a grown-up gate, are both refused.
    for (const [scope, label] of [
      ['calendar:read', 'ungranted room'],
      ['owlery:keeper', 'keeper scope'],
    ] as const) {
      const refused = await mint(`bad ${label}`, [...PAT_SCOPES, scope]);
      expect(`${label} → ${refused.status}`).toBe(`${label} → 400`);
      expect(((await refused.json()) as { message: string }).message).toBe(
        `a guest's token carries only that guest's own rooms, and ${scope} is not one`,
      );
    }
    expect(
      app.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM agent_tokens WHERE name LIKE 'bad %'").get()!.n,
    ).toBe(0);

    const minted = await mint('Pat house', PAT_SCOPES);
    expect(minted.status).toBe(200);
    const { token } = (await minted.json()) as { token: string };

    // Her own grocery item is written as her.
    const added = await app.fetch(
      req('/api/m/grocery/items', {
        method: 'POST',
        token,
        body: { name: 'Fixture Pat Milk' },
      }),
    );
    expect(added.status).toBe(200);
    const { id } = (await added.json()) as { id: string };
    expect(
      app.db.query<{ added_by: string }, [string]>('SELECT added_by FROM grocery_items WHERE id = ?').get(id)!
        .added_by,
    ).toBe(pat.id);

    // A room outside her grants is closed with the scope refusal, not a stray 404.
    const missing = async (path: string) => {
      const res = await app.fetch(req(path, { token }));
      expect(`${path} → ${res.status}`).toBe(`${path} → 403`);
    };
    await missing('/api/m/calendar/state');

    // Taking the owlery grant away silences the token there on the next request.
    setGrants(app.db, pat.id, ['grocery']);
    await missing('/api/m/owlery/owls');
    expect((await app.fetch(req('/api/m/grocery/state', { token }))).status).toBe(200);
    app.db.close();
  });
});
