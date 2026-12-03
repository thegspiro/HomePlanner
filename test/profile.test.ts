import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { claimOwl, sendLetter } from '../server/modules/owlery/index.ts';
import { FAMILY, seedUsers, userId } from '../server/seed.ts';
import type { Letter, Mailbox, OutboxLetter, Person } from '../client/src/api.ts';
import { familySendState, formatBirthday } from '../client/src/screens/Family.tsx';
import { requestedRecipient } from '../client/src/screens/Owlery.tsx';
import { formatJoined, lettersBetween } from '../client/src/screens/Profile.tsx';

type App = ReturnType<typeof createApp>;
let tmp: string;

function freshApp(): App {
  return createApp(join(tmp, `${rid('profile-app')}.sqlite`));
}

function req(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function cookieFor(app: App, name: string): string {
  const raw = rid('testsid') + crypto.randomUUID().replaceAll('-', '');
  const at = new Date();
  app.db
    .query(
      'INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    )
    .run(
      sha256(raw),
      userId(name),
      at.toISOString(),
      new Date(at.getTime() + 60_000).toISOString(),
      'profile-test',
    );
  return `${COOKIE}=${raw}`;
}

function household() {
  const app = freshApp();
  seedUsers(app.db);
  return {
    app,
    cookies: Object.fromEntries(
      FAMILY.map((person) => [person.name, cookieFor(app, person.name)]),
    ) as Record<string, string>,
  };
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-profile-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('family profile privacy contracts', () => {
  test('/api/people supplies all six routable profiles with joined evidence', async () => {
    const { app, cookies } = household();
    const response = await app.fetch(req('/api/people', { cookie: cookies.Nora }));
    expect(response.status).toBe(200);
    const people = (await response.json()) as { slug: string; created_at: string }[];
    expect(people).toHaveLength(6);
    expect(new Set(people.map((person) => person.slug)).size).toBe(6);
    expect(people.every((person) => person.slug.length > 0)).toBe(true);
    expect(people.every((person) => !Number.isNaN(Date.parse(person.created_at)))).toBe(true);
  });

  test('/api/panel contains no profile or personal-letter fixture content', async () => {
    const { app } = household();
    const profileBlurb = 'PROFILE-BLURB-MUST-STAY-OFF-PANEL';
    const letterBody = 'PERSONAL-LETTER-MUST-STAY-OFF-PANEL';
    app.db.query('UPDATE users SET blurb = ? WHERE id = ?').run(profileBlurb, userId('Nora'));
    claimOwl(app.db, userId('Maya'), 2, 'Juniper');
    sendLetter(
      app.db,
      userId('Maya'),
      { audience: userId('Leo'), body_text: letterBody },
      new Date('2026-07-20T12:00:00Z'),
      120,
    );

    const response = await app.fetch(req('/api/panel'));
    expect(response.status).toBe(200);
    const serialized = JSON.stringify(await response.json());
    expect(serialized).not.toContain(profileBlurb);
    expect(serialized).not.toContain(letterBody);
  });

  test('chest and outbox filters expose no letter between two other people', async () => {
    const { app, cookies } = household();
    const thirdPartyBody = 'THIRD-PARTY-CORRESPONDENCE-FIXTURE';
    claimOwl(app.db, userId('Maya'), 1, 'Pippin');
    sendLetter(
      app.db,
      userId('Maya'),
      { audience: userId('Leo'), body_text: thirdPartyBody },
      new Date('2026-07-20T12:00:00Z'),
      120,
    );
    expect(
      app.db
        .query<{ n: number }, []>(
          'SELECT COUNT(*) AS n FROM owlery_letters WHERE body_text IS NOT NULL',
        )
        .get()!.n,
    ).toBeGreaterThan(0);

    const [chestResponse, outboxResponse] = await Promise.all([
      app.fetch(
        req(`/api/m/owlery/chest?with=${encodeURIComponent(userId('Maya'))}`, {
          cookie: cookies.Nora,
        }),
      ),
      app.fetch(
        req(`/api/m/owlery/outbox?to=${encodeURIComponent(userId('Leo'))}`, {
          cookie: cookies.Nora,
        }),
      ),
    ]);
    expect(chestResponse.status).toBe(200);
    expect(outboxResponse.status).toBe(200);
    expect(JSON.stringify(await chestResponse.json())).not.toContain(thirdPartyBody);
    expect(JSON.stringify(await outboxResponse.json())).not.toContain(thirdPartyBody);
  });

  test('profile correspondence narrows even an admin-readable chest to the viewer pair', () => {
    const viewer = userId('Alex');
    const subject = userId('Maya');
    const leo = userId('Leo');
    const received = [
      letter('from-maya', subject, viewer, '2026-07-22T12:00:00Z'),
      letter('third-party', subject, leo, '2026-07-23T12:00:00Z'),
    ];
    const sent = [
      {
        ...letter('to-maya', viewer, subject, '2026-07-24T12:00:00Z'),
        status: 'landed',
      },
    ] as OutboxLetter[];

    expect(lettersBetween(viewer, subject, received, sent).map((row) => row.letter.id)).toEqual([
      'to-maya',
      'from-maya',
    ]);
    expect(lettersBetween(viewer, viewer, received, sent)).toEqual([]);
  });

  test('card addressing accepts one real other person, never self, unknown, or everyone', () => {
    const me = profilePerson('me', 'Me');
    const leo = profilePerson('leo', 'Leo');
    const people = [me, leo];
    expect(requestedRecipient('?to=leo', people, me.id)).toBe(leo.id);
    expect(requestedRecipient('?to=me', people, me.id)).toBeNull();
    expect(requestedRecipient('?to=unknown', people, me.id)).toBeNull();
    expect(requestedRecipient('?to=everyone', people, me.id)).toBeNull();
  });

  test('send state hides self and never enables before successful mailbox truth', () => {
    const unclaimed = mailbox(null);
    const home = mailbox({ user_id: 'me', portrait: 2, name: 'Juniper' });
    const away = mailbox({ user_id: 'me', portrait: 2, name: 'Juniper' }, true);

    expect(familySendState('me', 'me', { kind: 'loading' })).toEqual({ kind: 'none' });
    expect(familySendState('me', 'leo', { kind: 'loading' })).toEqual({
      kind: 'disabled',
      label: 'The Owlery is opening…',
    });
    expect(familySendState('me', 'leo', { kind: 'failed' })).toEqual({
      kind: 'disabled',
      label: 'The Owlery could not open — try again soon',
    });
    expect(familySendState('me', 'leo', { kind: 'ready', mailbox: unclaimed })).toEqual({
      kind: 'send',
      label: '✉ Send a letter',
    });
    expect(familySendState('me', 'leo', { kind: 'ready', mailbox: home })).toEqual({
      kind: 'send',
      label: '✉ Send a letter',
    });
    expect(familySendState('me', 'leo', { kind: 'ready', mailbox: away })).toEqual({
      kind: 'disabled',
      label: 'Juniper is out carrying a letter — back soon',
    });
  });

  test('unknown dates stay honest and recorded dates use the family-facing format', () => {
    expect(formatBirthday(null)).toBe('—');
    expect(formatBirthday('2018-01-19')).toBe('19 January');
    expect(formatJoined(null)).toBe('—');
    expect(formatJoined('2024-06-12T10:00:00.000Z')).toBe('June 2024');
  });

  test("both family surfaces omit the redundant 'Signs in with' row and functional PIN branch", () => {
    const surfaces = [
      ['family cards', readFileSync(new URL('../client/src/screens/Family.tsx', import.meta.url), 'utf8')],
      ['family profile', readFileSync(new URL('../client/src/screens/Profile.tsx', import.meta.url), 'utf8')],
    ] as const;
    expect(surfaces).toHaveLength(2);
    for (const [, source] of surfaces) expect(source.length).toBeGreaterThan(0);

    const violations = surfaces.flatMap(([surface, source]) => [
      ...(source.includes('<dt>Signs in with</dt>') ? [`${surface}: definition row`] : []),
      ...(source.match(/auth_kind\s*===\s*['"]pin['"]/) ? [`${surface}: functional PIN branch`] : []),
    ]);
    expect(violations).toEqual([]);
  });
});

function letter(id: string, sender: string, audience: string, sent_at: string): Letter {
  return {
    id,
    sender,
    audience,
    body_text: id,
    ink: null,
    stamps: null,
    voice: null,
    carried_by: 'Juniper',
    sent_at,
    deliver_at: sent_at,
  };
}

function profilePerson(id: string, name: string): Person {
  return {
    id,
    name,
    username: `${name.toLowerCase()}.local`,
    glyph: '❧',
    role: 'member',
    auth_kind: 'password',
  };
}

function mailbox(owl: Mailbox['owl'], owl_away = false): Mailbox {
  return {
    owl,
    care: null,
    owl_away,
    flying_to: owl_away ? 'Leo' : null,
    flights_in: 0,
    sealed: [],
    broadcasts: [],
    chest_count: 0,
  };
}
