// The daily printout (server/printer): the 58mm receipt format, each person's sheet and its
// sections, the settings and queue rules, the schedule (Home Assistant helper or fallback time), the
// Keeper's routes, the wall/agent routes and their LAN fence, and printer.md export and restore.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createApp } from '../server/app.ts';
import { COOKIE } from '../server/auth.ts';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { rid, sha256 } from '../server/lib/ids.ts';
import { allMigrations } from '../server/modules/index.ts';
import { restore } from '../server/restore-drill.ts';
import { seedUsers, userId } from '../server/seed.ts';
import { asciiOnly, receiptBytes, receiptText, RECEIPT_COLUMNS, wrap } from '../server/printer/receipt.ts';
import { dailySheet, shortTime, type SheetData } from '../server/printer/sheet.ts';
import {
  CLAIM_TIMEOUT_MS, claimNext, dailyDue, enqueue, helperTime, markPrinted, parseSections, pendingJobs, printerExport,
  printPeople, printPersonPatch, restorePrinter, setPrintPerson, sweepJobs, JOB_TTL_MS,
} from '../server/printer/store.ts';
import { houseClock, printTick } from '../server/printer/schedule.ts';
import { printerOverview } from '../server/admin.ts';
import { tz } from '../server/modules/calendar/time.ts';

type App = ReturnType<typeof createApp>;
let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'printer-')); });
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ALEX = userId('Alex');
const SAM = userId('Sam');
const NORA = userId('Nora');

function freshDb() {
  const db = openDb(':memory:', allMigrations());
  seedUsers(db);
  return db;
}

const SAMPLE: SheetData = {
  house: 'The Burrow',
  person: 'Alex',
  dateLine: 'Friday, December 4, 2026',
  weather: [
    { label: 'Today', condition: 'Cloudy', high: 48.4, low: 36 },
    { label: 'Sat', condition: 'Rain and wind all afternoon', high: 44, low: null },
  ],
  unit: 'F',
  events: [
    { allDay: true, time: null, title: 'Recycling pickup' },
    { allDay: false, time: '12:00 PM', title: 'Lunch with the department at the café on 8th Street' },
  ],
  tasks: [{ name: 'Water the plants', done: false }, { name: 'Run the dishwasher', done: true }],
};

describe('the receipt', () => {
  test('printable ASCII only: accents dropped, marks swapped, the rest a single ?', () => {
    expect(asciiOnly('Café “Noël” — 48° · 5…')).toBe('Cafe "Noel" - 48 - 5...');
    expect(asciiOnly('Party 🎉 time\tnow\n')).toBe('Party ? time now ');
  });

  test('wrapping keeps every line within the width, with a hanging indent, and breaks long words', () => {
    expect(wrap('Lunch with the department at the cafe', 16, 2)).toEqual(['Lunch with the', '  department at', '  the cafe']);
    expect(wrap('Supercalifragilistic', 8)).toEqual(['Supercal', 'ifragili', 'stic']);
    expect(wrap('', 10)).toEqual(['']);
  });

  test('the sheet reads as designed, and no line is wider than the paper', () => {
    const text = receiptText(dailySheet(SAMPLE));
    expect(text).toBe([
      '================================',
      '           THE BURROW',
      '            For Alex',
      '    Friday, December 4, 2026',
      '================================',
      'WEATHER',
      ' Today   Cloudy          48F/36F',
      ' Sat     Rain and wind    44F/--',
      '--------------------------------',
      'CALENDAR',
      ' All day Recycling pickup',
      ' 12:00p  Lunch with the',
      '         department at the cafe',
      '         on 8th Street',
      '--------------------------------',
      'TASKS',
      ' [ ] Water the plants',
      ' [x] Run the dishwasher',
      '================================',
      '',
    ].join('\n'));
    for (const line of text.split('\n')) expect(line.length).toBeLessThanOrEqual(RECEIPT_COLUMNS);
  });

  test('tasks across parts print under part headings, in part order', () => {
    const tasks: SheetData['tasks'] = [
      { name: 'Read', done: false, part: 'evening' },
      { name: 'Make the bed', done: true, part: 'morning' },
      { name: 'Feed the dogs', done: false },
    ];
    const lines = receiptText(dailySheet({ ...SAMPLE, tasks }, ['tasks'])).split('\n');
    const start = lines.indexOf('TASKS');
    expect(lines.slice(start, start + 7)).toEqual([
      'TASKS', ' Morning', ' [x] Make the bed', ' Evening', ' [ ] Read', ' Anytime', ' [ ] Feed the dogs',
    ]);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(RECEIPT_COLUMNS);
  });

  test('tasks in a single part print with no heading', () => {
    const tasks: SheetData['tasks'] = [{ name: 'Make the bed', done: false, part: 'morning' }, { name: 'Brush teeth', done: false, part: 'morning' }];
    const lines = receiptText(dailySheet({ ...SAMPLE, tasks }, ['tasks'])).split('\n');
    expect(lines).not.toContain(' Morning');
    expect(lines).toContain(' [ ] Make the bed');
  });

  test('sections print only when chosen, in the chosen order', () => {
    const text = receiptText(dailySheet(SAMPLE, ['tasks', 'weather']));
    expect(text).not.toContain('CALENDAR');
    expect(text.indexOf('TASKS')).toBeLessThan(text.indexOf('WEATHER'));
  });

  test('empty sections say so', () => {
    const text = receiptText(dailySheet({ ...SAMPLE, weather: [], events: [], tasks: [] }));
    expect(text).toContain(' No forecast right now.');
    expect(text).toContain(' Nothing on the calendar.');
    expect(text).toContain(' No tasks today.');
  });

  test('the bytes: initialise first, feed last, and only ASCII text between commands', () => {
    const bytes = receiptBytes(dailySheet(SAMPLE));
    expect([...bytes.slice(0, 2)]).toEqual([0x1b, 0x40]);
    expect([...bytes.slice(-3)]).toEqual([0x1b, 0x64, 4]);
    expect([...bytes].every((b) => b < 0x80)).toBe(true);
  });

  test('clock labels shorten', () => {
    expect(shortTime('8:30 AM')).toBe('8:30a');
    expect(shortTime('12:00 PM')).toBe('12:00p');
    expect(shortTime('noon')).toBe('noon');
  });
});

describe('settings and the queue', () => {
  test('a patch holds only known settings, well formed', () => {
    expect(printPersonPatch({ enabled: true, fallback_time: '07:15', ha_entity: 'input_datetime.alex_print', sections: ['tasks'] }))
      .toEqual({ enabled: true, fallback_time: '07:15', ha_entity: 'input_datetime.alex_print', sections: ['tasks'] });
    expect(printPersonPatch({ ha_entity: '' })).toEqual({ ha_entity: null });
    for (const bad of [null, {}, { enabled: 'yes' }, { fallback_time: '7:15' }, { fallback_time: '24:00' }, { ha_entity: 'sensor.x' },
      { sections: [] }, { sections: ['tasks', 'tasks'] }, { sections: ['news'] }, { sections: 'tasks' }, { colour: 'red' }]) {
      expect(() => printPersonPatch(bad)).toThrow();
    }
  });

  test('a person\'s settings are kept, with every section by default', () => {
    const db = freshDb();
    expect(setPrintPerson(db, ALEX, { fallback_time: '07:15' })).toEqual({
      user_id: ALEX, enabled: true, fallback_time: '07:15', ha_entity: null, sections: ['weather', 'calendar', 'tasks'],
    });
    expect(setPrintPerson(db, ALEX, { sections: ['calendar'], enabled: false }).sections).toEqual(['calendar']);
    expect(() => setPrintPerson(db, 'user_nobody', { enabled: true })).toThrow();
    expect(parseSections('weather,tasks')).toEqual(['weather', 'tasks']);
    expect(parseSections('weather,,tasks')).toBeNull();
  });

  test('a helper\'s state is a time of day, or no answer', () => {
    expect(helperTime('06:45:00')).toBe('06:45');
    expect(helperTime('2026-12-04 07:05:00')).toBe('07:05');
    expect(helperTime('unknown')).toBeNull();
    expect(helperTime('2026-12-04')).toBeNull();
    expect(helperTime(undefined)).toBeNull();
  });

  test('a daily print is due from its time for two hours', () => {
    expect(dailyDue('06:30', '06:29')).toBe(false);
    expect(dailyDue('06:30', '06:30')).toBe(true);
    expect(dailyDue('06:30', '08:30')).toBe(true);
    expect(dailyDue('06:30', '08:31')).toBe(false);
  });

  test('one daily job a person a day; button and test jobs any number', () => {
    const db = freshDb();
    const at = new Date('2026-12-04T12:00:00Z');
    expect(enqueue(db, ALEX, 'daily', '2026-12-04', at)).not.toBeNull();
    expect(enqueue(db, ALEX, 'daily', '2026-12-04', at)).toBeNull();
    expect(enqueue(db, ALEX, 'daily', '2026-12-05', at)).not.toBeNull();
    expect(enqueue(db, ALEX, 'button', '2026-12-04', at)).not.toBeNull();
    expect(enqueue(db, ALEX, 'button', '2026-12-04', at)).not.toBeNull();
    expect(pendingJobs(db)).toHaveLength(4);
  });

  test('claims go oldest first; a lapsed claim is offered again; printed jobs are not', () => {
    const db = freshDb();
    const t0 = new Date('2026-12-04T12:00:00Z');
    const first = enqueue(db, ALEX, 'daily', '2026-12-04', t0)!;
    const second = enqueue(db, SAM, 'daily', '2026-12-04', new Date(t0.getTime() + 1000))!;
    expect(claimNext(db, t0)?.id).toBe(first.id);
    expect(claimNext(db, t0)?.id).toBe(second.id);
    expect(claimNext(db, t0)).toBeNull();
    const later = new Date(t0.getTime() + CLAIM_TIMEOUT_MS);
    expect(markPrinted(db, second.id, later).printed_at).toBe(later.toISOString());
    expect(claimNext(db, later)?.id).toBe(first.id);
    expect(claimNext(db, later)).toBeNull();
    expect(() => markPrinted(db, 'print_nope', later)).toThrow();
  });

  test('a job never claimed cannot be marked printed, and old jobs are swept', () => {
    const db = freshDb();
    const t0 = new Date('2026-12-04T12:00:00Z');
    const made = enqueue(db, ALEX, 'test', '2026-12-04', t0)!;
    expect(() => markPrinted(db, made.id, t0)).toThrow();
    expect(sweepJobs(db, new Date(t0.getTime() + JOB_TTL_MS + 1))).toBe(1);
  });
});

describe('the schedule', () => {
  // 11:40 UTC is 06:40 in New York and 05:40 in Chicago: pin the zone.
  const zone = process.env.BURROW_TZ;
  beforeAll(() => { process.env.BURROW_TZ = 'America/New_York'; });
  afterAll(() => { if (zone === undefined) delete process.env.BURROW_TZ; else process.env.BURROW_TZ = zone; });
  const at = new Date('2026-12-04T11:40:00Z');

  test('the house clock is HH:MM in the house zone', () => {
    expect(houseClock(at, 'America/New_York')).toBe('06:40');
  });

  test('the helper\'s time wins; the fallback stands in when Home Assistant has no answer; off is off', async () => {
    const db = freshDb();
    setPrintPerson(db, ALEX, { ha_entity: 'input_datetime.alex_print', fallback_time: '05:00' });
    setPrintPerson(db, SAM, { ha_entity: 'input_datetime.sam_print', fallback_time: '06:30' });
    setPrintPerson(db, NORA, { enabled: false, fallback_time: '06:00' });
    const helpers: Record<string, string> = { 'input_datetime.alex_print': '07:00:00' };
    const read = async (entity: string) => helpers[entity];
    const queued = await printTick(db, at, read);
    // Alex's helper says 07:00 (not yet, though the fallback 05:00 would be); Sam's helper is silent so 06:30 applies.
    expect(queued.map((j) => j.user_id)).toEqual([SAM]);
    expect(await printTick(db, at, read)).toEqual([]);
    helpers['input_datetime.alex_print'] = '06:40:00';
    expect((await printTick(db, at, read)).map((j) => j.user_id)).toEqual([ALEX]);
  });

  test('a failing Home Assistant read falls back too', async () => {
    const db = freshDb();
    setPrintPerson(db, ALEX, { ha_entity: 'input_datetime.alex_print', fallback_time: '06:30' });
    expect((await printTick(db, at, async () => { throw new Error('offline'); })).map((j) => j.user_id)).toEqual([ALEX]);
  });
});

function freshApp(): App {
  const app = createApp(join(tmp, `${rid('printer-app')}.sqlite`));
  seedUsers(app.db);
  return app;
}

function cookieFor(app: App, id: string): string {
  const raw = `${rid('testsid')}${crypto.randomUUID().replaceAll('-', '')}`;
  app.db.query('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(raw), id, new Date().toISOString(), '2099-01-01T00:00:00Z');
  return `${COOKIE}=${raw}`;
}

function call(app: App, path: string, opts: { method?: string; cookie?: string; body?: unknown; ip?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = { origin: 'http://burrow.local', host: 'burrow.local' };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  return app.fetch(
    new Request(`http://burrow.local${path}`, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }),
    opts.ip ?? '127.0.0.1',
  );
}

describe('the Keeper\'s routes', () => {
  test('a Keeper sees everyone, edits a person, previews and queues a test, each change audited', async () => {
    const app = freshApp();
    const alex = cookieFor(app, ALEX);
    const overview = await (await call(app, '/api/admin/printer', { cookie: alex })).json() as { people: { user_id: string; enabled: boolean }[]; pending: number };
    expect(overview.people.map((p) => p.user_id)).toContain(SAM);
    expect(overview.people.every((p) => p.enabled === false)).toBe(true);
    expect(overview.pending).toBe(0);

    const saved = await call(app, `/api/admin/printer/people/${SAM}`, { method: 'PATCH', cookie: alex, body: { enabled: true, sections: ['tasks', 'weather'] } });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ user_id: SAM, enabled: true, sections: ['tasks', 'weather'] });
    expect((await call(app, `/api/admin/printer/people/${SAM}`, { method: 'PATCH', cookie: alex, body: { fallback_time: '25:00' } })).status).toBe(400);

    const preview = await (await call(app, `/api/admin/printer/preview/${SAM}`, { cookie: alex })).json() as { text: string };
    expect(preview.text).toContain('For Sam');
    expect(preview.text.indexOf('TASKS')).toBeLessThan(preview.text.indexOf('WEATHER'));
    expect(preview.text).not.toContain('CALENDAR');

    expect((await call(app, `/api/admin/printer/test/${SAM}`, { method: 'POST', cookie: alex })).status).toBe(200);
    const actions = app.db.query<{ action: string }, []>("SELECT action FROM audit_log WHERE action LIKE 'admin.printer.%' ORDER BY rowid").all().map((r) => r.action);
    expect(actions).toEqual(['admin.printer.person', 'admin.printer.test']);
  });

  test('the overview names the house zone and each person\'s time now', async () => {
    const db = freshDb();
    setPrintPerson(db, ALEX, { enabled: true, ha_entity: 'input_datetime.alex_print', fallback_time: '05:00' });
    setPrintPerson(db, SAM, { enabled: true, ha_entity: 'input_datetime.sam_print', fallback_time: '06:30' });
    setPrintPerson(db, NORA, { enabled: false, fallback_time: '06:00' });
    const read = async (entity: string) => (entity === 'input_datetime.alex_print' ? '06:45:00' : undefined);
    const overview = await printerOverview(db, read);
    expect(overview.zone).toBe(tz());
    const of = (id: string) => overview.people.find((p) => p.user_id === id)!;
    expect(of(ALEX).effective).toEqual({ time: '06:45', from: 'home-assistant' });
    expect(of(SAM).effective).toEqual({ time: '06:30', from: 'fallback' });
    expect(of(NORA).effective).toBeNull();
    expect(of(NORA).fallback_time).toBe('06:00');
    expect(typeof of(ALEX).glyph).toBe('string');
    expect(of(NORA).saved).toBe(true);
    expect(overview.people.filter((p) => ![ALEX, SAM, NORA].includes(p.user_id)).every((p) => p.saved === false)).toBe(true);
  });

  test('a member cannot reach them', async () => {
    const app = freshApp();
    const nora = cookieFor(app, NORA);
    expect([401, 403]).toContain((await call(app, '/api/admin/printer', { cookie: nora })).status);
    expect([401, 403]).toContain((await call(app, `/api/admin/printer/people/${NORA}`, { method: 'PATCH', cookie: nora, body: { enabled: true } })).status);
  });
});

describe('the wall and the print agent', () => {
  // Under test no address is a wall address until it is named (server/lib/nets.ts): name loopback.
  const nets = process.env.BURROW_WALL_NETS;
  beforeAll(() => { process.env.BURROW_WALL_NETS = '127.0.0.1,::1'; });
  afterAll(() => { if (nets === undefined) delete process.env.BURROW_WALL_NETS; else process.env.BURROW_WALL_NETS = nets; });
  test('the wall asks; the agent claims bytes, prints, and says so; an empty queue is 204', async () => {
    const app = freshApp();
    expect((await call(app, '/api/panel/print/claim', { method: 'POST' })).status).toBe(204);
    const asked = await call(app, '/api/panel/print/request', { method: 'POST', body: { user_id: SAM } });
    expect(asked.status).toBe(200);
    const again = await call(app, '/api/panel/print/request', { method: 'POST', body: { user_id: SAM } });
    expect((await again.json() as { id: string }).id).toBe((await asked.json() as { id: string }).id);

    const claim = await call(app, '/api/panel/print/claim', { method: 'POST' });
    expect(claim.status).toBe(200);
    expect(claim.headers.get('content-type')).toBe('application/octet-stream');
    const id = claim.headers.get('x-print-job')!;
    const bytes = new Uint8Array(await claim.arrayBuffer());
    expect([...bytes.slice(0, 2)]).toEqual([0x1b, 0x40]);
    expect(new TextDecoder().decode(bytes)).toContain('For Sam');

    const done = await call(app, `/api/panel/print/${id}/done`, { method: 'POST' });
    expect(done.status).toBe(200);
    expect(pendingJobs(app.db)).toEqual([]);
    const actions = app.db.query<{ action: string }, []>("SELECT action FROM audit_log WHERE action LIKE 'printer.%' ORDER BY rowid").all().map((r) => r.action);
    expect(actions).toEqual(['printer.request', 'printer.claim', 'printer.done']);
  });

  test('nobody, an empty id or a non-string id cannot be printed for', async () => {
    const app = freshApp();
    for (const user_id of ['user_nobody', '', 42]) {
      expect((await call(app, '/api/panel/print/request', { method: 'POST', body: { user_id } })).status).toBe(400);
    }
  });

  test('off the house network, every print route is refused', async () => {
    const app = freshApp();
    enqueue(app.db, SAM, 'test', '2026-12-04', new Date());
    const outside = '203.0.113.9';
    expect((await call(app, '/api/panel/print/request', { method: 'POST', body: { user_id: SAM }, ip: outside })).status).toBe(403);
    expect((await call(app, '/api/panel/print/claim', { method: 'POST', ip: outside })).status).toBe(403);
    expect((await call(app, '/api/panel/print/print_x/done', { method: 'POST', ip: outside })).status).toBe(403);
    expect(pendingJobs(app.db)[0]!.claimed_at).toBeNull();
  });
});

describe('export and restore', () => {
  test('nobody set up exports no printer.md', () => {
    const db = freshDb();
    expect(printerExport(db)).toBeNull();
    expect(collectExport(db).some((f) => f.path === 'printer.md')).toBe(false);
  });

  test('settings export by username and restore exactly; jobs do not travel', () => {
    const live = openDb(join(tmp, `${rid('live')}.sqlite`), allMigrations());
    seedUsers(live);
    setPrintPerson(live, ALEX, { ha_entity: 'input_datetime.alex_print', sections: ['calendar', 'tasks'] });
    setPrintPerson(live, SAM, { enabled: false, fallback_time: '07:45' });
    enqueue(live, ALEX, 'test', '2026-12-04', new Date());
    const files = collectExport(live);
    expect(files.find((f) => f.path === 'printer.md')?.content).toBe(
      '# Daily printout\n\n- alex: on 06:30 input_datetime.alex_print calendar,tasks\n- sam: off 07:45 - weather,calendar,tasks\n',
    );
    const before = printPeople(live).map(({ user_id: _u, ...rest }) => rest);
    live.close();

    const dir = join(tmp, rid('export'));
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.bytes ?? f.content ?? '');
    }
    const target = join(tmp, `${rid('restored')}.sqlite`);
    restore(dir, target, join(tmp, rid('media')));
    const restored = openDb(target, allMigrations());
    expect(printPeople(restored).map(({ user_id: _u, ...rest }) => rest)).toEqual(before);
    expect(pendingJobs(restored)).toEqual([]);
    restored.close();
  });

  test('a malformed printer.md is refused by name', () => {
    const db = freshDb();
    for (const bad of [
      '# Printouts\n\n- alex: on 06:30 - weather\n',
      '# Daily printout\n\n- alex: maybe 06:30 - weather\n',
      '# Daily printout\n\n- alex: on 6:30 - weather\n',
      '# Daily printout\n\n- alex: on 06:30 sensor.x weather\n',
      '# Daily printout\n\n- alex: on 06:30 - news\n',
      '# Daily printout\n\n- nobody: on 06:30 - weather\n',
      '# Daily printout\n\n- alex: on 06:30 - weather\n- alex: off 07:00 - tasks\n',
    ]) {
      expect(() => restorePrinter(db, bad)).toThrow(/printer\.md/);
    }
  });
});
