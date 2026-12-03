import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import {
  COOKIE,
  createUser,
  setGrants,
} from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { claimOwl } from '../server/modules/owlery/index.ts';
import {
  addMember,
  ensureStates,
  gradeCard,
  type IlluminatorDraftPayload,
} from '../server/modules/scriptorium/index.ts';
import { Rating } from '../server/modules/scriptorium/scheduler.ts';
import { seed, userId } from '../server/seed.ts';

type App = ReturnType<typeof createApp>;

let tmp: string;

function request(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string } = {},
): Request {
  const headers: Record<string, string> = {
    host: 'burrow.local',
    origin: 'http://burrow.local',
  };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`http://burrow.local${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function sessionFor(app: App, user: string): string {
  const raw = `${rid('guest-exclusion-session')}${crypto.randomUUID().replaceAll('-', '')}`;
  const at = new Date();
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      sha256(raw),
      user,
      at.toISOString(),
      new Date(at.getTime() + 60_000).toISOString(),
      'guest-exclusion-test',
    );
  return `${COOKIE}=${raw}`;
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-guests-exclusion-test-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('guest exclusion from every family-facing surface', () => {
  test('one Map-only guest is absent from every non-empty family corpus and cannot be selected', async () => {
    const app = createApp(join(tmp, `${rid('guest-exclusion')}.sqlite`));
    seed(app.db);
    const guest = createUser(app.db, {
      name: 'Nana',
      username: 'nana.guest',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
      sort: 70,
    });
    expect(setGrants(app.db, guest.id, ['map'])).toEqual(['map']);

    // Give the guest stale family-linked rows too. A role change must hide
    // existing rows, not merely stop the UI from creating new ones.
    const familyDeck = app.db
      .query<{ id: string }, []>("SELECT id FROM decks WHERE slug = 'family-verses'")
      .get()!;
    addMember(app.db, familyDeck.id, guest.id);
    ensureStates(app.db, guest.id);

    const now = new Date();
    const keeper = sessionFor(app, userId('Alex'));
    claimOwl(app.db, userId('Alex'), 1, 'Hedwig');
    expect(() => claimOwl(app.db, guest.id, 2, 'Guest owl')).toThrow(
      'choose somebody who lives here',
    );
    // Simulate an owl retained when an existing member becomes a guest.
    app.db.query(
      `INSERT INTO owlery_owls (user_id, portrait, name, claimed_at)
       VALUES (?, 2, 'Guest owl', ?)`,
    ).run(guest.id, now.toISOString());

    const owlResponse = await app.fetch(request('/api/m/owlery/owls', { cookie: keeper }));
    expect(owlResponse.status).toBe(200);
    const owlPayload = await json<{ owls: { user_id: string }[] }>(owlResponse);
    expect(owlPayload.owls.length).toBeGreaterThan(0);
    expect(owlPayload.owls.some((owl) => owl.user_id === guest.id)).toBe(false);

    const addressGuest = await app.fetch(request('/api/m/owlery/letters', {
      method: 'POST',
      cookie: keeper,
      body: { audience: guest.id, body_text: 'Welcome.' },
    }));
    expect(addressGuest.status).toBe(400);
    expect(await addressGuest.text()).toContain('choose somebody who lives here');

    const progressResponse = await app.fetch(request('/api/m/scriptorium/progress', {
      cookie: keeper,
    }));
    expect(progressResponse.status).toBe(200);
    const progress = await json<{ id: string }[]>(progressResponse);
    expect(progress.length).toBeGreaterThan(0);

    const ladderResponse = await app.fetch(request('/api/m/scriptorium/ladder', {
      cookie: keeper,
    }));
    expect(ladderResponse.status).toBe(200);
    const ladder = await json<{ ladder: { user_id: string }[] }>(ladderResponse);
    expect(ladder.ladder.length).toBeGreaterThan(0);

    const scheduleAt = new Date('2026-08-05T12:00:00.000Z');
    const learner = userId('Leo');
    // A CARD-path card: this claim is that a guest's pile cannot move a family
    // member's due date, and the card path is where a due date is moved by id.
    // The guest's verse ladders are piled onto the same evening below, so the
    // balancer is asked about both halves of the house either way.
    const card = app.db
      .query<{ id: string }, []>(
        `SELECT c.id FROM cards c JOIN notes n ON n.id = c.note_id
          WHERE n.kind <> 'verse' ORDER BY c.id LIMIT 1`,
      )
      .get()!;
    const mature = () => app.db.query(
      `UPDATE review_state
          SET state = 2, reps = 6, stability = 25, difficulty = 7,
              scheduled_days = 25, last_review = ?, due = ?
        WHERE card_id = ? AND user_id = ?`,
    ).run(
      new Date(scheduleAt.getTime() - 25 * 86_400_000).toISOString(),
      scheduleAt.toISOString(),
      card.id,
      learner,
    );
    app.db.query('UPDATE review_state SET suspended = 1 WHERE user_id = ?').run(guest.id);
    app.db.query('UPDATE verse_state SET suspended = 1 WHERE user_id = ?').run(guest.id);
    mature();
    const familyOnlyDue = gradeCard(
      app.db,
      learner,
      card.id,
      Rating.Good,
      null,
      scheduleAt,
    ).due;
    // A guest's whole shelf piled onto that one evening — BOTH schedules,
    // because the balancer counts both and a guest must not be able to move a
    // family member's card from either.
    app.db.query(
      'UPDATE review_state SET suspended = 0, due = ? WHERE user_id = ?',
    ).run(familyOnlyDue, guest.id);
    app.db.query(
      'UPDATE verse_state SET suspended = 0, due = ? WHERE user_id = ?',
    ).run(familyOnlyDue, guest.id);
    mature();
    const withGuestPile = gradeCard(
      app.db,
      learner,
      card.id,
      Rating.Good,
      null,
      new Date(scheduleAt.getTime() + 3_000),
    ).due;
    expect(withGuestPile.slice(0, 10)).toBe(familyOnlyDue.slice(0, 10));

    const originalKeys = {
      BURROW_GEMINI_KEY: process.env.BURROW_GEMINI_KEY,
      BURROW_OPENAI_KEY: process.env.BURROW_OPENAI_KEY,
      BURROW_ANTHROPIC_KEY: process.env.BURROW_ANTHROPIC_KEY,
    };
    delete process.env.BURROW_GEMINI_KEY;
    delete process.env.BURROW_OPENAI_KEY;
    delete process.env.BURROW_ANTHROPIC_KEY;
    let draftResponse: Response;
    try {
      draftResponse = await app.fetch(request('/api/m/scriptorium/generate-set', {
        method: 'POST',
        cookie: keeper,
        body: { ref: 'Philippians 4:6-7' },
      }));
    } finally {
      for (const [key, value] of Object.entries(originalKeys)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    expect(draftResponse.status).toBe(200);
    const draft = await json<{ payload: IlluminatorDraftPayload }>(draftResponse);
    expect(draft.payload.learners.length).toBeGreaterThan(0);

    const peopleResponse = await app.fetch(request('/api/people', { cookie: keeper }));
    expect(peopleResponse.status).toBe(200);
    const people = await json<{ id: string; slug: string }[]>(peopleResponse);
    expect(people.length).toBeGreaterThan(0);
    // Profile.tsx resolves /family/:slug from this exact family-only payload.
    expect(people.find((person) => person.slug === guest.slug)).toBeUndefined();

    const panelResponse = await app.fetch(request('/api/panel'));
    expect(panelResponse.status).toBe(200);
    const panel = await json<{
      blocks: {
        scriptorium: { people: { id: string }[] };
      };
    }>(panelResponse);
    expect(Object.keys(panel.blocks).length).toBeGreaterThan(0);
    expect(panel.blocks.scriptorium.people.length).toBeGreaterThan(0);

    const perchResponse = await app.fetch(request('/api/perch', { cookie: keeper }));
    expect(perchResponse.status).toBe(200);
    const perch = await json<{
      letters: number;
      prayers: { count: number };
      copywork: { count: number };
    }>(perchResponse);

    const familyPayloads: unknown[] = [
      owlPayload.owls,
      progress,
      ladder.ladder,
      draft.payload.learners,
      people,
      panel,
      perch,
    ];
    expect(familyPayloads.length).toBeGreaterThan(0);
    for (const payload of familyPayloads) {
      const serialized = JSON.stringify(payload);
      expect(serialized.length).toBeGreaterThan(2);
      expect(serialized).not.toContain(guest.id);
      expect(serialized).not.toContain(guest.name);
    }
  });
});
