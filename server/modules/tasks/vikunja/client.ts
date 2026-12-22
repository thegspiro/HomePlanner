/**
 * THE VIKUNJA DOOR: the only file in Tasks that reaches a Vikunja server.
 *
 * It speaks Vikunja's API v2 (https://vikunja.io/docs/api-v2), which Vikunja has had since 2.4.0. The token travels in
 * the `authorization` header and nowhere else: never in a URL, an error, a log line, an answer or an audit row. An
 * error names the status and the path, never a body Vikunja sent back. A redirect is refused, so a token never follows
 * one to another host.
 */
export type VikunjaConfig = { base: string; token: string };
export type VikunjaAccount = { id: number; username: string };
export type VikunjaProject = { id: number; title: string; writable: boolean; created: string };

export class VikunjaError extends Error {
  /** `status` is null when nothing answered; `code` is Vikunja's own number for the problem, when it sent one. */
  constructor(readonly status: number | null, message: string, readonly code: number | null = null) {
    super(message);
  }
}

/** How long Vikunja has to answer one request. */
export const VIKUNJA_DEADLINE_MS = 8_000;
/** The most pages one list may take. At Vikunja's own 50 a page this is 5,000 rows. */
const MAX_PAGES = 100;
const PAGE_SIZE = 50;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const vikunjaId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** One request. A 2xx or 304 with no body answers null. */
export async function vikunja(cfg: VikunjaConfig, method: Method, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
  const named = path.split('?')[0]!;
  const deadline = AbortSignal.timeout(VIKUNJA_DEADLINE_MS);
  const headers: Record<string, string> = { accept: 'application/json', authorization: `Bearer ${cfg.token}` };
  if (body !== undefined) headers['content-type'] = method === 'PATCH' ? 'application/merge-patch+json' : 'application/json';
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${cfg.base}/api/v2${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      redirect: 'error',
    });
    text = await response.text();
  } catch {
    throw new VikunjaError(null, `Vikunja could not be reached for ${named}`);
  }
  let answer: unknown = null;
  if (text) {
    try {
      answer = JSON.parse(text);
    } catch {
      throw new VikunjaError(response.status, `Vikunja sent unreadable JSON for ${named}`);
    }
  }
  if (!response.ok && response.status !== 304) {
    const code = record(answer) && Number.isSafeInteger(answer.code) ? (answer.code as number) : null;
    throw new VikunjaError(response.status, `Vikunja answered ${response.status} for ${named}`, code);
  }
  return answer;
}

/** Every row of a list, page by page. Throws rather than answer part of a list. */
export async function vikunjaList(cfg: VikunjaConfig, path: string, signal?: AbortSignal): Promise<unknown[]> {
  const named = path.split('?')[0]!;
  const rows: unknown[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const answer = await vikunja(cfg, 'GET', `${path}${path.includes('?') ? '&' : '?'}page=${page}&per_page=${PAGE_SIZE}`, undefined, signal);
    if (!record(answer) || !(answer.items === null || Array.isArray(answer.items)) || !Number.isSafeInteger(answer.total_pages)) {
      throw new VikunjaError(200, `Vikunja sent an unknown list for ${named}`);
    }
    rows.push(...((answer.items as unknown[] | null) ?? []));
    if (page >= (answer.total_pages as number)) return rows;
  }
  throw new VikunjaError(200, `Vikunja has too many rows for ${named}`);
}

/** Who the token signs in as. */
export async function vikunjaAccount(cfg: VikunjaConfig, signal?: AbortSignal): Promise<VikunjaAccount> {
  const answer = await vikunja(cfg, 'GET', '/user', undefined, signal);
  if (!record(answer) || !vikunjaId(answer.id) || typeof answer.username !== 'string' || !answer.username) {
    throw new VikunjaError(200, 'Vikunja sent an unknown answer for /user');
  }
  return { id: answer.id, username: answer.username };
}

/** The projects the token can read, archived ones left out. Vikunja lists saved filters here too, under ids below zero. */
export async function vikunjaProjects(cfg: VikunjaConfig, signal?: AbortSignal): Promise<VikunjaProject[]> {
  const rows = await vikunjaList(cfg, '/projects?expand=permissions', signal);
  return rows.flatMap((row) => {
    if (!record(row) || !vikunjaId(row.id) || typeof row.title !== 'string' || row.is_archived === true) return [];
    return [{ id: row.id, title: row.title.trim() || `Project ${row.id}`, writable: Number(row.max_permission) >= 1, created: typeof row.created === 'string' ? row.created : '' }];
  });
}

/**
 * Which permissions a working token lacks. Vikunja answers 401 for a permission the token does not have, before it
 * looks for the row, so each is asked about row 0, which never exists: nothing is ever read, made or changed.
 */
export async function missingPermissions(cfg: VikunjaConfig, signal?: AbortSignal): Promise<string[]> {
  const checks: [string, Method, string, unknown?][] = [
    ['Tasks: read all', 'GET', '/tasks?page=1&per_page=1'],
    ['Tasks: read one', 'GET', '/tasks/0'],
    ['Tasks: create', 'POST', '/projects/0/tasks', { title: 'permission check' }],
    ['Tasks: update', 'PATCH', '/tasks/0', { title: 'permission check' }],
    ['Tasks: delete', 'DELETE', '/tasks/0'],
    ['Projects: read all', 'GET', '/projects?page=1&per_page=1'],
    ['Projects: read one', 'GET', '/projects/0'],
    ['Tasks assignees: create', 'POST', '/tasks/0/assignees', { user_id: 0 }],
  ];
  const lacking = await Promise.all(checks.map(async ([name, method, path, body]) => {
    try {
      await vikunja(cfg, method, path, body, signal);
      return null;
    } catch (error) {
      if (!(error instanceof VikunjaError) || error.status === null) throw error;
      return error.status === 401 ? name : null;
    }
  }));
  return lacking.filter((name): name is string => name !== null);
}

export type VikunjaTrouble = 'offline' | 'refused' | 'other';
export function troubleWith(error: unknown): VikunjaTrouble {
  const status = error instanceof VikunjaError ? error.status : null;
  return status === null ? 'offline' : status === 401 ? 'refused' : 'other';
}

/** A Vikunja failure in the house's words. */
export function vikunjaProblem(error: unknown): string {
  const status = error instanceof VikunjaError ? error.status : null;
  return status === null ? 'Vikunja could not be reached. The server may be off, or the address may be wrong.'
    : status === 401 ? 'Vikunja refused the token. It may have expired or been deleted, or it may lack the \u201cOther: user\u201d permission.'
    : status === 404 || (status >= 200 && status < 300) ? 'That address answered, but not as Vikunja 2.4 or newer. Check the address and the version.'
    : `Vikunja answered ${status}.`;
}

/** One Vikunja task as the sync reads it. `due` is Vikunja's own instant, null for none; `title` is as Vikunja has it. */
export type VikunjaTask = { id: number; project_id: number; title: string; done: boolean; done_at: string | null; due: string | null; updated: string; assignees: number[]; creator: number | null };

/** Vikunja writes an unset date as the year 1. */
const instant = (v: unknown): string | null => (typeof v === 'string' && !v.startsWith('0001-') && !Number.isNaN(Date.parse(v)) ? v : null);

function vikunjaTask(row: unknown, named: string): VikunjaTask {
  if (!record(row) || !vikunjaId(row.id) || !vikunjaId(row.project_id) || typeof row.title !== 'string' || typeof row.done !== 'boolean') {
    throw new VikunjaError(200, `Vikunja sent an unknown task for ${named}`);
  }
  return {
    id: row.id, project_id: row.project_id, title: row.title, done: row.done, done_at: instant(row.done_at), due: instant(row.due_date),
    updated: instant(row.updated) ?? new Date(0).toISOString(),
    assignees: Array.isArray(row.assignees) ? row.assignees.flatMap((a: unknown) => (record(a) && vikunjaId(a.id) ? [a.id] : [])) : [],
    creator: record(row.created_by) && vikunjaId(row.created_by.id) ? row.created_by.id : null,
  };
}

/** A project's open tasks, oldest first. */
export async function openTasks(cfg: VikunjaConfig, project: number, signal?: AbortSignal): Promise<VikunjaTask[]> {
  const query = new URLSearchParams({ filter: 'done = false', sort_by: 'id', order_by: 'asc' });
  const path = `/projects/${project}/tasks`;
  return (await vikunjaList(cfg, `${path}?${query}`, signal)).map((row) => vikunjaTask(row, path));
}

export async function readTask(cfg: VikunjaConfig, id: number, signal?: AbortSignal): Promise<VikunjaTask> {
  return vikunjaTask(await vikunja(cfg, 'GET', `/tasks/${id}`, undefined, signal), '/tasks');
}

/** Makes a task in a project, given to one account in the same request, so it is never there half made. */
export async function createTask(cfg: VikunjaConfig, project: number, task: { title: string; due_date: string | null }, assignee: number, signal?: AbortSignal): Promise<VikunjaTask> {
  const path = `/projects/${project}/tasks`;
  return vikunjaTask(await vikunja(cfg, 'POST', path, { ...task, assignees: [{ id: assignee }] }, signal), path);
}

export type VikunjaPatch = { title?: string; done?: boolean; due_date?: string | null };

/** Changes only the fields named; Vikunja keeps the rest. Answers the task as it then stands. */
export async function patchTask(cfg: VikunjaConfig, id: number, patch: VikunjaPatch, signal?: AbortSignal): Promise<VikunjaTask> {
  // 304 with no body: Vikunja already had exactly this.
  const answer = await vikunja(cfg, 'PATCH', `/tasks/${id}`, patch, signal);
  return answer === null ? readTask(cfg, id, signal) : vikunjaTask(answer, '/tasks');
}

/** Moves a task to Vikunja's trash. One already gone is as good. */
export async function trashTask(cfg: VikunjaConfig, id: number, signal?: AbortSignal): Promise<void> {
  try {
    await vikunja(cfg, 'DELETE', `/tasks/${id}`, undefined, signal);
  } catch (error) {
    if (!(error instanceof VikunjaError) || error.status !== 404) throw error;
  }
}
