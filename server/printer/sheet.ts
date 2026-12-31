/**
 * One person's daily sheet: the weather, their calendar, their tasks.
 *
 * `dailySheet` is pure (data in, receipt lines out). `gatherSheet` reads the
 * house: the map block's weather (live Home Assistant or demo), the calendar
 * day as this person sees it (the family feed, plus a work feed bound to
 * them), and their own task list for the day.
 */
import type { DB } from '../db.ts';
import { getUser } from '../actor.ts';
import { houseWords } from '../lib/house-words.ts';
import { dayView } from '../modules/calendar/view.ts';
import { listFor } from '../modules/tasks/model.ts';
import { aheadFor, isAdult } from '../modules/tasks/ahead.ts';
import { MODULES } from '../modules/index.ts';
import { forecastReady, type WeatherView } from '../modules/map/weather.ts';
import type { InkImage } from './ink-raster.ts';
import { skyWord } from '../../shared/sky.ts';
import { losesLetters, RECEIPT_COLUMNS, wrap, type ReceiptLine } from './receipt.ts';
import { DEFAULT_SECTIONS, type PrintSection } from './store.ts';

export type SheetData = {
  house: string;
  person: string;
  /** "Thursday, December 3, 2026" */
  dateLine: string;
  weather: { label: string; condition: string; high: number | null; low: number | null }[];
  /** "F" or "C", or '' when unknown. */
  unit: string;
  events: { allDay: boolean; time: string | null; title: string }[];
  /** `part` is the time of day a task belongs to; missing counts as anytime. */
  tasks: { name: string; done: boolean; part?: TaskPart }[];
  /** An adult's tasks for tomorrow, printed last on a sheet that has Tasks; missing or empty prints nothing. */
  tomorrow?: string[];
};
/** How many of tomorrow's tasks the slip names before it counts the rest. */
export const TOMORROW_MOST = 5;

/** A note or letter sent to this person: whose it is, when it was sent, its words and its drawing. */
export type SheetNote = { title: string; when: string; words: string | null; image: InkImage | null };

/** The most lines of one letter's words a slip prints: a long letter would run to metres of paper. */
export const MAX_WORD_LINES = 60;

export type TaskPart = 'morning' | 'afternoon' | 'evening' | 'anytime';
const PART_ORDER: readonly TaskPart[] = ['morning', 'afternoon', 'evening', 'anytime'];
const PART_HEADING: Record<TaskPart, string> = { morning: ' Morning', afternoon: ' Afternoon', evening: ' Evening', anytime: ' Anytime' };

const LABEL_COL = 9;

/** "8:30 AM" → "8:30a"; "12:00 PM" → "12:00p". */
export function shortTime(label: string): string {
  const m = /^(\d{1,2}:\d{2})\s*([AP])M$/i.exec(label.trim());
  return m ? `${m[1]}${m[2]!.toLowerCase()}` : label.trim();
}

function temps(high: number | null, low: number | null, unit: string): string {
  const t = (n: number | null) => (n === null ? '--' : `${Math.round(n)}${unit}`);
  return `${t(high)}/${t(low)}`;
}

/** A label column, then text wrapped under itself. */
function labelled(label: string, text: string): ReceiptLine[] {
  const head = ` ${label}`.padEnd(LABEL_COL, ' ');
  return wrap(text, RECEIPT_COLUMNS - LABEL_COL).map((part, i) => ({
    kind: 'text' as const,
    text: (i === 0 ? head : ' '.repeat(LABEL_COL)) + part.trimStart(),
  }));
}

function weatherLines(data: SheetData): ReceiptLine[] {
  const lines: ReceiptLine[] = [{ kind: 'text', text: 'WEATHER', bold: true }];
  if (data.weather.length === 0) lines.push({ kind: 'text', text: ' No forecast right now.' });
  for (const day of data.weather) {
    const t = temps(day.high, day.low, data.unit);
    const room = RECEIPT_COLUMNS - LABEL_COL - t.length - 1;
    const condition = wrap(day.condition, room)[0]!.padEnd(room, ' ');
    lines.push({ kind: 'text', text: ` ${day.label}`.padEnd(LABEL_COL, ' ') + condition + ' ' + t });
  }
  return lines;
}

function calendarLines(data: SheetData): ReceiptLine[] {
  const lines: ReceiptLine[] = [{ kind: 'text', text: 'CALENDAR', bold: true }];
  if (data.events.length === 0) lines.push({ kind: 'text', text: ' Nothing on the calendar.' });
  for (const event of data.events) lines.push(...labelled(event.allDay ? 'All day' : shortTime(event.time ?? ''), event.title));
  return lines;
}

/**
 * The tasks, in part order (morning, afternoon, evening, anytime), otherwise as listed. A list that spans two or more
 * parts prints a heading at each part, so a task done twice a day never reads as a duplicate; a list in one part prints
 * exactly as it always has.
 */
function taskLines(data: SheetData): ReceiptLine[] {
  const lines: ReceiptLine[] = [{ kind: 'text', text: 'TASKS', bold: true }];
  if (data.tasks.length === 0) lines.push({ kind: 'text', text: ' No tasks today.' });
  const partOf = (task: SheetData['tasks'][number]): TaskPart => task.part ?? 'anytime';
  const tasks = data.tasks
    .map((task, i) => ({ task, i }))
    .sort((a, b) => PART_ORDER.indexOf(partOf(a.task)) - PART_ORDER.indexOf(partOf(b.task)) || a.i - b.i)
    .map(({ task }) => task);
  const headed = new Set(tasks.map(partOf)).size > 1;
  let part: TaskPart | null = null;
  for (const task of tasks) {
    if (headed && partOf(task) !== part) {
      part = partOf(task);
      lines.push({ kind: 'text', text: PART_HEADING[part] });
    }
    wrap(task.name, RECEIPT_COLUMNS - 5).forEach((piece, i) => {
      lines.push({ kind: 'text', text: (i === 0 ? (task.done ? ' [x] ' : ' [ ] ') : '     ') + piece.trimStart() });
    });
  }
  return lines;
}

/** Tomorrow's tasks, short: no boxes, since they are not for today. */
function tomorrowLines(names: readonly string[]): ReceiptLine[] {
  const lines: ReceiptLine[] = [{ kind: 'rule', char: '-' }, { kind: 'text', text: 'TOMORROW', bold: true }];
  for (const name of names.slice(0, TOMORROW_MOST)) {
    wrap(name, RECEIPT_COLUMNS - 3).forEach((piece, i) => lines.push({ kind: 'text', text: (i === 0 ? ' - ' : '   ') + piece.trimStart() }));
  }
  if (names.length > TOMORROW_MOST) lines.push({ kind: 'text', text: ` +${names.length - TOMORROW_MOST} more` });
  return lines;
}

const SECTION_LINES: Record<Exclude<PrintSection, 'summary'>, (data: SheetData) => ReceiptLine[]> = {
  weather: weatherLines,
  calendar: calendarLines,
  tasks: taskLines,
};

type SheetHead = Pick<SheetData, 'house' | 'person' | 'dateLine'>;

function headLines(data: SheetHead): ReceiptLine[] {
  return [
    { kind: 'rule', char: '=' },
    { kind: 'text', text: data.house.toUpperCase(), align: 'center', bold: true, tall: true },
    { kind: 'text', text: `For ${data.person}`, align: 'center' },
    { kind: 'text', text: data.dateLine, align: 'center' },
    { kind: 'rule', char: '=' },
  ];
}

/** A letter's words, its own line breaks kept; past MAX_WORD_LINES, or where a letter has no print, it says where to read it. */
function wordLines(words: string): ReceiptLine[] {
  const lines = words.split(/\r?\n/).flatMap((part) => (part.trim() ? wrap(part, RECEIPT_COLUMNS - 1).map((text) => ` ${text}`) : ['']));
  const kept = lines.length > MAX_WORD_LINES ? [...lines.slice(0, MAX_WORD_LINES), ' (the rest is in the Owlery)'] : lines;
  const lost = losesLetters(words) ? wrap("(? is what can't print: read it in the Owlery)", RECEIPT_COLUMNS - 1).map((text) => ` ${text}`) : [];
  return [...kept, ...lost].map((text) => (text ? { kind: 'text', text } : { kind: 'blank' }));
}

/** The notes, one after another, each with when it was sent. */
function noteLines(notes: readonly SheetNote[]): ReceiptLine[] {
  return notes.flatMap((note, i): ReceiptLine[] => [
    ...(i > 0 ? [{ kind: 'rule', char: '-' } as const] : []),
    ...wrap(note.title).map((text) => ({ kind: 'text', text, bold: true }) as const),
    { kind: 'text', text: ` ${note.when}` },
    ...(note.words ? wordLines(note.words) : []),
    ...(note.image ? [{ kind: 'image', image: note.image, alt: ' (handwriting)' } as const] : []),
  ]);
}

/** A slip that holds only notes. */
export function noteSheet(data: SheetHead, notes: readonly SheetNote[]): ReceiptLine[] {
  return [...headLines(data), ...noteLines(notes), { kind: 'rule', char: '=' }];
}

/** One thing to buy, as the grocery list holds it. */
export type SheetGrocery = { name: string; qty_note: string | null };

/** The grocery list: a box to tick by each thing still needed, in the list's own order, with its quantity or note. */
export function grocerySheet(day: string, items: readonly SheetGrocery[]): ReceiptLine[] {
  const lines: ReceiptLine[] = [
    { kind: 'rule', char: '=' },
    { kind: 'text', text: 'GROCERY LIST', align: 'center', bold: true, tall: true },
    { kind: 'text', text: `${items.length} ${items.length === 1 ? 'item' : 'items'}`, align: 'center' },
    { kind: 'text', text: dateLine(day), align: 'center' },
    { kind: 'rule', char: '=' },
  ];
  // Asked for with something on it, and all checked off before the printer took it.
  if (items.length === 0) lines.push({ kind: 'text', text: ' Nothing left on the list.' });
  for (const item of items) {
    wrap(item.qty_note ? `${item.name} - ${item.qty_note}` : item.name, RECEIPT_COLUMNS - 5).forEach((piece, i) => {
      lines.push({ kind: 'text', text: (i === 0 ? ' [ ] ' : '     ') + piece.trimStart() });
    });
  }
  lines.push({ kind: 'rule', char: '=' });
  return lines;
}

/** The AI helper's few sentences about the day. */
function summaryLines(summary: string): ReceiptLine[] {
  return [{ kind: 'text', text: 'YOUR DAY', bold: true }, ...wrap(summary, RECEIPT_COLUMNS - 1).map((text) => ({ kind: 'text', text: ` ${text}` }) as const)];
}

/**
 * The sheet: a heading, the summary when one is ready, any notes, then the chosen sections in the chosen order, each set
 * off by a rule.
 */
export function dailySheet(
  data: SheetData, sections: readonly PrintSection[] = DEFAULT_SECTIONS, notes: readonly SheetNote[] = [], summary: string | null = null,
): ReceiptLine[] {
  const blocks = [
    ...(summary ? [summaryLines(summary)] : []),
    ...(notes.length ? [noteLines(notes)] : []),
    ...sections.flatMap((section) => (section === 'summary' ? [] : [SECTION_LINES[section](data)])),
  ];
  const lines = headLines(data);
  blocks.forEach((block, i) => lines.push(...(i > 0 ? [{ kind: 'rule', char: '-' } as const] : []), ...block));
  if (data.tomorrow?.length && sections.includes('tasks')) lines.push(...tomorrowLines(data.tomorrow));
  lines.push({ kind: 'rule', char: '=' });
  return lines;
}

/** "Wednesday, December 23, 2026" */
export function dateLine(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(y, m - 1, d)));
}

function weekdayShort(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** `gatherSheet`, once the forecast is in hand if this slip prints the weather; the wait is bounded (`forecastReady`). */
export async function gatherSheetReady(db: DB, userId: string, day: string, at: Date, sections: readonly PrintSection[]): Promise<SheetData> {
  if (sections.includes('weather')) await forecastReady(db, at);
  return gatherSheet(db, userId, day, at);
}

/** The house's data for one person on one house day. Throws if the person does not exist. */
export function gatherSheet(db: DB, userId: string, day: string, at: Date): SheetData {
  const user = getUser(db, userId);
  if (!user) throw new Error(`no such person: ${userId}`);
  const words = houseWords(db);
  const map = MODULES.find((m) => m.id === 'map');
  const weather = (map?.panel?.({ db, userId: '', today: at }) as { weather?: WeatherView } | undefined)?.weather;
  const unit = (weather?.now?.unit ?? '').replace(/[^A-Za-z]/g, '').slice(0, 1).toUpperCase();
  const days = (weather?.forecast ?? []).filter((f) => f.day >= day).slice(0, 3);
  const calendar = dayView(db, day, at.getTime(), userId);
  return {
    house: words.house.name,
    person: user.name,
    dateLine: dateLine(day),
    weather: days.map((f) => ({ label: f.day === day ? 'Today' : weekdayShort(f.day), condition: skyWord(f.condition) ?? f.condition, high: f.high, low: f.low })),
    unit,
    events: calendar.events.map((e) => ({ allDay: e.all_day, time: e.start_label, title: e.title })),
    tasks: listFor(db, userId, day, at.getTime()).map((item: { name: string; done: boolean; part: TaskPart }) => ({ name: item.name, done: item.done, part: item.part })),
    ...(isAdult(db, userId) ? { tomorrow: aheadFor(db, userId, day).tomorrow.map((item) => item.name) } : {}),
  };
}
