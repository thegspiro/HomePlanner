/**
 * Burrow Koin on the kitchen wall: what the wall says, as pure rules (run ISA
 * wall-kit F9, release G3: ISC-79, ISC-80, ISC-87, ISC-88,
 * ISC-136). Lane G's file. The server's shapes are typed here, beside the words,
 * until the shared item type names them (server/modules/tasks/koin-wall.ts).
 */
import { byKids, kidsOff } from '../../words.ts';
import type { TasksKoinBoard } from '../../api.ts';
import { taskPicture } from '../../../../shared/tasks-pictures.ts';
import { houseTimeZone } from '../home/header.ts';
import { KIT, type KitLists, type KitPlace } from '../kit/kit.ts';

/**
 * The kit picture a task draws: what its stored picture draws on every list (shared/tasks-pictures.ts
 * `taskPicture`: a key draws itself, an older glyph its key, anything else `any`), drawn as
 * `task/<key>` when the kit holds that key, and the kit's `task/any` otherwise.
 */
export function taskPictureKey(stored: string | null | undefined, kit: KitLists = KIT, name = ''): string {
  const key = taskPicture(stored, name);
  return kit.task.some((entry) => entry.key === key) ? key : 'any';
}

/** The picture beside a row of her story: the task's own for an earn or a take-back, the coin for every other row. */
export function storyPicture(row: Pick<KoinStoryRow, 'kind' | 'task_name' | 'task_picture'>, kit: KitLists = KIT): { place: KitPlace; name: string } {
  return (row.kind === 'earn' || row.kind === 'take_back') && row.task_name !== null
    ? { place: 'task', name: taskPictureKey(row.task_picture, kit, row.task_name) }
    : { place: 'root', name: 'koin' };
}

export type KoinKind = 'earn' | 'take_back' | 'give' | 'take' | 'hold' | 'refund' | 'spend';
export type KoinStoryRow = {
  seq: number; kind: KoinKind; amount: number; at: string; day: string;
  task_name: string | null; task_picture: string | null; sent_back: boolean; by: string | null;
  reason: string | null; item_name: string | null; because_task: string | null;
};
export type KoinNotice = { task_name: string | null; amount: number; by: string | null; sent_back: boolean; owes: number; released: string[] };
export type KoinStory = {
  user_id: string; balance: number; waiting: number;
  week: { since: string; earned: number; given: number; spent: number; taken: number };
  notice: KoinNotice | null; rows: KoinStoryRow[]; older: boolean;
};

/**
 * Coins arriving (ISC-80): the earn to show when her newest earn is newer than the one this wall
 * last saw for her. The first sight of her on this page shows nothing: a reload is not an earn.
 */
export function koinArrival(lastSeen: number | undefined, koin: TasksKoinBoard | null | undefined): { seq: number; amount: number } | null {
  const newest = koin?.newest;
  if (!newest || newest.kind !== 'earn' || lastSeen === undefined || newest.seq <= lastSeen) return null;
  return { seq: newest.seq, amount: newest.amount };
}

/** Her balance in words for a reader (ISC-88): a debt is said whole, never hidden or rounded. */
export function koinSaid(name: string, balance: number): string {
  return balance < 0 ? `${name} owes ${-balance} Burrow Koin` : `${name} has ${balance} Burrow Koin`;
}

/** A whole number with its sign, as the story writes an amount: "+5", "−3" (a true minus), "0". */
export function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0';
}

/** One row of her story: what happened, and the word beside its number (the approved mockup, beats-7 history). */
export function storyWords(row: KoinStoryRow): { what: string; detail: string | null; word: string; number: string | null } {
  const who = row.by ?? 'You';
  switch (row.kind) {
    case 'earn': return { what: row.task_name ?? 'A task', detail: null, word: 'earned', number: signed(row.amount) };
    case 'take_back': return { what: row.task_name ?? 'A task', detail: row.sent_back ? `${row.by ?? byKids('A parent', 'A Keeper')} sent it back` : 'unticked', word: 'taken back', number: signed(row.amount) };
    case 'give': return { what: row.by ? `${who} gave you ${row.amount}` : byKids(`${who} gave you ${row.amount}`, `You added ${row.amount}`), detail: row.reason ? `“${row.reason}”` : null, word: 'given', number: signed(row.amount) };
    case 'take': return { what: row.by ? `${who} took ${-row.amount}` : byKids(`${who} took ${-row.amount}`, `You took off ${-row.amount}`), detail: row.reason ? `“${row.reason}”` : null, word: 'taken', number: signed(row.amount) };
    case 'hold': return { what: row.item_name ?? 'Something from the shop', detail: byKids('you asked', 'you chose it'), word: 'set aside', number: signed(row.amount) };
    case 'spend': return { what: row.item_name ?? 'Something from the shop', detail: row.by ? `${row.by} said yes` : byKids('A parent said yes', 'redeemed'), word: 'spent', number: null };
    case 'refund': return row.reason === 'released'
      ? { what: row.item_name ?? 'Something from the shop', detail: `given back when ${row.because_task ?? 'a task'} was taken back`, word: 'came back', number: signed(row.amount) }
      : { what: row.item_name ?? 'Something from the shop', detail: row.by ? `${row.by} said not this time` : byKids('A parent said not this time', 'put back'), word: 'came back', number: signed(row.amount) };
  }
}

/** What the purse says about her newest take-back (ISC-88, ISC-136), or null when it left her owing nothing and gave nothing back. */
export function noticeWords(notice: KoinNotice | null): string | null {
  if (!notice) return null;
  const task = notice.task_name ?? 'a task';
  const what = notice.sent_back ? `${notice.by ?? byKids('A parent', 'A Keeper')} sent back ${task}. It had paid ${notice.amount}.` : `${task} was unticked. It had paid ${notice.amount}.`;
  const released = notice.released.length
    ? ` So your newest ${notice.released.length === 1 ? 'ask' : 'asks'} came back first: ${notice.released.join(', ')}.`
    : '';
  const owes = notice.owes > 0 ? ` You owe ${notice.owes}. The next ${notice.owes} Koin you earn pay it back first.` : '';
  return `${what}${released}${owes}`;
}

/** The time a row was written, as the kitchen reads it ("3:51 PM"), in the family's time. */
export function storyTime(at: string): string {
  return new Date(at).toLocaleTimeString('en-US', { timeZone: houseTimeZone(), hour: 'numeric', minute: '2-digit' });
}

/** A day heading: "Today", "Yesterday", or the weekday, then the date. */
export function storyDay(day: string, today: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  const words = date.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
  const yesterday = new Date(`${today}T12:00:00Z`); yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (day === today) return `Today · ${words}`;
  if (day === yesterday.toISOString().slice(0, 10)) return `Yesterday · ${words}`;
  return words;
}

// ---------- the shop behind her PIN (release G4: ISC-82, ISC-83, ISC-84, ISC-122, ISC-126) ----------

export type ShopOutcome = 'yes' | 'no' | 'released';
export type WallShopItem = { id: string; name: string; picture: string; price: number; can: boolean; more: number; asked: boolean };
export type WallShop = {
  user_id: string; balance: number; most_waiting: number;
  waiting: { seq: number; item_id: string; item_name: string; price: number; at: string }[];
  answered: { seq: number; item_name: string; price: number; outcome: ShopOutcome; by: string | null; at: string }[];
  items: WallShopItem[];
  /** With the kids switch off: this list was opened with its owner's own PIN, so it may set things aside. */
  own?: boolean;
};
export type AskAnswer = { state: 'asked' | 'already' | 'cannot_afford' | 'three_waiting' | 'not_in_shop' | 'price_changed' | 'name_changed'; balance: number; more?: number; seq?: number; price?: number; name?: string; shop: WallShop };

/** The most things one page of the shop shows: two rows of four, so the wall never scrolls. */
export const SHOP_PAGE = 8;

/** What a thing in the shop says under its price, in words (ISC-82): asked for, she can get it, or how many more. */
export function itemWords(item: WallShopItem, shop: Pick<WallShop, 'waiting' | 'most_waiting'>): string {
  if (item.asked) {
    const holds = shop.waiting.filter((w) => w.item_id === item.id);
    const held = holds.length ? holds.reduce((sum, w) => sum + w.price, 0) : item.price;
    return `${held} set aside`;
  }
  if (item.more > 0) return `${item.more} more to go`;
  if (shop.waiting.length >= shop.most_waiting) return `${shop.most_waiting} are waiting already`;
  return 'You can get this';
}

/** A fresh idempotency key safe on plain HTTP LAN origins where crypto.randomUUID is unavailable. */
export function randomKoinKey(prefix: string, cryptoApi: Partial<Pick<Crypto, 'randomUUID' | 'getRandomValues'>> | undefined = globalThis.crypto): string {
  const uuid = typeof cryptoApi?.randomUUID === 'function' ? cryptoApi.randomUUID() : null;
  if (uuid) return `${prefix}-${uuid}`;
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === 'function') cryptoApi.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The line at the top of the shop after she taps Ask for it. */
export function askWords(answer: Pick<AskAnswer, 'state' | 'more' | 'price'>, item: string, most = 3): string {
  switch (answer.state) {
    case 'asked': case 'already': return byKids(`You asked for ${item}. Mom and Dad can see it on their phones now.`, `${item} is set aside. Finish it on your phone.`);
    case 'cannot_afford': return `${item} needs ${answer.more ?? 0} more Koin. Keep ticking your list.`;
    case 'three_waiting': return byKids(`${most} things are waiting already. When Mom or Dad answers one, you can ask again.`, `${most} things are set aside already. Finish one or put it back on your phone first.`);
    case 'not_in_shop': return `${item} is not in the shop any more.`;
    case 'price_changed': return `The price of ${item} changed to ${answer.price ?? 0} Koin. Nothing was set aside. ${byKids('Look again, and ask if you still want it.', 'Look again before you choose it.')}`;
    case 'name_changed': return `${item} was changed in the shop. Nothing was set aside. ${byKids('Look again, and ask if you still want it.', 'Look again before you choose it.')}`;
  }
}

/** A request's answer, as the wall says it (ISC-83): who said yes, who said not this time, or given back by a take-back. */
export function answerWords(a: WallShop['answered'][number]): { title: string; line: string } {
  if (kidsOff() && a.by === null && a.outcome !== 'released') return a.outcome === 'yes' ? { title: 'Redeemed', line: `The ${a.item_name} is yours.` } : { title: 'Put back', line: `Your ${a.price} Koin came back to you.` };
  const who = a.by ?? 'A parent';
  if (a.outcome === 'yes') return { title: `${who} said yes!`, line: `The ${a.item_name} is yours.` };
  if (a.outcome === 'no') return { title: `${who} said not this time`, line: `Your ${a.price} Koin came back to you.` };
  return { title: `${a.item_name} came back`, line: `A task was taken back, so your ${a.price} Koin came back first.` };
}

/**
 * The newest answer the wall has not shown her yet, or null. `shown` is the requests whose answers
 * it has shown (by request number); `answered` comes newest answer first, so an older request
 * answered later is still found.
 */
export function unseenAnswer(answered: WallShop['answered'], shown: readonly number[]): WallShop['answered'][number] | null {
  return answered.find((a) => !shown.includes(a.seq)) ?? null;
}

/** The requests whose answers this wall has shown her, kept on the wall's own browser; unreadable storage keeps them for this page only. */
const shownHere = new Map<string, number[]>();
export function shownAnswers(user: string): number[] {
  try { const raw = globalThis.localStorage?.getItem(`burrow.koin.shown.${user}`); if (raw) return (JSON.parse(raw) as unknown[]).filter((n): n is number => Number.isInteger(n)); } catch { /* storage off: this page's memory below */ }
  return shownHere.get(user) ?? [];
}
export function markAnswerShown(user: string, seq: number): void {
  const next = [...new Set([seq, ...shownAnswers(user)])].slice(0, 30);
  shownHere.set(user, next);
  try { globalThis.localStorage?.setItem(`burrow.koin.shown.${user}`, JSON.stringify(next)); } catch { /* this page's memory holds it */ }
}
