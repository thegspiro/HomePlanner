// Burrow Koin's ledger under random sequences of family actions (run ISA
// wall-kit F9: ISC-77, ISC-78, ISC-86, ISC-121, ISC-138, ISC-149).
// fast-check is not a dependency and adding one is not this lane's call, so this
// is a seeded generator: every failure names its seed and its action list, and
// the same seed replays the same run. Nothing random outside the seed steers a
// pick: request keys are counted, and her rows are picked in the order the run
// made the tasks, never in the order of their ids (which are random). Before
// 2026-11-22 both leaked in, and the reach counts below moved from run to run.
// KOIN_SEEDS raises the seed count (the design's 1000); the default keeps this
// file within a normal test run.
//
// Each action says beforehand what it should do to each girl's balance, from
// what the family can see (her own list's "pays", a hand entry's answer) rather
// than from the ledger it is checking, and the ledger is held to that. So a tick
// that pays other than her list promised, or a done row left unpaid that her
// list said would pay, fails the run (the Koin review's finding 4, 2026-11-22).
//
// It plays the shop too (the wall review's fix 4): asking at the wall behind her
// PIN, with retries and with a price that changed under her tap, a parent's yes
// and no from either parent, re-pricing and taking a thing out. After every step:
// no girl owes while a request of hers waits, at most three wait, each request has
// at most one answer, and the wall's board says exactly what her rows add up to.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cleanupTasks, house } from './fixtures/tasks.ts';
import { koinHouse } from './fixtures/koin.ts';
import { userId } from '../server/seed.ts';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { payOf } from '../server/modules/tasks/koin-pay.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { eventsFor, folded, occurrenceDefinition, taskById, taskParts, type Part, type Task } from '../server/modules/tasks/model.ts';
import { dayOf } from '../server/modules/calendar/time.ts';

// The ask answers only the wall's own networks; the run asks from a house address inside them.
const HOUSE = '192.0.2.150';
let nets: string | undefined;
beforeEach(() => { nets = process.env.BURROW_WALL_NETS; process.env.BURROW_WALL_NETS = '192.0.2.0/24'; });
afterEach(() => { if (nets === undefined) delete process.env.BURROW_WALL_NETS; else process.env.BURROW_WALL_NETS = nets; cleanupTasks(); });

const SEEDS = Number(process.env.KOIN_SEEDS ?? 150);
const MOST_ACTIONS = 60;
const GIRLS = ['Nora', 'Eli'] as const;
type Girl = typeof GIRLS[number];
const PARTS = ['anytime', 'morning', 'afternoon', 'evening'] as const;
const STEPS = ['First made-up step', 'Second made-up step'];

/** mulberry32: small, fast and the same everywhere. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
}

type Row = { seq: number; user_id: string; kind: string; amount: number; task_id: string | null; day: string | null; part: Part | null; round: number | null; event_seq: number | null; reason: string | null; decides: number | null };
type Item = { id: string; part: Part; done: boolean; pays: number | null };
/** What an action should do to each girl's balance; null when it cannot say from what the family sees. */
type Expect = Partial<Record<Girl, number>> | null;
/** An action's label, what it should do to each balance, and whether it may give requests back (a take-back does). */
type Act = [string, Expect, boolean?];
/** Counts across every seed, so the run proves it reached the cases it is about. */
type Reach = {
  promised: number; promisedNothing: number; roomShort: number; onceEarns: number; reshapes: number; archives: number; unticks: number;
  asked: number; retried: number; priceChanged: number; cannotAfford: number; threeWaiting: number; yes: number; no: number; answeredAlready: number; released: number;
};

async function run(seed: number, reach: Reach) {
  const r = random(seed);
  const h = koinHouse();
  const db = h.db;
  const log: string[] = [];
  const fail = (what: string) => `${log.join('\n')}\n${what}`;
  /** A fresh request key, counted: the same seed sends the same keys. */
  let keyCount = 0;
  const nextKey = () => `seed-${seed}-key-${++keyCount}`;
  const phone = (path: string, method: string, body?: unknown) => h.call('Sam', `/api/m/tasks${path}`, method, body);
  for (const g of GIRLS) expect((await phone(`/koin/people/${userId(g)}`, 'PUT', { earns: true })).status).toBe(200);
  const who = GIRLS.map(userId);
  const kinds = {
    steps: () => h.task({ name: 'A made-up job with steps', who, worth: 1 + r.int(9), steps: STEPS }),
    turns: () => h.task({ name: 'A made-up job taken in turns', who, mode: 'turns', start_person: who[0], worth: 1 + r.int(9) }),
    twice: () => h.task({ name: 'A made-up job done twice a day', who, worth: 1 + r.int(9), parts: 5 }),
    once: () => h.task({ name: 'A made-up one-off job', who, worth: 1 + r.int(9), rule: { freq: 'once' }, parts: r.pick([0, 5]) }),
  };
  type Kind = keyof typeof kinds;
  const live = new Map<string, Kind>();
  for (const kind of Object.keys(kinds) as Kind[]) live.set(await kinds[kind](), kind);
  /** Every task ever made in this run, archived ones included, for the checks. */
  const every = new Set(live.keys());
  /** Tasks whose steps changed on a day: a step edit changes what counts as done with no tick, so no Koin moves while her list's rows do. */
  const stepsChanged = new Set<string>();
  /** Tasks whose shape changed on a day: the strict paid-means-done check skips them that day. */
  const reshaped = new Set<string>();
  // The shop: three things to start, each re-priced or taken out (with a fresh one in its place) as the run goes.
  const newItem = async () => {
    const res = await phone('/koin/items', 'POST', { name: `A made-up prize ${r.int(1000)}`, picture: r.pick(['dice', 'kite', 'gift', 'fort']), price: 1 + r.int(12) });
    expect(res.status).toBe(200);
    return (await res.json() as { id: string }).id;
  };
  // A starting purse by hand in half the runs, so the shop's own limits (three waiting, too dear) are reached;
  // the other half start with nothing, where a take-back soon owes past what is set aside and gives a request back.
  if (r.next() < 0.5)
    for (const g of GIRLS) expect((await phone('/koin/hand', 'POST', { user_id: userId(g), amount: 8 + r.int(20), reason: 'A made-up start', request_key: `seed-${seed}-start-${g}` })).status).toBe(200);
  const shopItems: string[] = [];
  for (let i = 0; i < 3; i++) shopItems.push(await newItem());
  const allItems = [...shopItems];
  const priceOf = (id: string) => db.query<{ price: number }, [string]>('SELECT price FROM tasks_koin_items WHERE id=?').get(id)!.price;
  /** The cheapest thing in the shop now; the earliest made wins a tie, so the pick never rests on an id. */
  const cheapest = () => shopItems.reduce((best, id) => (priceOf(id) < priceOf(best) ? id : best));
  const sessions = new Map<Girl, string>();
  /** Her last ask, so an ask can be retried with the same key, item and price. */
  const lastAsk = new Map<Girl, { item: string; key: string; price: number }>();
  /** She taps Ask for it at the wall, through her own PIN's session (opened again if the clock let it lapse). */
  const wallAsk = async (g: Girl, body: { item_id: string; request_key: string; price: number }): Promise<Response> => {
    const send = (session: string) => h.app.fetch(new Request('http://burrow.local/api/panel/m/tasks/koin/requests', { method: 'POST', headers: { host: 'burrow.local', 'content-type': 'application/json', 'x-burrow-wall-session': session }, body: JSON.stringify(body) }), HOUSE);
    if (!sessions.has(g)) sessions.set(g, await h.wall(g));
    let res = await send(sessions.get(g)!);
    if (res.status === 403) { sessions.set(g, await h.wall(g)); res = await send(sessions.get(g)!); }
    return res;
  };
  const openHolds = (g?: Girl) => db.query<{ seq: number; user_id: string; amount: number }, string[]>(
    `SELECT seq, user_id, amount FROM tasks_koin h WHERE kind='hold'${g ? ' AND user_id=?' : ''} AND NOT EXISTS (SELECT 1 FROM tasks_koin d WHERE d.decides=h.seq) ORDER BY h.seq`).all(...(g ? [userId(g)] : []));
  let clock = Date.parse('2026-10-24T16:00:00Z');
  const today = () => dayOf(clock);
  const liveOf = (kind?: Kind) => [...live].filter(([, k]) => !kind || k === kind).map(([id]) => id);
  const list = async (g: Girl): Promise<Item[]> => (await (await h.call(g, '/api/m/tasks/today')).json() as { items: Item[] }).items;
  /** Her rows in the order the run made the tasks, then by part: a pick from them never rests on a task's random id. */
  const inOrder = (rows: Item[]): Item[] => {
    const made = [...every], parts: readonly string[] = PARTS;
    return [...rows].sort((a, b) => made.indexOf(a.id) - made.indexOf(b.id) || parts.indexOf(a.part) - parts.indexOf(b.part));
  };
  const netOf = (task: string, g: Girl, day: string, part: string) =>
    db.query<{ n: number }, [string, string, string, string]>("SELECT COALESCE(SUM(amount),0) AS n FROM tasks_koin WHERE task_id=? AND user_id=? AND day=? AND part=? AND kind IN ('earn','take_back')").get(task, userId(g), day, part)!.n;

  /** A tick or a step: what her list said before is what the ledger must do. */
  const tickLike = async (g: Girl, task: string, part: Part, send: () => Promise<Response>, label: string): Promise<Act> => {
    const before = (await list(g)).find((i) => i.id === task && i.part === part);
    const res = await send();
    if (res.status !== 200) return [`${label} → ${res.status}`, {}];
    expect(before, fail(`${label}: a 200 for a row that was not on her list`)).toBeDefined();
    const after = (await list(g)).find((i) => i.id === task && i.part === part)!;
    if (stepsChanged.has(`${task}:${today()}`)) return [`${label} → 200 (steps changed today)`, null, true];
    if (!before!.done && after.done) {
      // Done now: it paid what her list said this row pays, and now says it paid that.
      if (before!.pays !== null) reach.promised++;
      else if (payOf(taskById(db, task).worth) !== null && db.query('SELECT 1 FROM tasks_koin_people WHERE user_id=? AND earns=1').get(userId(g))) reach.roomShort++;
      else reach.promisedNothing++;
      expect(after.pays, fail(`${label}: the done row says other than her list promised`)).toBe(before!.pays);
      return [`${label} → 200, promised ${before!.pays}`, { [g]: before!.pays ?? 0 }];
    }
    if (before!.done && !after.done) { reach.unticks++; return [`${label} → 200, gives back ${before!.pays}`, { [g]: -(before!.pays ?? 0) }, true]; }
    return [`${label} → 200, no change`, {}, true];
  };

  const actions: (() => Promise<Act>)[] = [
    // A tick: mostly a row on her own list (ticked if open, mostly unticked if done), sometimes any task and part.
    async () => { const g = r.pick(GIRLS), rows = inOrder((await list(g)).filter((i) => every.has(i.id))), row = r.next() < 0.8 && rows.length ? r.pick(rows) : null;
      const t = row?.id ?? r.pick(liveOf()), part = row?.part ?? r.pick(PARTS), done = row ? !row.done || r.next() < 0.3 : r.next() < 0.7;
      return tickLike(g, t, part, () => h.call(g, '/api/m/tasks/marks', 'POST', { task_id: t, part, done }), `tick ${g} ${t.slice(-4)} ${part} ${done}`); },
    async () => { const g = r.pick(GIRLS), t = r.pick(liveOf('steps').length ? liveOf('steps') : liveOf()), task = taskById(db, t), done = r.next() < 0.7;
      if (!task.steps.length) return ['step none', {}];
      const step = r.pick(task.steps), part = taskParts(task)[0]!;
      return tickLike(g, t, part, () => h.call(g, '/api/m/tasks/steps', 'POST', { task_id: t, step_id: step.id, part, done }), `step ${g} ${t.slice(-4)} ${done}`); },
    // A take-back while a request of hers waits: she unticks a row she was paid for. When she earned little
    // this owes past what is set aside and gives a request back, so the run reaches that by aim, not by luck.
    async () => { const asking = GIRLS.filter((g) => openHolds(g).length);
      if (!asking.length) return ['untick with a request waiting: none waits', {}];
      const g = r.pick(asking), paid = inOrder((await list(g)).filter((i) => every.has(i.id) && i.done && i.pays));
      if (!paid.length) return [`untick ${g} with a request waiting: no paid row`, {}];
      const row = r.pick(paid);
      return tickLike(g, row.id, row.part, () => h.call(g, '/api/m/tasks/marks', 'POST', { task_id: row.id, part: row.part, done: false }), `untick ${g} ${row.id.slice(-4)} ${row.part} with a request waiting`); },
    async () => { const g = r.pick(GIRLS), t = r.pick([...every]), part = r.pick(PARTS), day = dayOf(clock - r.int(3) * 86_400_000);
      const net = netOf(t, g, day, part);
      const res = await phone('/send-backs', 'POST', { task_id: t, user_id: userId(g), day, part, note: 'Again please' });
      return [`send back ${g} ${t.slice(-4)} ${day} ${part} → ${res.status}`, res.status === 200 ? { [g]: -net } : {}, true]; },
    async () => { const g = r.pick(GIRLS), t = r.pick(liveOf()), res = await phone('/pardons', 'POST', { task_id: t, user_id: userId(g), day: today() }); return [`pardon ${g} ${t.slice(-4)} → ${res.status}`, {}]; },
    async () => { const t = r.pick(liveOf()), koin = r.int(10), res = await phone(`/koin/pay/${t}`, 'PUT', { koin }); return [`pay ${t.slice(-4)} ${koin} → ${res.status}`, {}]; },
    async () => { const t = r.pick(liveOf('twice').length ? liveOf('twice') : liveOf()), parts = r.pick([0, 5, 7]), res = await phone(`/tasks/${t}`, 'PATCH', { parts });
      if (res.status === 200) { reshaped.add(`${t}:${today()}`); reach.reshapes++; } return [`parts ${t.slice(-4)} ${parts} → ${res.status}`, {}]; },
    async () => { const t = r.pick(liveOf()), list = r.pick([STEPS, STEPS.slice(0, 1), [...STEPS, 'Third made-up step']]), res = await phone(`/tasks/${t}`, 'PATCH', { steps: list });
      if (res.status === 200) { reshaped.add(`${t}:${today()}`); stepsChanged.add(`${t}:${today()}`); reach.reshapes++; } return [`steps ${t.slice(-4)} ${list.length} → ${res.status}`, {}]; },
    // A change of rule: a repeating task made a one-off, a one-off made daily or run again from today.
    async () => { const t = r.pick(liveOf()), rule = r.pick([{ freq: 'once' }, { freq: 'daily', interval: 1 }]), res = await phone(`/tasks/${t}`, 'PATCH', { rule });
      if (res.status === 200) { reshaped.add(`${t}:${today()}`); reach.reshapes++; } return [`rule ${t.slice(-4)} ${rule.freq} → ${res.status}`, {}]; },
    // A change of mode or roster: each girl her own, or taking turns; both girls, or one.
    async () => { const t = r.pick(liveOf()), mode = r.pick(['each', 'turns'] as const), roster = r.pick([who, [who[0]!], [who[1]!]]), start = r.pick(roster);
      const res = await phone(`/tasks/${t}/assign`, 'POST', { who: roster, mode, start_person: start });
      if (res.status === 200) { reshaped.add(`${t}:${today()}`); reach.reshapes++; } return [`assign ${t.slice(-4)} ${mode} ${roster.length} → ${res.status}`, {}]; },
    // An archive, and a new task of the same kind in its place so the run keeps something to tick.
    async () => { if (r.next() < 0.6) return ['archive skipped', {}];
      const t = r.pick(liveOf()), kind = live.get(t)!, res = await phone(`/tasks/${t}/archive`, 'POST', {});
      if (res.status === 200) { live.delete(t); const fresh = await kinds[kind](); live.set(fresh, kind); every.add(fresh); reach.archives++; }
      return [`archive ${t.slice(-4)} → ${res.status}`, {}]; },
    async () => { const g = r.pick(GIRLS), amount = (1 + r.int(10)) * (r.next() < 0.5 ? 1 : -1);
      const res = await phone('/koin/hand', 'POST', { user_id: userId(g), amount, reason: 'A made-up reason', request_key: nextKey() });
      const body = res.status === 200 ? await res.json() as { state: string } : null;
      return [`hand ${g} ${amount} → ${res.status} ${body?.state ?? ''}`, { [g]: body?.state === 'done' ? amount : 0 }]; },
    async () => { const g = r.pick(GIRLS), earns = r.next() < 0.7, res = await phone(`/koin/people/${userId(g)}`, 'PUT', { earns }); return [`earns ${g} ${earns} → ${res.status}`, {}]; },
    async () => { clock += 86_400_000; h.at(new Date(clock).toISOString()); return [`next day ${today()}`, {}]; },
    // She asks at the wall: mostly at the price she sees, sometimes at one a parent has just changed,
    // sometimes again with the same key (a retry); a thing taken out may still be tapped. Three asks in
    // ten go for the cheapest thing in the shop, so a purse stretches to three waiting and a fourth ask.
    async () => {
      const g = r.pick(GIRLS), last = lastAsk.get(g), retry = !!last && r.next() < 0.25;
      const item = retry ? last!.item : r.next() < 0.3 && shopItems.length ? cheapest() : r.pick(allItems), seen = retry ? last!.price : r.next() < 0.85 ? priceOf(item) : priceOf(item) + 1 + r.int(3);
      const key = retry ? last!.key : nextKey();
      lastAsk.set(g, { item, key, price: seen });
      const res = await wallAsk(g, { item_id: item, request_key: key, price: seen });
      const body = res.status === 200 ? await res.json() as { state: string } : null;
      const state = body?.state ?? String(res.status);
      if (state === 'asked') reach.asked++; else if (state === 'already') reach.retried++; else if (state === 'price_changed') reach.priceChanged++;
      else if (state === 'cannot_afford') reach.cannotAfford++; else if (state === 'three_waiting') reach.threeWaiting++;
      return [`ask ${g} ${item.slice(-4)} at ${seen}${retry ? ' again' : ''} → ${res.status} ${state}`, { [g]: state === 'asked' ? -seen : 0 }];
    },
    // A parent answers: mostly a request still waiting, sometimes one already answered, by either parent.
    async () => {
      const waiting = openHolds(), any = db.query<{ seq: number }, []>("SELECT seq FROM tasks_koin WHERE kind='hold' ORDER BY seq").all();
      if (!any.length) return ['answer none', {}];
      const seq = waiting.length && r.next() < 0.8 ? r.pick(waiting).seq : r.pick(any).seq, yes = r.next() < 0.5, parent = r.pick(['Sam', 'Alex']);
      const hold = db.query<{ user_id: string; amount: number }, [number]>('SELECT user_id, amount FROM tasks_koin WHERE seq=?').get(seq)!;
      const girl = GIRLS.find((g) => userId(g) === hold.user_id)!;
      const res = await h.call(parent, `/api/m/tasks/koin/requests/${seq}/${yes ? 'yes' : 'no'}`, 'POST');
      const body = res.status === 200 ? await res.json() as { state: string; outcome: string } : null;
      if (body?.state === 'done') { if (yes) reach.yes++; else reach.no++; } else if (body?.state === 'already') reach.answeredAlready++;
      return [`${parent} ${yes ? 'yes' : 'no'} ${seq} → ${res.status} ${body?.state ?? ''}`, { [girl]: body?.state === 'done' && !yes ? -hold.amount : 0 }];
    },
    async () => { const item = r.pick(allItems), price = 1 + r.int(15), res = await phone(`/koin/items/${item}`, 'PATCH', { price }); return [`price ${item.slice(-4)} ${price} → ${res.status}`, {}]; },
    async () => { if (r.next() < 0.6 || !shopItems.length) return ['take out skipped', {}];
      const item = r.pick(shopItems), res = await phone(`/koin/items/${item}/archive`, 'POST');
      if (res.status === 200) { shopItems.splice(shopItems.indexOf(item), 1); const fresh = await newItem(); shopItems.push(fresh); allItems.push(fresh); }
      return [`take out ${item.slice(-4)} → ${res.status}`, {}]; },
  ];
  // Ticks drive everything else, so a tick is picked three times as often as any other action; an ask twice.
  const ask = actions.length - 4;
  actions.push(actions[0]!, actions[0]!, actions[ask]!);

  const rowsNow = () => db.query<Row, []>('SELECT seq,user_id,kind,amount,task_id,day,part,round,event_seq,reason,decides FROM tasks_koin ORDER BY seq').all();
  const sumOf = (rows: Row[], g: Girl) => rows.filter((x) => x.user_id === userId(g)).reduce((s, x) => s + x.amount, 0);

  const check = async () => {
    const rows = rowsNow();
    // The balance the parents' page reports is the sum of her rows, and a hand take never made a new debt.
    const page = await (await phone('/koin/family', 'GET')).json() as { people: { id: string; balance: number }[] };
    for (const g of GIRLS) {
      expect(page.people.find((p) => p.id === userId(g))!.balance, fail(`${g}'s balance on the parents' page`)).toBe(sumOf(rows, g));
      let running = 0;
      for (const row of rows.filter((x) => x.user_id === userId(g))) {
        running += row.amount;
        if (row.kind === 'take') expect(running, fail('a take left her below zero')).toBeGreaterThanOrEqual(0);
      }
    }
    // The shop: no girl owes while a request of hers waits; at most three wait; each request has at most one answer.
    for (const g of GIRLS) {
      const waiting = openHolds(g).length;
      expect(waiting, fail(`${g} has ${waiting} requests waiting`)).toBeLessThanOrEqual(3);
      if (sumOf(rows, g) < 0) expect(waiting, fail(`${g} owes while a request of hers waits`)).toBe(0);
    }
    for (const hold of rows.filter((x) => x.kind === 'hold'))
      expect(rows.filter((x) => x.decides === hold.seq).length, fail(`request ${hold.seq} has more than one answer`)).toBeLessThanOrEqual(1);
    // The wall's login-free board says what her rows add up to, and how many of her requests wait; null for a girl not earning.
    const board = await (await h.panel('/today')).json() as { lists: { id: string; koin: { balance: number; waiting: number } | null }[] };
    for (const g of GIRLS) {
      const earns = !!db.query('SELECT 1 FROM tasks_koin_people WHERE user_id=? AND earns=1').get(userId(g));
      const koin = board.lists.find((l) => l.id === userId(g))!.koin;
      if (earns) expect(koin && { balance: koin.balance, waiting: koin.waiting }, fail(`${g}'s board`)).toEqual({ balance: sumOf(rows, g), waiting: openHolds(g).length });
      else expect(koin, fail(`${g}'s board while she does not earn`)).toBeNull();
    }
    // What an earn amounts to: the pay of the version of the task its own tick used, whole, 1 to 500.
    for (const row of rows.filter((x) => x.kind === 'earn')) {
      const definition = db.query<{ definition: string }, [number]>('SELECT v.definition FROM tasks_events e JOIN tasks_versions v ON v.seq=e.version_seq WHERE e.seq=?').get(row.event_seq!)!.definition;
      expect(row.amount, fail(`earn ${row.seq} is not what its version paid`)).toBe(payOf((JSON.parse(definition) as Task).worth)!);
      if ((JSON.parse(definition) as Task).rule.freq === 'once') reach.onceEarns++;
    }
    // For every task, girl, day and part: what is net-earned is 0 or its latest earn, never more.
    const keys = new Map<string, Row[]>();
    for (const row of rows.filter((x) => x.task_id)) { const k = `${row.task_id}|${row.user_id}|${row.day}|${row.part}`; keys.set(k, [...(keys.get(k) ?? []), row]); }
    for (const [k, list] of keys) {
      const net = list.reduce((s, x) => s + x.amount, 0), lastEarn = list.filter((x) => x.kind === 'earn').at(-1)!.amount;
      expect([0, lastEarn], fail(k)).toContain(net);
      const [task, user, day, part] = k.split('|') as [string, string, string, Part];
      const version = occurrenceDefinition(db, taskById(db, task), user, day);
      // Paid means done, wherever the task kept its shape that day.
      if (net > 0 && version && taskParts(version).includes(part) && !reshaped.has(`${task}:${day}`))
        expect(folded(version, eventsFor(db, version, user, day, part)).done, fail(`paid but not done: ${k}`)).toBe(true);
    }
    // One task on one day never pays a girl more parts than its versions that day had (ISC-149), nor
    // the whole family more, on a day it was taken in turns throughout (the plan check's re-roster
    // case). A day a parent switched it between turns and each pays each girl within her own parts:
    // a tick under "each" counts only her own room (seed 69 at KOIN_SEEDS=1000, 2026-11-22).
    for (const t of every) {
      for (const day of new Set(rows.filter((x) => x.task_id === t).map((x) => x.day!))) {
        const shapes = db.query<{ definition: string }, [string, string]>('SELECT v.definition FROM tasks_events e JOIN tasks_versions v ON v.seq=e.version_seq WHERE e.task_id=? AND e.day=?').all(t, day).map((v) => JSON.parse(v.definition) as Task);
        const most = Math.max(1, ...shapes.map((v) => taskParts(v).length));
        for (const g of who) {
          const scope = shapes.length && shapes.every((v) => v.mode === 'turns') ? who : [g];
          const paid = [...keys].filter(([k, list]) => { const [kt, ku, kd] = k.split('|'); return kt === t && kd === day && scope.includes(ku!) && list.reduce((s, x) => s + x.amount, 0) > 0; }).length;
          expect(paid, fail(`${t} ${day} paid ${paid} parts`)).toBeLessThanOrEqual(most);
        }
      }
    }
  };

  const count = 1 + r.int(MOST_ACTIONS);
  for (let i = 0; i < count; i++) {
    const before = rowsNow();
    const [label, expected, mayRelease] = await r.pick(actions)();
    log.push(`${seed}#${i} ${label}`);
    if (/→ 5\d\d/.test(label)) throw new Error(`a route crashed:\n${log.join('\n')}`);
    // A request given back by this step: only a take-back may give one back, and what it gives back is
    // exactly the price that request held (the table's own rule), added to what the action said.
    const after = rowsNow(), last = before.at(-1)?.seq ?? 0;
    const released = (g: Girl) => after.filter((x) => x.seq > last && x.user_id === userId(g) && x.kind === 'refund' && x.reason === 'released').reduce((s, x) => s + x.amount, 0);
    for (const g of GIRLS) {
      if (!mayRelease) expect(released(g), fail(`${label} gave a request back`)).toBe(0);
      else if (released(g)) reach.released++;
    }
    // Each girl's balance moved by exactly what the action said beforehand, and nobody else's.
    if (expected)
      for (const g of GIRLS) expect(sumOf(after, g) - sumOf(before, g), fail(`${g}'s balance after: ${label}`)).toBe((expected[g] ?? 0) + released(g) + 0); // + 0 turns a -0 into 0
    await check();
  }
  // Every row comes back through an export and a restore.
  const target = house().app.db;
  restoreTasks(target, exportTasks(db), peopleInDb(target), new TextNormalization());
  const ledger = (d: typeof db) => d.query('SELECT * FROM tasks_koin ORDER BY seq').all();
  expect(ledger(target), fail('restore')).toEqual(ledger(db));
  return db.query<{ kind: string; amount: number }, []>('SELECT kind, amount FROM tasks_koin ORDER BY seq').all();
}

test(`the ledger's rules hold over ${SEEDS} seeded runs of up to ${MOST_ACTIONS} family actions each`, async () => {
  const kinds = new Map<string, number>();
  /** Every row every seed wrote, as kind and amount in order: the same on every run, or a seed did not replay. */
  const wrote = new Bun.CryptoHasher('sha256');
  let rowCount = 0;
  const reach: Reach = { promised: 0, promisedNothing: 0, roomShort: 0, onceEarns: 0, reshapes: 0, archives: 0, unticks: 0, asked: 0, retried: 0, priceChanged: 0, cannotAfford: 0, threeWaiting: 0, yes: 0, no: 0, answeredAlready: 0, released: 0 };
  for (let seed = 1; seed <= SEEDS; seed++) {
    for (const row of await run(seed, reach)) { kinds.set(row.kind, (kinds.get(row.kind) ?? 0) + 1); wrote.update(`${seed}:${row.kind}:${row.amount};`); rowCount++; }
    cleanupTasks();
  }
  // Audit the audit: the runs really wrote Koin of every kind this release makes, and plenty of it,
  // and reached what the checks are about: ticks that promised pay and ticks that promised none while
  // she earned and the task paid (no room), one-offs paid, unticks, reshapes and archives; and in the
  // shop, asks, retries, changed prices, too dear, three waiting, yes, no, a second answer and give-backs.
  expect([...kinds.keys()].sort()).toEqual(['earn', 'give', 'hold', 'refund', 'spend', 'take', 'take_back']);
  for (const [kind, n] of kinds) expect(n, kind).toBeGreaterThan(0);
  expect(kinds.get('earn')!).toBeGreaterThan(SEEDS / 2);
  console.log(`koin-property reach over ${SEEDS} seeds: ${JSON.stringify(reach)}`);
  console.log(`koin-property wrote ${rowCount} rows, fingerprint ${wrote.digest('hex').slice(0, 16)}`);
  for (const [what, n] of Object.entries(reach)) expect(n, `${what} was never reached`).toBeGreaterThan(0);
}, 900_000);
