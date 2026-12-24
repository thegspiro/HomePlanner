// The morning summary on the daily slip (server/printer/summary.ts): what the AI helper is told, when it is asked, what
// prints, and that a slip never waits for it. The helper is a stand-in behind `setAiFetch`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { handleAdmin } from '../server/admin.ts';
import { resetAiFetch, setAiFetch, WRITER_DEADLINE_MS } from '../server/ai.ts';
import { putHelper } from '../server/ai-helper.ts';
import { createApp } from '../server/app.ts';
import { getUser, type Actor } from '../server/auth.ts';
import { requestTimeoutSeconds } from '../server/lib/request-timeout.ts';
import { dayOf } from '../server/modules/calendar/time.ts';
import { receiptText } from '../server/printer/receipt.ts';
import { printTick } from '../server/printer/schedule.ts';
import { dailySheet, gatherSheet, type SheetData } from '../server/printer/sheet.ts';
import { enqueue, parseSections, printerExport, restorePrinter, setPrintPerson, type PrintSection } from '../server/printer/store.ts';
import { saveTask } from '../server/modules/tasks/model.ts';
import { SUMMARY_MOST, summariesDue, summaryFacts, summaryNow, summaryPrompt, summaryTick, summaryWords, writeSummary } from '../server/printer/summary.ts';
import { seedUsers, userId } from '../server/seed.ts';

const ALEX = userId('Alex');
const SAM = userId('Sam');
const NAMES = ['BURROW_TZ', 'BURROW_WALL_NETS', 'BURROW_ANTHROPIC_KEY'];
const saved = new Map(NAMES.map((name) => [name, process.env[name]]));
beforeAll(() => { delete process.env.BURROW_ANTHROPIC_KEY; Object.assign(process.env, { BURROW_TZ: 'America/New_York', BURROW_WALL_NETS: '127.0.0.1' }); });
afterAll(() => { for (const [name, value] of saved) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } });

let asks: string[];
let reply: () => Response | Promise<Response>;
const says = (...sentences: string[]) => () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ sentences }) } }] });
beforeEach(() => {
  asks = [];
  reply = says('The plumber comes at 9.', 'Rain is due.');
  setAiFetch(async (_url, init) => { asks.push(JSON.parse(String(init!.body)).messages[0].content); return reply(); });
});
afterEach(() => resetAiFetch());

const LISTS: PrintSection[] = ['weather', 'calendar', 'tasks'];
const DATA: SheetData = {
  house: 'The Burrow', person: 'Gabriel', dateLine: 'Thursday, December 24, 2026', unit: 'F',
  weather: [{ label: 'Today', condition: 'Rain', high: 44, low: 33 }],
  events: [{ allDay: false, time: '9:00 AM', title: 'Plumber' }, { allDay: true, time: null, title: 'Bins' }],
  tasks: [{ name: 'Wrap presents', done: false }, { name: 'Feed the cat', done: true }], tomorrow: ['Call Mom'],
};

function house(summary = true, busy = true) {
  const app = createApp(':memory:');
  seedUsers(app.db);
  putHelper(app.db, { provider: 'ollama', url: 'http://ai.lan:11434', model: 'm', uses: { questions: false, summary }, set_at: '2026-12-01T00:00:00.000Z' });
  setPrintPerson(app.db, ALEX, { fallback_time: '06:30', sections: ['summary', ...LISTS] });
  if (busy) {
    saveTask(app.db, { id: 'task_wrap', name: 'Wrap presents', picture: 'star', parts: 0, rule: { freq: 'daily', interval: 1 }, anchor: '2026-12-01', mode: 'each', who: [ALEX, SAM], steps: [],
      habit: false, worth: null, turn_anchor: '2026-12-01', turn_offset: 0, archived_at: null, created_at: '2026-12-01T00:00:00.000Z' }, '2026-12-01');
  }
  return app;
}
type App = ReturnType<typeof house>;
const anon: Actor = { kind: 'anon', scopes: [] };
const none = async () => undefined;
const stored = (app: App) => app.db.query<{ user_id: string; day: string; words: string | null }, []>('SELECT user_id, day, words FROM print_summaries ORDER BY user_id').all();
async function claim(app: App): Promise<string> {
  const res = await app.fetch(new Request('http://burrow.local/api/panel/print/claim', { method: 'POST', headers: { host: 'burrow.local', origin: 'http://burrow.local' } }), '127.0.0.1');
  expect(res.status).toBe(200);
  return new TextDecoder().decode(await res.arrayBuffer());
}
async function admin(app: App, method: string, path: string, actor: Actor = { kind: 'user', user: getUser(app.db, ALEX)!, scopes: ['*'] }) {
  const url = new URL(`http://burrow.local/api/admin${path}`);
  return await handleAdmin(app.db, actor, new Request(url, { method }), url, async () => ({}) as never) as any;
}

describe('the slip', () => {
  test('YOUR DAY prints first, wrapped, above the full lists; without one nothing changes', () => {
    const lines = receiptText(dailySheet(DATA, ['summary', ...LISTS], [], 'The plumber comes at 9, then nothing until the dentist at 3.')).split('\n');
    expect(lines.slice(5, 9)).toEqual(['YOUR DAY', ' The plumber comes at 9, then', ' nothing until the dentist at 3.', '-'.repeat(32)]);
    expect(lines).toContain('WEATHER');
    expect(lines.every((line) => line.length <= 32)).toBe(true);
    expect(dailySheet(DATA, ['summary', ...LISTS])).toEqual(dailySheet(DATA, LISTS));
  });
  test('the summary comes before a note, each set off by one rule', () => {
    const text = receiptText(dailySheet(DATA, ['summary', 'tasks'], [{ title: 'NOTE', when: 'Today', words: 'Hi', image: null }], 'A quiet day.'));
    expect(text).toContain(' A quiet day.\n' + '-'.repeat(32) + '\nNOTE\n Today\n Hi\n' + '-'.repeat(32) + '\nTASKS');
  });
  test('a slip never has the summary alone, new people start without it, and printer.md carries it', () => {
    expect(parseSections(['summary'])).toBeNull();
    expect(parseSections('summary,tasks')).toEqual(['summary', 'tasks']);
    const app = house();
    expect(setPrintPerson(app.db, SAM, {}).sections).toEqual(LISTS);
    const file = printerExport(app.db)!;
    app.db.query('DELETE FROM print_people').run();
    restorePrinter(app.db, file);
    expect(printerExport(app.db)).toBe(file);
    expect(file).toContain('summary,weather,calendar,tasks');
  });
});

describe('what the helper is told', () => {
  test('only the sections that print, open tasks only, and never whose day it is', () => {
    expect(summaryFacts(DATA, LISTS)).toEqual({
      day: 'Thursday, December 24, 2026', weather: ['Today: Rain, high 44, low 33 F'], calendar: ['9:00 AM: Plumber', 'All day: Bins'], tasks: ['Wrap presents'], tomorrow: ['Call Mom'],
    });
    expect(summaryFacts(DATA, ['weather'])).toEqual({ day: DATA.dateLine, weather: ['Today: Rain, high 44, low 33 F'] });
    expect(summaryPrompt(summaryFacts(DATA, LISTS))).not.toContain('Gabriel');
  });
  test('the answer: three sentences at most, only whole ones, nothing else', () => {
    expect(summaryWords({ sentences: [' One. ', '', 'Two\n two.', 'Three.', 'Four.'] })).toBe('One. Two two. Three.');
    expect(summaryWords({ sentences: ['Short.', 'x'.repeat(SUMMARY_MOST)] })).toBe('Short.');
    for (const bad of [null, 'x', {}, { sentences: [] }, { sentences: ['  '] }, { sentences: [1] }, { sentences: ['x'.repeat(SUMMARY_MOST + 1)] }]) expect(summaryWords(bad)).toBeNull();
  });
});

describe('writing it', () => {
  const AT = new Date('2026-12-24T11:21:00Z'); // 06:21 in the house
  const DAY = '2026-12-24';

  test('about ten minutes ahead, once, only for those who want it; then it prints', async () => {
    const app = house();
    setPrintPerson(app.db, SAM, { fallback_time: '06:30', sections: LISTS });
    expect(await summariesDue(app.db, new Date('2026-12-24T11:19:00Z'), none)).toEqual([]);
    expect(await summariesDue(app.db, AT, none)).toEqual([{ userId: ALEX, day: DAY }]);
    expect(await summariesDue(app.db, new Date('2026-12-24T11:30:30Z'), none)).toEqual([]);
    await summaryTick(app.db, AT, none);
    await summaryTick(app.db, new Date(AT.getTime() + 30_000), none);
    expect(asks).toHaveLength(1);
    expect(stored(app)).toEqual([{ user_id: ALEX, day: DAY, words: 'The plumber comes at 9. Rain is due.' }]);
    // Asked, but what was asked is not kept.
    const row = app.db.query<{ target: string; meta: string }, []>("SELECT target, meta FROM audit_log WHERE action = 'ai.summary.ok'").get()!;
    expect(row).toEqual({ target: ALEX, meta: JSON.stringify({ model: 'ollama:m' }) });
  });

  test('a slip just after midnight gets the new day\'s, from Home Assistant\'s time too', async () => {
    const app = house();
    setPrintPerson(app.db, ALEX, { ha_entity: 'input_datetime.alex_print' });
    expect(await summariesDue(app.db, new Date('2026-12-25T04:56:00Z'), async () => '00:05:00')).toEqual([{ userId: ALEX, day: '2026-12-25' }]);
  });

  test('a helper that fails, answers nonsense or never answers: the slip prints on time without it, and it is not asked again', async () => {
    for (const bad of [() => new Response('no', { status: 500 }), says(), () => { throw new Error('gone'); }]) {
      const app = house();
      asks = [];
      reply = bad;
      await summaryTick(app.db, AT, none);
      await summaryTick(app.db, new Date(AT.getTime() + 30_000), none);
      expect(asks).toHaveLength(1);
      expect(stored(app)[0]!.words).toBeNull();
      expect(await printTick(app.db, new Date('2026-12-24T11:30:00Z'), none)).toHaveLength(1);
      const slip = await claim(app);
      expect(slip).toContain('WEATHER');
      expect(slip).not.toContain('YOUR DAY');
    }
    const app = house();
    let answer!: (r: Response) => void;
    reply = () => new Promise<Response>((resolve) => { answer = resolve; });
    const slow = summaryTick(app.db, AT, none);
    await Bun.sleep(5);
    // A second round while the first still waits asks nothing, and the printing goes ahead.
    asks = [];
    await summaryTick(app.db, new Date(AT.getTime() + 30_000), none);
    expect(asks).toEqual([]);
    expect(await printTick(app.db, new Date('2026-12-24T11:30:00Z'), none)).toHaveLength(1);
    expect(await claim(app)).not.toContain('YOUR DAY');
    answer(says('Late.')() as Response);
    await slow;
  });

  test('off for the helper, or no helper: nothing is asked', async () => {
    const app = house(false);
    await summaryTick(app.db, AT, none);
    expect(await writeSummary(app.db, anon, ALEX, DAY, AT, { again: true })).toEqual({ state: 'off', words: null });
    app.db.query('DELETE FROM ai_helper').run();
    process.env.BURROW_ANTHROPIC_KEY = 'sk-ant-in-env-only';
    try {
      await summaryTick(app.db, AT, none);
      expect((await writeSummary(app.db, anon, ALEX, DAY, AT))!.state).toBe('off');
    } finally {
      delete process.env.BURROW_ANTHROPIC_KEY;
    }
    expect(asks).toEqual([]);
  });

  test('a day that changed since leaves it off; a degree of weather does not', async () => {
    const app = house();
    await writeSummary(app.db, anon, ALEX, DAY, AT);
    const data = gatherSheet(app.db, ALEX, DAY, AT);
    const sections: PrintSection[] = ['summary', ...LISTS];
    const now = (over: Partial<SheetData>, day = DAY, on = sections) => summaryNow(app.db, ALEX, day, { ...data, ...over }, on)?.state;
    expect(now({})).toBe('ready');
    expect(now({ weather: data.weather.map((w) => ({ ...w, high: 1 })) })).toBe('ready');
    expect(now({ weather: [{ label: 'Today', condition: 'Hail', high: 1, low: 1 }] })).toBe('none');
    expect(now({ events: [{ allDay: true, time: null, title: 'New' }] })).toBe('none');
    expect(now({ tasks: [{ name: 'New', done: false }] })).toBe('none');
    expect(now({}, '2026-12-25')).toBe('none');
    expect(now({}, DAY, ['summary', 'weather'])).toBe('none');
    expect(now({}, DAY, LISTS)).toBeUndefined();
    // Yesterday's is swept.
    await summaryTick(app.db, new Date('2026-12-26T18:00:00Z'), none);
    expect(stored(app)).toEqual([]);
  });

  test('a day with nothing on it is not sent, and is not a failure', async () => {
    const app = house(true, false);
    expect(await writeSummary(app.db, anon, ALEX, DAY, AT)).toEqual({ state: 'none', words: null });
    expect(asks).toEqual([]);
  });

  test('two asks at once are one', async () => {
    const app = house();
    await Promise.all([writeSummary(app.db, anon, ALEX, DAY, AT), writeSummary(app.db, anon, ALEX, DAY, AT)]);
    expect(asks).toHaveLength(1);
  });
});

describe('the Keeper\'s preview', () => {
  test('shows it once written, says when it failed, tries again, and a test slip prints it', async () => {
    const app = house();
    expect((await admin(app, 'GET', '/printer')).summaries).toBe(true);
    expect((await admin(app, 'GET', `/printer/preview/${ALEX}`)).summary).toBe('none');
    reply = () => new Response('no', { status: 500 });
    expect(await admin(app, 'POST', `/printer/summary/${ALEX}`)).toEqual({ state: 'failed' });
    expect((await admin(app, 'GET', `/printer/preview/${ALEX}`)).summary).toBe('failed');
    reply = says('A quiet day.');
    expect(await admin(app, 'POST', `/printer/summary/${ALEX}`)).toEqual({ state: 'ready' });
    const seen = await admin(app, 'GET', `/printer/preview/${ALEX}`);
    expect(seen.summary).toBe('ready');
    expect(seen.text).toContain('YOUR DAY\n A quiet day.\n');
    // Already written for this day: opening it again asks nothing.
    await admin(app, 'POST', `/printer/summary/${ALEX}`);
    expect(asks).toHaveLength(2);
    const at = new Date();
    enqueue(app.db, ALEX, 'test', dayOf(at.getTime()), at);
    expect(await claim(app)).toContain('A quiet day.');
    // Someone without Summary on has none to write.
    expect(await admin(app, 'POST', `/printer/summary/${SAM}`)).toEqual({ state: null });
    expect((await admin(app, 'GET', `/printer/preview/${SAM}`)).summary).toBeNull();
    const agent: Actor = { kind: 'agent', id: 'key_1', name: 'Helper', scopes: ['admin'] };
    expect(await admin(app, 'POST', `/printer/summary/${ALEX}`, agent).then(() => null, (e: { status?: number }) => e.status)).toBe(403);
    expect(requestTimeoutSeconds('POST', `/api/admin/printer/summary/${ALEX}`)! * 1000).toBeGreaterThan(WRITER_DEADLINE_MS);
  });
});
