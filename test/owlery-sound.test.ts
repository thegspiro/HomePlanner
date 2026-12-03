import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import type { DB } from '../server/db.ts';
import { configureHomeAssistant, type HomeAssistantClient } from '../server/ha.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { claimOwl, sendLetter } from '../server/modules/owlery/index.ts';
import { owlFlightScript } from '../server/modules/owlery/sound.ts';
import { FAMILY, seedUsers, userId } from '../server/seed.ts';

const M = '/api/m/owlery';
let tmp: string;

type App = ReturnType<typeof createApp>;
type ServiceCall = Parameters<HomeAssistantClient['callService']>;
type ServiceResult = Awaited<ReturnType<HomeAssistantClient['callService']>>;

function freshApp(): App {
  return createApp(join(tmp, `${rid('owlery-app')}.sqlite`));
}

/** A browser-shaped request: same-origin, JSON body, and one cookie jar. */
function req(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; bearer?: string } = {},
): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const call = (app: App, path: string, init: Parameters<typeof req>[1] = {}) =>
  app.fetch(req(`${M}${path}`, init));

/**
 * Open a real cookie session without spending most of this route suite
 * hashing eight fixture secrets. Actor resolution still reads the real member
 * role and derives the registered module scopes.
 */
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
      'owlery-sound-test',
    );
  return `${COOKIE}=${raw}`;
}

function household() {
  const app = freshApp();
  seedUsers(app.db);
  return {
    app,
    cookies: Object.fromEntries(FAMILY.map((person) => [person.name, cookieFor(app, person.name)])),
  };
}

function rowCount(db: DB, table: string): number {
  return db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
}

function sendAuditCount(db: DB): number {
  return db
    .query<{ n: number }, []>(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'owlery.letter.send'",
    )
    .get()!.n;
}

function recordingHouse(
  implementation: (...args: ServiceCall) => Promise<ServiceResult> =
    async (): Promise<ServiceResult> => ({ ok: true }),
) {
  const calls: ServiceCall[] = [];
  let markCalled!: () => void;
  const called = new Promise<void>((resolve) => {
    markCalled = resolve;
  });
  const house = {
    callService: (...args: ServiceCall) => {
      calls.push(args);
      markCalled();
      return implementation(...args);
    },
  } as unknown as HomeAssistantClient;
  return { house, calls, called };
}

async function settleFireAndForget(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function withOwlSoundScript<T>(
  value: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  const previous = process.env.BURROW_OWL_SOUND_SCRIPT;
  if (value === undefined) delete process.env.BURROW_OWL_SOUND_SCRIPT;
  else process.env.BURROW_OWL_SOUND_SCRIPT = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.BURROW_OWL_SOUND_SCRIPT;
    else process.env.BURROW_OWL_SOUND_SCRIPT = previous;
  }
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-owlery-sound-test-'));
});

afterEach(() => {
  configureHomeAssistant(null);
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('owl flight sound configuration', () => {
  test('only a trimmed, lower-case script entity enables the doorbell', () => {
    const previous = process.env.BURROW_OWL_SOUND_SCRIPT;
    const invalid = [
      undefined,
      '',
      '   ',
      'owl_flight',
      'light.starter_kitchen',
      'script.Bad-Name',
    ] as const;
    expect(invalid.length).toBeGreaterThan(0);
    try {
      for (const value of invalid) {
        if (value === undefined) delete process.env.BURROW_OWL_SOUND_SCRIPT;
        else process.env.BURROW_OWL_SOUND_SCRIPT = value;
        expect(owlFlightScript()).toBeNull();
      }

      process.env.BURROW_OWL_SOUND_SCRIPT = '  script.owl_flight  ';
      expect(owlFlightScript()).toBe('script.owl_flight');
    } finally {
      if (previous === undefined) delete process.env.BURROW_OWL_SOUND_SCRIPT;
      else process.env.BURROW_OWL_SOUND_SCRIPT = previous;
    }
  });
});

describe('the Owlery letter route rings the house best-effort', () => {
  test('dormant configuration sends the letter without calling the house', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    const fake = recordingHouse();
    configureHomeAssistant(fake.house);
    try {
      await withOwlSoundScript(undefined, async () => {
        const response = await call(app, '/letters', {
          method: 'POST',
          cookie: cookies.Leo,
          body: { audience: userId('Maya'), body_text: 'quiet flight' },
        });
        expect(response.status).toBe(200);
        expect(rowCount(app.db, 'owlery_letters')).toBe(1);
        await settleFireAndForget();
        expect(fake.calls).toHaveLength(0);
      });
    } finally {
      await settleFireAndForget();
      app.db.close();
    }
  });

  test('a configured flight rings exactly once with the sender-scoped actor key', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    const fake = recordingHouse();
    configureHomeAssistant(fake.house);
    try {
      await withOwlSoundScript('script.owl_flight', async () => {
        const response = await call(app, '/letters', {
          method: 'POST',
          cookie: cookies.Leo,
          body: { audience: userId('Maya'), body_text: 'ring the rafters' },
        });
        expect(response.status).toBe(200);
        await fake.called;
        await settleFireAndForget();
        expect(fake.calls).toEqual([
          [`owl:${leo}`, 'script.owl_flight', 'script', 'turn_on', { momentary: true }],
        ]);
      });
    } finally {
      await settleFireAndForget();
      app.db.close();
    }
  });

  test('a slow house remains pending after the letter response resolves', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    const order: string[] = [];
    let resolveHouse!: (value: ServiceResult) => void;
    let houseResolved = false;
    const deferred = new Promise<ServiceResult>((resolve) => {
      resolveHouse = (value) => {
        houseResolved = true;
        order.push('house resolved');
        resolve(value);
      };
    });
    const fake = recordingHouse(() => deferred);
    configureHomeAssistant(fake.house);
    try {
      await withOwlSoundScript('script.owl_flight', async () => {
        const response = await call(app, '/letters', {
          method: 'POST',
          cookie: cookies.Leo,
          body: { audience: userId('Maya'), body_text: 'do not wait for the house' },
        }).then((value) => {
          order.push('response resolved');
          return value;
        });

        expect(response.status).toBe(200);
        expect(houseResolved).toBe(false);
        expect(order).toEqual(['response resolved']);
        await fake.called;
        expect(fake.calls).toHaveLength(1);
        expect(houseResolved).toBe(false);
      });
    } finally {
      resolveHouse({ ok: true });
      await settleFireAndForget();
      expect(order).toEqual(['response resolved', 'house resolved']);
      app.db.close();
    }
  });

  test('a throwing house cannot change the committed letter or its response', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    const fake = recordingHouse(async () => {
      throw new Error('fixture house refused the ring');
    });
    configureHomeAssistant(fake.house);
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await withOwlSoundScript('script.owl_flight', async () => {
        const response = await call(app, '/letters', {
          method: 'POST',
          cookie: cookies.Leo,
          body: { audience: userId('Maya'), body_text: 'the letter still belongs to us' },
        });
        expect(response.status).toBe(200);
        const body = await response.json() as { id: string };
        expect(Object.keys(body)).toEqual(['id']);
        expect(body.id.length).toBeGreaterThan(0);
        await fake.called;
        await settleFireAndForget();
        expect(fake.calls).toHaveLength(1);
        expect(
          app.db.query('SELECT 1 FROM owlery_letters WHERE id = ?').get(body.id),
        ).toBeDefined();
        expect(rowCount(app.db, 'owlery_letters')).toBe(1);
        expect(sendAuditCount(app.db)).toBe(1);
        expect(error).toHaveBeenCalledTimes(1);
        expect(error.mock.calls).toEqual([['Owl flight sound failed']]);
      });
    } finally {
      await settleFireAndForget();
      error.mockRestore();
      app.db.close();
    }
  });

  test('a Home Assistant refusal is a quiet best-effort outcome', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    const fake = recordingHouse(async () => ({
      ok: false,
      reason: 'actor_budget',
      message: 'Let’s give the house a moment.',
      retryAfterMs: 1_000,
    }));
    configureHomeAssistant(fake.house);
    const error = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await withOwlSoundScript('script.owl_flight', async () => {
        const response = await call(app, '/letters', {
          method: 'POST',
          cookie: cookies.Leo,
          body: { audience: userId('Maya'), body_text: 'one attempt is enough' },
        });
        expect(response.status).toBe(200);
        await fake.called;
        await settleFireAndForget();
        expect(fake.calls).toHaveLength(1);
        expect(rowCount(app.db, 'owlery_letters')).toBe(1);
        expect(sendAuditCount(app.db)).toBe(1);
        expect(error).toHaveBeenCalledTimes(0);
      });
    } finally {
      await settleFireAndForget();
      error.mockRestore();
      app.db.close();
    }
  });

  test('without a configured house the letter sends and no stale fake rings', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    const fake = recordingHouse();
    configureHomeAssistant(fake.house);
    configureHomeAssistant(null);
    const hadUrl = process.env.BURROW_HASS_URL;
    const hadToken = process.env.BURROW_HASS_TOKEN;
    delete process.env.BURROW_HASS_URL;
    delete process.env.BURROW_HASS_TOKEN;
    try {
      await withOwlSoundScript('script.owl_flight', async () => {
        const response = await call(app, '/letters', {
          method: 'POST',
          cookie: cookies.Leo,
          body: { audience: userId('Maya'), body_text: 'the house is asleep' },
        });
        expect(response.status).toBe(200);
        await settleFireAndForget();
        expect(fake.calls).toHaveLength(0);
        expect(rowCount(app.db, 'owlery_letters')).toBe(1);
      });
    } finally {
      if (hadUrl === undefined) delete process.env.BURROW_HASS_URL;
      else process.env.BURROW_HASS_URL = hadUrl;
      if (hadToken === undefined) delete process.env.BURROW_HASS_TOKEN;
      else process.env.BURROW_HASS_TOKEN = hadToken;
      await settleFireAndForget();
      app.db.close();
    }
  });

  test('an away owl refusal never audits a send or rings the house', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    sendLetter(
      app.db,
      leo,
      { audience: userId('Maya'), body_text: 'already in flight' },
      new Date(),
      600,
    );
    const fake = recordingHouse();
    configureHomeAssistant(fake.house);
    try {
      await withOwlSoundScript('script.owl_flight', async () => {
        const response = await call(app, '/letters', {
          method: 'POST',
          cookie: cookies.Leo,
          body: { audience: userId('Nora'), body_text: 'must wait for Athena' },
        });
        expect(response.status).toBe(400);
        await settleFireAndForget();
        expect(fake.calls).toHaveLength(0);
        expect(rowCount(app.db, 'owlery_letters')).toBe(1);
        expect(sendAuditCount(app.db)).toBe(0);
      });
    } finally {
      await settleFireAndForget();
      app.db.close();
    }
  });

  test('an invalid empty letter never audits a send or rings the house', async () => {
    const { app, cookies } = household();
    const leo = userId('Leo');
    claimOwl(app.db, leo, 1, 'Athena');
    const fake = recordingHouse();
    configureHomeAssistant(fake.house);
    try {
      await withOwlSoundScript('script.owl_flight', async () => {
        const response = await call(app, '/letters', {
          method: 'POST',
          cookie: cookies.Leo,
          body: { audience: userId('Maya') },
        });
        expect(response.status).toBe(400);
        await settleFireAndForget();
        expect(fake.calls).toHaveLength(0);
        expect(rowCount(app.db, 'owlery_letters')).toBe(0);
        expect(sendAuditCount(app.db)).toBe(0);
      });
    } finally {
      await settleFireAndForget();
      app.db.close();
    }
  });
});
