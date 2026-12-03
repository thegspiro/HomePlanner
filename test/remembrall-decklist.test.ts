// The new Remembrall's deck list, server half (P5): one row per deck the person studies
// (ISC-12), three numbers under Anki's column words (ISC-13), the empty line with its link to Browse
// (ISC-19), Anki's actions (ISC-16, the server half; the layout test is the client's), and who may
// edit a deck's cards (ISC-32, ISC-96). Every study route sleeps until the switch (409 not_switched).
import { describe, expect, test } from 'bun:test';
// The app (and with it the module registry) loads before any one module's file, as in the server.
import { SAM, LEO, MAYA, ALEX, NORA, routeHouse, studyRowCounts } from './fixtures/remembrall-routes.ts';
import type { Actor, User } from '../server/auth.ts';
import { getUser } from '../server/actor.ts';
import { canChangeNotes } from '../server/modules/scriptorium/index.ts';
import { deckQueue } from '../server/modules/scriptorium/study/queue.ts';
import { DECK_LIST_COLUMNS, NO_DECKS, mayEditCards, studyRoutes } from '../server/modules/scriptorium/study/routes.ts';
import { todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { putCardState, type CardState } from '../server/modules/scriptorium/study/store.ts';
import { makeDeck, makeNote } from './fixtures/remembrall-study.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DeckListView, type CreateDeckState } from '../client/src/screens/remembrall/DeckList.tsx';
import type { Person, StudyDeckList } from '../client/src/api.ts';
import { controlsOf, studyHouse, textOf } from './fixtures/remembrall-client.ts';
import { screen } from './fixtures/remembrall-screens.ts';
import { RemembrallRouter } from '../client/src/screens/remembrall/Router.tsx';
import type { ReactElement } from 'react';

const MIN = 60_000;

function review(day: string): CardState {
  return {
    type: 2, due_at: null, due_day: day, interval_days: 3, stability: 4, difficulty: 5, step: 0, reps: 3, lapses: 0,
    last_review_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), last_review_day: day, suspended: 0, buried_on: null,
    buried_kind: null, leech: 0,
  };
}

function learning(dueMs: number, day: string): CardState {
  return {
    type: 1, due_at: new Date(dueMs).toISOString(), due_day: null, interval_days: 0, stability: 2, difficulty: 5, step: 1, reps: 1,
    lapses: 0, last_review_at: new Date(Date.now() - MIN).toISOString(), last_review_day: day, suspended: 0, buried_on: null,
    buried_kind: null, leech: 0,
  };
}

/** Three decks: Maya studies two, Leo one, Nora none; each deck holds new, learning and due cards for Maya. */
function house() {
  const h = routeHouse();
  const today = todayOf({ now: Date.now() });
  const verses = makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: [MAYA, ALEX] });
  const catechism = makeDeck(h.db, { name: 'Catechism', members: [MAYA, LEO] });
  const recitation = makeDeck(h.db, { name: 'Recitation', members: [LEO] });
  for (const deckId of [verses, catechism, recitation]) {
    const cards = Array.from({ length: 8 }, (_, place) => makeNote(h.db, { deckId, kind: 'basic', place }).cards[0]!);
    putCardState(h.db, cards[0]!, MAYA, review(today));
    putCardState(h.db, cards[1]!, MAYA, review(today));
    putCardState(h.db, cards[2]!, MAYA, learning(Date.now() - MIN, today));
  }
  return { ...h, today, decks: { verses, catechism, recitation } };
}

describe('ISC-12 · the deck list lists exactly the decks the person studies', () => {
  test('lists exactly the decks the person studies', async () => {
    const h = house();
    const maya = await h.call(MAYA, 'GET', '/study/decks');
    expect(maya.status).toBe(200);
    expect(maya.body.decks.map((d: any) => d.name)).toEqual(['Catechism', 'Family Verses']);
    expect(maya.body.decks.map((d: any) => d.id).sort()).toEqual([h.decks.catechism, h.decks.verses].sort());
    const leo = await h.call(LEO, 'GET', '/study/decks');
    expect(leo.body.decks.map((d: any) => d.name)).toEqual(['Catechism', 'Recitation']);
    // A deck she stops studying leaves her list and no one else's.
    h.db.query('DELETE FROM scriptorium_deck_members WHERE deck_id = ? AND user_id = ?').run(h.decks.catechism, MAYA);
    expect((await h.call(MAYA, 'GET', '/study/decks')).body.decks.map((d: any) => d.name)).toEqual(['Family Verses']);
    expect((await h.call(LEO, 'GET', '/study/decks')).body.decks.map((d: any) => d.name)).toEqual(['Catechism', 'Recitation']);
  });

  test('a parent may read a girl\'s list; a girl may not read her sister\'s', async () => {
    const h = house();
    const asParent = await h.call(ALEX, 'GET', `/study/decks?user=${MAYA}`);
    expect(asParent.status).toBe(200);
    expect(asParent.body.user).toBe(MAYA);
    expect(asParent.body.decks.map((d: any) => d.name)).toEqual(['Catechism', 'Family Verses']);
    const sister = await h.call(LEO, 'GET', `/study/decks?user=${MAYA}`);
    expect(sister.status).toBe(403);
    expect(JSON.stringify(sister.body)).not.toContain('Family Verses');
  });
});

describe('ISC-13 · three numbers under Anki\'s column words', () => {
  test('shows the column words Deck, New, Learn and Due', async () => {
    const h = house();
    const { body } = await h.call(MAYA, 'GET', '/study/decks');
    expect(body.columns).toEqual(['Deck', 'New', 'Learn', 'Due']);
    expect(DECK_LIST_COLUMNS).toEqual(['Deck', 'New', 'Learn', 'Due']);
    expect(body.decks.length).toBe(2);
    for (const deck of body.decks) {
      expect(Object.keys(deck.counts).sort()).toEqual(['due', 'learn', 'new']);
      for (const n of Object.values(deck.counts)) expect(Number.isInteger(n)).toBe(true);
      // The numbers are the study queue's for her now: 5 new of 5 unseen (the deck's 5 a day), 1 learning, 2 due.
      expect(deck.counts).toEqual(deckQueue(h.db, MAYA, deck.id, { now: Date.now() }).counts);
      expect(deck.counts).toEqual({ new: 5, learn: 1, due: 2 });
    }
  });
});

describe('ISC-19 · a person who studies no deck sees one line with a link to Browse', () => {
  test('a person who studies no deck sees one line and a link to Browse', async () => {
    const h = house();
    const { status, body } = await h.call(NORA, 'GET', '/study/decks');
    expect(status).toBe(200);
    expect(body.decks).toEqual([]);
    expect(body.empty).toEqual(NO_DECKS);
    expect(`${body.empty.text} ${body.empty.link} ${body.empty.after}`).toBe('No decks yet. Browse to start one.');
    expect(body.actions.top.map((a: any) => a.id)).toContain('browse');
    // Someone who studies a deck gets no empty line.
    expect((await h.call(MAYA, 'GET', '/study/decks')).body.empty).toBeNull();
  });
});

describe('ISC-16 · Anki\'s deck-list actions (server half)', () => {
  test('the payload carries Create Deck beneath the list and Browse and Stats in the top bar', async () => {
    const h = house();
    const { body } = await h.call(MAYA, 'GET', '/study/decks');
    expect(body.actions).toEqual({
      top: [{ id: 'browse', label: 'Browse' }, { id: 'stats', label: 'Stats' }],
      below: [{ id: 'create_deck', label: 'Create Deck' }],
    });
    expect(body.may_create_decks).toBe(true);
    // No Import File until milestone 2's importer exists.
    expect(JSON.stringify(body.actions)).not.toContain('Import');
    // A read-only token may not make a deck, so Create Deck is not offered to it.
    const reader = h.token(MAYA, ['scriptorium:read']);
    const ro = await h.call(reader, 'GET', '/study/decks');
    expect(ro.status).toBe(200);
    expect(ro.body.may_create_decks).toBe(false);
    expect(ro.body.actions.below).toEqual([]);
  });
});

describe('ISC-16 · Anki\'s deck-list actions (the screen, P8a)', () => {
  const list = (body: StudyDeckList, went: string[] = [], creating: CreateDeckState | null = null) =>
    renderToStaticMarkup(
      createElement(DeckListView, {
        list: body, user: null, go: (to: string) => went.push(to), creating,
        onCreateOpen() {}, onCreateName() {}, onCreateSend() {}, onCreateCancel() {},
      }),
    );

  test('Create Deck sits beneath the list, Browse and Stats in the top bar', async () => {
    const h = house();
    const html = list((await h.call(MAYA, 'GET', '/study/decks')).body);
    // Every control on the deck list, in page order: the top bar, one row per deck, then Create Deck.
    expect(controlsOf(html)).toEqual(['a:Browse', 'a:Stats', 'a:Catechism', 'a:Family Verses', 'button:Create Deck']);
    const at = (s: string) => html.indexOf(s);
    expect(at('<nav class="ak-topbar"')).toBeLessThan(at('<table class="ak-decks">'));
    expect(at('</table>')).toBeLessThan(at('<div class="ak-actions">'));
    expect(html).toContain('href="/remembrall/browse"');
    expect(html).toContain('href="/remembrall/stats"');
    // No Import File (milestone 2), no Get Shared, no Anki door.
    expect(html).not.toMatch(/Import|Get Shared|Anki/);

    // A caller who may not make a deck gets no Create Deck; the top bar stays.
    const reader = h.token(MAYA, ['scriptorium:read']);
    expect(controlsOf(list((await h.call(reader, 'GET', '/study/decks')).body))).toEqual(['a:Browse', 'a:Stats', 'a:Catechism', 'a:Family Verses']);

    // A person who studies no deck: the one line with its Browse link, the top bar and Create Deck.
    const none = list((await h.call(NORA, 'GET', '/study/decks')).body);
    expect(textOf(none)).toBe('Remembrall Browse Stats No decks yet. Browse to start one. Create Deck');
    expect(controlsOf(none)).toEqual(['a:Browse', 'a:Stats', 'a:Browse', 'button:Create Deck']);

    // Create Deck opens Anki's one question, the new deck's name, beneath the list.
    const form = list((await h.call(MAYA, 'GET', '/study/decks')).body, [], { name: '', error: null, sending: false });
    expect(controlsOf(form).slice(-3)).toEqual(['input:', 'button:Cancel', 'button:OK']);
    expect(textOf(form)).toContain('New deck name');
  });

  test('Browse and Stats in the top bar open the Browse and Stats screens (P8b)', async () => {
    const h = studyHouse();
    h.deck('Family Verses', [MAYA, ALEX], 'verses');
    h.deck('Catechism', [MAYA]);
    const alex = { id: ALEX, name: 'Alex', role: 'admin' } as Person;
    const went: string[] = [];
    try {
      h.signIn(ALEX);
      const top = list((await h.call(ALEX, 'GET', '/study/decks')).body, went);
      const hrefs = [...top.matchAll(/<a class="ak-link" href="([^"]+)"[^>]*data-action="([a-z]+)"/g)].map((m) => [m[2], m[1]]);
      expect(hrefs).toEqual([['browse', '/remembrall/browse'], ['stats', '/remembrall/stats']]);
      /** The screen the router puts at that address, mounted with its real state. */
      const open = async (path: string) => {
        const el = RemembrallRouter({ me: alex, path, go: (to: string) => went.push(to) }) as ReactElement<any>;
        const s = screen(() => (el.type as (p: unknown) => unknown)(el.props));
        await s.settle();
        return textOf(s.html());
      };
      // Browse: every deck in the house, each with its start or stop control.
      const browse = await open('/remembrall/browse');
      expect(browse).not.toContain('not built yet');
      expect(browse).toContain('Catechism');
      expect(browse).toContain('Family Verses');
      expect(browse).toContain('Stop studying');
      // Stats: the parents' page, with the girl who studies.
      const stats = await open('/remembrall/stats');
      expect(stats).not.toContain('not built yet');
      expect(stats).toContain('Stats');
      expect(stats).toContain('Maya');
    } finally {
      h.restore();
    }
  });

  test('the deck list shows each deck with its three numbers, and one tap on a row opens that deck', async () => {
    const h = house();
    const { body } = await h.call(MAYA, 'GET', '/study/decks');
    const went: string[] = [];
    const html = list(body, went);
    expect(textOf(html)).toBe('Remembrall Browse Stats Deck New Learn Due Catechism New 5 Learn 1 Due 2 Family Verses New 5 Learn 1 Due 2 Create Deck');
    for (const d of body.decks) expect(html).toContain(`<a class="ak-deck-name" href="/remembrall/study/${d.slug}">${d.name}</a>`);
  });
});

describe('ISC-32, ISC-96 · Edit is offered only to whoever may edit the card', () => {
  test('may_edit_cards is true for Alex and his agent only, and agrees with canChangeNotes', async () => {
    const h = house();
    const flag = async (who: Parameters<typeof h.call>[0], user = '') =>
      (await h.call(who, 'GET', `/study/decks${user}`)).body.decks.map((d: any) => d.may_edit_cards);
    expect(await flag(ALEX)).toEqual([true]);
    expect(await flag(MAYA)).toEqual([false, false]);
    expect(await flag(SAM)).toEqual([]);
    expect(await flag(SAM, `?user=${MAYA}`)).toEqual([true, true]);
    expect(await flag(h.token(ALEX, ['scriptorium:read']))).toEqual([true]);
    expect(await flag(h.token(MAYA, ['scriptorium:read']))).toEqual([false, false]);

    // The study screen carries the same answer.
    const next = await h.call(ALEX, 'GET', '/study/decks/family-verses/next');
    expect(next.status).toBe(200);
    expect(next.body.may_edit).toBe(true);
    expect((await h.call(MAYA, 'GET', '/study/decks/family-verses/next')).body.may_edit).toBe(false);

    // One rule, two homes: the routes' copy agrees with the module's for every kind of caller.
    const user = (id: string, via?: string): Actor => {
      const u = getUser(h.db, id)! as User;
      return via ? { kind: 'user', user: u, scopes: [], via: { id: via, name: 'x' } } : { kind: 'user', user: u, scopes: [] };
    };
    const callers: Actor[] = [
      user(ALEX), user(SAM), user(MAYA), user(MAYA, ALEX),
      { kind: 'agent', id: 't1', name: 'a', scopes: [], user_id: ALEX },
      { kind: 'agent', id: 't2', name: 'b', scopes: [], user_id: MAYA },
      { kind: 'agent', id: 't3', name: 'c', scopes: [] },
      { kind: 'anon', scopes: [] },
    ];
    expect(callers.map((c) => mayEditCards(c))).toEqual(callers.map((c) => canChangeNotes(c)));
    expect(callers.map((c) => mayEditCards(c))).toEqual([true, true, false, false, true, false, false, false]);
  });
});

describe('dormant until the switch', () => {
  test('every study route answers 409 not_switched before the marker and writes nothing', async () => {
    const h = routeHouse({ switched: false });
    makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: [MAYA] });
    const before = studyRowCounts(h.db);
    const audits = () => h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'scriptorium.study.%'").get()!.n;
    expect(studyRoutes.length).toBe(25);
    const keeper = h.token(ALEX, ['scriptorium:read', 'scriptorium:write', 'scriptorium:keeper']);
    for (const route of studyRoutes) {
      const path = route.path.replace(':slug', 'family-verses').replace(':id', 'card_x').replace(':user', MAYA);
      const body = route.method === 'GET' ? undefined : { name: 'New one', studying: true, answer_id: 'abcdefgh-1', card_id: 'c', rating: 3, action: 'bury', new_per_day: 2 };
      for (const who of [MAYA, ALEX, keeper] as const) {
        const reply = await h.call(who, route.method, path, body);
        // A parents' route refuses a girl first (403), switched or not; everyone it lets in hears 409.
        if (route.admin && who === MAYA) {
          expect(reply.status, `${route.method} ${route.path}`).toBe(403);
          continue;
        }
        expect(reply.status, `${route.method} ${route.path}`).toBe(409);
        expect(reply.body.error).toBe('not_switched');
      }
    }
    expect(studyRowCounts(h.db)).toEqual(before);
    expect(audits()).toBe(0);
  });
});
