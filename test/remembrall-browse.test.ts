// Browse on the new Remembrall, server half (P5): every deck in the house, and a way for a
// person to start or stop studying one (ISC-17). Stopping keeps her schedule; the record names who
// started or stopped it, which her daily task reads (ISC-130).
import { describe, expect, test } from 'bun:test';
// The app (and with it the module registry) loads before any one module's file, as in the server.
import { SAM, LEO, MAYA, ALEX, NORA, routeHouse } from './fixtures/remembrall-routes.ts';
import { todayOf } from '../server/modules/scriptorium/study/sched.ts';
import { actionsOn, putCardState, type CardState } from '../server/modules/scriptorium/study/store.ts';
import { allStates } from './fixtures/remembrall-answers.ts';
import { makeDeck, makeNote } from './fixtures/remembrall-study.ts';
import { controlsOf, field, studyHouse, textOf } from './fixtures/remembrall-client.ts';
import { screen } from './fixtures/remembrall-screens.ts';
import { Browse } from '../client/src/screens/remembrall/Browse.tsx';

function house() {
  const h = routeHouse();
  const decks = {
    verses: makeDeck(h.db, { name: 'Family Verses', kind: 'verses', members: [MAYA] }),
    catechism: makeDeck(h.db, { name: 'Catechism', members: [LEO] }),
    recitation: makeDeck(h.db, { name: 'Recitation', members: [] }),
  };
  for (const deckId of Object.values(decks)) {
    for (let place = 0; place < 3; place += 1) makeNote(h.db, { deckId, kind: 'basic_reversed', place });
  }
  return { ...h, decks };
}

describe('ISC-17 · Browse lists every deck in the house and lets a person start or stop one', () => {
  test('Browse lists every house deck, with whether she studies it', async () => {
    const h = house();
    const { status, body } = await h.call(NORA, 'GET', '/study/browse');
    expect(status).toBe(200);
    const houseDecks = h.db.query<{ id: string }, []>('SELECT id FROM scriptorium_decks ORDER BY id').all().map((r) => r.id);
    expect(houseDecks.length).toBe(3);
    expect(body.decks.map((d: any) => d.id).sort()).toEqual(houseDecks);
    expect(body.decks.every((d: any) => d.studying === false)).toBe(true);
    for (const d of body.decks) expect([d.notes, d.cards]).toEqual([3, 6]);
    const maya = (await h.call(MAYA, 'GET', '/study/browse')).body;
    expect(Object.fromEntries(maya.decks.map((d: any) => [d.name, d.studying]))).toEqual({
      'Family Verses': true,
      Catechism: false,
      Recitation: false,
    });
    // Browse names no one: a count of who studies it, never who.
    for (const d of maya.decks) expect(Object.keys(d).sort()).toEqual(
      ['cards', 'id', 'kind', 'may_change_options', 'may_edit_cards', 'members', 'name', 'notes', 'slug', 'studying'],
    );
    expect(maya.decks.find((d: any) => d.name === 'Catechism').members).toBe(1);
  });

  test('she starts a deck from Browse and it is on her deck list; she stops it and it leaves, her schedule kept', async () => {
    const h = house();
    const today = todayOf({ now: Date.now() });
    const start = await h.call(NORA, 'POST', '/study/decks/recitation/members', { studying: true });
    expect(start.status).toBe(200);
    expect(start.body.studying).toBe(true);
    expect(start.body.list.decks.map((d: any) => d.name)).toEqual(['Recitation']);
    expect((await h.call(NORA, 'GET', '/study/decks')).body.decks.map((d: any) => d.name)).toEqual(['Recitation']);
    // Her first card is the deck's first card, with nothing between.
    const next = await h.call(NORA, 'GET', '/study/decks/recitation/next');
    expect(next.status).toBe(200);
    expect(next.body.card).not.toBeNull();

    // A schedule row of hers survives stopping the deck, byte for byte.
    const card = h.db.query<{ id: string }, [string]>(
      'SELECT c.id FROM scriptorium_cards c JOIN scriptorium_notes n ON n.id = c.note_id WHERE n.deck_id = ? ORDER BY c.id LIMIT 1',
    ).get(h.decks.recitation)!.id;
    const state: CardState = {
      type: 2, due_at: null, due_day: today, interval_days: 4, stability: 5.5, difficulty: 4.25, step: 0, reps: 2, lapses: 0,
      last_review_at: new Date().toISOString(), last_review_day: today, suspended: 0, buried_on: null, buried_kind: null, leech: 0,
    };
    putCardState(h.db, card, NORA, state);
    const kept = allStates(h.db);
    const stop = await h.call(NORA, 'POST', '/study/decks/recitation/members', { studying: false });
    expect(stop.status).toBe(200);
    expect(stop.body.list.decks).toEqual([]);
    expect(stop.body.list.empty).not.toBeNull();
    expect(allStates(h.db)).toEqual(kept);
    expect((await h.call(NORA, 'GET', '/study/browse')).body.decks.find((d: any) => d.name === 'Recitation').studying).toBe(false);
    // Starting again brings her schedule back as it was.
    await h.call(NORA, 'POST', '/study/decks/recitation/members', { studying: true });
    expect(allStates(h.db)).toEqual(kept);

    // The record: who started and stopped which deck, today (her task reads the stop, ISC-130).
    const actions = actionsOn(h.db, NORA, today).map((a) => [a.kind, a.deck_id, a.by_user, a.by_actor]);
    expect(actions).toEqual([
      ['deck_start', h.decks.recitation, NORA, `user:${NORA}`],
      ['deck_stop', h.decks.recitation, NORA, `user:${NORA}`],
      ['deck_start', h.decks.recitation, NORA, `user:${NORA}`],
    ]);
    // Asking for what is already so writes no second record.
    await h.call(NORA, 'POST', '/study/decks/recitation/members', { studying: true });
    expect(actionsOn(h.db, NORA, today).length).toBe(3);
    const audits = h.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'scriptorium.study.deck.member'").get()!.n;
    expect(audits).toBe(4);
  });

  test('a parent starts a girl on a deck; a girl cannot start or stop her sister', async () => {
    const h = house();
    const parent = await h.call(SAM, 'POST', `/study/decks/catechism/members?user=${MAYA}`, { studying: true });
    expect(parent.status).toBe(200);
    expect((await h.call(MAYA, 'GET', '/study/decks')).body.decks.map((d: any) => d.name)).toEqual(['Catechism', 'Family Verses']);
    const row = actionsOn(h.db, MAYA, todayOf({ now: Date.now() }))[0]!;
    expect([row.kind, row.user_id, row.by_user]).toEqual(['deck_start', MAYA, SAM]);

    const sister = await h.call(LEO, 'POST', `/study/decks/family-verses/members?user=${MAYA}`, { studying: false });
    expect(sister.status).toBe(403);
    expect((await h.call(MAYA, 'GET', '/study/decks')).body.decks.length).toBe(2);
    // Her own agent acts only as her.
    const herAgent = h.token(LEO, ['scriptorium:read', 'scriptorium:write']);
    expect((await h.call(herAgent, 'POST', `/study/decks/family-verses/members?user=${MAYA}`, { studying: false })).status).toBe(403);
    expect((await h.call(herAgent, 'POST', '/study/decks/family-verses/members', { studying: true })).status).toBe(200);
    expect((await h.call(LEO, 'GET', '/study/decks')).body.decks.map((d: any) => d.name)).toEqual(['Catechism', 'Family Verses']);
    // A deck that does not exist, and a body that says nothing.
    expect((await h.call(MAYA, 'POST', '/study/decks/nope/members', { studying: true })).status).toBe(404);
    expect((await h.call(MAYA, 'POST', '/study/decks/recitation/members', {})).status).toBe(400);
    expect((await h.call(ALEX, 'POST', '/study/decks/recitation/members?user=nobody', { studying: true })).status).toBe(404);
  });
});

describe('ISC-64 · adding a single card offers Anki\'s three stock types', () => {
  test('single-card types offered: Basic, Basic (and reversed card), Cloze', async () => {
    const h = house();
    const { body } = await h.call(MAYA, 'GET', '/study/browse');
    expect(body.note_types).toEqual([
      { kind: 'basic', label: 'Basic', fields: ['Front', 'Back'] },
      { kind: 'basic_reversed', label: 'Basic (and reversed card)', fields: ['Front', 'Back'] },
      { kind: 'cloze', label: 'Cloze', fields: ['Text', 'Extra'] },
    ]);
    // Each one adds, with Anki's cards: one, two, and one per cloze number; anyone may add.
    const add = (kind: string, fields: unknown) => h.call(LEO, 'POST', '/study/decks/catechism/notes', { kind, fields });
    const basic = await add('basic', { front: 'Who made you?', back: 'God made me.' });
    const reversed = await add('basic_reversed', { front: 'Grace', back: 'Favour not earned' });
    const cloze = await add('cloze', { text: 'God is {{c1::infinite}}, {{c2::eternal}} and {{c3::unchangeable}}.', extra: 'Q4' });
    for (const r of [basic, reversed, cloze]) expect(r.status).toBe(200);
    expect([basic, reversed, cloze].map((r) => r.body.cards.map((c: any) => c.ord))).toEqual([[0], [0, 1], [0, 1, 2]]);
    expect(basic.body.fields).toEqual({ front: ['Who made you?'], back: ['God made me.'] });
    expect(cloze.body.fields.text[1]).toEqual({ t: 'cloze', n: 1, c: ['infinite'] });
    // Added at the end of the deck, after its three notes.
    expect([basic, reversed, cloze].map((r) => r.body.place)).toEqual([3, 4, 5]);
    // Typed text is text: markup is kept as letters, never as an element.
    const typed = await add('basic', { front: '<b onclick="x()">bold</b>', back: 'a\nb' });
    expect(typed.body.fields).toEqual({ front: ['<b onclick="x()">bold</b>'], back: ['a', { t: 'br' }, 'b'] });
  });

  test('a card type Anki does not ship, an empty Front, a Cloze with no blank, or a verses deck is refused', async () => {
    const h = house();
    const add = (slug: string, kind: string, fields: unknown) => h.call(LEO, 'POST', `/study/decks/${slug}/notes`, { kind, fields });
    expect((await add('catechism', 'verse', { front: 'x' })).status).toBe(400);
    expect((await add('catechism', 'basic', { front: '  ', back: 'x' })).body.message).toBe('Front is empty');
    expect((await add('catechism', 'cloze', { text: 'no blank here' })).body.message).toBe('a Cloze card needs at least one {{c1::...}} blank in Text');
    expect((await add('catechism', 'basic', { front: '{{c1::x}}', back: '' })).status).toBe(400);
    expect((await add('catechism', 'basic', { front: 'x', back: 'y', extra: 'z' })).status).toBe(400);
    expect((await add('family-verses', 'basic', { front: 'x', back: 'y' })).body.message).toBe('Family Verses takes its cards through Add a verse');
  });
});

describe('ISC-17 · Browse, the screen (P8b)', () => {
  test('the Browse screen lists every house deck and starts or stops one for the person', async () => {
    const h = studyHouse();
    const decks = [h.deck('Family Verses', [MAYA], 'verses'), h.deck('Catechism', [LEO]), h.deck('Recitation', [])];
    for (const d of decks) h.note(d.id, 'basic', { front: field('Q'), back: field('A') }, 0);
    const went: string[] = [];
    h.signIn(NORA);
    try {
      const s = screen(() => Browse({ go: (to: string) => went.push(to), user: null }));
      await s.settle();
      // Every deck in the house, each with its one control: she studies none of them.
      const shown = textOf(s.html());
      for (const name of ['Family Verses', 'Catechism', 'Recitation']) expect(shown).toContain(name);
      expect(controlsOf(s.html()).filter((c) => c.startsWith('button:'))).toEqual(['button:Start studying', 'button:Start studying', 'button:Start studying']);
      expect(shown).not.toContain('Stop studying');

      // Start studying Recitation: one request, and the deck carries the word Studying.
      await s.press('Start studying Recitation');
      expect(h.sent.filter((x) => x.method !== 'GET')).toMatchObject([
        { method: 'POST', path: '/api/m/scriptorium/study/decks/recitation/members', body: { studying: true }, status: 200 },
      ]);
      expect(textOf(s.html())).toContain('Recitation Studying');
      expect((await h.call(NORA, 'GET', '/study/decks')).body.decks.map((d: any) => d.name)).toEqual(['Recitation']);

      // Stop studying: off her list again.
      await s.press('Stop studying Recitation');
      expect((await h.call(NORA, 'GET', '/study/decks')).body.decks).toEqual([]);
      expect(textOf(s.html())).not.toContain('Studying');
      await s.press('Decks');
      expect(went).toEqual(['/remembrall']);
    } finally {
      h.restore();
    }
  });

  test('a parent sees Options, Verse order and Waiting for a parent; a girl sees the Add doors only', async () => {
    const h = studyHouse();
    h.deck('Family Verses', [MAYA], 'verses');
    h.deck('Catechism', [MAYA]);
    const open = async (who: string, user: string | null = null) => {
      h.signIn(who);
      const s = screen(() => Browse({ go: () => {}, user }));
      await s.settle();
      return s;
    };
    try {
      expect(controlsOf((await open(MAYA)).html())).toEqual(['a:Decks', 'a:Add', 'button:Stop studying', 'a:Add a verse', 'button:Stop studying']);
      const parent = (await open(ALEX)).html();
      expect(controlsOf(parent)).toEqual([
        'a:Decks',
        'a:Options', 'a:Add', 'button:Start studying',
        'a:Options', 'a:Verse order', 'a:Add a verse', 'a:Waiting for a parent', 'button:Start studying',
      ]);
      for (const path of ['family-verses/options', 'family-verses/order', 'family-verses/add', 'family-verses/waiting', 'catechism/options', 'catechism/add']) {
        expect(parent).toContain(`href="/remembrall/decks/${path}"`);
      }
      // A parent stops a girl's deck for her: the request names her, and only her list changes.
      const forMaya = await open(ALEX, MAYA);
      expect(controlsOf(forMaya.html()).filter((c) => c.startsWith('button:'))).toEqual(['button:Stop studying', 'button:Stop studying']);
      await forMaya.press('Stop studying Catechism');
      expect(h.sent.filter((x) => x.method === 'POST')).toMatchObject([
        { path: `/api/m/scriptorium/study/decks/catechism/members?user=${MAYA}`, body: { studying: false }, status: 200 },
      ]);
      expect((await h.call(MAYA, 'GET', '/study/decks')).body.decks.map((d: any) => d.name)).toEqual(['Family Verses']);
    } finally {
      h.restore();
    }
  });
});
