import { byKids, inMemoryWords, kidsOff } from './words.ts';
import type {
  CopyworkWidget,
  DevotionFace,
  DevotionToday,
  DevotionsWidget,
  GringottsWidget,
  GroceryWidget,
  HomeWidgets,
  OwleryWidget,
  Person,
  PrayerWidget,
  SchoolState,
  SchoolWidget,
  ScriptoriumWidget, AnkiWidget, StudyWidget,
  TellyState,
} from './api.ts';
import type { IconName } from './icons.tsx';

/**
 * THE DAY PLAN — what the home page says, worked out with no React in sight.
 *
 * Home answers one question for whoever holds the device: what is mine to do
 * today? Every module offers at most one line, and only when it has something
 * for THIS person right now. A module with nothing to say says nothing — no
 * "nothing today", no "0 candles burn", no tile that exists to be empty.
 *
 * Nothing here invents data. Every line is built from a payload the server
 * already sends: the `/api/home` widgets, today's reading faces, and her own
 * School state.
 */

export type Slot = 'morning' | 'any' | 'evening';

export type HomeItem = {
  /** Stable: one per module line, used as the React key and by the tests. */
  key: 'bread' | 'letters' | 'verses' | 'copywork' | 'school' | 'prayer'
    | 'keeper-bread' | 'keeper-school' | 'keeper-grocery' | 'keeper-telly' | 'keeper-gringotts' | 'keeper-wall';
  icon: IconName;
  title: string;
  meta: string;
  href: string;
  slot: Slot;
  /** The words on the one button, when this line is Up next. */
  cta: string;
  /** One more sentence the Up next card may carry. */
  note?: string;
  letter?: boolean;
  /** Still opens its page from the Done today fold (the new Remembrall's line, ISC-18). */
  opens?: boolean;
};

export type DayPlan = {
  /** The first unfinished thing, or null when nothing is left. */
  next: HomeItem | null;
  /** Everything else still to do, in the order of the day. */
  today: HomeItem[];
  /** Reserved for lines that invite without counting toward today's tasks. */
  invitations: HomeItem[];
  /** Finished today, for the folded "Done today" list. */
  done: HomeItem[];
  /** For the Keepers: empty for everyone who is not an admin. */
  keepers: HomeItem[];
  /** How many tasks are still to do, Up next included. */
  toGo: number;
};

export type DayInput = {
  role: Person['role'];
  userId: string;
  widgets: HomeWidgets;
  /** Today's reading, for who else has read it. */
  bread?: DevotionToday | null;
  /**
   * Her School state. `undefined` is "still asking", and the School line waits
   * rather than claim a narration is owed that may already be done.
   */
  school?: SchoolState | null;
  now: Date;
};

type Line = { pending?: HomeItem; done?: HomeItem };

/** Morning before anything, anything before evening. */
const SLOT_ORDER: Record<Slot, number> = { morning: 0, any: 1, evening: 2 };
/** Within a slot: the reading first, then letters, verses, copywork, School, prayer. */
const TASK_ORDER: HomeItem['key'][] = ['bread', 'letters', 'verses', 'copywork', 'school', 'prayer'];

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "a", "a and b", "a, b and c". */
export function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Saturday or Sunday, by the same local clock `sameLocalDay` reads. */
function isWeekend(now: Date): boolean {
  const day = now.getDay();
  return day === 0 || day === 6;
}

function sameLocalDay(iso: string, now: Date): boolean {
  const at = new Date(iso);
  return !Number.isNaN(at.getTime()) && localDay(at) === localDay(now);
}

// ── the lines, one per module ──────────────────────────────────────────────

function breadLine(widget: DevotionsWidget | undefined, bread: DevotionToday | null | undefined, userId: string): Line {
  // No plan, a plan that has run out, or one that starts tomorrow: there is no
  // reading today, so the reading has no line.
  if (!widget || widget.plan === null || widget.finished || widget.starts_tomorrow) return {};
  const item: HomeItem = {
    key: 'bread',
    icon: 'book',
    title: widget.display ? `Read ${widget.display}` : "Today's reading",
    meta: `${widget.plan} · day ${widget.day} of ${widget.of}`,
    href: '/bread',
    slot: 'morning',
    cta: 'Begin reading',
  };
  if (widget.read) return { done: item };
  const others = (bread?.faces ?? []).filter((face) => face.read && face.id !== userId);
  if (others.length > 0) {
    item.note = `${joinWords(others.map((face) => face.name))} ${others.length === 1 ? 'has' : 'have'} read it today.`;
  }
  return { pending: item };
}

function lettersLine(widget: OwleryWidget | undefined): Line {
  // Reading is private: the Owlery never says a letter was opened, so a letter
  // is never "done" here — it simply stops waiting.
  if (!widget || widget.sealed <= 0) return {};
  const one = widget.sealed === 1;
  return {
    pending: {
      key: 'letters',
      icon: 'letter',
      title: one ? 'A letter is waiting for you' : `${widget.sealed} letters are waiting for you`,
      meta: 'in the Owlery',
      href: '/owlery',
      slot: 'any',
      cta: one ? 'Open your letter' : 'Open your letters',
      letter: true,
    },
  };
}

/** Something to do in this deck today: cards due, or guided parts to practise. */
function deckHasWork(deck: ScriptoriumWidget['decks'][number]): boolean {
  return deck.due > 0 || (deck.guided ?? 0) > 0;
}

function versesLine(widget: ScriptoriumWidget | AnkiWidget | StudyWidget | undefined): Line {
  if (!widget) return {};
  if (widget.mode === 'study') return studyLine(widget);
  if (widget.mode === 'anki') return { pending: {
    key: 'verses', icon: 'orb', title: inMemoryWords('Your verses in Anki'),
    meta: widget.due === null ? ('state' in widget.status && widget.status.state === 'switching' ? 'Moving to Anki' : 'Anki is not connected') : `${widget.due} waiting in Anki`,
    href: '/remembrall', slot: 'any', cta: 'Open the Remembrall',
  } };
  // A recitation keeps its own minutes, so it can have parts waiting after the
  // shared day is spent and the global count reads zero (Review.ts, 2026-11-12).
  const waiting = widget.due > 0 ? widget.due : widget.decks.reduce((n, deck) => n + (deck.guided ?? 0), 0);
  if (waiting > 0) {
    const decks = widget.decks.filter(deckHasWork).map((deck) => deck.name);
    // With more than one deck the button opens the shelf's picker (Study
    // everything, or one deck on its own), never straight into everything:
    // Maya could not reach her recitation from here (2026-11-12).
    const choose = widget.decks.length > 1;
    return {
      pending: {
        key: 'verses',
        icon: 'orb',
        title: inMemoryWords('Your verses'),
        meta: decks.length > 0 ? `${waiting} waiting · ${joinWords(decks)}` : `${waiting} waiting`,
        href: choose ? '/remembrall' : '/review',
        slot: 'any',
        cta: choose ? 'Choose what to study' : 'Begin',
      },
    };
  }
  // Nothing due and nothing studied: the verses have nothing to say today.
  if (widget.studied_today.reviews <= 0) return {};
  return {
    done: {
      key: 'verses',
      icon: 'orb',
      title: inMemoryWords('Your verses'),
      meta: `${widget.studied_today.reviews} reviewed`,
      href: '/remembrall',
      slot: 'any',
      cta: 'Begin',
    },
  };
}

/**
 * The new Remembrall's line (tracked issue ISC-18): the sum of her deck list numbers, New, Learn and
 * Due over every deck she studies, and the deck list's door. With nothing waiting it folds into
 * Done today; with no deck it says nothing.
 */
function studyLine(widget: StudyWidget): Line {
  if (widget.decks === 0) return {};
  const line: HomeItem = {
    key: 'verses',
    icon: 'orb',
    title: 'Remembrall',
    meta: `${widget.waiting} waiting`,
    href: widget.href,
    slot: 'any',
    cta: 'Open the Remembrall',
    opens: true,
  };
  return widget.waiting > 0 ? { pending: line } : { done: line };
}

function copyworkLine(widget: CopyworkWidget | undefined): Line {
  const assignments = widget?.assignments ?? [];
  if (assignments.length === 0) return {};
  const done = assignments.reduce((sum, a) => sum + a.reps_done, 0);
  const of = assignments.reduce((sum, a) => sum + a.reps_assigned, 0);
  const meta = assignments.length === 1
    ? `${assignments[0]!.reference} · ${done} of ${plural(of, 'time')}`
    : `${plural(assignments.length, 'passage')} · ${done} of ${plural(of, 'time')}`;
  return {
    pending: { key: 'copywork', icon: 'quill', title: 'Copywork', meta, href: '/quill', slot: 'any', cta: 'Open the Quill' },
  };
}

function schoolLine(widget: SchoolWidget | null | undefined, state: SchoolState | null | undefined, now: Date): Line {
  // A Keeper's School is a desk, not a narration (see keepers below); a child
  // without School switched on has no School at all.
  if (!widget || widget.admin || !widget.enabled) return {};
  if (state === undefined) return {};
  const item: HomeItem = {
    key: 'school',
    icon: 'school',
    title: 'Narration',
    meta: 'Tell back what you read',
    href: '/school',
    slot: 'any',
    cta: 'Go narrate',
  };
  const today = (state?.narrations ?? []).filter((n) => sameLocalDay(n.created_at, now));
  // Narration is asked on school days only (Alex, 2026-09-26): Monday to
  // Friday by the device's own day. One handed in on a weekend still shows done.
  if (today.length === 0) return isWeekend(now) ? {} : { pending: item };
  const latest = today.reduce((a, b) => (a.created_at >= b.created_at ? a : b));
  const book = latest.book_id ? state?.books.find((b) => b.id === latest.book_id)?.title : null;
  return { done: { ...item, meta: book ?? latest.declared_reading ?? 'A narration' } };
}

function prayerLine(widget: PrayerWidget | undefined): Line {
  if (!widget || (widget.carrying <= 0 && !widget.today.dealt && widget.today.cards === 0)) return {};
  const item: HomeItem = {
    key: 'prayer',
    icon: 'candle',
    title: 'Pray today',
    meta: `${widget.today.left ?? widget.today.cards - widget.today.prayed} left · about five minutes`,
    href: '/prayer/today',
    slot: 'any',
    cta: 'Open today’s cards',
  };
  return widget.today.dealt && widget.today.done
    ? { done: { ...item, meta: 'Today’s prayers are done.' } }
    : { pending: item };
}


// ── for the Keepers ─────────────────────────────────────────────────────────

function keeperLines(
  role: Person['role'],
  widgets: HomeWidgets,
  now: Date,
): HomeItem[] {
  if (role !== 'admin') return [];
  const out: HomeItem[] = [];
  const bread: DevotionsWidget | undefined = widgets.devotions;
  // An empty table is a Keeper's job, so only a Keeper is told about it.
  if (bread && bread.plan === null) {
    out.push({
      key: 'keeper-bread',
      icon: 'book',
      title: 'The Daily Bread',
      meta: 'Nothing is on the table · set a plan out',
      href: '/admin#bread',
      slot: 'any',
      cta: 'Set a plan out',
    });
  }
  const school: SchoolWidget | null | undefined = widgets.school;
  const grade = school?.admin ? school.latest_grade : null;
  if (grade && sameLocalDay(grade.graded_at, now)) {
    out.push({
      key: 'keeper-school',
      icon: 'school',
      title: 'School',
      meta: `${grade.student_name}’s narration came back ${grade.grade}. Have a look`,
      href: '/school/keeper',
      slot: 'any',
      cta: 'Open the School desk',
    });
  }
  const grocery: GroceryWidget | undefined = widgets.grocery;
  if (grocery && grocery.needs > 0) {
    out.push({
      key: 'keeper-grocery',
      icon: 'basket',
      title: 'Groceries',
      meta: `${plural(grocery.needs, 'thing')} on the list, ready to order`,
      href: '/grocery',
      slot: 'any',
      cta: 'Open the list',
    });
  }
  const telly: TellyState | undefined = widgets.telly;
  // The desk earns a line while the TV is actually on — that is when a parent
  // might want to add time or call it a night.
  if (telly && telly.now_playing.length > 0) {
    out.push({
      key: 'keeper-telly',
      icon: 'tv',
      title: 'The Telly is on',
      meta: telly.line,
      href: '/telly/keeper',
      slot: 'any',
      cta: 'Open the Telly desk',
    });
  }
  const gringotts: GringottsWidget | null | undefined = widgets.gringotts;
  if (gringotts && gringotts.status !== 'not_connected') {
    out.push({
      key: 'keeper-gringotts',
      icon: 'vault',
      title: 'Gringotts',
      meta: gringottsHomeMeta(gringotts),
      href: '/gringotts',
      slot: 'any',
      cta: 'Open Gringotts',
    });
  }
  const asksWaiting = widgets.tasks?.koin_asks_waiting ?? 0;
  if (asksWaiting > 0) {
    out.push({
      key: 'keeper-wall',
      icon: 'door',
      title: 'The kitchen wall',
      meta: kidsOff() ? `${asksWaiting} set aside, waiting for you to finish` : `${asksWaiting} ${asksWaiting === 1 ? 'ask' : 'asks'} waiting in the shop`,
      href: kidsOff() ? '/tasks/koin' : '/wall-settings/asks',
      slot: 'any',
      cta: byKids('Answer asks', 'Open My Koin'),
    });
  }
  return out;
}

const HOME_USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

export function gringottsHomeMeta(w: GringottsWidget): string {
  if (w.month_mismatch) return `Waiting for ${w.month_name}'s numbers`;
  if (w.status === 'never_synced' || !w.category_name) return 'Waiting for the first sync';
  const spent = HOME_USD.format(w.spent_dollars ?? 0);
  let line: string;
  if (w.budget_dollars === null) {
    line = `${w.category_name} · ${spent} so far · ${w.days_left_label}`;
  } else {
    const budget = HOME_USD.format(w.budget_dollars);
    let paceText = 'on pace';
    if (w.pace === 'over') paceText = `over by ${HOME_USD.format(w.diff_dollars ?? 0)}`;
    else if (w.pace === 'at') paceText = 'at the budget';
    else if (w.pace === 'ahead') paceText = `ahead of pace · ${HOME_USD.format(w.diff_dollars ?? 0)} left`;
    line = `${w.category_name} · ${spent} of ${budget} · ${w.days_left_label} · ${paceText}`;
  }
  if (w.stale) line += ' · may be stale';
  return line;
}

// ── the plan ────────────────────────────────────────────────────────────────

function byDay(a: HomeItem, b: HomeItem): number {
  return SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot] || TASK_ORDER.indexOf(a.key) - TASK_ORDER.indexOf(b.key);
}

export function planDay(input: DayInput): DayPlan {
  const { widgets } = input;
  const lines: Line[] = [
    breadLine(widgets.devotions, input.bread, input.userId),
    lettersLine(widgets.owlery),
    versesLine(widgets.scriptorium),
    copyworkLine(widgets.copywork),
    schoolLine(widgets.school, input.school, input.now),
    prayerLine(widgets.prayer),
  ];
  const pending = lines.flatMap((line) => (line.pending ? [line.pending] : [])).sort(byDay);
  const done = lines.flatMap((line) => (line.done ? [line.done] : [])).sort(byDay);
  return {
    next: pending[0] ?? null,
    today: pending.slice(1),
    invitations: [],
    done,
    keepers: keeperLines(input.role, widgets, input.now),
    toGo: pending.length,
  };
}

/** How each finished line is named in the all-done sentence, and whether it takes "are". */
const DONE_WORDS: Partial<Record<HomeItem['key'], { words: string; plural: boolean }>> = {
  bread: { words: 'your reading', plural: false },
  verses: { words: 'your verses', plural: true },
  school: { words: 'your narration', plural: false },
  prayer: { words: 'today’s prayers', plural: true },
};

/** "Your reading and your verses are done." */
export function doneLine(done: readonly HomeItem[]): string {
  if (done.length === 0) return '';
  const named = done.map((item) => {
    const known = DONE_WORDS[item.key];
    return known ? { ...known, words: inMemoryWords(known.words) } : { words: item.title.toLocaleLowerCase(), plural: false };
  });
  const plural = named.length > 1 || named[0]!.plural;
  const sentence = `${joinWords(named.map((n) => n.words))} ${plural ? 'are' : 'is'} done.`;
  return sentence[0]!.toLocaleUpperCase() + sentence.slice(1);
}

/**
 * The faces under "Read together today", or null when there is no reading to
 * have read: no plan on the table, a plan that has run out, one that starts
 * tomorrow.
 */
export function readTogether(bread: DevotionToday | null | undefined): DevotionFace[] | null {
  if (!bread || bread.plan === null || !('refs' in bread)) return null;
  return bread.faces;
}

// ── who is reading ──────────────────────────────────────────────────────────

/** Whole years old on `today`, or null when the birthday is missing or unreadable. */
export function ageOn(birthday: string | null | undefined, today: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthday ?? '');
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)) age -= 1;
  return age;
}

/**
 * The younger girls get the same page, only larger: a member under 11 by her
 * birthday, or a member with no birthday on file (the youngest are the ones
 * whose birthdays are likeliest to be missing, and larger type costs nobody).
 */
export function isYoungReader(person: { role: Person['role']; birthday?: string | null }, today: Date): boolean {
  if (person.role !== 'member') return false;
  const age = ageOn(person.birthday, today);
  return age === null || age < 11;
}

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });

/** "Saturday · 26 September" */
export function homeDateLine(now: Date, timeZone?: string): string {
  if (timeZone) {
    const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone });
    const dayMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone });
    return `${weekday.format(now)} · ${dayMonth.format(now)}`;
  }
  return `${WEEKDAY.format(now)} · ${DAY_MONTH.format(now)}`;
}

export function greeting(now: Date): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'Good morning';
  if (h >= 12 && h < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * The one line under the greeting: the next birthday in the house, within a
 * month. Her own birthday is said to her, not about her.
 */
export function birthdayLine(
  people: readonly { id: string; name: string; birthday?: string | null }[],
  meId: string,
  today: Date,
): string | null {
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const soon = people
    .flatMap((person) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(person.birthday ?? '');
      if (!m) return [];
      const next = new Date(today.getFullYear(), Number(m[2]) - 1, Number(m[3]));
      if (next < midnight) next.setFullYear(next.getFullYear() + 1);
      const days = Math.round((next.getTime() - midnight.getTime()) / 86_400_000);
      return [{ person, days, age: next.getFullYear() - Number(m[1]), next }];
    })
    .sort((a, b) => a.days - b.days)[0];
  if (!soon || soon.days > 30) return null;
  const when = soon.days === 0
    ? 'today'
    : soon.days === 1
      ? 'tomorrow'
      : soon.days < 7
        ? `on ${WEEKDAY.format(soon.next)}`
        : `in ${soon.days} days`;
  if (soon.person.id === meId) {
    return soon.days === 0 ? `Happy birthday! You are ${soon.age} today.` : `You turn ${soon.age} ${when}.`;
  }
  return `${soon.person.name} turns ${soon.age} ${when}.`;
}
