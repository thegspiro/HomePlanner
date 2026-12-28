import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Letter } from '../client/src/api.ts';
import { canReact, LetterReactions, ReactionMarks, reactedLine, ReactionNews } from '../client/src/screens/LetterReactions.tsx';
import { createApp } from '../server/app.ts';
import { COOKIE, updateUser } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { writeExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { claimOwl, openLetter, sendLetter } from '../server/modules/owlery/index.ts';
import { react } from '../server/modules/owlery/reactions.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';

const root = mkdtempSync(join(tmpdir(), 'burrow-reactions-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function house() {
  const app = createApp(join(root, `${rid('app')}.sqlite`));
  seedUsers(app.db);
  const as = async (name: string, path: string, body?: unknown) => {
    const raw = rid('sid') + crypto.randomUUID();
    const at = new Date();
    app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
      .run(sha256(raw), userId(name), at.toISOString(), new Date(at.getTime() + 60_000).toISOString(), 'test');
    const res = await app.fetch(new Request(`http://burrow.local/api/m/owlery${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin: 'http://burrow.local', host: 'burrow.local', cookie: `${COOKIE}=${raw}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: res.status, body: await res.json() as any };
  };
  const past = new Date(Date.now() - 20 * 60_000);
  claimOwl(app.db, userId('Maya'), 1, 'Athena');
  claimOwl(app.db, userId('Nora'), 2, 'Tansy');
  const personal = sendLetter(app.db, userId('Maya'), { audience: userId('Leo'), body_text: 'The soup was perfect.' }, past, 120);
  const shared = sendLetter(app.db, userId('Nora'), { audience: 'everyone', body_text: 'The tree goes out on Saturday.' }, past, 120);
  return { app, as, personal, shared };
}

describe('reacting to a letter', () => {
  test('a reader reacts, changes it and takes it back; the writer is told once each time', async () => {
    const { app, as, personal } = house();
    expect((await as('Leo', `/letters/${personal}/reaction`, { reaction: 'heart' })).status).toBe(400);   // not opened yet
    openLetter(app.db, userId('Leo'), personal);

    const hearted = await as('Leo', `/letters/${personal}/reaction`, { reaction: 'heart' });
    expect(hearted.status).toBe(200);
    expect(hearted.body.reactions).toEqual([{ user_id: userId('Leo'), name: 'Leo', reaction: 'heart' }]);
    expect((await as('Maya', '/outbox')).body.letters[0].reactions).toEqual(hearted.body.reactions);
    expect((await as('Maya', '/mailbox')).body.reacted).toEqual([
      { letter_id: personal, user_id: userId('Leo'), name: 'Leo', reaction: 'heart', words: 'The soup was perfect.' },
    ]);
    expect((await as('Leo', '/mailbox')).body.reacted).toEqual([]);

    expect((await as('Maya', '/reactions/seen', {})).status).toBe(400);
    const { new_reactions: through } = (await as('Maya', '/outbox')).body;
    expect((await as('Leo', '/outbox')).body).not.toHaveProperty('new_reactions');
    react(app.db, userId('Leo'), personal, 'wow', new Date(Date.parse(through) + 5));   // changed after they were read
    await as('Maya', '/reactions/seen', { through });
    expect((await as('Maya', '/mailbox')).body.reacted.map((row: any) => row.reaction)).toEqual(['wow']);
    react(app.db, userId('Leo'), personal, 'heart', new Date(Date.parse(through) + 6));
    expect((await as('Maya', '/reactions/seen', { through: (await as('Maya', '/outbox')).body.new_reactions })).status).toBe(200);
    expect((await as('Maya', '/outbox')).body).not.toHaveProperty('new_reactions');
    expect((await as('Maya', '/mailbox')).body.reacted).toEqual([]);
    await as('Leo', `/letters/${personal}/reaction`, { reaction: 'heart' });       // the same one again is not news
    expect((await as('Maya', '/mailbox')).body.reacted).toEqual([]);
    await as('Leo', `/letters/${personal}/reaction`, { reaction: 'laugh' });       // a different one is
    expect((await as('Maya', '/mailbox')).body.reacted.map((row: any) => row.reaction)).toEqual(['laugh']);

    const back = await as('Leo', `/letters/${personal}/reaction`, { reaction: null });
    expect(back.body).not.toHaveProperty('reactions');
    expect((await as('Maya', '/mailbox')).body.reacted).toEqual([]);
    expect(app.db.query<{ n: number }, []>("SELECT count(*) AS n FROM audit_log WHERE action = 'owlery.letter.react'").get()!.n).toBe(4);
    app.db.close();
  });

  test('only someone the letter was sent to may react, and only with one of the five', async () => {
    const { app, as, personal, shared } = house();
    openLetter(app.db, userId('Leo'), personal);
    expect((await as('Maya', `/letters/${personal}/reaction`, { reaction: 'heart' })).status).toBe(404);  // its writer
    expect((await as('Nora', `/letters/${shared}/reaction`, { reaction: 'heart' })).status).toBe(400);    // hers, to everyone
    expect((await as('Alex', `/letters/${personal}/reaction`, { reaction: 'heart' })).status).toBe(404);  // a Keeper may read it, not answer it
    expect((await as('Leo', '/letters/nope/reaction', { reaction: 'heart' })).status).toBe(404);
    for (const reaction of ['❤️', '', 3, undefined, { heart: 1 }]) {
      expect((await as('Leo', `/letters/${personal}/reaction`, { reaction })).status).toBe(400);
    }
    app.db.query("UPDATE users SET role = 'guest' WHERE id = ?").run(userId('Eli'));
    expect(() => react(app.db, userId('Eli'), shared, 'heart')).toThrow('no such letter');
    const flying = sendLetter(app.db, userId('Maya'), { audience: 'everyone', body_text: 'Soon' }, new Date(), 600);
    expect(() => react(app.db, userId('Leo'), flying, 'heart')).toThrow('no such letter');
    expect(app.db.query<{ n: number }, []>('SELECT count(*) AS n FROM owlery_reactions').get()!.n).toBe(0);
    app.db.close();
  });

  test('the wall names who reacted to a letter to everyone, and nothing of a private one', async () => {
    const { app, personal, shared } = house();
    openLetter(app.db, userId('Leo'), personal);
    react(app.db, userId('Leo'), personal, 'party');
    react(app.db, userId('Leo'), shared, 'thumbs_up');
    const block = ((await (await app.fetch(new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }))).json()) as any).blocks.owlery;
    expect(block.broadcasts).toHaveLength(1);
    expect(block.broadcasts[0].reactions).toEqual([{ name: 'Leo', reaction: 'thumbs_up' }]);
    expect(JSON.stringify(block)).not.toContain('party');
    expect(JSON.stringify(block)).not.toContain(userId('Leo'));
    app.db.close();
  });

  test('reactions come back from a backup, seen or not', () => {
    const { app, personal, shared } = house();
    openLetter(app.db, userId('Leo'), personal);
    react(app.db, userId('Leo'), personal, 'heart');
    react(app.db, userId('Maya'), shared, 'wow');
    app.db.query('UPDATE owlery_reactions SET seen_at = reacted_at WHERE letter_id = ?').run(personal);
    const rows = 'SELECT * FROM owlery_reactions ORDER BY letter_id, user_id';
    const before = app.db.query(rows).all();
    const dir = join(root, rid('export'));
    writeExport(app.db, dir);
    app.db.close();
    const target = join(root, `${rid('restored')}.sqlite`);
    expect(restore(dir, target, join(root, rid('media'))).owlery_reactions).toBe(2);
    const restored = openDb(target, allMigrations());
    expect(restored.query(rows).all()).toEqual(before);
    restored.close();
  });
});

test('a reader renamed since they joined, with nothing in the Owlery but a reaction, comes back with it', () => {
  const { app, shared } = house();
  react(app.db, userId('Leo'), shared, 'heart');
  updateUser(app.db, userId('Leo'), { name: 'Leonard' });
  const dir = join(root, rid('export'));
  writeExport(app.db, dir);
  app.db.close();
  const target = join(root, `${rid('restored')}.sqlite`);
  restore(dir, target, join(root, rid('media')));
  const restored = openDb(target, allMigrations());
  expect(restored.query('SELECT u.name, r.reaction FROM owlery_reactions r JOIN users u ON u.id = r.user_id').all())
    .toEqual([{ name: 'Leonard', reaction: 'heart' }]);
  restored.close();
});

describe('what a reaction looks like', () => {
  const letter: Letter = {
    id: 'ow_1', sender: 'maya', audience: 'leo', body_text: 'Hello', ink: null, stamps: null, voice: null,
    carried_by: 'Athena', sent_at: '2026-08-03T10:00:00.000Z', deliver_at: '2026-08-03T10:02:00.000Z',
    reactions: [{ user_id: 'leo', name: 'Leo', reaction: 'heart' }],
  };
  const draw = (me: { id: string; role: 'admin' | 'member' | 'guest' }, one = letter) =>
    renderToStaticMarkup(createElement(LetterReactions, { letter: one, from: 'Maya', me, changed: () => {} }));

  test('a reader sees five buttons with theirs pressed, and is told who sees it', () => {
    const html = draw({ id: 'leo', role: 'member' });
    expect(html.match(/<button/g)).toHaveLength(5);
    expect(html).toContain('aria-label="heart" aria-pressed="true"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain('Maya can see your heart. Tap it again to take it back.');
    expect(html).not.toContain('ow-marks');
    expect(reactedLine('thumbs_up', 'everyone', 'Maya')).toBe('Everyone in the house can see your thumbs up. Tap it again to take it back.');
  });

  test('the writer, a guest and a Keeper reading along see reactions but no buttons', () => {
    for (const me of [{ id: 'maya', role: 'member' }, { id: 'alex', role: 'admin' }, { id: 'visitor', role: 'guest' }] as const) {
      expect(canReact(letter, me)).toBe(false);
      expect(draw(me)).not.toContain('<button');
      expect(draw(me)).toContain('Leo');
    }
    expect(canReact({ sender: 'maya', audience: 'everyone' }, { id: 'visitor', role: 'guest' })).toBe(false);
  });

  test('news names three at most, and a reaction this screen does not know draws nothing', () => {
    const one = { letter_id: 'ow_1', name: 'Leo', reaction: 'heart' as const, words: 'Hello' };
    const news = (n: number) => renderToStaticMarkup(createElement(ReactionNews, {
      reacted: Array.from({ length: n }, (_, i) => ({ ...one, user_id: `p${i}` })), open: () => {},
    }));
    expect(news(0)).toBe('');
    expect(news(1)).toContain('Leo loved your letter');
    expect(news(1)).toContain('“Hello”');
    expect(news(5)).toContain('and 2 more');
    expect(renderToStaticMarkup(createElement(ReactionMarks, { reactions: [{ name: 'Leo', reaction: 'later' as never }] }))).toBe('');
  });
});
