import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, MEDIA_GATES } from '../server/app.ts';
import { COOKIE, createUser, setGrants, updateUser, type Actor } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import {
  discardUnreferencedMediaRow,
  getMedia,
  referencedMedia,
  storeMedia,
} from '../server/media.ts';
import { allMigrations, MODULES } from '../server/modules/index.ts';
import { maySeeCardMedia } from '../server/modules/scriptorium/index.ts';
import { seedUsers, userId } from '../server/seed.ts';

/**
 * THE CORE MEDIA DOOR (ISC-533).
 *
 * `/api/media/:id` is content-addressed and global: one URL for bytes that any
 * module may reference. Its own comment has always promised "the strictest
 * visibility of every module reference to the shared hash" — and it enforced
 * the School's ownership and nothing else. An Owlery VOICE LETTER is a media id
 * like any other, so every actor holding `core:read` could listen to any
 * child's recorded letter, guests included, without ever touching the Owlery.
 *
 * The corpus check at the bottom is the one that matters most: it asserts the
 * door's module list covers every media-bearing column in the schema, so the
 * NEXT module to store a media reference cannot skip the gate in silence.
 */

let tmp: string;

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-media-door-'));
});

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

type App = ReturnType<typeof createApp>;

/** A real OGG header, so `classifyMedia` accepts these bytes as audio. */
const OGG = new Uint8Array([
  0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('door-app')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function sessionFor(app: App, id: string): string {
  const raw = `${rid('sid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query(
      `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(sha256(raw), id, new Date().toISOString(), '2099-01-01T00:00:00.000Z', 'door-test');
  return `${COOKIE}=${raw}`;
}

function plantToken(app: App, boundTo: string | null): string {
  const raw = `bt_${rid('door')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db
    .query(
      `INSERT INTO agent_tokens (id, name, token_hash, scopes, user_id, created_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .run(
      rid('agent'),
      `door ${boundTo ?? 'unbound'}`,
      sha256(raw),
      'core:read core:write',
      boundTo,
      new Date().toISOString(),
    );
  return raw;
}

const fetchMedia = (app: App, id: string, auth: { cookie?: string; bearer?: string }) => {
  const headers: Record<string, string> = { host: 'burrow.local' };
  if (auth.cookie) headers.cookie = auth.cookie;
  if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  return app.fetch(new Request(`http://burrow.local/api/media/${id}`, { headers }));
};

/** A voice letter straight into the table, delivered unless told otherwise. */
async function plantVoiceLetter(
  app: App,
  sender: string,
  audience: string,
  opts: { deliverAt?: string } = {},
): Promise<string> {
  const media = await storeMedia(
    app.db,
    new File([OGG.slice().buffer as ArrayBuffer], `${rid('voice')}.ogg`, { type: 'audio/ogg' }),
    sender,
  );
  app.db
    .query(
      `INSERT INTO owlery_letters
         (id, sender, audience, body_text, ink_json, stamps_json, objects_json,
          voice_media_id, voice_seconds, sent_at, deliver_at, opened_at)
       VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
    )
    .run(
      rid('letter'),
      sender,
      audience,
      media.id,
      8,
      '2026-08-01T12:00:00.000Z',
      opts.deliverAt ?? '2026-08-01T12:00:00.000Z',
    );
  return media.id;
}

/** An actor with no person behind it: every gate still has to say yes, no or abstain. */
const NOBODY: Actor = { kind: 'anon', scopes: [] };

/**
 * A note in the new Remembrall's own store naming `mediaId` in its
 * media list, plus the switch marker that makes that store live. Nothing else.
 */
function plantStudyNoteMedia(db: App['db'], mediaId: string, tag = rid('study')): void {
  const at = '2026-11-15T12:00:00.000Z';
  db.query(
    `INSERT INTO scriptorium_decks (id, slug, name, kind, sort, created_by, created_at)
     VALUES (?, ?, ?, 'plain', 0, NULL, ?)`,
  ).run(`${tag}-deck`, `${tag}-deck`, `Door ${tag}`, at);
  db.query(
    `INSERT INTO scriptorium_notes
       (id, deck_id, verse_id, kind, fields, pile_kind, place, origin, created_by, created_at, updated_by, updated_at)
     VALUES (?, ?, NULL, 'basic', ?, NULL, 0, 'door-test', NULL, ?, NULL, ?)`,
  ).run(
    `${tag}-note`,
    `${tag}-deck`,
    JSON.stringify({ front: [{ t: 'img', m: mediaId }], back: ['Back'] }),
    at,
    at,
  );
  db.query('INSERT INTO scriptorium_note_media (note_id, media_id) VALUES (?, ?)').run(
    `${tag}-note`,
    mediaId,
  );
  db.query(
    `INSERT OR IGNORE INTO scriptorium_switch
       (id, switched_at, switched_by, code_commit, snapshot_sha256, counts)
     VALUES (1, ?, ?, 'door-test', 'door-test', '{}')`,
  ).run(at, userId('Alex'));
}

describe('The core media door keeps its own promise (ISC-533)', () => {
  test('a voice letter is heard by the people the Owlery would let read it, and nobody else', async () => {
    const app = freshApp();
    const nora = userId('Nora');
    const maya = userId('Maya');
    const voice = await plantVoiceLetter(app, nora, maya);

    const nana = createUser(app.db, {
      name: 'Nana',
      username: 'nana.guest',
      role: 'guest',
      auth_kind: 'password',
      glyph: '🕯',
    });
    // A guest with the fullest grant the house can give her — this refusal is
    // the door talking, not a missing scope.
    setGrants(app.db, nana.id, ['owlery']);

    const people: [string, string, number][] = [
      ['sender', nora, 200],
      ['recipient', maya, 200],
      ['a sibling', userId('Leo'), 403],
      ['a guest', nana.id, 403],
      ['a Keeper', userId('Alex'), 200],
    ];
    const seen: string[] = [];
    for (const [why, id] of people) {
      const response = await fetchMedia(app, voice, { cookie: sessionFor(app, id) });
      seen.push(`${why} → ${response.status}`);
      if (response.status === 200) {
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(OGG);
      }
    }
    expect(seen).toEqual(people.map(([why, , status]) => `${why} → ${status}`));

    // Agents inherit exactly their person's rights, and an unbound one has none.
    const agents: [string, string | null, number][] = [
      ['bound to the sender', nora, 200],
      ['bound to the recipient', maya, 200],
      ['bound to a sibling', userId('Leo'), 403],
      ['unbound', null, 403],
    ];
    const byAgent: string[] = [];
    for (const [why, boundTo] of agents) {
      const response = await fetchMedia(app, voice, { bearer: plantToken(app, boundTo) });
      byAgent.push(`${why} → ${response.status}`);
    }
    expect(byAgent).toEqual(agents.map(([why, , status]) => `${why} → ${status}`));
    app.db.close();
  });

  test("a letter still in flight is not yet the recipient's, and its voice is not either", async () => {
    const app = freshApp();
    const nora = userId('Nora');
    const maya = userId('Maya');
    // Delivered far in the future: the Owlery's own read gate says a letter in
    // flight is not readable by its recipient, and the voice must not disagree.
    const voice = await plantVoiceLetter(app, nora, maya, {
      deliverAt: '2099-01-01T00:00:00.000Z',
    });
    expect(
      (await fetchMedia(app, voice, { cookie: sessionFor(app, maya) })).status,
    ).toBe(403);
    // Her own outgoing letter is hers throughout.
    expect(
      (await fetchMedia(app, voice, { cookie: sessionFor(app, nora) })).status,
    ).toBe(200);
    app.db.close();
  });

  test('a broadcast is for the whole family, and a hash no module claims is untouched', async () => {
    const app = freshApp();
    const broadcast = await plantVoiceLetter(app, userId('Nora'), 'everyone');
    for (const name of ['Alex', 'Sam', 'Maya', 'Leo', 'Eli']) {
      const response = await fetchMedia(app, broadcast, {
        cookie: sessionFor(app, userId(name)),
      });
      expect(`${name} → ${response.status}`).toBe(`${name} → 200`);
    }

    // An orphan hash — stored, referenced by nothing — keeps the behaviour it
    // has always had, which is what "a module abstains" has to mean.
    const orphan = await storeMedia(
      app.db,
      new File([OGG.slice().buffer as ArrayBuffer], 'orphan.ogg', { type: 'audio/ogg' }),
      userId('Nora'),
    );
    expect(
      (await fetchMedia(app, orphan.id, { cookie: sessionFor(app, userId('Leo')) })).status,
    ).toBe(200);
    app.db.close();
  });

  test("a Keeper's agent follows the Keeper, live", async () => {
    const app = freshApp();
    const voice = await plantVoiceLetter(app, userId('Nora'), userId('Maya'));
    const bearer = plantToken(app, userId('Alex'));
    expect((await fetchMedia(app, voice, { bearer })).status).toBe(200);
    updateUser(app.db, userId('Alex'), { role: 'member' });
    expect((await fetchMedia(app, voice, { bearer })).status).toBe(403);
    updateUser(app.db, userId('Alex'), { role: 'admin' });
    expect((await fetchMedia(app, voice, { bearer })).status).toBe(200);
    app.db.close();
  });

  test("a picture only a new Remembrall card uses is the scriptorium's to answer for", async () => {
    const app = freshApp();
    const picture = await storeMedia(
      app.db,
      new File([OGG.slice().buffer as ArrayBuffer], `${rid('study')}.ogg`, { type: 'audio/ogg' }),
      userId('Alex'),
    );
    plantStudyNoteMedia(app.db, picture.id);
    // The corpus is real: the id is in the new store's list and in no old card.
    expect(
      app.db
        .query<{ n: number }, [string]>(
          'SELECT COUNT(*) AS n FROM scriptorium_note_media WHERE media_id = ?',
        )
        .get(picture.id)!.n,
    ).toBe(1);
    expect(
      app.db
        .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM notes WHERE media IS NOT NULL')
        .get()!.n,
    ).toBe(0);

    // The module votes (family content) instead of abstaining as if no card used it.
    expect(maySeeCardMedia(app.db, NOBODY, picture.id)).toBe(true);
    expect(referencedMedia(app.db, [{ id: 'scriptorium' }])).toContain(picture.id);
    expect(
      (await fetchMedia(app, picture.id, { cookie: sessionFor(app, userId('Leo')) })).status,
    ).toBe(200);

    // The same bytes as a private voice letter: the Owlery's refusal still decides.
    const voice = await plantVoiceLetter(app, userId('Nora'), userId('Maya'));
    plantStudyNoteMedia(app.db, voice);
    expect(maySeeCardMedia(app.db, NOBODY, voice)).toBe(true);
    expect(
      (await fetchMedia(app, voice, { cookie: sessionFor(app, userId('Leo')) })).status,
    ).toBe(403);
    expect(
      (await fetchMedia(app, voice, { cookie: sessionFor(app, userId('Maya')) })).status,
    ).toBe(200);
    app.db.close();
  });

  test('CORPUS: the door asks every module that can store a media reference', () => {
    const app = freshApp();

    // Every column in the live schema whose name could carry a media id, found
    // by looking rather than by being told. A future module's `foo_media_id`
    // lands here on its first migration.
    const tables = app.db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all()
      .map(({ name }) => name)
      .filter((name) => name !== 'media');
    expect(tables.length).toBeGreaterThan(20);

    const found: string[] = [];
    for (const table of tables) {
      const columns = app.db
        .query<{ name: string }, []>(`PRAGMA table_info("${table}")`)
        .all()
        .map(({ name }) => name);
      expect(columns.length).toBeGreaterThan(0);
      for (const column of columns) {
        if (/media/i.test(column)) found.push(`${table}.${column}`);
      }
    }
    // Audit the audit: the scan must actually find something, or this whole
    // test passes over an empty corpus and proves nothing.
    expect(found.length).toBeGreaterThan(0);

    // Every media-bearing column, and the module that answers for it at the
    // door. A column here whose module is missing from MEDIA_GATES is a private
    // file served to anyone with core:read.
    const ANSWERED_BY: Record<string, string> = {
      'owlery_letters.voice_media_id': 'owlery',
      'notes.media': 'scriptorium',
      'scriptorium_note_media.media_id': 'scriptorium',
      'map_plans.picture_media_id': 'map',
      'map_plans.ink_media_id': 'map',
    };
    expect(found.slice().sort()).toEqual(Object.keys(ANSWERED_BY).sort());

    const gated = new Set(MEDIA_GATES.map((gate) => gate.module));
    expect(gated.size).toBeGreaterThan(0);
    for (const [column, module] of Object.entries(ANSWERED_BY)) {
      expect(`${column} → ${gated.has(module)}`).toBe(`${column} → true`);
    }
    // And every gate names a REGISTERED module — a gate for a module that no
    // longer exists is a silent no-op, not a guard.
    for (const gate of MEDIA_GATES) {
      expect(`${gate.module} registered → ${MODULES.some(({ id }) => id === gate.module)}`).toBe(
        `${gate.module} registered → true`,
      );
    }

    // Give every schema-visible branch its own id. Shared ids would let one
    // working branch hide another missing branch in the Set returned by the
    // reference walker.
    const referenceIds: Record<string, string> = {
      'owlery_letters.voice_media_id': rid('owlery-media'),
      'notes.media': rid('scriptorium-media'),
      'scriptorium_note_media.media_id': rid('study-media'),
      'map_plans.picture_media_id': rid('map-picture'),
      'map_plans.ink_media_id': rid('map-ink'),
    };
    const draftIllustrationId = rid('draft-media');
    const plantedIds = [...Object.values(referenceIds), draftIllustrationId];
    expect(plantedIds.length).toBeGreaterThan(0);
    expect(new Set(plantedIds).size).toBe(plantedIds.length);

    const at = '2026-08-24T12:00:00.000Z';
    for (const id of plantedIds) {
      app.db
        .query(
          `INSERT INTO media (id, kind, mime, ext, bytes, original, uploaded_by, created_at)
           VALUES (?, 'audio', 'audio/ogg', 'ogg', 32, NULL, NULL, ?)`,
        )
        .run(id, at);
    }
    app.db
      .query(
        `INSERT INTO decks (id, slug, name, description, visibility, created_at)
         VALUES ('door-corpus', 'door-corpus', 'Door corpus', NULL, 'family', ?)`,
      )
      .run(at);
    app.db
      .query(
        `INSERT INTO notes
           (id, deck_id, kind, text, prompt, media, visibility, sort, created_at, updated_at)
         VALUES ('door-corpus-note', 'door-corpus', 'basic', 'Back', 'Front', ?,
                 'family', 0, ?, ?)`,
      )
      .run(JSON.stringify({ front: { audio: referenceIds['notes.media'] } }), at, at);
    app.db
      .query(
        `INSERT INTO owlery_letters
           (id, sender, audience, voice_media_id, voice_seconds, sent_at, deliver_at)
         VALUES ('door-corpus-letter', ?, ?, ?, 8, ?, ?)`,
      )
      .run(
        userId('Nora'),
        userId('Maya'),
        referenceIds['owlery_letters.voice_media_id'],
        at,
        at,
      );
    app.db
      .query(
        `INSERT INTO draft_sets
           (id, reference, payload, status, created_by, created_at, updated_at)
         VALUES ('door-corpus-draft', 'Door corpus', ?, 'draft', ?, ?, ?)`,
      )
      .run(
        JSON.stringify({ illustration_media_id: draftIllustrationId }),
        userId('Alex'),
        at,
        at,
      );

    plantStudyNoteMedia(app.db, referenceIds['scriptorium_note_media.media_id']!, 'door-corpus');
    app.db
      .query('INSERT INTO map_plans (floor, picture_media_id, ink_media_id, updated_at) VALUES (1, ?, ?, ?)')
      .run(referenceIds['map_plans.picture_media_id']!, referenceIds['map_plans.ink_media_id']!, at);

    const everyReference = new Set(referencedMedia(app.db));
    for (const [column, module] of Object.entries(ANSWERED_BY)) {
      const id = referenceIds[column]!;
      expect(`${column} found → ${everyReference.has(id)}`).toBe(`${column} found → true`);

      // And the module's gate at the door votes on that id rather than
      // abstaining: an abstention is what an unclaimed hash gets.
      const gate = MEDIA_GATES.find((g) => g.module === module)!;
      expect(`${column} gate votes → ${gate.may(app.db, NOBODY, id) !== null}`).toBe(
        `${column} gate votes → true`,
      );

      const onlyThisModule = new Set(referencedMedia(app.db, [{ id: module }]));
      for (const [otherColumn, otherId] of Object.entries(referenceIds)) {
        // A module's walk holds the ids of exactly the columns it answers for:
        // its own, a sibling column of the same module's, and no other module's.
        expect(`${module} includes ${otherColumn} → ${onlyThisModule.has(otherId)}`).toBe(
          `${module} includes ${otherColumn} → ${ANSWERED_BY[otherColumn] === module}`,
        );
      }
    }
    expect(`draft_sets payload found → ${everyReference.has(draftIllustrationId)}`).toBe(
      'draft_sets payload found → true',
    );
    app.db.close();
  });

  test('the reference walker leaves an absent Owlery table alone', () => {
    const withoutOwlery = MODULES.filter(({ id }) => id !== 'owlery');
    const db = openDb(
      join(tmp, `${rid('owleryless-media-walk')}.sqlite`),
      allMigrations(withoutOwlery),
    );
    seedUsers(db);
    expect(
      db
        .query<{ n: number }, []>(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'owlery_letters'",
        )
        .get()!.n,
    ).toBe(0);
    expect(() => referencedMedia(db)).not.toThrow();
    db.close();
  });

  test('deleting a Scriptorium draft cannot discard bytes still carried by an Owlery letter', async () => {
    const app = freshApp();
    const mediaId = await plantVoiceLetter(app, userId('Nora'), userId('Maya'));
    const at = '2026-08-24T12:00:00.000Z';
    app.db
      .query(
        `INSERT INTO draft_sets
           (id, reference, payload, status, created_by, created_at, updated_at)
         VALUES ('shared-voice-draft', 'Psalm 119:105', ?, 'draft', ?, ?, ?)`,
      )
      .run(
        JSON.stringify({ illustration_media_id: mediaId }),
        userId('Alex'),
        at,
        at,
      );

    app.db.query("DELETE FROM draft_sets WHERE id = 'shared-voice-draft'").run();
    expect(discardUnreferencedMediaRow(app.db, mediaId)).toBe(false);

    const persisted = getMedia(app.db, mediaId);
    expect(persisted.row.id).toBe(mediaId);
    expect(new Uint8Array(persisted.bytes)).toEqual(OGG);
    app.db.close();
  });
});
