/** What the house memorizes (server/modules/scriptorium/sets.ts): one choice for every deck, and nothing lost by making it. */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOUSE_STYLE, resetAiFetch, setAiFetch, STORYBOOK_STYLE } from '../server/ai.ts';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { collectExport, writeExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { dueCount, getQueue, verseOfTheWeek } from '../server/modules/scriptorium/index.ts';
import { verseCandidatesFor } from '../server/modules/scriptorium/verse-queue.ts';
import { chooseSet, exportSets, memoryView, memoryWords, pieceForWeek, poems, restoreSets, SETS_EXPORT } from '../server/modules/scriptorium/sets.ts';
import { contentDifferences, restore } from '../server/restore-drill.ts';
import { seed, userId } from '../server/seed.ts';
import { attribution, pluralOf } from '../shared/memory.ts';

let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'memory-sets-')); });
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

const KEYS = { gemini: process.env.BURROW_GEMINI_KEY, anthropic: process.env.BURROW_ANTHROPIC_KEY };
afterEach(() => {
  resetAiFetch();
  for (const [name, value] of [['BURROW_GEMINI_KEY', KEYS.gemini], ['BURROW_ANTHROPIC_KEY', KEYS.anthropic]] as const) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

function house() {
  const app = createApp(join(tmp, `${rid('sets')}.sqlite`));
  seed(app.db);
  const cookies = new Map<string, string>();
  const cookie = (name: string) => {
    const held = cookies.get(name);
    if (held) return held;
    const raw = `${rid('s')}${crypto.randomUUID()}`;
    app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
      .run(sha256(raw), userId(name), new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString(), 'memory-sets-test');
    cookies.set(name, `${COOKIE}=${raw}`);
    return cookies.get(name)!;
  };
  const call = async (name: string, path: string, method = 'GET', body?: unknown) => {
    const res = await app.fetch(new Request(`http://burrow.local${path}`, {
      method,
      headers: { origin: 'http://burrow.local', host: 'burrow.local', cookie: cookie(name), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: res.status, body: (await res.json()) as any };
  };
  const use = async (set: string) => {
    const res = await call('Sam', '/api/m/scriptorium/sets/using', 'PUT', { set });
    expect(res.status).toBe(200);
    return res.body;
  };
  return { app, db: app.db, call, use };
}

const WEEK = 7 * 86_400_000;

describe('a house that never chooses', () => {
  test('is on Bible verses, says nothing new to any screen, and exports what it always did', async () => {
    const { db, call } = house();
    expect(memoryView(db).using).toBe('verses');
    expect((await call('Sam', '/api/session')).body).not.toHaveProperty('memory');
    expect((await call('Sam', '/api/panel')).body).not.toHaveProperty('memory');
    expect(verseOfTheWeek(db)).not.toHaveProperty('set');
    expect(exportSets(db)).toBeNull();
    expect(collectExport(db).some((file) => file.path === SETS_EXPORT)).toBe(false);
    expect(memoryView(db).sets.find((set) => set.id === 'poems')).toMatchObject({ pieces: 12, cards: 0 });
    expect(db.query("SELECT 1 FROM decks WHERE set_id = 'poems'").all()).toEqual([]);
  });
});

describe('choosing poems', () => {
  test('swaps the shelf, practice, the counts, the wall and the words at once', async () => {
    const { db, call, use } = house();
    const before = (await call('Sam', '/api/m/scriptorium/decks')).body as { slug: string }[];
    const view = await use('poems');
    expect(view.using).toBe('poems');

    const decks = (await call('Sam', '/api/m/scriptorium/decks')).body as { slug: string; name: string }[];
    expect(decks.map((deck) => deck.name)).toEqual(['Poems & famous lines']);
    expect(decks.some((deck) => before.some((old) => old.slug === deck.slug))).toBe(false);

    const session = (await call('Sam', '/api/session')).body;
    expect(session.memory).toEqual({ set: 'poems', one: 'line', many: 'lines', menu: 'Poems & memory' });
    const panel = (await call('Sam', '/api/panel')).body;
    expect(panel.memory).toEqual(session.memory);
    expect(panel.blocks.scriptorium.verse.set).toBe('poems');
    expect(poems().map((poem) => poem.reference)).toContain(panel.blocks.scriptorium.verse.reference);

    const learner = db.query<{ user_id: string }, []>('SELECT dm.user_id FROM deck_members dm JOIN decks d ON d.id = dm.deck_id WHERE d.set_id = \'poems\'').get()!.user_id;
    const candidates = verseCandidatesFor(db, learner);
    expect(candidates).toHaveLength(12);
    expect(candidates.every((candidate) => candidate.deck_name === 'Poems & famous lines')).toBe(true);
    const queue = getQueue(db, learner);
    expect(queue.length).toBeGreaterThan(0);
    expect(queue.every((card) => card.deck === 'Poems & famous lines')).toBe(true);
    expect(dueCount(db, learner)).toBeGreaterThan(0);
  });

  test('writes the starter pieces once, so one deleted stays deleted', async () => {
    const { db, use } = house();
    await use('poems');
    const count = () => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM notes n JOIN decks d ON d.id = n.deck_id WHERE d.set_id = 'poems'").get()!.n;
    expect(count()).toBe(12);
    db.query("DELETE FROM notes WHERE id = (SELECT n.id FROM notes n JOIN decks d ON d.id = n.deck_id WHERE d.set_id = 'poems' LIMIT 1)").run();
    await use('verses');
    await use('poems');
    expect(count()).toBe(11);
  });

  test('keeps line breaks from the file to the card', async () => {
    const { db, use } = house();
    await use('poems');
    const frost = db.query<{ text: string }, []>("SELECT text FROM notes WHERE reference LIKE '%Robert Frost' LIMIT 1").get()!;
    expect(frost.text.split('\n').length).toBeGreaterThan(1);
  });
});

test('switching back resumes: every schedule is as it was, moved on by the time away, and nobody else\'s moves', () => {
  const { db } = house();
  const rows = () => db.query<{ user_id: string; note_id: string; due: string }, []>('SELECT vs.* FROM verse_state vs JOIN notes n ON n.id = vs.note_id JOIN decks d ON d.id = n.deck_id WHERE d.set_id = \'verses\' ORDER BY vs.user_id, vs.note_id').all();
  const cards = () => db.query<{ due: string }, []>('SELECT rs.* FROM review_state rs JOIN cards c ON c.id = rs.card_id JOIN notes n ON n.id = c.note_id JOIN decks d ON d.id = n.deck_id WHERE d.set_id = \'verses\' ORDER BY rs.user_id, rs.card_id').all();
  const people = [...new Set(rows().map((row) => row.user_id))];
  expect(people.length).toBeGreaterThan(1);
  // One of them reviews in Anki, whose rows here are frozen.
  const frozen = people[0]!;
  db.query("INSERT INTO anki_switch (user_id, state, updated_at) VALUES (?, 'on', ?) ON CONFLICT(user_id) DO UPDATE SET state = 'on'").run(frozen, new Date().toISOString());
  const before = rows();
  const cardsBefore = cards();
  const left = new Date('2027-01-01T08:00:00.000Z');
  chooseSet(db, 'poems', left, () => {});
  expect(rows()).toEqual(before);
  chooseSet(db, 'verses', new Date(left.getTime() + 30 * 86_400_000), () => {});
  const later = (due: string) => new Date(new Date(due).getTime() + 30 * 86_400_000).toISOString();
  expect(rows()).toEqual(before.map((row) => ({ ...row, due: row.user_id === frozen ? row.due : later(row.due) })));
  expect(cards()).toHaveLength(cardsBefore.length);
  expect(memoryWords(db).set).toBe('verses');
});

test('a bulk action reaches only the set in use', async () => {
  const { db, call, use } = house();
  const who = db.query<{ user_id: string }, []>('SELECT user_id FROM verse_state LIMIT 1').get()!.user_id;
  db.query('UPDATE verse_state SET suspended = 1 WHERE user_id = ?').run(who);
  await use('poems');
  const res = await call('Sam', '/api/m/scriptorium/bulk', 'POST', { user: who, action: 'unsuspend-all' });
  expect(res.status).toBe(200);
  const still = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM verse_state vs JOIN notes n ON n.id = vs.note_id JOIN decks d ON d.id = n.deck_id WHERE vs.user_id = ? AND vs.suspended = 1 AND d.set_id = 'verses'").get(who)!.n;
  expect(still).toBeGreaterThan(0);
});

describe('all sets, taking turns', () => {
  test('the wall alternates between the sets, and practice holds both', async () => {
    const { db, use } = house();
    await use('all');
    expect(memoryWords(db)).toEqual({ set: 'all', one: 'passage', many: 'passages', menu: 'Memory' });
    const at = new Date('2027-02-01T12:00:00Z').getTime();
    const sets = [0, 1, 2, 3].map((n) => verseOfTheWeek(db, new Date(at + n * WEEK))!.set ?? 'verses');
    expect(new Set(sets)).toEqual(new Set(['verses', 'poems']));
    expect(sets[0]).toBe(sets[2]!);
    expect(sets[1]).toBe(sets[3]!);
  });

  test('every piece of every set comes round, and one set alone goes one piece a week', () => {
    const piece = (set_id: string, text: string) => ({ reference: null, text, set_id });
    const both = [piece('verses', 'a'), piece('verses', 'b'), piece('poems', 'x'), piece('poems', 'y')];
    expect([0, 1, 2, 3].map((week) => pieceForWeek(both, week)!.text)).toEqual(['a', 'x', 'b', 'y']);
    expect([5, 6, 7].map((week) => pieceForWeek(both.slice(0, 2), week)!.text)).toEqual(['b', 'a', 'b']);
    expect(pieceForWeek([], 3)).toBeNull();
  });

  test('a new deck may name its set, and otherwise joins the one in use', async () => {
    const { db, call, use } = house();
    const setOf = (slug: string) => db.query<{ set_id: string }, [string]>('SELECT set_id FROM decks WHERE slug = ?').get(slug)!.set_id;
    expect(setOf((await call('Sam', '/api/m/scriptorium/decks', 'POST', { name: 'Hymns' })).body.slug)).toBe('verses');
    await use('all');
    expect(setOf((await call('Sam', '/api/m/scriptorium/decks', 'POST', { name: 'Sonnets', set: 'poems' })).body.slug)).toBe('poems');
    expect(setOf((await call('Sam', '/api/m/scriptorium/decks', 'POST', { name: 'Psalms' })).body.slug)).toBe('verses');
    expect((await call('Sam', '/api/m/scriptorium/decks', 'POST', { name: 'Nowhere', set: 'nope' })).status).toBe(400);
    await use('poems');
    expect(setOf((await call('Sam', '/api/m/scriptorium/decks', 'POST', { name: 'Odes' })).body.slug)).toBe('poems');
  });
});

describe('Add a set', () => {
  test('makes the set and its first deck, waits until chosen, and uses its own word', async () => {
    const { db, call, use } = house();
    const made = await call('Sam', '/api/m/scriptorium/sets', 'POST', { name: 'Middle-earth lines', one: 'Verse of lore' });
    expect(made.status).toBe(200);
    expect(memoryView(db).using).toBe('verses');
    expect(db.query("SELECT 1 FROM audit_log WHERE action = 'scriptorium.set.add'").all()).toHaveLength(1);
    const page = await call('Sam', `/api/m/scriptorium/decks/${made.body.deck}/notes`);
    expect(page.body.deck.memory).toMatchObject({ one: 'verse of lore', menu: 'Memory' });
    await use(made.body.id);
    expect(db.query("SELECT 1 FROM audit_log WHERE action = 'scriptorium.set.choose'").all()).toHaveLength(1);
    expect(verseOfTheWeek(db)).toBeNull();
    const added = await call('Sam', `/api/m/scriptorium/decks/${made.body.deck}/notes`, 'POST', { kind: 'verse', reference: 'A walking song', text: 'One line\nand another' });
    expect(added.status).toBe(200);
    expect(verseOfTheWeek(db)).toEqual({ reference: 'A walking song', text: 'One line\nand another', set: made.body.id });
  });

  test('refuses what it cannot use, and leaves nothing behind', async () => {
    const { db, call } = house();
    const add = (body: unknown) => call('Sam', '/api/m/scriptorium/sets', 'POST', body);
    const counts = () => db.query('SELECT (SELECT COUNT(*) FROM memory_sets) AS sets, (SELECT COUNT(*) FROM decks) AS decks').get();
    const before = counts();
    for (const body of [{}, { name: 'x' }, { name: '', one: 'line' }, { name: 'x', one: '<b>' }, { name: 'x'.repeat(41), one: 'line' }, { name: 'x', one: 'y'.repeat(21) }, { name: 7, one: 'line' }]) {
      expect((await add(body)).status).toBe(400);
    }
    expect((await add({ name: 'bible VERSES', one: 'verse' })).status).toBe(409);
    const deck = db.query<{ name: string }, []>('SELECT name FROM decks LIMIT 1').get()!.name;
    expect((await add({ name: deck, one: 'line' })).status).toBe(409);
    expect(counts()).toEqual(before);
  });

  test('only a keeper adds or chooses', async () => {
    const { db, call } = house();
    expect((await call('Nora', '/api/m/scriptorium/sets', 'POST', { name: 'Mine', one: 'line' })).status).toBe(403);
    expect((await call('Nora', '/api/m/scriptorium/sets/using', 'PUT', { set: 'poems' })).status).toBe(403);
    expect((await call('Sam', '/api/m/scriptorium/sets/using', 'PUT', { set: 'nope' })).status).toBe(404);
    expect((await call('Sam', '/api/m/scriptorium/sets/using', 'PUT', {})).status).toBe(400);
    expect(memoryView(db).using).toBe('verses');
  });
});

describe('backup and restore', () => {
  test('the sets, their decks and the choice come back exactly', async () => {
    const { db, call, use } = house();
    await use('poems');
    const made = await call('Sam', '/api/m/scriptorium/sets', 'POST', { name: 'Speeches', one: 'speech' });
    expect(made.status).toBe(200);
    const root = mkdtempSync(join(tmp, 'export-'));
    writeExport(db, join(root, 'out'));
    const target = join(root, 'restored.sqlite');
    restore(join(root, 'out'), target, join(root, 'media'));
    const back = openDb(target, allMigrations());
    try {
      expect(contentDifferences(db, back)).toEqual([]);
      expect(exportSets(back)).toBe(exportSets(db)!);
      expect(memoryView(back)).toEqual(memoryView(db));
      // The drill would notice a deck that came back in another set.
      back.query("UPDATE decks SET set_id = 'verses' WHERE set_id = 'poems'").run();
      expect(contentDifferences(db, back).join('\n')).toContain('set_id');
    } finally { back.close(); }
  });

  test('a sets file it cannot read is refused', async () => {
    const { db, use } = house();
    await use('poems');
    const good = JSON.parse(exportSets(db)!) as { version: number; sets: any[]; decks: any[] };
    const restoring = (change: (file: typeof good) => void) => () => {
      const file = structuredClone(good);
      change(file);
      db.transaction(() => { restoreSets(db, JSON.stringify(file), () => 'deck'); throw new Error('restored'); })();
    };
    expect(restoring(() => {})).toThrow('restored');
    expect(restoring((file) => { file.version = 2; })).toThrow('version 1');
    expect(restoring((file) => { file.sets.pop(); })).toThrow('shipped sets');
    expect(restoring((file) => { file.sets[0].active = 3; })).toThrow('cannot read set');
    expect(restoring((file) => { file.sets.push(file.sets[0]); })).toThrow('twice');
    expect(restoring((file) => { for (const set of file.sets) { set.active = 0; } })).toThrow('no set is in use');
    expect(restoring((file) => { file.decks[0].set = 'gone'; })).toThrow('unknown set');
  });
});

describe('a drafted set for a poem', () => {
  const words = 'The woods are lovely, dark and deep,\nBut I have promises to keep,\nAnd miles to go before I sleep.';
  function provider() {
    process.env.BURROW_GEMINI_KEY = 'sets-gemini-test-key';
    process.env.BURROW_ANTHROPIC_KEY = 'sets-anthropic-test-key';
    const sent: string[] = [];
    setAiFetch(async (input, init) => {
      sent.push(String(init?.body));
      if (String(input).includes('api.anthropic.com')) {
        return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ questions: [
          { prompt: 'What does the speaker have to keep?', answer: 'Promises.' }, { prompt: 'What are the woods like?', answer: 'Lovely, dark and deep.' },
        ] }) }] });
      }
      return Response.json({}, { status: 500 });
    });
    return sent;
  }

  test('is made from the pasted words, asks about them alone, and saves them with their line breaks', async () => {
    const { db, call, use } = house();
    await use('poems');
    const slug = 'poems-famous-lines';
    db.query("DELETE FROM notes WHERE reference LIKE 'Stopping by Woods%'").run();
    const sent = provider();
    const made = await call('Sam', '/api/m/scriptorium/generate-set', 'POST', { ref: 'Snowy Evening · Robert Frost', text: words, deck: slug });
    expect(made.status).toBe(200);
    const all = sent.join('\n');
    expect(all).toContain('promises to keep');
    expect(all).not.toMatch(/ESV|Bible|scripture/i);
    expect(all).toContain(STORYBOOK_STYLE.slice(0, 40));
    const draft = made.body;
    expect(draft.payload.pasted).toEqual({ deck: slug });
    expect(draft.payload.verse.text).toBe(words);
    const recite = draft.payload.components.find((c: any) => c.template === 'ref2text');
    const aside = await call('Sam', `/api/m/scriptorium/draft/${draft.id}`, 'PATCH', { component_id: recite.id, set_aside: true });
    expect(aside.status).toBe(400);
    const again = await call('Sam', `/api/m/scriptorium/draft/${draft.id}`, 'PATCH', { action: 'regenerate' });
    expect(again.status).toBe(200);
    const learner = again.body.payload.learners.find((one: any) => one.member);
    const approved = await call('Sam', `/api/m/scriptorium/draft/${draft.id}/approve`, 'POST', { user_ids: [learner.id] });
    expect(approved.status).toBe(200);
    const note = db.query<{ text: string; slug: string }, []>("SELECT n.text, d.slug FROM notes n JOIN decks d ON d.id = n.deck_id WHERE n.reference = 'Snowy Evening · Robert Frost' AND n.kind = 'verse'").get();
    expect(note).toEqual({ text: words, slug });
    const twice = await call('Sam', '/api/m/scriptorium/generate-set', 'POST', { ref: 'Another name', text: words, deck: slug });
    expect(twice.status).toBe(409);
  });

  test('refuses a piece with no words, and words for a Bible verse', async () => {
    const { call, use } = house();
    await use('poems');
    provider();
    const make = (body: unknown) => call('Sam', '/api/m/scriptorium/generate-set', 'POST', body);
    expect((await make({ ref: 'A title', deck: 'poems-famous-lines' })).status).toBe(400);
    expect((await make({ ref: 'A title', text: 'x'.repeat(2001), deck: 'poems-famous-lines' })).status).toBe(400);
    expect((await make({ ref: 'A\ntitle', text: 'x', deck: 'poems-famous-lines' })).status).toBe(400);
    expect((await make({ ref: 'Philippians 4:6-7', text: 'my own words' })).status).toBe(400);
    expect((await make({ ref: 'A title', text: 'x', deck: 'no-such-deck' })).status).toBe(404);
  });

  test('the painting style names the Bible only for scripture', () => {
    expect(HOUSE_STYLE).toContain('family Bible');
    expect(STORYBOOK_STYLE).not.toContain('Bible');
  });
});

test('titles, authors and plurals', () => {
  expect(attribution('If— · Rudyard Kipling')).toEqual({ title: 'If—', author: 'Rudyard Kipling' });
  expect(attribution('Just a title')).toEqual({ title: 'Just a title', author: null });
  expect(['line', 'verse', 'speech', 'story', 'day'].map(pluralOf)).toEqual(['lines', 'verses', 'speeches', 'stories', 'days']);
});
