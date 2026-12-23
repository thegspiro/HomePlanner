import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import {
  AI_PROVIDERS,
  HOUSE_STYLE,
  aiImageUsage,
  requestImage,
  requestQuestions,
  requestStructured,
  resetAiFetch,
  resetAiProviders,
  setAiFetch,
  setAiProviders,
  type AiFetch,
  type AiProvider,
} from '../server/ai.ts';
import { COOKIE, type Actor } from '../server/auth.ts';
import { audit } from '../server/audit.ts';
import { openDb, type DB } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { getMedia } from '../server/media.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  saveNote,
  upsertDeck,
} from '../server/modules/scriptorium/index.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const actor: Actor = {
  kind: 'agent',
  id: 'illuminator-test',
  name: 'Illuminator Test',
  scopes: ['*'],
};

const otherActor: Actor = {
  kind: 'agent',
  id: 'another-painter',
  name: 'Another Painter',
  scopes: ['*'],
};

const ORIGINAL_KEYS = {
  BURROW_GEMINI_KEY: process.env.BURROW_GEMINI_KEY,
  BURROW_OPENAI_KEY: process.env.BURROW_OPENAI_KEY,
  BURROW_ANTHROPIC_KEY: process.env.BURROW_ANTHROPIC_KEY,
};

let tmp: string;

function freshDb(): DB {
  return openDb(join(tmp, `${rid('ai')}.sqlite`), allMigrations());
}

type App = ReturnType<typeof createApp>;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('ai-app')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function cookieFor(app: App, name: string): string {
  const raw = `${rid('ai-session')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      sha256(raw),
      userId(name),
      new Date().toISOString(),
      new Date(Date.now() + 86_400_000).toISOString(),
      'illuminator-route-test',
    );
  return `${COOKIE}=${raw}`;
}

function routeRequest(
  path: string,
  init: { method?: string; body?: unknown; cookie: string },
): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
    cookie: init.cookie,
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`http://burrow.local/api/m/scriptorium${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function restoreKeys(): void {
  for (const [key, value] of Object.entries(ORIGINAL_KEYS)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function capturedFake(
  response: (url: string, init: RequestInit) => Response | Promise<Response>,
): { calls: { url: string; init: RequestInit }[]; fetch: AiFetch } {
  const calls: { url: string; init: RequestInit }[] = [];
  return {
    calls,
    fetch: async (input, init = {}) => {
      const url = String(input);
      calls.push({ url, init });
      return response(url, init);
    },
  };
}

function imageResponse(): Response {
  return Response.json({
    candidates: [
      {
        content: {
          parts: [
            { text: 'painted' },
            { inlineData: { mimeType: 'image/png', data: PNG.toString('base64') } },
          ],
        },
      },
    ],
  });
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-ai-test-'));
});

afterEach(() => {
  resetAiFetch();
  resetAiProviders();
  restoreKeys();
});

afterAll(() => {
  restoreKeys();
  rmSync(tmp, { recursive: true, force: true });
});

describe('AI provider registry', () => {
  test('Google request shape uses the house wrapper by default and returns real PNG bytes', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    const fake = capturedFake(() => imageResponse());
    setAiFetch(fake.fetch);

    const db = freshDb();
    const outcome = await requestImage(db, actor, {
      model: 'nano-banana-2',
      prompt: 'the empty tomb at dawn',
    });

    expect(outcome).toEqual({
      kind: 'ok',
      bytes: new Uint8Array(PNG),
      mimeType: 'image/png',
    });
    expect(Buffer.from(outcome.kind === 'ok' ? outcome.bytes : []).subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-2.1:generateContent',
    );
    expect(new Headers(fake.calls[0]!.init.headers)).toEqual(
      new Headers({
        'content-type': 'application/json',
        'x-goog-api-key': 'gemini-test-key',
      }),
    );
    expect(JSON.parse(String(fake.calls[0]!.init.body))).toEqual({
      contents: [{ parts: [{ text: `${HOUSE_STYLE}the empty tomb at dawn` }] }],
      generationConfig: { responseModalities: ['IMAGE'] },
    });
  });

  test('raw Google requests omit the house wrapper', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    const fake = capturedFake(() => imageResponse());
    setAiFetch(fake.fetch);

    const outcome = await requestImage(freshDb(), actor, {
      model: 'nano-banana-2',
      prompt: 'charcoal study',
      raw: true,
    });

    expect(outcome.kind).toBe('ok');
    expect(JSON.parse(String(fake.calls[0]!.init.body))).toEqual({
      contents: [{ parts: [{ text: 'charcoal study' }] }],
      generationConfig: { responseModalities: ['IMAGE'] },
    });
  });

  test('OpenAI request shape is exact and does not send input_fidelity', async () => {
    process.env.BURROW_OPENAI_KEY = 'openai-test-key';
    const fake = capturedFake(() =>
      Response.json({ data: [{ b64_json: PNG.toString('base64') }] }),
    );
    setAiFetch(fake.fetch);

    const outcome = await requestImage(freshDb(), actor, {
      model: 'gpt-image-2.6-sunburst',
      prompt: 'David before Goliath',
      raw: true,
    });

    expect(outcome.kind).toBe('ok');
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url).toBe('https://api.openai.com/v1/images/generations');
    expect(new Headers(fake.calls[0]!.init.headers)).toEqual(
      new Headers({
        authorization: 'Bearer openai-test-key',
        'content-type': 'application/json',
      }),
    );
    const body = JSON.parse(String(fake.calls[0]!.init.body));
    expect(body).toEqual({
      model: 'gpt-image-2.6-sunburst',
      prompt: 'David before Goliath',
      size: '1024x1024',
    });
    expect(body).not.toHaveProperty('input_fidelity');
  });

  test('Anthropic request shape uses the JSON schema and parses questions', async () => {
    process.env.BURROW_ANTHROPIC_KEY = 'anthropic-test-key';
    const questions = [
      { prompt: 'What replaces anxiety?', answer: 'Prayer and thanksgiving.' },
    ];
    const fake = capturedFake(() =>
      Response.json({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify({ questions }) }],
      }),
    );
    setAiFetch(fake.fetch);

    const outcome = await requestQuestions(freshDb(), actor, {
      prompt: 'Write one question about Philippians 4:6.',
    });

    expect(outcome).toEqual({ kind: 'ok', questions });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(new Headers(fake.calls[0]!.init.headers)).toEqual(
      new Headers({
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
        'x-api-key': 'anthropic-test-key',
      }),
    );
    const body = JSON.parse(String(fake.calls[0]!.init.body));
    expect(body).toEqual({
      model: 'claude-opus-5-6',
      max_tokens: 16000,
      output_config: {
        effort: 'medium',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: {
              questions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    prompt: { type: 'string' },
                    answer: { type: 'string' },
                  },
                  required: ['prompt', 'answer'],
                  additionalProperties: false,
                },
              },
            },
            required: ['questions'],
            additionalProperties: false,
          },
        },
      },
      messages: [
        {
          role: 'user',
          content: 'Write one question about Philippians 4:6.',
        },
      ],
    });
  });

  test('the provider registry itself is injectable', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    const original = AI_PROVIDERS['nano-banana-2']!;
    const injected: AiProvider = {
      ...original,
      url: 'https://provider.test/image',
    };
    setAiProviders({ ...AI_PROVIDERS, 'nano-banana-2': injected });
    const fake = capturedFake(() => imageResponse());
    setAiFetch(fake.fetch);

    expect(
      (
        await requestImage(freshDb(), actor, {
          model: 'nano-banana-2',
          prompt: 'registry probe',
        })
      ).kind,
    ).toBe('ok');
    expect(fake.calls[0]!.url).toBe('https://provider.test/image');
  });

  test('invalid nonempty base64 is a failed response, never an empty successful image', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    const fake = capturedFake(() =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { mimeType: 'image/png', data: '@@@' } }],
            },
          },
        ],
      }),
    );
    setAiFetch(fake.fetch);

    const outcome = await requestImage(freshDb(), actor, {
      model: 'nano-banana-2',
      prompt: 'invalid bytes probe',
      raw: true,
    });

    expect(outcome).toEqual({ kind: 'failed', reason: 'response' });
    expect(fake.calls).toHaveLength(1);
  });

  test('valid base64 that is not an image fails without consuming the cap', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    const fake = capturedFake(() =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'image/png',
                    data: Buffer.from('this is not an image').toString('base64'),
                  },
                },
              ],
            },
          },
        ],
      }),
    );
    setAiFetch(fake.fetch);
    const db = freshDb();

    const outcome = await requestImage(db, actor, {
      model: 'nano-banana-2',
      prompt: 'magic-byte probe',
      raw: true,
    });

    expect(outcome).toEqual({ kind: 'failed', reason: 'response' });
    expect(fake.calls).toHaveLength(1);
    expect(aiImageUsage(db, actor).spent).toBe(0);
    expect(
      db
        .query<{ action: string }, []>('SELECT action FROM audit_log ORDER BY id')
        .all(),
    ).toEqual([{ action: 'ai.image.fail' }]);
  });

  test('a Google safety block with no inline image is a failed response', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    const fake = capturedFake(() =>
      Response.json({ promptFeedback: { blockReason: 'SAFETY' } }),
    );
    setAiFetch(fake.fetch);
    const db = freshDb();

    const outcome = await requestImage(db, actor, {
      model: 'nano-banana-2',
      prompt: 'blocked response probe',
      raw: true,
    });

    expect(outcome).toEqual({ kind: 'failed', reason: 'response' });
    expect(fake.calls).toHaveLength(1);
    expect(
      db
        .query<{ action: string }, []>('SELECT action FROM audit_log ORDER BY id')
        .all(),
    ).toEqual([{ action: 'ai.image.fail' }]);
  });
});

describe('AI outcomes, billing boundary, and audit', () => {
  test('missing keys are unavailable without calling a provider and every attempt is audited', async () => {
    delete process.env.BURROW_GEMINI_KEY;
    delete process.env.BURROW_ANTHROPIC_KEY;
    const fake = capturedFake(() => {
      throw new Error('provider must not be called');
    });
    setAiFetch(fake.fetch);
    const db = freshDb();

    const image = await requestImage(db, actor, {
      model: 'nano-banana-2',
      prompt: 'missing paint',
    });
    const questions = await requestQuestions(db, actor, { prompt: 'missing ink' });

    expect(image).toEqual({ kind: 'unavailable', reason: 'key' });
    expect(questions).toEqual({ kind: 'unavailable', reason: 'key' });
    expect(fake.calls).toHaveLength(0);
    expect(
      db
        .query<{ action: string }, []>('SELECT action FROM audit_log ORDER BY id')
        .all()
        .map((row) => row.action),
    ).toEqual(['ai.image.fail', 'ai.questions.fail']);
  });

  test('a missing key is unavailable even when the image cap is zero', async () => {
    delete process.env.BURROW_GEMINI_KEY;
    const fake = capturedFake(() => {
      throw new Error('provider must not be called');
    });
    setAiFetch(fake.fetch);
    const db = freshDb();
    db.query('UPDATE ai_settings SET value = ? WHERE key = ?').run(
      '0',
      'image_daily_cap',
    );

    const outcome = await requestImage(db, actor, {
      model: 'nano-banana-2',
      prompt: 'missing key before cap',
    });

    expect(outcome).toEqual({ kind: 'unavailable', reason: 'key' });
    expect(fake.calls).toHaveLength(0);
    expect(
      db
        .query<{ action: string }, []>('SELECT action FROM audit_log ORDER BY id')
        .all(),
    ).toEqual([{ action: 'ai.image.fail' }]);
  });

  test('an interim picture from the model\'s thinking is never the answer', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    const picture = { mimeType: 'image/png', data: PNG.toString('base64') };
    const answer = (parts: unknown[]) => () => Response.json({ candidates: [{ content: { parts } }] });
    const interim = { thought: true, inlineData: { ...picture, data: 'AAAA' } };

    setAiFetch(capturedFake(answer([interim, { inlineData: picture }])).fetch);
    const ok = await requestImage(freshDb(), actor, { model: 'nano-banana-2', prompt: 'a lamp' });
    expect(ok).toEqual({ kind: 'ok', bytes: new Uint8Array(PNG), mimeType: 'image/png' });

    setAiFetch(capturedFake(answer([interim])).fetch);
    const none = await requestImage(freshDb(), actor, { model: 'nano-banana-2', prompt: 'a lamp' });
    expect(none).toEqual({ kind: 'failed', reason: 'response' });
  });

  test.each([
    ['max_tokens', 'Anthropic answer was cut off at the token limit'],
    ['schema_enforcement_failed', 'Anthropic answer did not match the schema'],
  ])('a Claude answer stopped by %s is failed, and the audit says why', async (stop_reason, reason) => {
    process.env.BURROW_ANTHROPIC_KEY = 'anthropic-test-key';
    // Even a body that parses is not used: Claude did not finish it.
    const text = JSON.stringify({ questions: [{ prompt: 'Who?', answer: 'God.' }] });
    const fake = capturedFake(() => Response.json({ stop_reason, content: [{ type: 'text', text }] }));
    setAiFetch(fake.fetch);
    const db = freshDb();

    expect(await requestQuestions(db, actor, { prompt: 'q' })).toEqual({ kind: 'failed', reason: 'response' });
    expect(await requestStructured(db, actor, { prompt: 's', schema: {}, action: 'ai.probe' })).toEqual({ kind: 'failed', reason: 'response' });
    expect(fake.calls).toHaveLength(2);
    const reasons = db
      .query<{ reason: string }, []>("SELECT json_extract(meta, '$.reason') AS reason FROM audit_log WHERE action IN ('ai.questions.fail', 'ai.probe.fail')")
      .all();
    expect(reasons).toEqual([{ reason }, { reason }]);
  });

  test('Claude refusal is unavailable, is not retried, and is audited once', async () => {
    process.env.BURROW_ANTHROPIC_KEY = 'anthropic-test-key';
    const fake = capturedFake(() =>
      Response.json({
        stop_reason: 'refusal',
        content: [{ type: 'text', text: 'No.' }],
      }),
    );
    setAiFetch(fake.fetch);
    const db = freshDb();

    const outcome = await requestQuestions(db, actor, { prompt: 'refusal probe' });

    expect(outcome).toEqual({ kind: 'unavailable', reason: 'refusal' });
    expect(fake.calls).toHaveLength(1);
    expect(
      db
        .query<{ action: string }, []>('SELECT action FROM audit_log ORDER BY id')
        .all(),
    ).toEqual([{ action: 'ai.questions.fail' }]);
  });

  test('provider failures make exactly one call and expose no raw provider body', async () => {
    process.env.BURROW_OPENAI_KEY = 'openai-test-key';
    const fake = capturedFake(
      () => new Response('sensitive provider detail', { status: 500 }),
    );
    setAiFetch(fake.fetch);
    const db = freshDb();

    const outcome = await requestImage(db, actor, {
      model: 'gpt-image-2.6-sunburst',
      prompt: 'one billed attempt',
    });

    expect(outcome).toEqual({ kind: 'failed', reason: 'provider' });
    expect(JSON.stringify(outcome)).not.toContain('sensitive provider detail');
    expect(fake.calls).toHaveLength(1);
    const row = db
      .query<{ action: string; meta: string }, []>(
        'SELECT action, meta FROM audit_log ORDER BY id DESC LIMIT 1',
      )
      .get()!;
    expect(row.action).toBe('ai.image.fail');
    expect(JSON.parse(row.meta)).toEqual(
      expect.objectContaining({
        model: 'gpt-image-2.6-sunburst',
        prompt: 'one billed attempt',
        raw: false,
      }),
    );
  });

  test('only this actor’s ai.image.ok rows on the family day consume the cap', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    const fake = capturedFake(() => imageResponse());
    setAiFetch(fake.fetch);
    const db = freshDb();

    for (let i = 0; i < 18; i++) {
      audit(db, actor, 'ai.image.ok', null, {
        model: 'nano-banana-2',
        prompt: `prior ${i}`,
        raw: false,
      });
    }
    audit(db, actor, 'ai.image.fail', null, {
      model: 'nano-banana-2',
      prompt: 'failed does not count',
      raw: false,
    });
    audit(db, otherActor, 'ai.image.ok', null, {
      model: 'nano-banana-2',
      prompt: 'another actor does not count',
      raw: false,
    });
    db.query(
      `INSERT INTO audit_log (at, actor, action, target, meta)
       VALUES ('2020-01-01T12:00:00.000Z', 'agent:illuminator-test', 'ai.image.ok', NULL, '{}')`,
    ).run();

    expect(aiImageUsage(db, actor)).toEqual({ spent: 18, cap: 20, remaining: 2 });
    expect(
      (
        await requestImage(db, actor, {
          model: 'nano-banana-2',
          prompt: 'nineteenth',
        })
      ).kind,
    ).toBe('ok');
    expect(aiImageUsage(db, actor).spent).toBe(19);
    expect(
      (
        await requestImage(db, actor, {
          model: 'nano-banana-2',
          prompt: 'twentieth',
        })
      ).kind,
    ).toBe('ok');
    expect(aiImageUsage(db, actor).spent).toBe(20);

    const capped = await requestImage(db, actor, {
      model: 'nano-banana-2',
      prompt: 'twenty-first',
    });
    expect(capped).toEqual({ kind: 'failed', reason: 'cap' });
    expect(fake.calls).toHaveLength(2);
    expect(aiImageUsage(db, actor)).toEqual({ spent: 20, cap: 20, remaining: 0 });
    expect(
      db
        .query<{ action: string }, []>(
          "SELECT action FROM audit_log WHERE meta LIKE '%twenty-first%'",
        )
        .get(),
    ).toEqual({ action: 'ai.image.fail' });
  });

  test('a failed generation does not consume the cap', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    let fail = true;
    const fake = capturedFake(() => {
      if (fail) return new Response('no image', { status: 502 });
      return imageResponse();
    });
    setAiFetch(fake.fetch);
    const db = freshDb();

    expect(
      (
        await requestImage(db, actor, {
          model: 'nano-banana-2',
          prompt: 'first try',
        })
      ).kind,
    ).toBe('failed');
    expect(aiImageUsage(db, actor).spent).toBe(0);

    fail = false;
    expect(
      (
        await requestImage(db, actor, {
          model: 'nano-banana-2',
          prompt: 'second explicit try',
        })
      ).kind,
    ).toBe('ok');
    expect(aiImageUsage(db, actor).spent).toBe(1);
    expect(fake.calls).toHaveLength(2);
  });

  test('the per-actor cap is a hard boundary for concurrent image requests', async () => {
    process.env.BURROW_GEMINI_KEY = 'gemini-test-key';
    let releaseProvider!: () => void;
    let markProviderEntered!: () => void;
    const providerGate = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const providerEntered = new Promise<void>((resolve) => {
      markProviderEntered = resolve;
    });
    const fake = capturedFake(async () => {
      markProviderEntered();
      await providerGate;
      return imageResponse();
    });
    setAiFetch(fake.fetch);
    const db = freshDb();
    db.query('UPDATE ai_settings SET value = ? WHERE key = ?').run(
      '1',
      'image_daily_cap',
    );

    const pending = [
      requestImage(db, actor, {
        model: 'nano-banana-2',
        prompt: 'concurrent first',
      }),
      requestImage(db, actor, {
        model: 'nano-banana-2',
        prompt: 'concurrent second',
      }),
    ];
    await providerEntered;
    releaseProvider();
    const outcomes = await Promise.all(pending);

    expect(fake.calls).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.kind === 'ok')).toHaveLength(1);
    expect(outcomes.filter(
      (outcome) => outcome.kind === 'failed' && outcome.reason === 'cap',
    )).toHaveLength(1);
    expect(aiImageUsage(db, actor)).toEqual({ spent: 1, cap: 1, remaining: 0 });
    expect(
      db
        .query<{ action: string }, []>('SELECT action FROM audit_log ORDER BY id')
        .all()
        .map((row) => row.action),
    ).toEqual(['ai.image.ok', 'ai.image.fail']);
  });
});

describe('Illuminator routes', () => {
  const ROUTE_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const ROUTE_PNG_ID =
    'c414cd0e204de974f73753c7e28d7638e7b3691bb8b1a2bab6b25bb7fed7ce77';

  function routeImageResponse(): Response {
    return Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: 'image/png',
                  data: ROUTE_PNG.toString('base64'),
                },
              },
            ],
          },
        },
      ],
    });
  }

  test('both routes reject a member session before provider or status work', async () => {
    process.env.BURROW_GEMINI_KEY = 'member-must-never-see-this';
    const fake = capturedFake(() => routeImageResponse());
    setAiFetch(fake.fetch);
    const app = freshApp();
    const member = cookieFor(app, 'Nora');

    const illustrate = await app.fetch(
      routeRequest('/illustrate', {
        method: 'POST',
        cookie: member,
        body: {
          prompt: 'the empty tomb',
          model: 'nano-banana-2',
          raw: false,
        },
      }),
    );
    const status = await app.fetch(
      routeRequest('/ai-status', { cookie: member }),
    );

    expect(illustrate.status).toBe(403);
    expect(status.status).toBe(403);
    expect(fake.calls).toHaveLength(0);
  });

  test('an admin generation stores real PNG bytes, dedupes, and preserves the existing AI audit', async () => {
    process.env.BURROW_GEMINI_KEY = 'route-gemini-key';
    const fake = capturedFake(() => routeImageResponse());
    setAiFetch(fake.fetch);
    const app = freshApp();
    const admin = cookieFor(app, 'Alex');
    const body = {
      prompt: 'gold leaf around the empty tomb',
      model: 'nano-banana-2',
      raw: true,
    };

    const first = await app.fetch(
      routeRequest('/illustrate', {
        method: 'POST',
        cookie: admin,
        body,
      }),
    );
    const second = await app.fetch(
      routeRequest('/illustrate', {
        method: 'POST',
        cookie: admin,
        body,
      }),
    );

    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ media_id: ROUTE_PNG_ID });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ media_id: ROUTE_PNG_ID });
    expect(fake.calls).toHaveLength(2);
    expect(JSON.parse(String(fake.calls[0]!.init.body))).toEqual({
      contents: [{ parts: [{ text: body.prompt }] }],
      generationConfig: { responseModalities: ['IMAGE'] },
    });
    expect(
      app.db
        .query<{
          id: string;
          kind: string;
          mime: string;
          bytes: number;
        }, []>('SELECT id, kind, mime, bytes FROM media')
        .all(),
    ).toEqual([
      {
        id: ROUTE_PNG_ID,
        kind: 'image',
        mime: 'image/png',
        bytes: ROUTE_PNG.byteLength,
      },
    ]);
    expect(getMedia(app.db, ROUTE_PNG_ID).bytes.equals(ROUTE_PNG)).toBe(true);

    const auditRows = app.db
      .query<{ action: string; target: string | null; meta: string }, []>(
        `SELECT action, target, meta
           FROM audit_log
          WHERE action IN ('ai.image.ok', 'scriptorium.illustrate')
          ORDER BY id`,
      )
      .all();
    expect(auditRows.map((row) => row.action)).toEqual([
      'ai.image.ok',
      'scriptorium.illustrate',
      'ai.image.ok',
      'scriptorium.illustrate',
    ]);
    expect(auditRows.filter((row) => row.action === 'ai.image.ok')).toHaveLength(2);
    for (const row of auditRows.filter((entry) => entry.action === 'ai.image.ok')) {
      expect(JSON.parse(row.meta)).toEqual(
        expect.objectContaining({
          prompt: body.prompt,
          model: body.model,
          raw: body.raw,
        }),
      );
    }
    for (const row of auditRows.filter(
      (entry) => entry.action === 'scriptorium.illustrate',
    )) {
      expect(row.target).toBe(ROUTE_PNG_ID);
    }
  });

  test("ISC-722: /illustrate reads the retired gpt-image-2 as gpt-image-2.6-sunburst", async () => {
    process.env.BURROW_OPENAI_KEY = "alias-openai-key";
    const fake = capturedFake(() => Response.json({ data: [{ b64_json: ROUTE_PNG.toString("base64") }] }));
    setAiFetch(fake.fetch);
    const app = freshApp();
    const admin = cookieFor(app, "Alex");

    const response = await app.fetch(
      routeRequest("/illustrate", {
        method: "POST",
        cookie: admin,
        body: { prompt: "a lamp unto my feet", model: "gpt-image-2", raw: true },
      }),
    );

    expect(response.status).toBe(200);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url).toBe("https://api.openai.com/v1/images/generations");
    expect(JSON.parse(String(fake.calls[0]!.init.body)).model).toBe("gpt-image-2.6-sunburst");
  });

  test('illustrate validates prompt, model, and raw before making a provider call', async () => {
    process.env.BURROW_GEMINI_KEY = 'validation-key';
    const fake = capturedFake(() => routeImageResponse());
    setAiFetch(fake.fetch);
    const app = freshApp();
    const admin = cookieFor(app, 'Alex');
    const invalid = [
      { prompt: '   ', model: 'nano-banana-2' },
      { prompt: 'a real prompt', model: 'not-a-model' },
      { prompt: 'a real prompt', model: 'gpt-image-2.6-sunburst', raw: 'yes' },
    ];

    for (const body of invalid) {
      const response = await app.fetch(
        routeRequest('/illustrate', {
          method: 'POST',
          cookie: admin,
          body,
        }),
      );
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe('bad_request');
    }
    expect(fake.calls).toHaveLength(0);
    expect(
      app.db
        .query<{ n: number }, []>(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'ai.image.%'",
        )
        .get()!.n,
    ).toBe(0);
  });

  test('ai-status returns availability booleans and usage without leaking env values', async () => {
    process.env.BURROW_GEMINI_KEY = 'status-gemini-secret';
    process.env.BURROW_OPENAI_KEY = 'status-openai-secret';
    process.env.BURROW_ANTHROPIC_KEY = 'status-anthropic-secret';
    const app = freshApp();
    const admin = cookieFor(app, 'Sam');

    const response = await app.fetch(
      routeRequest('/ai-status', { cookie: admin }),
    );
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toEqual({
      models: {
        'nano-banana-2': true,
        'gpt-image-2.6-sunburst': true,
      },
      remaining_today: 20,
      cap: 20,
    });
    expect(text).not.toContain(process.env.BURROW_GEMINI_KEY!);
    expect(text).not.toContain(process.env.BURROW_OPENAI_KEY!);
    expect(text).not.toContain(process.env.BURROW_ANTHROPIC_KEY!);
  });

  test('non-ok outcomes expose only unavailable, cap, or failed', async () => {
    const app = freshApp();
    const admin = cookieFor(app, 'Alex');

    delete process.env.BURROW_GEMINI_KEY;
    const unavailable = await app.fetch(
      routeRequest('/illustrate', {
        method: 'POST',
        cookie: admin,
        body: {
          prompt: 'paint unavailable',
          model: 'nano-banana-2',
        },
      }),
    );
    expect(unavailable.status).toBe(200);
    expect(await unavailable.json()).toEqual({ outcome: 'unavailable' });

    process.env.BURROW_GEMINI_KEY = 'cap-key-must-not-leak';
    app.db
      .query('UPDATE ai_settings SET value = ? WHERE key = ?')
      .run('0', 'image_daily_cap');
    const capped = await app.fetch(
      routeRequest('/illustrate', {
        method: 'POST',
        cookie: admin,
        body: {
          prompt: 'paint past cap',
          model: 'nano-banana-2',
        },
      }),
    );
    expect(capped.status).toBe(200);
    expect(await capped.json()).toEqual({ outcome: 'cap' });

    app.db
      .query('UPDATE ai_settings SET value = ? WHERE key = ?')
      .run('20', 'image_daily_cap');
    const providerDetail = 'provider-internal-detail-must-not-leak';
    const fake = capturedFake(
      () => new Response(providerDetail, { status: 500 }),
    );
    setAiFetch(fake.fetch);
    const failed = await app.fetch(
      routeRequest('/illustrate', {
        method: 'POST',
        cookie: admin,
        body: {
          prompt: 'paint failure',
          model: 'nano-banana-2',
        },
      }),
    );
    const failedText = await failed.text();
    expect(failed.status).toBe(200);
    expect(JSON.parse(failedText)).toEqual({ outcome: 'failed' });
    expect(failedText).not.toContain(providerDetail);
    expect(failedText).not.toContain(process.env.BURROW_GEMINI_KEY);
    expect(fake.calls).toHaveLength(1);
  });
});

describe('Illuminator migration durability', () => {
  test('migration 004 adds only nullable note extras, draft sets, and the seeded cap', () => {
    const db = freshDb();
    const noteColumns = db
      .query<{ name: string; notnull: number }, []>('PRAGMA table_info(notes)')
      .all();
    expect(noteColumns.find((column) => column.name === 'extras')).toEqual(
      expect.objectContaining({ name: 'extras', notnull: 0 }),
    );
    expect(
      db
        .query<{ value: string }, [string]>('SELECT value FROM ai_settings WHERE key = ?')
        .get('image_daily_cap'),
    ).toEqual({ value: '20' });
    expect(
      db
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('draft_sets', 'ai_settings') ORDER BY name",
        )
        .all(),
    ).toEqual([{ name: 'ai_settings' }, { name: 'draft_sets' }]);
  });

  test('non-empty draft sets, AI settings, and note extras round-trip through export and restore', () => {
    const db = freshDb();
    const deck = upsertDeck(db, 'Illuminator Export Probe');
    const noteId = saveNote(db, deck, {
      kind: 'verse',
      reference: 'Philippians 4:6-7',
      text: 'The LORD is my shepherd; I shall not want.',
    });
    const extras = 'not-json';
    db.query('UPDATE notes SET extras = ? WHERE id = ?').run(extras, noteId);
    const emptyExtrasNoteId = saveNote(db, deck, {
      kind: 'verse',
      reference: 'Psalm 46:10',
      text: 'In the beginning God created the heaven and the earth.',
    });
    db.query('UPDATE notes SET extras = ? WHERE id = ?').run('', emptyExtrasNoteId);
    db.query(
      `INSERT INTO draft_sets
         (id, reference, payload, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'draft_round_trip',
      'Philippians 4:6-7',
      JSON.stringify({ cards: [{ id: 'verse', text: 'bundle-owned text' }] }),
      'draft',
      'agent:illuminator-test',
      '2026-07-28T12:00:00.000Z',
      '2026-07-28T12:05:00.000Z',
    );
    db.query('UPDATE ai_settings SET value = ? WHERE key = ?').run(
      '7',
      'image_daily_cap',
    );

    const exportDir = join(tmp, rid('ai-export'));
    writeExport(db, exportDir);
    expect(existsSync(join(exportDir, 'scriptorium', 'draft-sets.json'))).toBe(true);
    expect(existsSync(join(exportDir, 'scriptorium', 'ai-settings.json'))).toBe(true);
    expect(
      JSON.parse(
        readFileSync(join(exportDir, 'scriptorium', 'draft-sets.json'), 'utf8'),
      ),
    ).toHaveLength(1);
    expect(
      JSON.parse(
        readFileSync(join(exportDir, 'scriptorium', 'ai-settings.json'), 'utf8'),
      ),
    ).toEqual([{ key: 'image_daily_cap', value: '7' }]);

    const target = join(tmp, `${rid('ai-restored')}.sqlite`);
    const before = {
      draft_sets: 1,
      ai_settings: 1,
    };
    const counts = restore(exportDir, target);
    expect(counts.draft_sets).toBe(before.draft_sets);
    expect(counts.ai_settings).toBe(before.ai_settings);

    const restored = openDb(target, allMigrations());
    expect(
      restored
        .query(
          `SELECT id, reference, payload, status, created_by, created_at, updated_at
             FROM draft_sets`,
        )
        .all(),
    ).toEqual(
      db
        .query(
          `SELECT id, reference, payload, status, created_by, created_at, updated_at
             FROM draft_sets`,
        )
        .all(),
    );
    expect(restored.query('SELECT key, value FROM ai_settings ORDER BY key').all()).toEqual(
      db.query('SELECT key, value FROM ai_settings ORDER BY key').all(),
    );
    expect(
      restored
        .query<{ reference: string; extras: string | null }, []>(
          `SELECT reference, extras
             FROM notes
            WHERE reference IN ('Philippians 4:6-7', 'Psalm 46:10')
            ORDER BY reference`,
        )
        .all(),
    ).toEqual([
      { reference: 'Philippians 4:6-7', extras },
      { reference: 'Psalm 46:10', extras: '' },
    ]);
    restored.close();
  });

  test('a malformed extras marker fails loudly instead of losing machine state', () => {
    const db = freshDb();
    const deck = upsertDeck(db, 'Malformed Extras Probe');
    const noteId = saveNote(db, deck, {
      kind: 'verse',
      reference: 'Psalm 119:105',
      text: 'Thy word is a lamp unto my feet, and a light unto my path.',
    });
    db.query('UPDATE notes SET extras = ? WHERE id = ?').run('not-json', noteId);

    for (const marker of ['@@@', 'AB', '_w']) {
      const exportDir = join(tmp, rid('malformed-extras-export'));
      writeExport(db, exportDir);
      const markdownPath = join(exportDir, 'scriptorium', 'malformed-extras-probe.md');
      const markdown = readFileSync(markdownPath, 'utf8');
      const corrupted = markdown.replace(/extras:\S+/, `extras:${marker}`);
      expect(corrupted).not.toBe(markdown);
      writeFileSync(markdownPath, corrupted);

      const target = join(tmp, `${rid('malformed-extras-restored')}.sqlite`);
      expect(() => restore(exportDir, target)).toThrow(
        'malformed scriptorium extras marker',
      );
    }
  });
});
