import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from 'bun:test';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import {
  HOUSE_STYLE,
  resetAiFetch,
  setAiFetch,
  type AiFetch,
} from '../server/ai.ts';
import { setHouseSettings } from '../server/house-settings.ts';
import { COOKIE } from '../server/auth.ts';
import { countOf, restore } from '../server/restore-drill.ts';
import { writeExport } from '../server/export.ts';
import { openDb } from '../server/db.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import {
  discardUnreferencedMediaRow,
  storeMedia,
} from '../server/media.ts';
import { allMigrations } from '../server/modules/index.ts';
import {
  dueCount,
  ensureVerseStates,
  ensureStates,
  getQueue,
  type IlluminatorDraftPayload,
} from '../server/modules/scriptorium/index.ts';
import { seed, userId } from '../server/seed.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PNG_ID =
  'c414cd0e204de974f73753c7e28d7638e7b3691bb8b1a2bab6b25bb7fed7ce77';
const REPAINT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAACAAEAAAAAAAAAAAA=',
  'base64',
);
const REPAINT_PNG_ID =
  'bac25ce1e1cb5c81cc37ba62c9c4e109fa3ea24e8e987636d3771aba9a132199';

const ORIGINAL_KEYS = {
  BURROW_GEMINI_KEY: process.env.BURROW_GEMINI_KEY,
  BURROW_ANTHROPIC_KEY: process.env.BURROW_ANTHROPIC_KEY,
};

type App = ReturnType<typeof createApp>;
type DraftResponse = {
  id: string;
  reference: string;
  status: 'draft' | 'approved';
  payload: IlluminatorDraftPayload;
};
type KeeperIlluminatorResponse = {
  image_daily_cap: number;
  usage: {
    user_id: string;
    name: string;
    glyph: string;
    generated: number;
  }[];
};

let tmp: string;

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('illuminator')}.sqlite`));
  seed(app.db);
  return app;
}

function cookieFor(app: App, name: string): string {
  const raw = `${rid('illuminator-session')}${crypto.randomUUID().replaceAll('-', '')}`;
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

function request(
  path: string,
  init: { method?: string; body?: unknown; cookie: string },
  base = '/api/m/scriptorium',
): Request {
  const headers: Record<string, string> = {
    origin: 'http://burrow.local',
    host: 'burrow.local',
    cookie: init.cookie,
  };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`http://burrow.local${base}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function call(
  app: App,
  cookie: string,
  path: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
): Promise<Response> {
  return app.fetch(request(path, { method, cookie, body }));
}

async function generate(
  app: App,
  cookie: string,
  ref = 'Philippians 4:6-7',
): Promise<DraftResponse> {
  const response = await call(app, cookie, '/generate-set', 'POST', { ref });
  expect(response.status).toBe(200);
  return (await response.json()) as DraftResponse;
}

async function approve(
  app: App,
  cookie: string,
  draftId: string,
  userIds: string[],
): Promise<Response> {
  return call(app, cookie, `/draft/${draftId}/approve`, 'POST', {
    user_ids: userIds,
  });
}

function installProviderFake(
  questionBatches: Array<Array<{ prompt: string; answer: string }>> = [
    [
      {
        prompt: 'What should replace anxiety?',
        answer: 'Prayer, supplication, and thanksgiving.',
      },
      {
        prompt: 'What does God’s peace guard?',
        answer: 'Our hearts and minds in Christ Jesus.',
      },
    ],
  ],
): { calls: string[] } {
  process.env.BURROW_GEMINI_KEY = 'illuminator-gemini-test-key';
  process.env.BURROW_ANTHROPIC_KEY = 'illuminator-anthropic-test-key';
  const calls: string[] = [];
  let questionCall = 0;
  const fake: AiFetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('api.anthropic.com')) {
      const questions =
        questionBatches[Math.min(questionCall, questionBatches.length - 1)]!;
      questionCall++;
      return Response.json({
        stop_reason: 'end_turn',
        content: [
          {
            type: 'text',
            text: JSON.stringify({ questions }),
          },
        ],
      });
    }
    return Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: 'image/png',
                  data: PNG.toString('base64'),
                },
              },
            ],
          },
        },
      ],
    });
  };
  setAiFetch(fake);
  return { calls };
}

function restoreKeys(): void {
  for (const [key, value] of Object.entries(ORIGINAL_KEYS)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-illuminator-test-'));
});

afterEach(() => {
  resetAiFetch();
  restoreKeys();
});

afterAll(() => {
  restoreKeys();
  rmSync(tmp, { recursive: true, force: true });
});

describe('Illuminator draft sets', () => {
  test('the set asks for a child\'s questions, and for an adult\'s once the kids switch is off', async () => {
    installProviderFake();
    const prompts: string[] = [];
    const questions = [{ prompt: 'What should replace anxiety?', answer: 'Prayer.' }, { prompt: 'What guards our hearts?', answer: 'The peace of God.' }];
    setAiFetch(async (input, init) => {
      if (!String(input).includes('api.anthropic.com')) return new Response('', { status: 500 });
      prompts.push(JSON.parse(String(init?.body)).messages[0].content);
      return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ questions }) }] });
    });
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');

    await generate(app, alex);
    expect(prompts[0]).toContain('comprehension questions for a child about');

    setHouseSettings(app.db, { kids: 'off' });
    await generate(app, alex);
    expect(prompts[1]).toContain('comprehension questions for an adult about');
    expect(prompts[1]).not.toContain('child');
  });

  test('admin generation returns the complete deterministic set with deck-derived learner defaults', async () => {
    const fake = installProviderFake();
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');
    const nora = cookieFor(app, 'Nora');

    const member = await call(
      app,
      nora,
      '/generate-set',
      'POST',
      { ref: 'Philippians 4:6-7' },
    );
    expect(member.status).toBe(403);
    expect(fake.calls).toHaveLength(0);

    const duplicate = await call(
      app,
      alex,
      '/generate-set',
      'POST',
      { ref: 'Psalms 23' },
    );
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).message).toContain('Psalm 23:1-6');
    expect(fake.calls).toHaveLength(0);
    expect(
      app.db
        .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM draft_sets')
        .get()!.n,
    ).toBe(0);

    const draft = await generate(app, alex);
    expect(draft.reference).toBe('Philippians 4:6-7');
    expect(draft.status).toBe('draft');
    expect(draft.payload.verse.masks).toHaveLength(9);
    expect(draft.payload.verse.extras).toMatchObject({
      fl: expect.arrayContaining([
        expect.objectContaining({ verse: 6 }),
        expect.objectContaining({ verse: 7 }),
      ]),
      chain: [expect.objectContaining({ from: 6, to: 7 })],
      scr: expect.arrayContaining([
        expect.objectContaining({ verse: 6 }),
        expect.objectContaining({ verse: 7 }),
      ]),
      illum: true,
    });
    expect(
      new Set(draft.payload.components.map((component) => component.kind)),
    ).toEqual(
      new Set([
        'recite',
        'ladder',
        'first-letters',
        'chain',
        'scramble',
        'illumination',
        'question',
      ]),
    );
    expect(
      draft.payload.components.filter(
        (component) => component.kind === 'question',
      ),
    ).toHaveLength(2);
    expect(draft.payload.illustration_media_id).toBe(PNG_ID);
    expect(draft.payload.question_status).toBe('ok');
    expect(draft.payload.art_status).toBe('ok');
    expect(JSON.stringify(draft)).not.toContain(
      process.env.BURROW_GEMINI_KEY!,
    );
    expect(JSON.stringify(draft)).not.toContain(
      process.env.BURROW_ANTHROPIC_KEY!,
    );
    // Everyone in the house is a learner — the grown-ups study the deck too
    // (Alex's catch, 2026-07-28). Members default checked; non-members never.
    expect(draft.payload.learners.map((learner) => learner.name)).toEqual([
      'Alex',
      'Sam',
      'Maya',
      'Leo',
      'Nora',
      'Eli',
    ]);
    expect(
      draft.payload.learners
        .filter((learner) => learner.checked)
        .map((learner) => learner.name),
    ).toEqual(['Alex', 'Sam', 'Maya', 'Leo', 'Nora']);
    expect(
      draft.payload.learners
        .filter((learner) => learner.member)
        .map((learner) => learner.name),
    ).toEqual(['Alex', 'Sam', 'Maya', 'Leo', 'Nora']);
    expect(
      draft.payload.learners
        .filter((learner) => !learner.member)
        .map((learner) => learner.name),
    ).toEqual(['Eli']);
    expect(fake.calls).toHaveLength(2);
    for (const attempt of [
      {
        path: `/draft/${draft.id}`,
        method: 'PATCH' as const,
        body: { component_id: 'question:1', set_aside: true },
      },
      {
        path: `/draft/${draft.id}/approve`,
        method: 'POST' as const,
        body: { user_ids: [userId('Nora')] },
      },
      {
        path: `/draft/${draft.id}`,
        method: 'DELETE' as const,
        body: undefined,
      },
    ]) {
      expect(
        (
          await call(
            app,
            nora,
            attempt.path,
            attempt.method,
            attempt.body,
          )
        ).status,
      ).toBe(403);
    }
    expect(
      app.db
        .query<{ status: string }, [string]>(
          'SELECT status FROM draft_sets WHERE id = ?',
        )
        .get(draft.id),
    ).toEqual({ status: 'draft' });
    const storedPayload = app.db
      .query<{ payload: string }, [string]>(
        'SELECT payload FROM draft_sets WHERE id = ?',
      )
      .get(draft.id)!;
    expect(
      (JSON.parse(storedPayload.payload) as IlluminatorDraftPayload).passage,
    ).toEqual(draft.payload.passage);
    expect(
      (JSON.parse(storedPayload.payload) as IlluminatorDraftPayload).components
        .map((component) => component.id),
    ).toEqual(draft.payload.components.map((component) => component.id));
    expect(
      app.db
        .query<{ action: string }, []>(
          "SELECT action FROM audit_log WHERE action = 'scriptorium.illuminator.generate'",
        )
        .all(),
    ).toEqual([{ action: 'scriptorium.illuminator.generate' }]);
  });

  test('missing questions still yields a usable illustrated draft, and an abandoned draft deletes cleanly', async () => {
    const fake = installProviderFake();
    delete process.env.BURROW_ANTHROPIC_KEY;
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');

    const draft = await generate(app, alex);
    expect(draft.payload.question_status).toBe('unavailable');
    expect(draft.payload.art_status).toBe('ok');
    expect(
      draft.payload.components.filter(
        (component) => component.kind === 'question',
      ),
    ).toEqual([]);
    expect(draft.payload.components.length).toBeGreaterThan(0);
    expect(fake.calls).toHaveLength(1);

    const deleted = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'DELETE',
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    expect(
      app.db
        .query('SELECT 1 FROM draft_sets WHERE id = ?')
        .get(draft.id),
    ).toBeNull();
    expect(
      app.db.query('SELECT 1 FROM media WHERE id = ?').get(PNG_ID),
    ).toBeNull();
  });

  test('patching round-trips edits, set-aside state, learner choices, regeneration, and repainting', async () => {
    const fake = installProviderFake([
      [
        { prompt: 'Old question one?', answer: 'Old answer one.' },
        { prompt: 'Old question two?', answer: 'Old answer two.' },
      ],
      [
        { prompt: 'New question one?', answer: 'New answer one.' },
        { prompt: 'New question two?', answer: 'New answer two.' },
        { prompt: 'New question three?', answer: 'New answer three.' },
      ],
    ]);
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');
    let draft = await generate(app, alex);

    let response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      {
        component_id: 'question:1',
        prompt: 'What replaces worry?',
        answer: 'Prayer with thanksgiving.',
      },
    );
    expect(response.status).toBe(200);
    draft = (await response.json()) as DraftResponse;
    expect(
      draft.payload.components.find(
        (component) => component.id === 'question:1',
      ),
    ).toMatchObject({
      prompt: 'What replaces worry?',
      answer: 'Prayer with thanksgiving.',
      text: 'Prayer with thanksgiving.',
      edited: true,
    });

    for (const componentId of ['question:2', 'verse:cloze:2']) {
      response = await call(
        app,
        alex,
        `/draft/${draft.id}`,
        'PATCH',
        { component_id: componentId, set_aside: true },
      );
      expect(response.status).toBe(200);
      draft = (await response.json()) as DraftResponse;
    }
    response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      { user_id: userId('Eli'), checked: true },
    );
    expect(response.status).toBe(400);
    response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      { user_id: userId('Nora'), checked: false },
    );
    expect(response.status).toBe(200);
    draft = (await response.json()) as DraftResponse;
    expect(
      draft.payload.learners.find(
        (learner) => learner.id === userId('Nora'),
      )?.checked,
    ).toBe(false);

    // Grown-ups are toggleable learners too (Alex's catch, 2026-07-28) —
    // the old "only a child can be selected here" gate is gone.
    response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      { user_id: userId('Sam'), checked: false },
    );
    expect(response.status).toBe(200);
    draft = (await response.json()) as DraftResponse;
    expect(
      draft.payload.learners.find(
        (learner) => learner.id === userId('Sam'),
      )?.checked,
    ).toBe(false);
    response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      { user_id: userId('Sam'), checked: true },
    );
    expect(response.status).toBe(200);
    draft = (await response.json()) as DraftResponse;

    response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      { action: 'regenerate' },
    );
    expect(response.status).toBe(200);
    draft = (await response.json()) as DraftResponse;
    expect(
      draft.payload.components.find(
        (component) => component.id === 'question:1',
      ),
    ).toMatchObject({
      prompt: 'What replaces worry?',
      edited: true,
    });
    expect(
      draft.payload.components.find(
        (component) => component.id === 'question:2',
      ),
    ).toMatchObject({
      prompt: 'Philippians 4:6-7 — Old question two?',
      set_aside: true,
    });
    expect(
      draft.payload.components.find(
        (component) => component.id === 'verse:cloze:2',
      )?.set_aside,
    ).toBe(true);
    expect(
      draft.payload.components.find(
        (component) => component.id === 'question:3',
      )?.prompt,
    ).toBe('Philippians 4:6-7 — New question three?');
    expect(
      fake.calls.filter((url) => url.includes('api.anthropic.com')),
    ).toHaveLength(2);
    expect(
      fake.calls.filter((url) => url.includes('googleapis.com')),
    ).toHaveLength(1);
    expect(
      draft.payload.learners.find(
        (learner) => learner.id === userId('Nora'),
      )?.checked,
    ).toBe(false);

    response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      { action: 'illustrate', model: 'nano-banana-2' },
    );
    expect(response.status).toBe(200);
    draft = (await response.json()) as DraftResponse;
    expect(draft.payload.illustration_media_id).toBe(PNG_ID);
    expect(
      draft.payload.components.find(
        (component) => component.id === 'question:1',
      )?.prompt,
    ).toBe('What replaces worry?');
    expect(
      draft.payload.components.find(
        (component) => component.id === 'verse:cloze:2',
      )?.set_aside,
    ).toBe(true);
    expect(
      fake.calls.filter((url) => url.includes('googleapis.com')),
    ).toHaveLength(2);

    response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      { component_id: 'question:2', set_aside: false },
    );
    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as DraftResponse).payload.components.find(
        (component) => component.id === 'question:2',
      )?.set_aside,
    ).toBe(false);

    // Alex's custom painting subject (2026-07-28): his words reach the
    // painter VERBATIM — no house-style wrapper, no auto scene — and persist
    // on the draft for the record. The wrapper applies only to auto scenes.
    const painted: { body: string } = { body: '' };
    setAiFetch(async (_input, init) => {
      painted.body = String(init?.body ?? '');
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'image/png',
                    data: PNG.toString('base64'),
                  },
                },
              ],
            },
          },
        ],
      });
    });
    response = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      {
        action: 'illustrate',
        model: 'nano-banana-2',
        prompt: 'a shepherd guarding sheep under a starry sky',
      },
    );
    expect(response.status).toBe(200);
    draft = (await response.json()) as DraftResponse;
    expect(draft.payload.custom_prompt).toBe(
      'a shepherd guarding sheep under a starry sky',
    );
    expect(painted.body).toContain(
      'a shepherd guarding sheep under a starry sky',
    );
    expect(painted.body).not.toContain(HOUSE_STYLE.slice(0, 40));
    expect(painted.body).not.toContain('the scene of');
  });

  test('a question worded like an on-screen exercise never reaches the draft', async () => {
    // Romans 10:17, 2026-09-19: the model wrote "Put the verse in order: …" as
    // a plain question. It landed in the queue as a flip card with nothing to
    // order, and read as a broken scramble rung.
    installProviderFake([
      [
        { prompt: 'What should replace anxiety?', answer: 'Prayer with thanksgiving.' },
        {
          prompt: 'Put the verse in order: what comes first, and what comes next?',
          answer: 'Prayer first, then the peace of God.',
        },
        { prompt: 'Unscramble the promise at the end of the passage.', answer: 'God’s peace.' },
        { prompt: 'What does God’s peace guard?', answer: 'Our hearts and minds.' },
      ],
    ]);
    const app = freshApp();
    const draft = await generate(app, cookieFor(app, 'Alex'));
    const prompts = draft.payload.components
      .filter((component) => component.kind === 'question')
      .map((component) => component.prompt);
    expect(prompts).toEqual([
      'Philippians 4:6-7 — What should replace anxiety?',
      'Philippians 4:6-7 — What does God’s peace guard?',
    ]);
  });

  test('duplicate generated prompts remain distinct through approval, export, and restore', async () => {
    installProviderFake([
      [
        { prompt: 'What does the passage promise?', answer: 'God’s peace.' },
        { prompt: 'What does the passage promise?', answer: 'Guarded hearts and minds.' },
      ],
    ]);
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');
    const draft = await generate(app, alex);
    const prompts = draft.payload.components
      .filter((component) => component.kind === 'question')
      .map((component) => component.prompt);
    expect(prompts).toEqual([
      'Philippians 4:6-7 — What does the passage promise?',
      'Philippians 4:6-7 — What does the passage promise? (2)',
    ]);

    const selected = draft.payload.learners
      .filter((learner) => learner.member)
      .map((learner) => learner.id);
    expect((await approve(app, alex, draft.id, selected)).status).toBe(200);

    const exportDir = join(tmp, rid('illuminator-unique-export'));
    writeExport(app.db, exportDir);
    const restoredPath = join(
      tmp,
      `${rid('illuminator-unique-restored')}.sqlite`,
    );
    expect(
      restore(
        exportDir,
        restoredPath,
        join(tmp, rid('illuminator-unique-media')),
      ),
    ).toEqual(countOf(app.db));
    const restored = openDb(restoredPath, allMigrations());
    expect(
      restored
        .query<{ prompt: string }, []>(
          `SELECT prompt FROM notes
            WHERE kind = 'basic' AND reference = 'Philippians 4:6-7'
            ORDER BY prompt`,
        )
        .all()
        .map((note) => note.prompt),
    ).toEqual(prompts);
    restored.close();
  });

  test('a repaint that loses the optimistic draft update leaves no unexported media row', async () => {
    installProviderFake();
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');
    const draft = await generate(app, alex);
    expect(
      new Bun.CryptoHasher('sha256').update(REPAINT_PNG).digest('hex'),
    ).toBe(REPAINT_PNG_ID);

    setAiFetch(async (input) => {
      expect(String(input)).toContain('googleapis.com');
      const stored = app.db
        .query<{ payload: string }, [string]>(
          'SELECT payload FROM draft_sets WHERE id = ?',
        )
        .get(draft.id)!;
      const winner = JSON.parse(stored.payload) as IlluminatorDraftPayload;
      const winnerMedia = await storeMedia(
        app.db,
        new File([Uint8Array.from(REPAINT_PNG)], 'winner.png', {
          type: 'image/png',
        }),
        userId('Alex'),
      );
      winner.illustration_media_id = winnerMedia.id;
      winner.art_status = 'ok';
      app.db
        .query('UPDATE draft_sets SET payload = ? WHERE id = ?')
        .run(JSON.stringify(winner), draft.id);
      expect(discardUnreferencedMediaRow(app.db, PNG_ID)).toBe(true);
      return Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'image/png',
                    data: PNG.toString('base64'),
                  },
                },
              ],
            },
          },
        ],
      });
    });

    const repaint = await call(
      app,
      alex,
      `/draft/${draft.id}`,
      'PATCH',
      { action: 'illustrate', model: 'nano-banana-2' },
    );
    expect(repaint.status).toBe(409);
    expect(
      app.db.query('SELECT 1 FROM media WHERE id = ?').get(PNG_ID),
    ).toBeNull();
    expect(
      app.db.query('SELECT 1 FROM media WHERE id = ?').get(REPAINT_PNG_ID),
    ).not.toBeNull();

    const selected = draft.payload.learners
      .filter((learner) => learner.member)
      .map((learner) => learner.id);
    expect((await approve(app, alex, draft.id, selected)).status).toBe(200);

    const exportDir = join(tmp, rid('illuminator-race-export'));
    writeExport(app.db, exportDir);
    expect(
      restore(
        exportDir,
        join(tmp, `${rid('illuminator-race-restored')}.sqlite`),
        join(tmp, rid('illuminator-race-media')),
      ),
    ).toEqual(countOf(app.db));
  });

  test('approval creates shared cards, suspends unchecked members, and never enrolls non-members', async () => {
    installProviderFake();
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');
    const leo = userId('Leo');
    const maya = userId('Maya');
    const eli = userId('Eli');
    // Park their whole shelves. Since tracked issue that is two tables: a card's
    // suspension is a `review_state` row and a verse's is a `verse_state` one,
    // and a fixture that parked only the first left three verses due and made
    // the "before" count mean something other than nothing.
    for (const learner of [leo, maya]) {
      ensureVerseStates(app.db, learner);
      app.db
        .query('UPDATE review_state SET suspended = 1 WHERE user_id = ?')
        .run(learner);
      app.db
        .query('UPDATE verse_state SET suspended = 1 WHERE user_id = ?')
        .run(learner);
    }
    const leoDueBefore = dueCount(app.db, leo);
    const mayaDueBefore = dueCount(app.db, maya);
    expect({ leoDueBefore, mayaDueBefore }).toEqual({
      leoDueBefore: 0,
      mayaDueBefore: 0,
    });
    const draft = await generate(app, alex);
    const before = app.db
      .query<Record<string, unknown>, []>(
        'SELECT * FROM review_state ORDER BY card_id, user_id',
      )
      .all();
    const beforeKeys = new Set(
      before.map((row) => `${row.card_id}:${row.user_id}`),
    );

    for (const patch of [
      { component_id: 'verse:text2ref', set_aside: true },
      { component_id: 'question:2', set_aside: true },
      { user_id: maya, checked: false },
    ]) {
      const changed = await call(
        app,
        alex,
        `/draft/${draft.id}`,
        'PATCH',
        patch,
      );
      expect(changed.status).toBe(200);
    }

    const rejected = await approve(app, alex, draft.id, [leo, eli]);
    expect(rejected.status).toBe(400);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM notes WHERE source = ?',
        )
        .get(`illuminator:${draft.id}`)!.n,
    ).toBe(0);

    const selected = [leo, userId('Nora')];
    const approved = await approve(app, alex, draft.id, selected);
    expect(approved.status).toBe(200);
    const result = (await approved.json()) as {
      id: string;
      status: string;
      notes: string[];
      cards: number;
      learners: string[];
    };
    expect(result.status).toBe('approved');
    expect(result.notes).toHaveLength(2);
    expect(result.learners).toEqual(selected);

    const createdCards = app.db
      .query<{ id: string; template: string; kind: string }, [string]>(
        `SELECT c.id, c.template, n.kind
           FROM cards c JOIN notes n ON n.id = c.note_id
          WHERE n.source = ?
          ORDER BY c.id`,
      )
      .all(`illuminator:${draft.id}`);
    expect(createdCards).toHaveLength(result.cards);
    expect(createdCards.map((card) => card.template)).not.toContain(
      'text2ref',
    );
    expect(createdCards.map((card) => card.template)).toContain('illum');
    expect(
      app.db
        .query<{ n: number }, [string]>(
          `SELECT COUNT(*) AS n FROM notes
            WHERE source = ? AND kind = 'basic'`,
        )
        .get(`illuminator:${draft.id}`)!.n,
    ).toBe(1);

    const newCardIds = new Set(createdCards.map((card) => card.id));
    // Since tracked issue the approval writes TWO kinds of schedule: the authored
    // question keeps a per-card row, and the verse gets ONE ladder per person.
    // The claim is unchanged in both halves — every deck member gets an eager
    // row, and suspension decides whose queue it enters — so both are asserted.
    const scheduledCardIds = new Set(
      createdCards.filter((card) => card.kind !== 'verse').map((card) => card.id),
    );
    expect(scheduledCardIds.size).toBeGreaterThan(0);
    expect(scheduledCardIds.size).toBeLessThan(createdCards.length);
    const newStates = app.db
      .query<{ card_id: string; user_id: string; suspended: number }, []>(
        `SELECT card_id, user_id, suspended
           FROM review_state ORDER BY card_id, user_id`,
      )
      .all()
      .filter((row) => scheduledCardIds.has(row.card_id));
    const newVerseNotes = app.db
      .query<{ id: string }, [string]>(
        "SELECT id FROM notes WHERE source = ? AND kind = 'verse' ORDER BY id",
      )
      .all(`illuminator:${draft.id}`)
      .map((row) => row.id);
    expect(newVerseNotes).toHaveLength(1);
    const newLadders = app.db
      .query<{ note_id: string; user_id: string; suspended: number }, [string]>(
        'SELECT note_id, user_id, suspended FROM verse_state WHERE note_id = ? ORDER BY user_id',
      )
      .all(newVerseNotes[0]!);

    for (const rows of [newStates, newLadders]) {
      expect(new Set(rows.map((row) => row.user_id))).toEqual(
        new Set([userId('Alex'), userId('Sam'), maya, ...selected]),
      );
    }
    expect(newStates).toHaveLength(scheduledCardIds.size * 5);
    expect(newLadders).toHaveLength(5);
    const uncheckedMembers = [userId('Alex'), userId('Sam'), maya];
    for (const member of uncheckedMembers) {
      const rows = newStates.filter((row) => row.user_id === member);
      expect(rows).toHaveLength(scheduledCardIds.size);
      expect(rows.every((row) => row.suspended === 1)).toBe(true);
      // And the VERSE is parked for her too, which is the half that decides
      // whether a passage nobody ticked turns up in her morning.
      expect(
        newLadders.find((row) => row.user_id === member)!.suspended,
      ).toBe(1);
    }
    const selectedStates = newStates.filter((row) =>
      selected.includes(row.user_id),
    );
    expect(selectedStates).toHaveLength(scheduledCardIds.size * selected.length);
    expect(selectedStates.every((row) => row.suspended === 0)).toBe(true);
    expect(
      newLadders
        .filter((row) => selected.includes(row.user_id))
        .every((row) => row.suspended === 0),
    ).toBe(true);
    for (const nonMember of [eli]) {
      expect(
        newStates.some((row) => row.user_id === nonMember),
      ).toBe(false);
      expect(
        newLadders.some((row) => row.user_id === nonMember),
      ).toBe(false);
      expect(
        app.db
          .query(
            `SELECT 1 FROM deck_members
              WHERE deck_id = (SELECT id FROM decks WHERE slug = 'family-verses')
                AND user_id = ?`,
          )
          .get(nonMember),
      ).toBeNull();
    }

    expect(dueCount(app.db, maya)).toBe(mayaDueBefore);
    expect(
      getQueue(app.db, maya).some((card) => newCardIds.has(card.card_id)),
    ).toBe(false);
    expect(ensureStates(app.db, maya)).toBe(0);
    expect(dueCount(app.db, maya)).toBe(mayaDueBefore);
    expect(
      getQueue(app.db, maya).some((card) => newCardIds.has(card.card_id)),
    ).toBe(false);
    expect(dueCount(app.db, leo)).toBeGreaterThan(leoDueBefore);
    expect(
      getQueue(app.db, leo).some((card) => newCardIds.has(card.card_id)),
    ).toBe(true);

    const afterExisting = app.db
      .query<Record<string, unknown>, []>(
        'SELECT * FROM review_state ORDER BY card_id, user_id',
      )
      .all()
      .filter((row) => beforeKeys.has(`${row.card_id}:${row.user_id}`));
    expect(afterExisting).toEqual(before);

    const secondApproval = await approve(app, alex, draft.id, selected);
    expect(secondApproval.status).toBe(409);
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM notes WHERE source = ?',
        )
        .get(`illuminator:${draft.id}`)!.n,
    ).toBe(2);

    const exportDir = join(tmp, rid('illuminator-export'));
    writeExport(app.db, exportDir);
    const restoredPath = join(tmp, `${rid('illuminator-restored')}.sqlite`);
    const restoredCounts = restore(
      exportDir,
      restoredPath,
      join(tmp, rid('illuminator-media')),
    );
    expect(restoredCounts).toEqual(countOf(app.db));

    const restored = openDb(restoredPath, allMigrations());
    const restoredNotes = restored
      .query<
        {
          kind: string;
          reference: string | null;
          prompt: string | null;
          extras: string | null;
        },
        []
      >(
        `SELECT kind, reference, prompt, extras
           FROM notes
          WHERE reference = 'Philippians 4:6-7'
          ORDER BY kind, prompt`,
      )
      .all();
    expect(restoredNotes).toHaveLength(2);
    expect(
      restoredNotes.find((note) => note.kind === 'basic'),
    ).toMatchObject({
      reference: 'Philippians 4:6-7',
      prompt: 'Philippians 4:6-7 — What should replace anxiety?',
    });
    const restoredVerse = restoredNotes.find(
      (note) => note.kind === 'verse',
    )!;
    expect(JSON.parse(restoredVerse.extras!)).toMatchObject({
      illum: true,
      omit: ['text2ref'],
    });
    expect(
      restored
        .query<{ template: string }, []>(
          `SELECT c.template
             FROM cards c JOIN notes n ON n.id = c.note_id
            WHERE n.reference = 'Philippians 4:6-7' AND n.kind = 'verse'
            ORDER BY c.ord`,
        )
        .all()
        .map((card) => card.template),
    ).not.toContain('text2ref');
    // Both schedules survive the round trip, and both keep who was parked: the
    // authored question as a card row, the verse as a ladder.
    const restoredStatesFor = (user: string) =>
      restored
        .query<{ suspended: number }, [string]>(
          `SELECT rs.suspended
             FROM review_state rs
             JOIN cards c ON c.id = rs.card_id
             JOIN notes n ON n.id = c.note_id
            WHERE n.reference = 'Philippians 4:6-7' AND rs.user_id = ?`,
        )
        .all(user);
    const restoredLaddersFor = (user: string) =>
      restored
        .query<{ suspended: number }, [string]>(
          `SELECT vs.suspended
             FROM verse_state vs
             JOIN notes n ON n.id = vs.note_id
            WHERE n.reference = 'Philippians 4:6-7' AND n.kind = 'verse'
              AND vs.user_id = ?`,
        )
        .all(user);
    const restoredMaya = restoredStatesFor(maya);
    expect(restoredMaya).toHaveLength(scheduledCardIds.size);
    expect(restoredMaya.every((row) => row.suspended === 1)).toBe(true);
    expect(restoredLaddersFor(maya)).toHaveLength(1);
    expect(restoredLaddersFor(maya).every((row) => row.suspended === 1)).toBe(true);
    const restoredLeo = restoredStatesFor(leo);
    expect(restoredLeo).toHaveLength(scheduledCardIds.size);
    expect(restoredLeo.every((row) => row.suspended === 0)).toBe(true);
    expect(restoredLaddersFor(leo)).toHaveLength(1);
    expect(restoredLaddersFor(leo).every((row) => row.suspended === 0)).toBe(true);
    restored.close();
  });

  test("ISC-722: a draft saved with the retired gpt-image-2 repaints on gpt-image-2.6-sunburst", async () => {
    installProviderFake();
    const app = freshApp();
    const alex = cookieFor(app, "Alex");
    const draft = await generate(app, alex);
    const row = app.db
      .query<{ payload: string }, [string]>("SELECT payload FROM draft_sets WHERE id = ?")
      .get(draft.id)!;
    const payload = JSON.parse(row.payload);
    payload.image_model = "gpt-image-2";
    app.db
      .query("UPDATE draft_sets SET payload = ? WHERE id = ?")
      .run(JSON.stringify(payload), draft.id);

    process.env.BURROW_OPENAI_KEY = "illuminator-openai-test-key";
    const openaiBodies: Record<string, unknown>[] = [];
    setAiFetch(async (input, init = {}) => {
      openaiBodies.push(JSON.parse(String(init.body)));
      expect(String(input)).toBe("https://api.openai.com/v1/images/generations");
      return Response.json({ data: [{ b64_json: PNG.toString("base64") }] });
    });

    const response = await call(app, alex, `/draft/${draft.id}`, "PATCH", { action: "illustrate" });
    expect(response.status).toBe(200);
    const after = (await response.json()) as DraftResponse;
    expect(after.payload.illustration_media_id).toBe(PNG_ID);
    expect(after.payload.image_model).toBe("gpt-image-2.6-sunburst");
    expect(openaiBodies).toHaveLength(1);
    expect(openaiBodies[0]!.model).toBe("gpt-image-2.6-sunburst");

    const aliased = await call(app, alex, `/draft/${draft.id}`, "PATCH", { action: "illustrate", model: "gpt-image-2" });
    expect(aliased.status).toBe(200);
    expect(openaiBodies).toHaveLength(2);
    expect(openaiBodies[1]!.model).toBe("gpt-image-2.6-sunburst");
  });
});

describe("The Illuminator on the Keeper's Desk", () => {
  test('the saved-dial notice uses the cream-card ink scale', () => {
    const css = readFileSync(
      new URL('../client/src/app.css', import.meta.url),
      'utf8',
    );
    expect(css).toMatch(
      /\.kd-card \.kd-notice\s*\{[^}]*color:\s*var\(--gold-ink\)/,
    );
  });

  test("the core admin gate protects the dial and today's per-person usage uses the family day", async () => {
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');
    const nora = cookieFor(app, 'Nora');
    const now = new Date().toISOString();
    const priorDay = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const insertAudit = app.db.query(
      `INSERT INTO audit_log (at, actor, action, target, meta)
       VALUES (?, ?, ?, NULL, '{}')`,
    );
    insertAudit.run(now, `user:${userId('Alex')}`, 'ai.image.ok');
    insertAudit.run(now, `user:${userId('Alex')}`, 'ai.image.ok');
    insertAudit.run(now, `user:${userId('Nora')}`, 'ai.image.ok');
    insertAudit.run(now, `user:${userId('Eli')}`, 'ai.image.fail');
    insertAudit.run(priorDay, `user:${userId('Leo')}`, 'ai.image.ok');

    for (const init of [
      { method: 'GET' },
      { method: 'PATCH', body: { image_daily_cap: 7 } },
    ]) {
      const denied = await app.fetch(
        request('/illuminator', { ...init, cookie: nora }, '/api/admin'),
      );
      expect(denied.status).toBe(403);
    }

    const response = await app.fetch(
      request('/illuminator', { cookie: alex }, '/api/admin'),
    );
    expect(response.status).toBe(200);
    const settings = (await response.json()) as KeeperIlluminatorResponse;
    expect(settings.image_daily_cap).toBe(20);
    expect(settings.usage).toHaveLength(6);
    expect(settings.usage.map((row) => row.name)).toEqual([
      'Alex',
      'Sam',
      'Maya',
      'Leo',
      'Nora',
      'Eli',
    ]);
    expect(
      Object.fromEntries(settings.usage.map((row) => [row.name, row.generated])),
    ).toEqual({
      Alex: 2,
      Sam: 0,
      Maya: 0,
      Leo: 0,
      Nora: 1,
      Eli: 0,
    });
  });

  test('an audited cap change governs the very next illustration request', async () => {
    const fake = installProviderFake();
    const app = freshApp();
    const alex = cookieFor(app, 'Alex');
    app.db
      .query(
        `INSERT INTO audit_log (at, actor, action, target, meta)
         VALUES (?, ?, 'ai.image.ok', NULL, '{}')`,
      )
      .run(new Date().toISOString(), `user:${userId('Alex')}`);

    const invalid = await app.fetch(
      request(
        '/illuminator',
        {
          method: 'PATCH',
          body: { image_daily_cap: -1 },
          cookie: alex,
        },
        '/api/admin',
      ),
    );
    expect(invalid.status).toBe(400);

    const inserted = await app.fetch(
      request(
        '/illuminator',
        {
          method: 'PATCH',
          body: { image_daily_cap: 7 },
          cookie: alex,
        },
        '/api/admin',
      ),
    );
    expect(inserted.status).toBe(200);
    expect(
      ((await inserted.json()) as KeeperIlluminatorResponse).image_daily_cap,
    ).toBe(7);

    const changed = await app.fetch(
      request(
        '/illuminator',
        {
          method: 'PATCH',
          body: { image_daily_cap: 1 },
          cookie: alex,
        },
        '/api/admin',
      ),
    );
    expect(changed.status).toBe(200);
    const settings = (await changed.json()) as KeeperIlluminatorResponse;
    expect(settings.image_daily_cap).toBe(1);
    expect(
      settings.usage.find((row) => row.user_id === userId('Alex'))?.generated,
    ).toBe(1);
    expect(
      app.db
        .query<{ value: string }, [string]>(
          'SELECT value FROM ai_settings WHERE key = ?',
        )
        .get('image_daily_cap'),
    ).toEqual({ value: '1' });
    const auditRows = app.db
      .query<{ actor: string; target: string | null; meta: string }, []>(
        `SELECT actor, target, meta
           FROM audit_log
          WHERE action = 'admin.illuminator.cap'
          ORDER BY id`,
      )
      .all();
    expect(auditRows).toEqual([
      {
        actor: `user:${userId('Alex')}`,
        target: 'image_daily_cap',
        meta: JSON.stringify({ before: 20, after: 7 }),
      },
      {
        actor: `user:${userId('Alex')}`,
        target: 'image_daily_cap',
        meta: JSON.stringify({ before: 7, after: 1 }),
      },
    ]);

    const illustrated = await call(app, alex, '/illustrate', 'POST', {
      prompt: 'a lamp on a family table',
      model: 'nano-banana-2',
      raw: true,
    });
    expect(illustrated.status).toBe(200);
    expect(await illustrated.json()).toEqual({ outcome: 'cap' });
    expect(fake.calls).toHaveLength(0);
  });
});
