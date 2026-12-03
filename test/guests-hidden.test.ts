import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE, createUser, setGrants } from '../server/auth.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { seedUsers, userId } from '../server/seed.ts';
import * as owleryClient from '../client/src/screens/Owlery.tsx';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function household() {
  const dir = mkdtempSync(join(tmpdir(), 'guests-hidden-'));
  const app = createApp(join(dir, 'db.sqlite'));
  cleanups.push(() => { app.db.close(); rmSync(dir, { recursive: true, force: true }); });
  seedUsers(app.db);
  const guest = createUser(app.db, { name: 'Visiting Nana', username: 'visiting.nana', role: 'guest', auth_kind: 'password', glyph: '🧪' });
  const other = createUser(app.db, { name: 'Guest fixture __other__', username: 'fixture.other', role: 'guest', auth_kind: 'password', glyph: 'O' });
  for (const person of [guest, other]) setGrants(app.db, person.id, ['grocery']);
  const cookies = new Map<string, string>();
  async function call(who: string, path: string, body?: unknown) {
    if (!cookies.has(who)) {
      const raw = rid('session');
      app.db.query('INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,?)')
        .run(sha256(raw), who, new Date().toISOString(), '2099-01-01T00:00:00Z');
      cookies.set(who, `${COOKIE}=${raw}`);
    }
    const response = await app.fetch(new Request(`http://burrow.local/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { host: 'burrow.local', origin: 'http://burrow.local', cookie: cookies.get(who)!, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const value = await response.json();
    expect(response.status, `${path}: ${JSON.stringify(value)}`).toBe(200);
    return value as any;
  }
  return { app, guest, other, call, viewers: [userId('Nora'), userId('Alex'), other.id] };
}

function anonymous(value: unknown, guest: { id: string; name: string; glyph: string }) {
  const text = JSON.stringify(value);
  expect(text).not.toContain(guest.name);
  expect(text).not.toContain(guest.glyph);
  expect(text).not.toContain(guest.id);
}

test('ISC-6: grocery masks adders and filters requesters on reads and write responses, retaining self', async () => {
  const { guest, call, viewers } = household();
  const item = await call(guest.id, '/m/grocery/items', { name: '__privacy_fixture_grocery__' });
  expect(item.added_by_name).toBe(guest.name);
  expect((await call(guest.id, '/m/grocery/items', { name: item.name })).requesters).toContain(guest.name);
  for (const viewer of viewers) {
    const state = await call(viewer, '/m/grocery/state');
    anonymous(state, guest);
    expect(state.items).toHaveLength(1);
    expect(state.items[0].added_by_name).toBe('the house');
    anonymous(await call(viewer, '/m/grocery/items', { name: item.name }), guest);
  }
  anonymous(await call(userId('Nora'), `/m/grocery/items/${item.id}/done`, {}), guest);
});

test('ISC-6: Owlery masks guest senders and retained recipients, retaining self and public-panel privacy', async () => {
  const { app, guest, other, call, viewers } = household();
  for (const person of [guest, other]) setGrants(app.db, person.id, ['owlery']);
  const now = new Date();
  for (const [id, name] of [[userId('Alex'), 'Fixture owl'], [guest.id, 'Guest fixture owl']]) {
    app.db.query('INSERT INTO owlery_owls(user_id,portrait,name,claimed_at) VALUES(?,?,?,?)').run(id!, id === guest.id ? 2 : 1, name!, now.toISOString());
  }
  app.db.query(`INSERT INTO owlery_letters(id,sender,audience,body_text,sent_at,deliver_at) VALUES('fixture-flight',?,?,'Hello',?,?)`)
    .run(userId('Alex'), guest.id, now.toISOString(), new Date(now.getTime()+60_000).toISOString());
  app.db.query(`INSERT INTO owlery_letters(id,sender,audience,body_text,sent_at,deliver_at) VALUES('fixture-broadcast',?,'everyone','Hello',?,?)`)
    .run(guest.id, new Date(now.getTime()-60_000).toISOString(), new Date(now.getTime()-30_000).toISOString());
  app.db.query(`INSERT INTO owlery_letters(id,sender,audience,body_text,sent_at,deliver_at) VALUES('fixture-guest-personal',?,?,'Personal fixture',?,?)`)
    .run(guest.id, userId('Alex'), new Date(now.getTime()-60_000).toISOString(), new Date(now.getTime()-30_000).toISOString());
  for (const viewer of viewers) {
    const mailbox = await call(viewer, '/m/owlery/mailbox');
    anonymous(mailbox, guest);
    expect(mailbox.broadcasts).toHaveLength(1);
    expect(mailbox.broadcasts[0].sender).toBe('');
    const detail = await call(viewer, '/m/owlery/letters/fixture-broadcast');
    anonymous(detail, guest);
    expect(detail.sender).toBe('');
    const chest = await call(viewer, '/m/owlery/chest');
    anonymous(chest, guest);
    expect(chest.letters.find((letter: any) => letter.id === 'fixture-broadcast').sender).toBe('');
  }
  const personalMailbox = await call(userId('Alex'), '/m/owlery/mailbox');
  expect(personalMailbox.sealed.find((letter: any) => letter.id === 'fixture-guest-personal').sender).toBe('');
  const personalDetail = await call(userId('Alex'), '/m/owlery/letters/fixture-guest-personal');
  anonymous(personalDetail, guest);
  expect(personalDetail.sender).toBe('');
  await call(userId('Alex'), '/m/owlery/letters/fixture-guest-personal/open', {});
  const personalChest = await call(userId('Alex'), '/m/owlery/chest');
  anonymous(personalChest, guest);
  expect(personalChest.letters.find((letter: any) => letter.id === 'fixture-guest-personal').sender).toBe('');
  expect((await call(guest.id, '/m/owlery/letters/fixture-guest-personal')).sender).toBe(guest.id);
  expect((await call(guest.id, '/m/owlery/chest')).letters.find((letter: any) => letter.id === 'fixture-guest-personal').sender).toBe(guest.id);
  expect(app.db.query('SELECT sender FROM owlery_letters WHERE id=?').get('fixture-guest-personal'))
    .toEqual({ sender: guest.id });
  expect((await call(guest.id, '/m/owlery/mailbox')).broadcasts[0].sender).toBe(guest.id);
  expect((await call(guest.id, '/m/owlery/letters/fixture-broadcast')).sender).toBe(guest.id);
  expect((await call(guest.id, '/m/owlery/chest')).letters.find((letter: any) => letter.id === 'fixture-broadcast').sender).toBe(guest.id);
  const panel = await app.fetch(new Request('http://burrow.local/api/panel', { headers: { host: 'burrow.local' } }));
  expect(panel.status).toBe(200);
  const payload = await panel.json() as any;
  anonymous(payload, guest);
  expect(payload.blocks.owlery.flights).toEqual([]);
  expect(payload.blocks.owlery.broadcasts).toEqual([]);
  app.db.query(`INSERT INTO owlery_letters(id,sender,audience,body_text,sent_at,deliver_at) VALUES('fixture-guest-future',?,'everyone','Future fixture',?,?)`)
    .run(guest.id, now.toISOString(), new Date(now.getTime()+60_000).toISOString());
  const future = await call(userId('Alex'), '/m/owlery/letters/fixture-guest-future');
  anonymous(future, guest);
  expect(future.sender).toBe('');
  expect((await call(guest.id, '/m/owlery/letters/fixture-guest-future')).sender).toBe(guest.id);
});

test('ISC-377: Owlery captions name a masked sender Someone and retain roster names', () => {
  const roster = new Map([['fixture-sam', { name: 'Sam' }]]);
  expect(owleryClient.owlerySenderName('', roster)).toBe('Someone');
  expect(owleryClient.owlerySenderName('fixture-sam', roster)).toBe('Sam');
  expect(owleryClient.owlerySenderName('fixture-unknown', roster)).toBe('fixture-unknown');
});

test('ISC-377: Owlery masks retained guest audiences and carriers, preserving real matching, self and family recipients', async () => {
  const { app, guest, call } = household();
  setGrants(app.db, guest.id, ['owlery']);
  const alex = userId('Alex');
  const nora = userId('Nora');
  const past = new Date(Date.now() - 60_000).toISOString();
  for (const [person, name, portrait] of [[alex, 'Fixture owl', 1], [nora, 'Fixture member owl', 3], [guest.id, guest.name, 2]] as const) {
    app.db.query('INSERT INTO owlery_owls(user_id,portrait,name,claimed_at) VALUES(?,?,?,?)').run(person, portrait, name, past);
  }
  for (const [id, sender, audience] of [
    ['fixture-round2-alex', alex, guest.id], ['fixture-round2-nora', nora, guest.id],
    ['fixture-round2-personal', guest.id, alex], ['fixture-round2-broadcast', guest.id, 'everyone'],
  ]) {
    app.db.query('INSERT INTO owlery_letters(id,sender,audience,body_text,sent_at,deliver_at,opened_at) VALUES(?,?,?,\'Fixture words\',?,?,?)')
      .run(id!, sender!, audience!, past, past, past);
  }
  for (const viewer of [alex, nora]) {
    for (const path of ['/m/owlery/outbox', '/m/owlery/chest?with=sent']) anonymous(await call(viewer, path), guest);
    const id = viewer === alex ? 'fixture-round2-alex' : 'fixture-round2-nora';
    expect(await call(viewer, `/m/owlery/letters/${id}`)).toMatchObject({
      audience: '', carried_by: viewer === alex ? 'Fixture owl' : 'Fixture member owl', opened: true,
    });
  }
  anonymous(await call(alex, '/m/owlery/letters/fixture-round2-nora'), guest);
  for (const id of ['fixture-round2-personal', 'fixture-round2-broadcast']) {
    const detail = await call(alex, `/m/owlery/letters/${id}`);
    anonymous(detail, guest);
    expect(detail.carried_by).toBeNull();
    expect((await call(guest.id, `/m/owlery/letters/${id}`)).carried_by).toBe(guest.name);
  }
  expect((await call(guest.id, '/m/owlery/mailbox')).sealed).toHaveLength(0);
  expect((await call(guest.id, '/m/owlery/letters/fixture-round2-alex')).audience).toBe(guest.id);
  expect((await call(guest.id, '/m/owlery/outbox')).letters.find((letter: any) => letter.id === 'fixture-round2-personal').audience).toBe(alex);
  expect(app.db.query('SELECT sender,audience FROM owlery_letters WHERE id=\'fixture-round2-alex\'').get())
    .toEqual({ sender: alex, audience: guest.id });
});

test('ISC-377: Owlery recipient captions use Someone and missing carriers use an owl', () => {
  const roster = new Map([['fixture-alex', { name: 'Alex' }]]);
  expect(owleryClient.owleryAudienceName('', roster)).toBe('Someone');
  expect(owleryClient.owleryAudienceName('everyone', roster)).toBe('everyone');
  expect(owleryClient.owleryAudienceName('fixture-alex', roster)).toBe('Alex');
  expect(owleryClient.owleryCarrierName(null)).toBe('an owl');
  expect(owleryClient.owleryCarrierName('Fixture owl')).toBe('Fixture owl');
});

test('ISC-377: guest helper documents the named-person Keeper carve-out', () => {
  const source = readFileSync(new URL('../server/lib/guests.ts', import.meta.url), 'utf8');
  const header = source.match(/\/\*\*([\s\S]*?)\*\//)?.[1];
  expect(header).toBeDefined();
  expect(header).not.toContain('including on Keeper views');
  expect(header).toContain('Named-person Keeper views (copywork ?user= and /ladder?user=)');
});

test('ISC-6: calendar family feed labels and pills hide a guest binding while self and Keeper settings retain it', async () => {
  const { app, guest, call, viewers } = household();
  setGrants(app.db, guest.id, ['calendar']);
  const previous = { person: process.env.BURROW_CAL_WORK_PERSON, label: process.env.BURROW_CAL_WORK_LABEL };
  process.env.BURROW_CAL_WORK_PERSON = guest.username!;
  delete process.env.BURROW_CAL_WORK_LABEL;
  try {
    const paths = ['/m/calendar/state','/m/calendar/today','/m/calendar/events?from=2026-09-29&to=2026-09-30','/home'];
    for (const viewer of viewers.slice(0,2)) for (const path of paths) anonymous(await call(viewer,path),guest);
    for (const path of paths) expect(JSON.stringify(await call(guest.id,path))).toContain(guest.name);
    const panel = await app.fetch(new Request('http://burrow.local/api/panel',{headers:{host:'burrow.local'}}));
    expect(panel.status).toBe(200); anonymous(await panel.json(),guest);
    expect(JSON.stringify(await call(userId('Alex'),'/m/calendar/keeper'))).toContain(guest.name);
  } finally {
    if (previous.person === undefined) delete process.env.BURROW_CAL_WORK_PERSON; else process.env.BURROW_CAL_WORK_PERSON = previous.person;
    if (previous.label === undefined) delete process.env.BURROW_CAL_WORK_LABEL; else process.env.BURROW_CAL_WORK_LABEL = previous.label;
  }
});
