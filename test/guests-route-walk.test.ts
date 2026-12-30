import { setHouseSettings } from '../server/house-settings.ts';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, familyGrants, getUser, mintToken, scopesForUser, setGrants } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { matchPath } from '../server/lib/http.ts';
import { MODULES } from '../server/modules/index.ts';
import { dayKey } from '../server/modules/scriptorium/day.ts';
import { ensureStates } from '../server/modules/scriptorium/index.ts';
import { insertCard as insertStudyCard, insertDeck as insertStudyDeck, insertNote as insertStudyNote } from '../server/modules/scriptorium/study/store.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { ADMIN_ROUTES, CORE_ROUTES, moduleRoutes, panelRoutes, type RouteProbe } from '../tools/agent-reach.ts';

const exemptions: Record<string, string> = {
  '/api/admin/stats/overview': 'Keeper-only route: account and activity management',
  '/api/admin/stats/log': 'Keeper-only route: account and activity management',
  '/api/admin/people': 'Keeper-only route: identity and guest-grant management',
  '/api/admin/illuminator': 'Keeper-only route: provider settings',
  '/api/admin/sessions': 'Keeper-only route: signed-in account management',
  '/api/admin/audit': 'Keeper-only route: identity-bearing administrative audit',
  '/api/admin/tokens': 'Keeper-only route: bound-agent account management',
  '/api/admin/scopes': 'Keeper-only route: token scope vocabulary',
  '/api/audit': 'Keeper-only route: identity-bearing administrative audit',
  '/api/m/calendar/keeper': 'Keeper-only route: named-person feed settings',
  '/api/m/scriptorium/ladder?user': 'Keeper-only route: explicitly selected learner ladder',
};

function anonymous(text: string, guest: { id: string; name: string; glyph: string }): string[] {
  return [guest.id, guest.name, guest.glyph].filter((identity) => text.includes(identity));
}

test('ISC-377: registry GET route walk hides an active guest from family people and a bound member agent', async () => {
  const savedEnv = Object.entries(process.env).filter(([key]) => key.startsWith('BURROW_'));
  for (const [key] of savedEnv) delete process.env[key];
  process.env.BURROW_TZ = 'America/Chicago';
  const realFetch = globalThis.fetch;
  let networkAttempts = 0;
  globalThis.fetch = (() => { networkAttempts++; throw new Error('guest route walk forbids network'); }) as unknown as typeof fetch;
  const dir = mkdtempSync(join(tmpdir(), 'guests-route-walk-'));
  const app = createApp(join(dir, 'db.sqlite'));
  try {
    seedUsers(app.db);
    const guest = createUser(app.db, { name: 'Route Guest __fixture__', username: 'route.guest.fixture', role: 'guest', auth_kind: 'password', glyph: '🧪' });
    setGrants(app.db, guest.id, familyGrants(MODULES.map((module) => module.id)));
    const alex = userId('Alex');
    const nora = userId('Nora');
    const cookies = new Map<string, string>();
    const writeRoutes = moduleRoutes().filter((route) => !route.admin && !['GET', 'HEAD'].includes(route.method));
    const writes = new Set<string>();
    function recordWrite(method: string, path: string) {
      const route = writeRoutes.find((route) => route.method === method && matchPath(route.path, path));
      if (route) writes.add(`${route.method} ${route.path}`);
    }
    function cookie(who: string) {
      if (!cookies.has(who)) {
        const raw = rid('session');
        app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
          .run(sha256(raw), who, new Date().toISOString(), '2099-01-01T00:00:00Z');
        cookies.set(who, `${COOKIE}=${raw}`);
      }
      return cookies.get(who)!;
    }
    async function call(who: string, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', status = 200) {
      const response = await app.fetch(new Request(`http://burrow.local${path}`, {
        method, headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie: cookie(who), 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const value = await response.json() as any;
      expect(response.status, `${method} ${path}: ${JSON.stringify(value)}`).toBe(status);
      if (who === guest.id) recordWrite(method, path);
      return value;
    }
    const at = new Date().toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const today = dayKey(new Date());
    const ids: Record<string, string[]> = {};
    const evidence: Array<[string, string, string]> = [];
    function row(module: string, table: string, column: string) { evidence.push([module, table, column]); }

    const fixtures: Record<string, () => Promise<void>> = {
      music: async () => {
        app.db.query('INSERT INTO module_grants(user_id,module_id,created_at) VALUES(?,?,?)').run(guest.id, 'music', at);
        const musicWrites = moduleRoutes().filter(route => route.group === 'music' && !route.admin && route.method !== 'GET');
        expect(musicWrites.length).toBe(5);
        for (const route of musicWrites) expect(await call(guest.id, route.path, {}, route.method, 403)).toEqual({ error: 'forbidden', message: 'this needs the music:write scope' });
        for (const route of moduleRoutes().filter(route => route.group === 'music' && route.method === 'GET')) await call(guest.id, route.path, undefined, 'GET', 403);
      },
      scriptorium: async () => {
        const deck = await call(guest.id, '/api/m/scriptorium/decks', { name: '__route_walk_deck__' });
        const note = await call(guest.id, `/api/m/scriptorium/decks/${deck.slug}/notes`, { kind: 'basic', prompt: 'Fixture question', text: 'Fixture answer' });
        await call(guest.id, `/api/m/scriptorium/notes/${note.id}`, { text: 'Fixture revised answer' }, 'PATCH', 403);
        await call(guest.id, '/api/m/scriptorium/prefs', { new_per_day: 2 }, 'PATCH');
        for (const action of ['start', 'reveal', 'answer', 'continue', 'finish']) {
          await call(guest.id, `/api/m/scriptorium/guided/${action}`, {}, 'POST', 409);
        }
        await call(guest.id, `/api/m/scriptorium/decks/${deck.slug}/study`, { studying: true });
        ensureStates(app.db, guest.id);
        const card = app.db.query<{ id: string }, [string]>('SELECT id FROM cards WHERE note_id=?').get(note.id)!;
        await call(guest.id, '/api/m/scriptorium/review', { card_id: card.id, rating: 3 });
        await call(guest.id, '/api/m/scriptorium/undo', {});
        await call(guest.id, '/api/m/scriptorium/review', { card_id: card.id, rating: 3 });
        await call(guest.id, `/api/m/scriptorium/cards/${card.id}/act`, { action: 'due' });
        const verse = await call(guest.id, `/api/m/scriptorium/decks/${deck.slug}/notes`, { kind: 'verse', reference: 'John 3:16', text: 'For God so loved the world' });
        await call(guest.id, `/api/m/scriptorium/verses/${verse.id}/act`, { action: 'due' });
        const disposable = await call(guest.id, `/api/m/scriptorium/decks/${deck.slug}/notes`, { kind: 'basic', prompt: 'Fixture disposable', text: 'Fixture answer' });
        await call(guest.id, `/api/m/scriptorium/notes/${disposable.id}`, {}, 'DELETE', 403);
        await call(guest.id, '/api/m/scriptorium/preview', { kind: 'basic', prompt: 'Fixture preview', text: 'Fixture answer' });
        ids.scriptorium = [note.id]; ids.slug = [deck.slug];
        row('scriptorium', 'decks', 'created_by'); row('scriptorium', 'notes', 'created_by');
        const study = '/api/m/scriptorium/study';
        const studyWrites: Array<[string, unknown]> = [
          [`${study}/decks`, { name: '__route_walk_deck__' }],
          [`${study}/decks/${deck.slug}/members`, { studying: true }],
          [`${study}/answer`, { answer_id: 'route-walk-answer-0', card_id: 'fixture-missing', rating: 3 }],
          [`${study}/undo`, {}],
          [`${study}/cards/fixture-missing/act`, { action: 'bury' }],
        ];
        studyWrites.push(
          [`${study}/piles/build`, { reference: 'John 3:16', text: 'For God so loved the world' }],
          [`${study}/decks/${deck.slug}/verses`, { reference: 'John 3:16', text: 'For God so loved the world', pile: [] }],
          [`${study}/decks/${deck.slug}/notes`, { kind: 'basic', fields: { front: 'Fixture question', back: 'Fixture answer' } }],
        );
        for (const [path, body] of studyWrites) {
          expect((await call(guest.id, path, body, 'POST', 409)).error).toBe('not_switched');
        }
        for (const method of ['PATCH', 'DELETE']) {
          expect((await call(guest.id, `${study}/notes/fixture-missing`, {}, method, 409)).error).toBe('not_switched');
        }
        app.db.query("INSERT INTO scriptorium_switch (id, switched_at, switched_by, code_commit, snapshot_sha256, counts) VALUES (1, ?, 'route-walk', 'route-walk', 'route-walk', '{}')").run(past);
        const studyDeck = await call(guest.id, `${study}/decks`, { name: '__route_walk_deck__' });
        expect(studyDeck.slug).toBe(deck.slug);
        const studyDeckId = app.db.query<{ id: string }, [string]>('SELECT id FROM scriptorium_decks WHERE slug = ?').get(deck.slug)!.id;
        const studyNote = insertStudyNote(app.db, { deckId: studyDeckId, verseId: null, kind: 'basic', fields: { front: 'Fixture question' }, pileKind: null, place: 0, origin: 'added', createdBy: guest.id, at });
        insertStudyCard(app.db, { noteId: studyNote.id, ord: 0, at });
        await call(guest.id, `${study}/decks/${deck.slug}/members`, { studying: true });
        const first = await call(guest.id, `${study}/decks/${deck.slug}/next`);
        await call(guest.id, `${study}/answer`, { answer_id: 'route-walk-answer-1', card_id: first.card.id, rating: 3 });
        await call(guest.id, `${study}/undo`, {});
        await call(guest.id, `${study}/answer`, { answer_id: 'route-walk-answer-2', card_id: first.card.id, rating: 3 });
        await call(guest.id, `${study}/cards/${first.card.id}/act`, { action: 'bury' });
        const versesDeck = insertStudyDeck(app.db, { name: '__route_walk_verses__', kind: 'verses', sort: 0, createdBy: null, at });
        const proposal = await call(guest.id, `${study}/piles/build`, { reference: 'Genesis 1:1', text: 'In the beginning God created the heaven and the earth.' });
        await call(guest.id, `${study}/decks/${versesDeck.slug}/verses`, { reference: proposal.reference, text: proposal.text, pile: proposal.pile });
        const added = await call(guest.id, `${study}/decks/${deck.slug}/notes`, { kind: 'cloze', fields: { text: 'Fixture {{c1::cloze}} card' } });
        await call(guest.id, `${study}/notes/${added.id}`, { fields: { text: 'Fixture {{c1::revised}} card' } }, 'PATCH', 403);
        await call(guest.id, `${study}/notes/${added.id}`, {}, 'DELETE', 403);
        row('scriptorium', 'scriptorium_verses', 'created_by');
        row('scriptorium', 'scriptorium_notes', 'created_by');
        row('scriptorium', 'scriptorium_pile_saves', 'by_user');
        row('scriptorium', 'scriptorium_decks', 'created_by');
        row('scriptorium', 'scriptorium_deck_members', 'user_id');
        row('scriptorium', 'scriptorium_answers', 'user_id');
        row('scriptorium', 'scriptorium_actions', 'user_id');
      },
      owlery: async () => {
        await call(guest.id, '/api/m/owlery/owl', { portrait: 2, name: 'Fixture refused owl' }, 'POST', 400);
        for (const [person, portrait, name] of [[guest.id, 2, guest.name], [alex, 1, 'Fixture owl'], [nora, 3, 'Fixture member owl']] as const) {
          app.db.query('INSERT INTO owlery_owls(user_id,portrait,name,claimed_at) VALUES(?,?,?,?)').run(person, portrait, name, past);
        }
        const letters: string[] = [];
        for (const audience of [alex, 'everyone']) {
          const sent = await call(guest.id, '/api/m/owlery/letters', { audience, body_text: 'Fixture guest letter' });
          app.db.query('UPDATE owlery_letters SET sent_at=?,deliver_at=? WHERE id=?').run(past, past, sent.id);
          letters.push(sent.id);
        }
        for (const sender of [alex, nora]) {
          const id = rid('fixture-letter');
          app.db.query('INSERT INTO owlery_letters(id,sender,audience,body_text,sent_at,deliver_at) VALUES(?,?,?,\'Fixture retained recipient\',?,?)')
            .run(id, sender, guest.id, past, past);
          await call(guest.id, `/api/m/owlery/letters/${id}/open`, {});
          letters.push(id);
        }
        await call(alex, `/api/m/owlery/letters/${letters[0]}/open`, {});
        await call(guest.id, `/api/m/owlery/letters/${letters[0]}/reaction`, { reaction: 'heart' }, 'POST', 404);
        await call(guest.id, '/api/m/owlery/reactions/seen', { through: past });
        await call(guest.id, '/api/m/owlery/owl/feed', {});
        await call(guest.id, '/api/m/owlery/owl/preen', {});
        ids.owlery = letters;
        row('owlery', 'owlery_owls', 'user_id'); row('owlery', 'owlery_letters', 'sender'); row('owlery', 'owlery_letters', 'audience');
      },
      calendar: async () => {
        await call(guest.id, '/api/m/calendar/countdowns/voice', { name: 'Fixture trip' }, 'POST', 403);
        const spoken = { key: 'route-walk-voice-key', title: 'Fixture event', day: '2026-12-12', start: '09:00' };
        await call(guest.id, '/api/m/calendar/events/voice', spoken, 'POST', 403);
        Object.assign(process.env, { BURROW_PAT_TOKEN_ID: 'agent_fixture_not_a_session', BURROW_PAT_USERNAME: 'route.guest.fixture', BURROW_WALL_NETS: '127.0.0.1' });
        try {
          await call(guest.id, '/api/m/calendar/countdowns/voice', { name: 'Fixture trip' }, 'POST', 403);
          await call(guest.id, '/api/m/calendar/events/voice', spoken, 'POST', 403);
        } finally {
          for (const key of ['BURROW_PAT_TOKEN_ID', 'BURROW_PAT_USERNAME', 'BURROW_WALL_NETS']) delete process.env[key];
        }
      },
      grocery: async () => {
        const item = await call(guest.id, '/api/m/grocery/items', { name: '__route_walk_item__' });
        await call(guest.id, `/api/m/grocery/items/${item.id}/done`, {});
        await call(guest.id, '/api/m/grocery/items', { name: '__route_walk_open_item__' });
        await call(guest.id, '/api/m/grocery/print', {});
        await call(guest.id, '/api/m/grocery/dinner/voice', { dish: 'Fixture dish' }, 'POST', 403);
        Object.assign(process.env, { BURROW_PAT_TOKEN_ID: 'agent_fixture_not_a_session', BURROW_PAT_USERNAME: 'route.guest.fixture', BURROW_WALL_NETS: '127.0.0.1' });
        try {
          await call(guest.id, '/api/m/grocery/dinner/voice', { dish: 'Fixture dish' }, 'POST', 403);
        } finally {
          for (const key of ['BURROW_PAT_TOKEN_ID', 'BURROW_PAT_USERNAME', 'BURROW_WALL_NETS']) delete process.env[key];
        }
        row('grocery', 'grocery_items', 'added_by');
      },
      tasks: async () => {
        for (const [path, body] of [
          ['/api/m/tasks/marks', {task_id:'task_seed_bed',done:true}],
          ['/api/m/tasks/steps', {task_id:'task_seed_bed',step_id:'missing',done:true}],
          ['/api/m/tasks/tasks/task_seed_bed/narration', {}],
        ] as const) await call(guest.id,path,body,'POST',403);
        // Koin are never a guest's, with the kids switch on or off.
        for (const kids of ['on', 'off'] as const) {
          setHouseSettings(app.db, { kids });
          for (const path of ['redeem', '1/finish', '1/put-back']) await call(guest.id, `/api/m/tasks/koin/mine/${path}`, {}, 'POST', 403);
        }
        setHouseSettings(app.db, { kids: 'on' });
      },
      map: async () => {
        await call(guest.id, '/api/m/map/dinner', {}, 'POST', 403);
        for (const route of moduleRoutes().filter((route) => route.group === 'map' && !route.admin && route.method !== 'GET')) {
          const response = await app.fetch(new Request(`http://burrow.local${route.path}`, {
            method: route.method, headers: { host: 'burrow.local', cookie: cookie(guest.id), 'content-type': 'application/json' }, body: '{}',
          }));
          expect([200, 400, 404, 409, 503], route.path).toContain(response.status);
          recordWrite(route.method, route.path);
        }
      },
    };
    const writableModules = MODULES.filter((module) => module.routes.some((route) => !route.admin && !['GET', 'HEAD'].includes(route.method)));
    expect(writableModules.length).toBe(7);
    expect(Object.keys(fixtures).sort()).toEqual(writableModules.map((module) => module.id).sort());
    for (const module of writableModules) await fixtures[module.id]!();
    expect([...writes].sort(), 'every guest write route has a fixture action or an explicit refusal').toEqual(writeRoutes.map((route) => `${route.method} ${route.path}`).sort());
    expect(evidence.length).toBeGreaterThanOrEqual(8);
    for (const [module, table, column] of evidence) {
      expect(app.db.query<{ n: number }, [string]>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column}=?`).get(guest.id)!.n, `${module}: ${table}.${column}`).toBeGreaterThan(0);
    }

    const routes = [...CORE_ROUTES, ...ADMIN_ROUTES, ...moduleRoutes(), ...panelRoutes()].filter((route) => route.method === 'GET');
    const paths = new Set(routes.map((route) => route.path));
    for (const [path, reason] of Object.entries(exemptions)) {
      expect(paths.has(path.split('?')[0]!), `stale exemption: ${path}`).toBe(true);
      expect(reason).toMatch(/^Keeper-only route: .+/);
    }
    const memberScopes = scopesForUser(app.db, getUser(app.db, nora)!).filter(scope => scope.endsWith(':read'));
    const token = mintToken(app.db, 'fixture route walk member', memberScopes, nora).token;
    const viewers: Array<{ name: string; user: string; headers: Record<string, string> }> = [
      { name: 'Alex', user: alex, headers: { cookie: cookie(alex) } },
      { name: 'Nora', user: nora, headers: { cookie: cookie(nora) } },
      { name: 'Nora agent', user: nora, headers: { authorization: `Bearer ${token}` } },
    ];
    function variants(route: RouteProbe, viewer: string): string[] {
      const values: Record<string, string[]> = {
        id: ids[route.group] ?? ['fixture-missing'],
        userId: [viewer],
        slug: ids.slug!,
        key: ['0'.repeat(64)],
        book: ['John', 'Romans'],
        chapter: ['3', '8'],
        day: ['1'],
        entityId: ['fixture-missing'],
        year: ['2012', '1998'],
        server: ['primary'],
      };
      let filled = [route.path];
      for (const parameter of route.path.matchAll(/:([a-zA-Z]+)/g)) filled = filled.flatMap((path) => values[parameter[1]!]!.map((value) => path.replace(parameter[0], encodeURIComponent(value))));
      if (route.path === '/api/m/scriptorium/decks/:slug/notes') filled.push(`${filled[0]}?q=Fixture`);
      if (route.path === '/api/m/owlery/chest') filled.push(`${route.path}?with=sent`);
      if (route.path === '/api/m/scriptorium/ladder') filled.push(`${route.path}?user=${guest.id}`);
      if (route.path.endsWith('/passage')) filled = filled.map((path) => `${path}?ref=John%203:16`);
      if (route.path === '/api/m/calendar/events') filled = [`${route.path}?from=${today}&to=${today}`];
      return filled;
    }
    const leaks: string[] = [];
    const usedExemptions = new Set<string>();
    let walked = 0;
    for (const route of routes) for (const viewer of viewers) for (const path of variants(route, viewer.user)) {
      const response = await app.fetch(new Request(`http://burrow.local${path}`, { headers: { host: 'burrow.local', ...viewer.headers } }));
      expect(response.status, `${viewer.name} ${path}`).toBeLessThan(500);
      const text = await response.text();
      walked++;
      const named = path.includes(`user=${guest.id}`) ? `${route.path}?user` : route.path.includes(':userId') && path.endsWith(guest.id) ? `${route.path}?guest` : route.path;
      const authorizedManagement = viewer.user === alex;
      if (exemptions[named] && authorizedManagement) { usedExemptions.add(named); continue; }
      const type = response.headers.get('content-type') ?? '';
      if (type.includes('json') || type.includes('html')) {
        const found = anonymous(text, guest);
        if (found.length) leaks.push(`${viewer.name} ${path} (${response.status}): ${text}`);
      }
    }
    expect(walked).toBeGreaterThan(100);
    expect([...usedExemptions].sort()).toEqual(Object.keys(exemptions).sort());
    expect(networkAttempts).toBe(0);
    console.log(`guest route walk: ${routes.length} GET patterns, ${walked} responses, ${Object.keys(exemptions).length} named exemptions, ${writes.size} write routes, ${evidence.length} populated identity columns`);
    expect(leaks, 'family responses carrying guest identity').toEqual([]);
    const decks = await call(guest.id, '/api/m/scriptorium/decks');
    expect(decks.find((deck: any) => deck.slug === ids.slug![0]).created_by).toBe(guest.id);
    const notes = await call(guest.id, `/api/m/scriptorium/decks/${ids.slug![0]}/notes`);
    expect(notes.notes[0].created_by).toBe(guest.id);
    expect((await call(guest.id, `/api/m/scriptorium/notes/${ids.scriptorium![0]}`)).created_by).toBe(guest.id);
    expect(app.db.query('SELECT created_by FROM notes WHERE id=?').get(ids.scriptorium![0]!)).toEqual({ created_by: guest.id });
    expect(app.db.query('SELECT created_by FROM decks WHERE slug=?').get(ids.slug![0]!)).toEqual({ created_by: guest.id });
    await call(guest.id, '/api/m/tasks/today', undefined, 'GET', 403);
    app.db.query('INSERT INTO module_grants(user_id,module_id,created_at) VALUES(?,?,?)').run(guest.id, 'pensieve', at);
    const pensieveRoutes = moduleRoutes().filter((route) => route.group === 'pensieve');
    // People linking Task 2 added the Faces page's link PUT and unlink DELETE.
    expect(pensieveRoutes.filter((route) => route.method !== 'GET').map((route) => `${route.method} ${route.path}`)).toEqual(['PUT /api/m/pensieve/mapping/:personId', 'PUT /api/m/pensieve/mapping/:server/:personId', 'PUT /api/m/pensieve/faces/:id/photo', 'PUT /api/m/pensieve/faces/:id/links', 'DELETE /api/m/pensieve/faces/:id/links/:server/:personId', 'PUT /api/m/pensieve/faces/:id/names', 'PUT /api/m/pensieve/front', 'PUT /api/m/pensieve/wall-sources']);
    for (const route of pensieveRoutes) {
      const path = route.path.replace(':id', 'fixture-missing').replace(':personId', 'fixture-missing').replace(':server', 'primary').replace(':userId', 'fixture-missing');
      expect(await call(guest.id, path, route.method === 'GET' ? undefined : { userId: null }, route.method, 403))
        .toEqual({ error: 'forbidden', message: `this needs the pensieve:${route.method === 'GET' ? 'read' : 'write'} scope` });
    }
  } finally {
    app.db.close(); rmSync(dir, { recursive: true, force: true });
    globalThis.fetch = realFetch;
    delete process.env.BURROW_TZ;
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}, 30_000);
