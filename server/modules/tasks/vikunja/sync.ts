/**
 * KEEPING THE PLANNER AND EACH ADULT'S VIKUNJA IN STEP (docs/superpowers/specs/2026-12-22-vikunja-two-way-design.md).
 *
 * Every two minutes, and moments after a task changes here, one round reads the open tasks of every ticked project and
 * brings each pair to agree (`links.ts`). A shared project is read once, whoever ticked it. What cannot be sent waits
 * for the next round. A token Vikunja refuses stops only that person's part.
 *
 * Then each person's own tasks made here are copied to the project they chose, and the copies are kept in step the same
 * way, always with that person's own token.
 *
 * Nothing is taken for deleted on a guess: a task is gone only when Vikunja answers 404 for it in a round in which its
 * project answered.
 */
import type { DB } from '../../../db.ts';
import { isAdult } from '../ahead.ts';
import { createTask, openTasks, patchTask, readTask, trashTask, troubleWith, VikunjaError, vikunjaProblem, type VikunjaTask, type VikunjaTrouble } from './client.ts';
import { openConnection, vikunjaRows, type VikunjaConnection, type VikunjaRow } from './connection.ts';
import {
  bringIn, copiesWanted, dropLink, dueInstant, gone, isCopy, keepHere, linkOf, linksOf, paired, reconcile, sent, tidyFinished, trashed, vikunjaPatch, type Link,
} from './links.ts';
import { bySync, onTaskTouched } from './touch.ts';

export const SYNC_EVERY_MS = 120_000;
/** A change here waits this long, so a few taps in a row go together. */
const NUDGE_MS = 1_500;
/** How often a refused token is tried again when nobody has entered a new one. */
const REFUSED_RETRY_MS = 30 * 60_000;
/** Pushing can change the task again (Vikunja repeats it): how many times one pair is looked at in a round. */
const LOOKS = 4;

export type SyncStatus = { at: string | null; trouble: VikunjaTrouble | null; problem: string | null; tried: number; set_at: string };
type Runtime = { status: Map<string, SyncStatus>; running: Promise<void> | null; again: boolean; nudge: ReturnType<typeof setTimeout> | null };
const runtimes = new WeakMap<DB, Runtime>();
function runtime(db: DB): Runtime {
  let rt = runtimes.get(db);
  if (!rt) runtimes.set(db, rt = { status: new Map(), running: null, again: false, nudge: null });
  return rt;
}

/** How one person's last round went; null before the first since the server started. */
export function syncStatus(db: DB, user: string): SyncStatus | null {
  return runtime(db).status.get(user) ?? null;
}

function note(db: DB, row: VikunjaRow, error: unknown | null, words?: string): void {
  const status = runtime(db).status;
  const last = status.get(row.user_id);
  const trouble = words ? 'other' : error === null ? null : troubleWith(error);
  const problem = words ?? (error === null ? null : vikunjaProblem(error));
  if (problem !== (last?.problem ?? null)) {
    // The person's id and the kind of trouble: never an address, a project or a token.
    if (problem) console.error(`tasks: Vikunja sync for ${row.user_id} has a problem (${trouble})`);
    else if (last) console.log(`tasks: Vikunja sync for ${row.user_id} is working again`);
  }
  status.set(row.user_id, { at: error === null && !words ? new Date().toISOString() : last?.at ?? null, trouble, problem, tried: Date.now(), set_at: row.set_at });
}

/** One write to the database, on the sync's own behalf. */
const write = <T>(db: DB, work: () => T): T => bySync(() => db.transaction(work).immediate());

/** `cfg` is null, and `resting` true, for someone whose token cannot be tried this round. */
type Member = { row: VikunjaRow; cfg: VikunjaConnection | null; resting: boolean; failed: unknown | null; lost: string[]; blocked: string | null };
const usable = (m: Member) => !m.resting && !m.failed;

/** Someone who might have known could not be asked, so nothing is concluded this round. */
class Undecided extends Error {}
const answered = (error: unknown, ...codes: number[]) => error instanceof VikunjaError && error.status !== null && codes.includes(error.status);

/**
 * One request as the first of these people who gets an answer. A refused token or a server that is not there counts
 * against that person alone. "Not found" is an answer whoever asks; "not allowed" is one only when nobody else could
 * have been.
 */
async function asAny<T>(members: readonly Member[], ask: (cfg: VikunjaConnection) => Promise<T>): Promise<T> {
  let missing: unknown = null;
  let refused: unknown = null;
  for (const member of members) {
    if (!usable(member)) continue;
    try {
      return await ask(member.cfg!);
    } catch (error) {
      const trouble = troubleWith(error);
      if (!(error instanceof VikunjaError)) throw error;
      if (trouble === 'refused' || trouble === 'offline') member.failed = error;
      else if (error.status === 404) missing = error;
      else if (error.status === 403) refused = error;
      else throw error;
    }
  }
  if (missing) throw missing;
  if (refused && members.every(usable)) throw refused;
  throw new Undecided('nobody who could answer was there');
}

/** Who may ask about a pair: only its owner about a copy, anyone about a task that came from Vikunja. */
const speakers = (members: readonly Member[], link: Link | null): readonly Member[] =>
  (link?.user_id ? members.filter((m) => m.row.user_id === link.user_id) : members);

/** Brings one pair to agree, sending what changed here. */
async function settle(db: DB, everyone: readonly Member[], server: string, first: VikunjaTask): Promise<void> {
  const members = speakers(everyone, linkOf(db, server, first.id));
  if (!members.some(usable)) return;
  let task = first;
  for (let look = 0; look < LOOKS; look++) {
    const outcome = write(db, () => reconcile(db, server, task));
    if (!outcome.patch && !outcome.trash) return;
    const link = linkOf(db, server, task.id)!;
    // The person it is for asks first, so Vikunja's own history names them.
    const order = [...members].sort((a, b) => Number(link.agreed.who.includes(b.row.user_id)) - Number(link.agreed.who.includes(a.row.user_id)));
    try {
      if (outcome.trash) {
        await asAny(order, (cfg) => trashTask(cfg, task.id));
        write(db, () => trashed(db, server, task.id));
        return;
      }
      const { patch } = outcome;
      const answer = await asAny(order, (cfg) => patchTask(cfg, task.id, vikunjaPatch(patch!, link)));
      write(db, () => sent(db, server, patch!, link.local_at, answer));
      task = answer;
    } catch (error) {
      if (error instanceof Undecided) return;
      // Not allowed, or not a value Vikunja takes: asking again would only fail again.
      if (answered(error, 400, 403, 422)) { write(db, () => keepHere(db, server, task.id)); return; }
      if (answered(error, 404)) { write(db, () => gone(db, server, task.id)); return; }
      throw error;
    }
  }
}

/** A pair whose task is not among its project's open ones: finished, moved, given away or deleted. */
async function lookFor(db: DB, members: readonly Member[], server: string, link: Link): Promise<void> {
  let task: VikunjaTask;
  try {
    task = await asAny(speakers(members, link), (cfg) => readTask(cfg, link.vikunja_id));
  } catch (error) {
    if (error instanceof Undecided) return;
    if (!answered(error, 403, 404)) throw error;
    // A copy its owner may no longer see was not deleted: it is copied again, to where they can.
    if (link.user_id && answered(error, 403)) { write(db, () => dropLink(db, link)); return; }
    write(db, () => gone(db, server, link.vikunja_id));
    return;
  }
  await settle(db, members, server, task);
}

/** Copies one person's tasks made here to the project they chose. */
async function sendCopies(db: DB, member: Member): Promise<void> {
  const { row } = member;
  for (const copy of copiesWanted(db, row)) {
    if (!usable(member)) return;
    try {
      const made = await createTask(member.cfg!, row.new_project!, { title: copy.view.name, due_date: dueInstant(copy.view.date, null) }, row.account_id);
      write(db, () => paired(db, row, copy, made));
    } catch (error) {
      if (!(error instanceof VikunjaError)) throw error;
      const trouble = troubleWith(error);
      if (trouble !== 'other') { member.failed = error; return; }
      if (answered(error, 403, 404)) {
        member.blocked = 'New tasks can\u2019t be added to the Vikunja project chosen for them. Choose projects again and pick another.';
        return;
      }
      if (!answered(error, 400, 422)) throw error;
      // This one Vikunja will not take; the others still go.
      member.blocked = 'Vikunja would not take a task made here. It is kept here.';
    }
  }
}

/** One Vikunja: every project any of these people ticked, read once. */
async function syncServer(db: DB, server: string, members: Member[]): Promise<void> {
  const seen = new Set<number>();
  /** Ticked, but this round could not read it: nothing is concluded about its tasks. */
  const unread = new Set<number>();
  const projects = new Map<number, string>();
  for (const { row } of members) for (const p of row.projects) projects.set(p.id, p.title);
  const ticked = (m: Member, id: number) => m.row.projects.some((p) => p.id === id);
  // A copy may have been moved to a project its owner has not ticked: it is still followed there.
  const copies = linksOf(db, server).filter((l) => l.user_id !== null && l.state === 'open' && members.some((m) => m.row.user_id === l.user_id));
  for (const l of copies) if (!projects.has(l.project_id)) projects.set(l.project_id, '');
  const wanted = members.map((m) => ({ row: m.row, copies: copiesWanted(db, m.row) }));
  for (const [id, title] of projects) {
    const by = members.filter((m) => ticked(m, id) || copies.some((l) => l.project_id === id && l.user_id === m.row.user_id));
    let tasks: VikunjaTask[];
    try {
      tasks = await asAny(by, (cfg) => openTasks(cfg, id));
    } catch (error) {
      unread.add(id);
      if (error instanceof Undecided) continue;
      if (!answered(error, 403, 404)) throw error;
      for (const m of by) if (ticked(m, id)) m.lost.push(title);
      // Copies in a project that is gone, and that their owner has unticked, are made again where new tasks go now.
      for (const l of copies) if (l.project_id === id && !members.some((m) => m.row.user_id === l.user_id && ticked(m, id))) write(db, () => dropLink(db, l));
      continue;
    }
    for (const task of tasks) {
      seen.add(task.id);
      const link = linkOf(db, server, task.id);
      if (link) await settle(db, members, server, task);
      else write(db, () => {
        for (const { row, copies: list } of wanted) {
          const at = list.findIndex((copy) => isCopy(db, row, copy, task));
          if (at < 0) continue;
          paired(db, row, list.splice(at, 1)[0]!, task);
          return;
        }
        bringIn(db, server, task);
      });
    }
  }
  for (const link of linksOf(db, server)) {
    const pending = link.state === 'open' || (link.state === 'done' && link.local_at !== null);
    if (pending && !seen.has(link.vikunja_id) && !unread.has(link.project_id)) await lookFor(db, members, server, link);
  }
  for (const m of members) if (usable(m) && m.row.new_project !== null && !unread.has(m.row.new_project)) await sendCopies(db, m);
  write(db, () => tidyFinished(db, server));
}

async function round(db: DB): Promise<void> {
  const servers = new Map<string, Member[]>();
  for (const row of vikunjaRows(db)) {
    const last = syncStatus(db, row.user_id);
    const refused = last?.trouble === 'refused' && last.set_at === row.set_at && Date.now() - last.tried < REFUSED_RETRY_MS;
    const cfg = refused || !isAdult(db, row.user_id) ? null : await openConnection(db, row.user_id);
    const list = servers.get(row.server) ?? [];
    list.push({ row, cfg, resting: cfg === null, failed: null, lost: [], blocked: null });
    servers.set(row.server, list);
  }
  await Promise.all([...servers].map(async ([server, members]) => {
    if (!members.some((m) => usable(m) && m.row.projects.length)) return;
    let wrong: unknown = null;
    try {
      await syncServer(db, server, members);
    } catch (error) {
      wrong = error;
      if (!(error instanceof VikunjaError)) console.error('tasks: a Vikunja sync round failed', error instanceof Error ? error.message : error);
    }
    for (const m of members) {
      if (m.resting || !m.row.projects.length) continue;
      const lost = m.lost.length ? `${m.lost.join(' and ')} can no longer be read in Vikunja. Its tasks are kept here. Choose projects again to stop looking for it.` : m.blocked ?? undefined;
      note(db, m.row, m.failed ?? wrong, m.failed || wrong ? undefined : lost);
    }
  }));
}

/** One round now. A round already running is followed by one more, so a change made during it is not missed. */
export function syncVikunja(db: DB): Promise<void> {
  const rt = runtime(db);
  if (rt.running) {
    rt.again = true;
    return rt.running;
  }
  rt.running = (async () => {
    try {
      do {
        rt.again = false;
        await round(db);
      } while (rt.again);
    } finally {
      rt.running = null;
    }
  })();
  return rt.running;
}

const quietly = (db: DB) => void syncVikunja(db).catch((error: unknown) => console.error('tasks: the Vikunja sync stopped', error instanceof Error ? error.message : error));

/** A round soon: a task, a connection or a project choice changed. Does nothing unless the server started the sync. */
export function nudgeVikunja(db: DB): void {
  const rt = runtimes.get(db);
  if (!rt || !started.has(db) || rt.nudge) return;
  rt.nudge = setTimeout(() => { rt.nudge = null; quietly(db); }, NUDGE_MS);
  (rt.nudge as unknown as { unref?: () => void }).unref?.();
}

const started = new WeakSet<DB>();
/** Called by the server alone. The timer never holds the process open. */
export function startVikunja(db: DB): void {
  if (started.has(db)) return;
  started.add(db);
  runtime(db);
  onTaskTouched(db, () => nudgeVikunja(db));
  const timer = setInterval(() => quietly(db), SYNC_EVERY_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
  nudgeVikunja(db);
}
