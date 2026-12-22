/**
 * EACH ADULT'S OWN VIKUNJA CONNECTION (docs/superpowers/specs/2026-12-22-vikunja-two-way-design.md).
 *
 * One `tasks_vikunja` row a person, their ticked projects beside it, and their token sealed in `connection_secrets`
 * under `vikunja:<user_id>` (`server/secrets.ts`). A token is saved only after Vikunja has answered to it, and it is
 * never sent to an address it was not entered for: a new scheme, host or port needs the token again.
 *
 * No token leaves this file except inside a `VikunjaConnection`. Writes here are plain functions: the routes that call
 * them audit (`server/admin.ts`).
 */
import type { DB } from '../../../db.ts';
import { badRequest, notFound } from '../../../lib/http.ts';
import { rid } from '../../../lib/ids.ts';
import { exactKeys, validIso } from '../../../lib/restore.ts';
import { cleanUrl } from '../../../lib/server-url.ts';
import type { ExportFile } from '../../../module.ts';
import {
  dropSecret, encryptSecret, openSealed, readSealed, sameSealed, secretsReady, secretState, writeSealed, type SealedSecret,
} from '../../../secrets.ts';
import { exportLinks, restoreLink } from './links-export.ts';
import {
  missingPermissions, vikunjaAccount, vikunjaId, vikunjaProblem, vikunjaProjects, type VikunjaConfig, type VikunjaProject,
} from './client.ts';

const SECRET_KIND = 'vikunja';
const secretId = (user: string) => `vikunja:${user}`;
/** The most projects one person may tick. */
export const MAX_PROJECTS = 100;
const MAX_TITLE = 250;
/** How long one Test, Save or project list may take in all, however many requests it makes. */
const OVERALL_MS = 30_000;

export type VikunjaRow = {
  user_id: string; url: string; server: string; account_id: number; account: string; new_project: number | null; set_by: string; set_at: string;
  projects: { id: number; title: string; created: string }[];
  /** Why the token cannot be used, or null: gone after a restore, or sealed under another BURROW_SECRET_KEY. */
  problem: 'no_token' | 'unreadable' | null;
};
export type VikunjaConnection = VikunjaConfig & { user_id: string; server: string; account_id: number };

type Row = Omit<VikunjaRow, 'projects' | 'problem'>;
const COLUMNS = 'user_id, url, server, account_id, account, new_project, set_by, set_at';

const row = (db: DB, user: string): Row | null =>
  db.query<Row, [string]>(`SELECT ${COLUMNS} FROM tasks_vikunja WHERE user_id = ?`).get(user) ?? null;

function full(db: DB, one: Row): VikunjaRow {
  const state = secretState(db, secretId(one.user_id));
  return {
    ...one,
    projects: db.query<{ id: number; title: string; created: string }, [string]>(
      'SELECT project_id AS id, title, created FROM tasks_vikunja_projects WHERE user_id = ? ORDER BY title COLLATE NOCASE, project_id',
    ).all(one.user_id),
    problem: state === null ? 'no_token' : state === 'unreadable' ? 'unreadable' : null,
  };
}

/** One person's connection for the page, or null. Never the token. */
export function vikunjaRow(db: DB, user: string): VikunjaRow | null {
  const one = row(db, user);
  return one && full(db, one);
}

export function vikunjaRows(db: DB): VikunjaRow[] {
  return db.query<Row, []>(`SELECT ${COLUMNS} FROM tasks_vikunja ORDER BY set_at, user_id`).all().map((one) => full(db, one));
}

const READ_TRIES = 3;

/**
 * One person's connection with its token, address and token from one state of the database: both are read again after
 * the token is opened, and a pair that changed meanwhile is read afresh. Null when there is none or the token cannot be
 * used.
 */
export async function openConnection(db: DB, user: string): Promise<VikunjaConnection | null> {
  for (let attempt = 0; attempt < READ_TRIES; attempt++) {
    const before = row(db, user);
    const sealed = before && readSealed(db, secretId(user));
    if (!before || !sealed) return null;
    const token = await openSealed(sealed);
    const after = row(db, user);
    if (!after) return null;
    if (after.url !== before.url || !sameSealed(sealed, readSealed(db, secretId(user)))) continue;
    if (token === 'unreadable') return null;
    return { user_id: user, server: after.server, account_id: after.account_id, base: after.url, token };
  }
  return null;
}

// ── the shape rules ─────────────────────────────────────────────────────────

/** The address of the Vikunja itself: the `/api/v1` or `/api/v2` its own pages show is taken off. */
export function cleanVikunjaUrl(url: unknown): string {
  return cleanUrl(cleanUrl(url).replace(/\/api(?:\/v\d+)?$/i, ''));
}

export function cleanToken(token: unknown): string {
  const t = typeof token === 'string' ? token.trim() : '';
  if (!/^tk_[A-Za-z0-9_-]{8,500}$/.test(t)) throw badRequest('Enter the API token from Vikunja. It starts with tk_.');
  return t;
}

// ── testing and saving ──────────────────────────────────────────────────────

export const TOKEN_NEEDED = 'Enter the token again to use a new address.';
export const TOKEN_UNUSABLE = 'The saved token can\u2019t be used. Enter it again.';
export const CHANGED_MEANWHILE = 'This connection changed while it was being saved. Try again.';

export type VikunjaTest = { ok: true; account: string; projects: number } | { ok: false; problem: string };
type Checked = { ok: true; cfg: VikunjaConfig; account: { id: number; username: string }; projects: VikunjaProject[]; server: string } | { ok: false; problem: string };

/** With no token entered, the saved one, and then only at the origin it was entered for. */
async function configFor(db: DB, user: string, input: { url: unknown; token?: unknown }): Promise<VikunjaConfig | { problem: string }> {
  const base = cleanVikunjaUrl(input.url);
  if (input.token !== undefined) return { base, token: cleanToken(input.token) };
  const saved = row(db, user);
  if (!saved) throw badRequest('Enter the API token from Vikunja. It starts with tk_.');
  if (new URL(saved.url).origin !== new URL(base).origin) throw badRequest(TOKEN_NEEDED);
  const open = await openConnection(db, user);
  if (!open) return { problem: TOKEN_UNUSABLE };
  if (new URL(open.base).origin !== new URL(base).origin) throw badRequest(TOKEN_NEEDED);
  return { base, token: open.token };
}

async function check(db: DB, user: string, input: { url: unknown; token?: unknown }): Promise<Checked> {
  const cfg = await configFor(db, user, input);
  if ('problem' in cfg) return { ok: false, problem: cfg.problem };
  const signal = AbortSignal.timeout(OVERALL_MS);
  try {
    const account = await vikunjaAccount(cfg, signal);
    const missing = await missingPermissions(cfg, signal);
    if (missing.length) return { ok: false, problem: `The token works, but it needs more permissions. Make a new one that also has: ${missing.join('; ')}.` };
    const projects = await vikunjaProjects(cfg, signal);
    const server = serverFor(db, cfg.base, projects);
    const taken = takenBy(db, user, server, account.id);
    return taken ? { ok: false, problem: taken } : { ok: true, cfg, account, projects, server };
  } catch (error) {
    return { ok: false, problem: vikunjaProblem(error) };
  }
}

/**
 * Which Vikunja an address leads to. Vikunja gives itself no id, and one server is often reached by several addresses
 * (its LAN address and its name), so it is known by its projects: the same id made at the same instant is the same
 * project. A server not seen before gets a new id.
 */
function serverFor(db: DB, url: string, projects: readonly VikunjaProject[]): string {
  const known = vikunjaRows(db);
  const sameUrl = known.find((r) => r.url === url);
  if (sameUrl) return sameUrl.server;
  const made = new Map(projects.map((p) => [p.id, p.created]));
  return known.find((r) => r.projects.some((p) => p.created !== '' && made.get(p.id) === p.created))?.server ?? rid('vikunja');
}

/** Two people on one Vikunja account would each get the other's tasks: the usual cause is a token made while signed in as the wrong person. */
function takenBy(db: DB, user: string, server: string, account: number): string | null {
  const other = db.query<{ name: string }, [string, string, number]>(
    // guests: Keeper-only route: a connection's owner is an adult of the house, named to a parent
    'SELECT u.name FROM tasks_vikunja v JOIN users u ON u.id = v.user_id WHERE v.user_id <> ? AND v.server = ? AND v.account_id = ?',
  ).get(user, server, account);
  return other ? `That token belongs to the Vikunja account ${other.name} already uses here. Sign in to Vikunja as the other person and make a token there.` : null;
}

/** Asks Vikunja who the token is and what it can do. Writes nothing here or there. */
export async function testVikunja(db: DB, user: string, input: { url: unknown; token?: unknown }): Promise<VikunjaTest> {
  const checked = await check(db, user, input);
  return checked.ok ? { ok: true, account: checked.account.username, projects: checked.projects.length } : checked;
}

/**
 * Saves a person's address and token once Vikunja has answered to them. Another account or another Vikunja starts with
 * no projects ticked: project ids mean nothing on a different one. A new address of the same Vikunja keeps them.
 */
export async function connectVikunja(db: DB, user: string, input: { url: unknown; token?: unknown }, setBy: string): Promise<VikunjaTest> {
  if (!secretsReady()) throw badRequest('Set BURROW_SECRET_KEY in .env to connect Vikunja here.');
  const held = readSealed(db, secretId(user));
  const before = row(db, user);
  const checked = await check(db, user, input);
  if (!checked.ok) return checked;
  const { cfg, account, server } = checked;
  const sealed: SealedSecret | null = input.token === undefined ? null : await encryptSecret(secretId(user), cfg.token);
  const at = new Date().toISOString();
  db.transaction(() => {
    const now = row(db, user);
    // Someone else saved, or removed it, while Vikunja was answering: their change stands.
    if (now?.url !== before?.url || now?.set_at !== before?.set_at || !sameSealed(held, readSealed(db, secretId(user)))) throw badRequest(CHANGED_MEANWHILE);
    const taken = takenBy(db, user, server, account.id);
    if (taken) throw badRequest(taken);
    const same = now !== null && now.server === server && now.account_id === account.id;
    if (now && !same) db.query('DELETE FROM tasks_vikunja_projects WHERE user_id = ?').run(user);
    db.query(
      `INSERT INTO tasks_vikunja (user_id, url, server, account_id, account, new_project, set_by, set_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET url = excluded.url, server = excluded.server, account_id = excluded.account_id, account = excluded.account,
         new_project = CASE WHEN ? THEN new_project ELSE NULL END, set_by = excluded.set_by, set_at = excluded.set_at`,
    ).run(user, cfg.base, server, account.id, account.username, setBy, at, same ? 1 : 0);
    if (sealed) writeSealed(db, sealed, SECRET_KIND, setBy, at);
  }).immediate();
  return { ok: true, account: account.username, projects: checked.projects.length };
}

/** Forgets a person's connection, its ticks and its token. No task is touched, here or in Vikunja. */
export function removeVikunja(db: DB, user: string): void {
  if (!row(db, user)) throw notFound('no Vikunja connection');
  db.transaction(() => {
    dropSecret(db, secretId(user));
    db.query('DELETE FROM tasks_vikunja_projects WHERE user_id = ?').run(user);
    db.query('DELETE FROM tasks_vikunja WHERE user_id = ?').run(user);
  }).immediate();
}

// ── choosing projects ───────────────────────────────────────────────────────

export type ProjectOffer = Omit<VikunjaProject, 'created'> & { on: boolean; shared_with: string[] };
export type ProjectChoices = { ok: true; projects: ProjectOffer[]; new_project: number | null } | { ok: false; problem: string };

/** The projects one person's token can read now, which are ticked, and who else here can see each. */
export async function projectChoices(db: DB, user: string): Promise<ProjectChoices> {
  const mine = row(db, user);
  if (!mine) throw notFound('no Vikunja connection');
  const cfg = await openConnection(db, user);
  if (!cfg) return { ok: false, problem: TOKEN_UNUSABLE };
  const signal = AbortSignal.timeout(OVERALL_MS);
  let projects: VikunjaProject[];
  try {
    projects = await vikunjaProjects(cfg, signal);
  } catch (error) {
    return { ok: false, problem: vikunjaProblem(error) };
  }
  // Who else sees a project is a hint: a connection that does not answer only leaves its name out.
  const others = await Promise.all(vikunjaRows(db).filter((other) => other.user_id !== user && other.server === mine.server).map(async (other) => {
    const theirs = await openConnection(db, other.user_id);
    const ids = theirs ? await vikunjaProjects(theirs, signal).then((list) => list.map((p) => p.id), () => []) : [];
    // guests: Keeper-only route: a connection's owner is an adult of the house, named to a parent
    const name = db.query<{ name: string }, [string]>('SELECT name FROM users WHERE id = ?').get(other.user_id)?.name;
    return { name, ids: new Set(ids) };
  }));
  const saved = vikunjaRow(db, user);
  const on = new Set(saved?.projects.map((p) => p.id));
  return {
    ok: true,
    new_project: saved?.new_project ?? null,
    projects: projects.map(({ created: _created, ...p }) => ({ ...p, on: on.has(p.id), shared_with: others.flatMap((o) => (o.name && o.ids.has(p.id) ? [o.name] : [])) })),
  };
}

/** Saves the ticked projects and where new tasks go, against the list Vikunja gives now. */
export async function chooseProjects(db: DB, user: string, input: { projects: unknown; new_project: unknown }, setBy: string): Promise<{ ok: true; count: number } | { ok: false; problem: string }> {
  const ids = input.projects;
  if (!Array.isArray(ids) || !ids.every(vikunjaId) || new Set(ids).size !== ids.length) throw badRequest('projects is a list of project ids');
  if (ids.length === 0) throw badRequest('Tick at least one project.');
  if (ids.length > MAX_PROJECTS) throw badRequest(`Tick up to ${MAX_PROJECTS} projects.`);
  const target = input.new_project;
  if (target !== null && !vikunjaId(target)) throw badRequest('new_project is a project id or null');
  const before = row(db, user);
  if (!before) throw notFound('no Vikunja connection');
  const cfg = await openConnection(db, user);
  if (!cfg) return { ok: false, problem: TOKEN_UNUSABLE };
  let offered: Map<number, VikunjaProject>;
  try {
    offered = new Map((await vikunjaProjects(cfg, AbortSignal.timeout(OVERALL_MS))).map((p) => [p.id, p]));
  } catch (error) {
    return { ok: false, problem: vikunjaProblem(error) };
  }
  if (!ids.every((id) => offered.has(id))) return { ok: false, problem: 'One of those projects is no longer in Vikunja. The list is read again below.' };
  if (target !== null && (!ids.includes(target) || !offered.get(target)!.writable)) throw badRequest('New tasks go to a ticked project that can be changed.');
  if (target === null && ids.some((id) => offered.get(id)!.writable)) throw badRequest('Choose the project new tasks go to.');
  db.transaction(() => {
    const now = row(db, user);
    if (!now || now.server !== before.server || now.account_id !== before.account_id) throw badRequest(CHANGED_MEANWHILE);
    db.query('DELETE FROM tasks_vikunja_projects WHERE user_id = ?').run(user);
    const insert = db.query('INSERT INTO tasks_vikunja_projects (user_id, project_id, title, created) VALUES (?, ?, ?, ?)');
    for (const id of ids) insert.run(user, id, [...offered.get(id)!.title].slice(0, MAX_TITLE).join(''), offered.get(id)!.created);
    db.query('UPDATE tasks_vikunja SET new_project = ?, set_by = ?, set_at = ? WHERE user_id = ?').run(target, setBy, new Date().toISOString(), user);
  }).immediate();
  return { ok: true, count: ids.length };
}

// ── the export ──────────────────────────────────────────────────────────────

export const VIKUNJA_EXPORT_PATH = 'tasks/vikunja.json';
const KEYS = ['person', 'url', 'server', 'account_id', 'account', 'new_project', 'set_by', 'set_at', 'projects'];

/** `tasks/vikunja.json`: every connection and its ticked projects, and which task is which, people by name, never a token. Absent until one exists. */
export function exportVikunja(db: DB, name: (id: string) => string): ExportFile | null {
  const rows = vikunjaRows(db);
  const links = exportLinks(db, name);
  if (!rows.length && !links.length) return null;
  const connections = rows.map(({ user_id, set_by, problem: _problem, ...rest }) => ({ person: name(user_id), ...rest, set_by: name(set_by) }));
  return { path: VIKUNJA_EXPORT_PATH, content: `${JSON.stringify({ connections, links }, null, 2)}\n` };
}

/** Clears what is here; called inside the Tasks restore's transaction before its rows go back in. */
export function clearVikunja(db: DB): void {
  db.query("DELETE FROM connection_secrets WHERE kind = 'vikunja'").run();
  db.query('DELETE FROM tasks_vikunja_links').run();
  db.query('DELETE FROM tasks_vikunja_projects').run();
  db.query('DELETE FROM tasks_vikunja').run();
}

/** Reads `tasks/vikunja.json` back, inside the Tasks restore's transaction. Each connection comes back without its token. */
export function restoreVikunja(db: DB, content: string, person: (value: unknown) => string | null | undefined): void {
  const fail = (): never => { throw new Error(`${VIKUNJA_EXPORT_PATH}: malformed row`); };
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`${VIKUNJA_EXPORT_PATH} must contain valid JSON`);
  }
  const file = parsed as Record<string, unknown> | null;
  if (!file || typeof file !== 'object' || !exactKeys(file, ['connections', 'links']) || !Array.isArray(file.connections) || !Array.isArray(file.links)) return fail();
  const seen = new Set<string>();
  for (const one of file.connections as unknown[]) {
    if (!one || typeof one !== 'object' || Array.isArray(one) || !exactKeys(one as Record<string, unknown>, KEYS)) return fail();
    const r = one as Record<string, unknown>;
    const user = person(r.person);
    const setBy = person(r.set_by);
    if (!user || !setBy || seen.has(user) || !vikunjaId(r.account_id) || typeof r.server !== 'string' || !/^vikunja_[A-Za-z0-9_-]{1,64}$/.test(r.server) || typeof r.account !== 'string' || !r.account || !validIso(r.set_at)
      || !(r.new_project === null || vikunjaId(r.new_project)) || !Array.isArray(r.projects) || r.projects.length > MAX_PROJECTS) return fail();
    seen.add(user);
    let url = '';
    try {
      url = cleanVikunjaUrl(r.url);
    } catch {
      return fail();
    }
    const projects = r.projects.map((p: unknown): VikunjaRow['projects'][number] => {
      const q = p as Record<string, unknown> | null;
      if (!q || typeof q !== 'object' || !exactKeys(q, ['id', 'title', 'created']) || !vikunjaId(q.id) || typeof q.title !== 'string' || !q.title || typeof q.created !== 'string') return fail();
      return { id: q.id, title: q.title, created: q.created };
    });
    const ids = new Set(projects.map((p) => p.id));
    if (ids.size !== projects.length || (r.new_project !== null && !ids.has(r.new_project as number))) return fail();
    db.query(`INSERT INTO tasks_vikunja (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(user, url, r.server, r.account_id as number, r.account, r.new_project as number | null, setBy, r.set_at as string);
    for (const p of projects) db.query('INSERT INTO tasks_vikunja_projects (user_id, project_id, title, created) VALUES (?, ?, ?, ?)').run(user, p.id, p.title, p.created);
  }
  for (const one of file.links as unknown[]) if (!restoreLink(db, one, person)) return fail();
}
