import type { DB } from './db.ts';
import { singleLine } from './lib/text.ts';
import { calledValue, pronounValue, type Pronoun } from './lib/person-words.ts';
import { getUser } from './actor.ts';
import { did, rid, now, sha256, slugify } from './lib/ids.ts';
import { badRequest, forbidden, notFound, tooMany, unauthorized } from './lib/http.ts';
import { MODULES } from './modules/index.ts';
import { ANSWERED_AS_NOBODY, ANSWERED_AS_UNRESOLVED } from '../shared/answered-as.ts';

// These live in `./actor.ts` so the module tree can reach them without importing
// this file — importing auth.ts pulls in the module registry, and that ring is
// what threw "Cannot access 'x' before initialization". Re-exported here so
// every existing `import { … } from './auth.ts'` keeps working unchanged.
export {
  agentPerson,
  actorPerson,
  actorRef,
  actorVia,
  boundKeeper,
  getUser,
  isAdmin,
  keeperPerson,
} from './actor.ts';

export const COOKIE = 'burrow_sid';
export const SECURE_COOKIE = '__Host-burrow_sid';
const SESSION_DAYS = 365;
const cookieReads = new WeakMap<Request, Map<string, string | null>>();
const secureRequests = new WeakMap<Request, boolean>();

function secureSession(req: Request): boolean {
  return secureRequests.get(req) ?? (new URL(req.url).protocol === 'https:' ||
    (process.env.BURROW_TRUST_PROXY === '1' && req.headers.get('x-forwarded-proto') === 'https'));
}

/** Failed-attempt budgets, per identity and per address, over a 15-minute window. */
const WINDOW_MIN = 15;
const MAX_FAILS_PER_USER = 10;
const MAX_FAILS_PER_IP = 20;

/**
 * THE KEEPER-BY-PROXY SCOPES.
 *
 * A scope here lets an AGENT — and only an agent — pass ONE module's `admin`
 * route gate on behalf of the Keeper its token is bound to. It is NOT admin:
 * the wall below (`isAdmin` accepts `*` or `admin`, neither of which is
 * mintable) is untouched, so a token still reaches nothing outside the module
 * named in its own scope.
 *
 * This is deliberately NOT a `${module.id}:keeper` convention. Registering a
 * module must never, by itself, open a lane through a grown-up gate. Each entry
 * is written out by hand — one line, one deliberate act — and gains a human
 * label in `server/admin.ts` beside it.
 */
export const KEEPER_SCOPES: readonly string[] = [
  'scriptorium:keeper', // The Remembrall — the deck shelf, drafts, bulk edits.
  'owlery:keeper', // The Owlery — a child's owl, tended for her.
  'grocery:keeper', // Groceries — no grown-up routes today; parity.
  'calendar:keeper', // The Calendar — pause, resume, sync a feed.
  'tasks:keeper', // Tasks — the family lists and their parent controls; never Burrow Koin's gifts, takes, prices or approvals, what a task pays, who earns, the shape of a paying task or a PIN: those are a parent's on a phone.
  'map:keeper', // The Marauder's Map — the mapping and the spells.
  'music:keeper', // Music — each person's home speaker, set by a parent.
  'pensieve:keeper', // Pensieve — who is who in the photos, set by a parent.
];

export const PARENTS_ONLY_MODULES: ReadonlySet<string> = new Set();
// Parents-only always implies family-only, including stale guest grants.
export const FAMILY_ONLY_MODULES: ReadonlySet<string> = new Set(['music', 'pensieve', 'tasks']);

/** Grants a guest may retain; family-only modules never enter this lane. */
export function familyGrants(ids: readonly string[]): string[] {
  return ids.filter((id) => !FAMILY_ONLY_MODULES.has(id));
}

/**
 * The complete non-privileged scope vocabulary, derived lazily from the registry.
 *
 * A keeper scope needs BOTH deliberate acts to be mintable: its hand-written
 * line in `KEEPER_SCOPES` above, and a registered module to open. The
 * intersection is what keeps the module contract's promise — deleting a
 * module's line from the registry takes its keeper lane with it, rather than
 * leaving a scope on the Keeper's desk that opens a door no longer there.
 */
export function mintableScopes(): string[] {
  const registered = new Set(MODULES.map((module) => `${module.id}:keeper`));
  return [
    'core:read',
    'core:write',
    ...MODULES.flatMap((module) => [`${module.id}:read`, `${module.id}:write`]),
    ...KEEPER_SCOPES.filter((scope) => registered.has(scope)),
  ];
}

export type Role = 'admin' | 'member' | 'guest';
export type AuthKind = 'password';

export type User = {
  id: string;
  slug: string;
  username: string | null;
  name: string;
  role: Role;
  auth_kind: AuthKind;
  secret_hash: string | null;
  glyph: string;
  birthday: string | null;
  blurb: string | null;
  sort: number;
  disabled_at: string | null;
  /** Fills the house pronoun slots: her/her by default, him/his for Dad. */
  pronoun: Pronoun;
  /** The word the children call this person by (Dad, Mom); render-only, through the name seam. */
  called: string | null;
};

export type Actor =
  | { kind: 'user'; user: User; scopes: string[]; via?: { id: string; name: string } }
  | { kind: 'agent'; id: string; name: string; scopes: string[]; user_id?: string | null }
  | { kind: 'anon'; scopes: string[] };

/** The registered modules explicitly granted to one guest account. */
export function listGrants(db: DB, userId: string): string[] {
  return db
    .query<{ module_id: string }, [string]>(
      'SELECT module_id FROM module_grants WHERE user_id = ? ORDER BY module_id',
    )
    .all(userId)
    .map(({ module_id }) => module_id);
}

/**
 * Replace one guest's module grants atomically. A registry id is the only
 * valid grant vocabulary, so a removed or misspelled module cannot mint a
 * scope through this helper.
 */
export function setGrants(db: DB, userId: string, moduleIds: unknown): string[] {
  if (!Array.isArray(moduleIds)) throw badRequest('module grants must be a list');

  const allowed = new Set(MODULES.map((module) => module.id));
  const grants = [...new Set(moduleIds)];
  for (const moduleId of grants) {
    if (FAMILY_ONLY_MODULES.has(moduleId)) {
      throw badRequest(`${MODULES.find(module => module.id === moduleId)?.title ?? moduleId} is for the family`);
    }
    if (typeof moduleId !== 'string' || !allowed.has(moduleId)) {
      throw badRequest(`module ${String(moduleId)} is not registered`);
    }
  }
  grants.sort();

  const createdAt = now();
  db.transaction(() => {
    // Role is checked inside the write transaction so no other writer can
    // slip a role change between the check and the rows.
    const user = getUser(db, userId);
    if (!user) throw notFound('no such person');
    if (user.role !== 'guest') throw badRequest('module grants belong to guests');
    db.query('DELETE FROM module_grants WHERE user_id = ?').run(userId);
    const insert = db.query(
      'INSERT INTO module_grants (user_id, module_id, created_at) VALUES (?, ?, ?)',
    );
    for (const moduleId of grants) insert.run(userId, moduleId, createdAt);
  })();
  return listGrants(db, userId);
}

/** Admin is unbounded, members keep full family access, guests get grants only. */
export function scopesForUser(db: DB, user: User): string[] {
  if (user.role === 'admin') return ['*'];
  // A keeper-by-proxy scope is NOT part of any person's own vocabulary — it
  // exists only to let an agent act FOR a Keeper. Leaving it in the member set
  // would hand it to every member, and — because `resolveActor` caps a bound
  // token by its person's live scopes — would let a member-bound token keep it
  // through the cap. Both halves close here.
  if (user.role === 'member') {
    return mintableScopes().filter((scope) => !KEEPER_SCOPES.includes(scope) && !PARENTS_ONLY_MODULES.has(scope.split(':')[0]!));
  }
  return [
    'core:read',
    ...familyGrants(listGrants(db, user.id)).flatMap((moduleId) => [
      `${moduleId}:read`,
      `${moduleId}:write`,
    ]),
  ];
}

export function hasScope(actor: Actor, scope: string): boolean {
  return actor.scopes.includes('*') || actor.scopes.includes(scope);
}

/**
 * THE ONE LANE THROUGH A MODULE'S GROWN-UP GATE, AND ITS FOUR LOCKS.
 *
 * This is NOT `isAdmin`, and deliberately does not touch it: an agent token can
 * never be admin, because `*` and `admin` cannot be minted. What this answers
 * is narrower — may this AGENT pass THIS module's `admin` gate on behalf of the
 * Keeper who owns its token? All four must hold, on every request:
 *
 *   1. the actor is an agent (a person is judged by `isAdmin`, as before);
 *   2. `<moduleId>:keeper` is one of the hand-enumerated `KEEPER_SCOPES` — a
 *      module cannot conjure a lane by being registered, and a scope hand-
 *      written straight into the tokens table cannot invent one either;
 *   3. the token holds that exact scope, and is bound to a person;
 *   4. that person is, RIGHT NOW, an enabled admin.
 *
 * Lock 4 is a live read of the users row rather than anything decided at mint
 * time, so a Keeper who is demoted or disabled takes every lane she opened down
 * with her on the next request — the training-v2 lesson, which cost a hardening
 * pass when demotion left bound agent tokens alive.
 *
 * It grants nothing beyond the ONE module named in the scope: core admin, the
 * audit log and every other module's gate are untouched.
 */
export function keeperByProxy(db: DB, actor: Actor, moduleId: string): boolean {
  if (actor.kind !== 'agent') return false;
  const scope = `${moduleId}:keeper`;
  if (!KEEPER_SCOPES.includes(scope)) return false;
  if (!actor.scopes.includes(scope)) return false;
  if (!actor.user_id) return false;
  const keeper = getUser(db, actor.user_id);
  return !!keeper && !keeper.disabled_at && keeper.role === 'admin';
}

export function requireScope(actor: Actor, scope: string): void {
  if (!hasScope(actor, scope)) {
    if (actor.kind === 'anon') throw unauthorized();
    throw forbidden(`this needs the ${scope} scope`);
  }
}

// ── identity resolution ──────────────────────────────────────────────────────

export function getUserByUsername(db: DB, raw: unknown): User | null {
  const username = usernameValue(raw);
  // guests: returns no other person's name: identity or authorization lookup
  return db.query<User, [string]>('SELECT * FROM users WHERE username = ?').get(username) ?? null;
}

export function listUsers(db: DB): User[] {
  // guests: filtered by helper: /api/people names this roster through namePeople; other callers are admin/export
  return db.query<User, []>('SELECT * FROM users ORDER BY sort, name').all();
}

export type CreateUserInput = {
  name: string;
  username: string;
  role: Role;
  auth_kind: AuthKind;
  glyph: string;
  birthday?: string | null;
  blurb?: string | null;
  sort?: number;
  pronoun?: Pronoun;
  called?: string | null;
};

export type UserPatch = Partial<
  Pick<User, 'name' | 'username' | 'glyph' | 'birthday' | 'blurb' | 'sort' | 'role' | 'pronoun' | 'called'>
>;

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`${field} is required`);
  return value.trim();
}

function roleValue(value: unknown): Role {
  if (value !== 'admin' && value !== 'member' && value !== 'guest') {
    throw badRequest('role must be admin, member, or guest');
  }
  return value;
}

function usernameValue(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('username must look like first.last');
  const username = value.trim().toLowerCase();
  if (
    username.length > 40 ||
    !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*$/.test(username)
  ) {
    throw badRequest('username must look like first.last');
  }
  return username;
}

function authKindValue(value: unknown): AuthKind {
  if (value !== 'password') throw badRequest('auth_kind must be password');
  return value;
}

function optionalDate(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw badRequest('birthday must be YYYY-MM-DD or empty');
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw badRequest('birthday must be a real date');
  }
  return value;
}

function optionalBlurb(value: unknown): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw badRequest('blurb must be words or empty');
  return value.trim() || null;
}

function sortValue(value: unknown): number {
  if (!Number.isInteger(value)) throw badRequest('sort must be a whole number');
  return value as number;
}

/**
 * Create a person once, including a hash that was prepared before this
 * synchronous transaction. Their id and slug never follow later renames.
 */
export function createUser(
  db: DB,
  input: CreateUserInput,
  secretHash: string | null = null,
): User {
  const name = singleLine(requiredText(input.name, 'name'), 'name');
  const slug = slugify(name);
  if (!slug) throw badRequest('name must make a usable slug');
  const id = did('user', slug);

  const username = usernameValue(input.username);
  const role = roleValue(input.role);
  const authKind = authKindValue(input.auth_kind);
  const glyph = requiredText(input.glyph, 'glyph');
  const birthday = input.birthday === undefined ? null : optionalDate(input.birthday);
  const blurb = input.blurb === undefined ? null : optionalBlurb(input.blurb);
  const sort = input.sort === undefined ? 0 : sortValue(input.sort);
  const pronoun = input.pronoun === undefined ? 'her' : pronounValue(input.pronoun);
  const called = calledValue(input.called);

  return db.transaction(() => {
    if (
      db
        // guests: returns no other person's name: identity or authorization lookup
        .query<{ id: string }, [string, string]>(
          'SELECT id FROM users WHERE id = ? OR slug = ? LIMIT 1',
        )
        .get(id, slug)
    ) {
      throw badRequest(`the slug "${slug}" is already taken`);
    }
    if (
      db
        // guests: returns no other person's name: identity or authorization lookup
        .query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ? LIMIT 1')
        .get(username)
    ) {
      throw badRequest(`the username "${username}" is already taken`);
    }
    db.query(
      `INSERT INTO users
         (id, slug, username, name, role, auth_kind, secret_hash, glyph, birthday, blurb, sort, created_at, pronoun, called)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, slug, username, name, role, authKind, secretHash, glyph, birthday, blurb, sort, now(), pronoun, called);
    return getUser(db, id)!;
  })();
}

/**
 * Edit only the mutable profile columns. `id` and `slug` stay frozen so an
 * existing person's links and deterministic seed identity never move.
 */
export function updateUser(
  db: DB,
  id: string,
  patch: UserPatch,
): { user: User; changed: UserPatch } {
  const current = getUser(db, id);
  if (!current) throw notFound('no such person');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw badRequest('say what should change');
  }

  const allowed = ['name', 'username', 'glyph', 'birthday', 'blurb', 'sort', 'role', 'pronoun', 'called'] as const;
  const supplied = Object.keys(patch);
  if (!supplied.length) throw badRequest('say what should change');
  const unknown = supplied.find((key) => !allowed.includes(key as (typeof allowed)[number]));
  if (unknown) throw badRequest(`${unknown} cannot be changed here`);

  const next: UserPatch = {};
  for (const key of allowed) {
    if (!(key in patch)) continue;
    const value = patch[key];
    if (key === 'name') next.name = singleLine(requiredText(value, 'name'), 'name');
    else if (key === 'username') next.username = usernameValue(value);
    else if (key === 'glyph') next.glyph = requiredText(value, 'glyph');
    else if (key === 'birthday') next.birthday = optionalDate(value);
    else if (key === 'blurb') next.blurb = optionalBlurb(value);
    else if (key === 'sort') next.sort = sortValue(value);
    else if (key === 'pronoun') next.pronoun = pronounValue(value);
    else if (key === 'called') next.called = calledValue(value);
    else next.role = roleValue(value);
  }

  const changed: UserPatch = {};
  for (const key of allowed) {
    if (key in next && next[key] !== current[key]) {
      (changed as Record<string, unknown>)[key] = next[key];
    }
  }
  const keys = Object.keys(changed) as (keyof UserPatch)[];
  if (keys.length) {
    db.transaction(() => {
      if (
        changed.username &&
        db
          // guests: returns no other person's name: identity or authorization lookup
          .query<{ id: string }, [string, string]>(
            'SELECT id FROM users WHERE username = ? AND id <> ? LIMIT 1',
          )
          .get(changed.username, id)
      ) {
        throw badRequest(`the username "${changed.username}" is already taken`);
      }
      const assignments = keys.map((key) => `${key} = ?`).join(', ');
      const values = keys.map((key) => changed[key] ?? null) as (string | number | null)[];
      db.query(`UPDATE users SET ${assignments} WHERE id = ?`).run(...values, id);
      // Grants are guest vocabulary: a role change away from guest revokes
      // them, so a later return to guest starts from zero, never from memory.
      if (changed.role && current.role === 'guest' && changed.role !== 'guest') {
        db.query('DELETE FROM module_grants WHERE user_id = ?').run(id);
      }
    })();
  }
  return { user: getUser(db, id)!, changed };
}

function readCookie(req: Request, name: string): string | null {
  let reads = cookieReads.get(req);
  if (!reads) { reads = new Map(); cookieReads.set(req, reads); }
  if (reads.has(name)) return reads.get(name)!;
  const matches: string[] = [];
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) matches.push(v.join('='));
  }
  if (matches.length > 1) console.warn('Duplicate Burrow session cookie refused.');
  const value = matches.length === 1 ? matches[0]! : null;
  reads.set(name, value);
  return value;
}

function sessionHeader(raw: string, secure: boolean, maxAge: number): string {
  return `${secure ? SECURE_COOKIE : COOKIE}=${raw}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function legacySessionClears(_req: Request, secure: boolean): string[] {
  const clear = sessionHeader('', false, 0) + (secure ? '; Secure' : '');
  return secure
    ? [clear, `${clear}; Domain=burrow.local`, `${clear}; Domain=.burrow.local`]
    : [clear];
}

/** Trusted transport choice; HTTPS discards legacy cookies on every response. */
export function prepareSessionRequest(req: Request, secure = secureSession(req)): string[] {
  secureRequests.set(req, secure);
  const hasLegacy = (req.headers.get('cookie') ?? '').split(';').some(part => part.trim().split('=')[0] === COOKIE);
  return secure && hasLegacy ? legacySessionClears(req, true) : [];
}

/** The database id for this request's cookie session, never a Bearer token. */
export function sessionIdFor(req: Request): string | null {
  const raw = readCookie(req, secureSession(req) ? SECURE_COOKIE : COOKIE);
  return raw ? sha256(raw) : null;
}

/**
 * WHO EACH ANSWER IS FOR (smooth pass round 3, ISA Decisions 2026-11-12 19:40 S1, 19:50 A1 and A2).
 *
 * The stamp of the actor a request was really answered as: captured here, where the actor is resolved and before
 * any handler runs, and written on the answer as it leaves `createApp().fetch` (`answeredAsFor`). The client's kept
 * store compares it on every answer, because only the server knows who it answered as: `resolveActor` itself can
 * clear a view-as below when the viewed person is disabled, and a revoked session answers as nobody with a 200.
 *
 * A person's stamp is a plain digest, a pure function with no salt, of a format version, the kind, the person's
 * id, the real person's id while viewing as someone, the role, and for a guest only her grants (as the scopes they
 * give, sorted). It leaves out a member's and a parent's scopes, which follow from the role and the module list
 * (a deploy that adds a module must not reload every open tab), and every session id, token, cookie, name and look.
 * An agent's stamp names the token row's id and its bound person, never the token. One actor gets one stamp on every
 * route and across a restart.
 */
const answeredAs = new WeakMap<Request, string>();

export function stampOf(actor: Actor): string {
  if (actor.kind === 'anon') return ANSWERED_AS_NOBODY;
  const fields = actor.kind === 'agent'
    ? ['burrow-as/1', 'agent', actor.id, actor.user_id ?? '', '', []]
    : ['burrow-as/1', 'person', actor.user.id, actor.via?.id ?? '', actor.user.role,
      actor.user.role === 'guest' ? [...actor.scopes].sort() : []];
  return sha256(JSON.stringify(fields)).slice(0, 32);
}

/** The stamp this request was answered as, or the neutral value when no actor was ever resolved for it. */
export function answeredAsFor(req: Request): string {
  return answeredAs.get(req) ?? ANSWERED_AS_UNRESOLVED;
}

/** The actor for this request. The first resolution of a request is the one its stamp records. */
export function resolveActor(db: DB, req: Request): Actor {
  const actor = actorFor(db, req);
  if (!answeredAs.has(req)) answeredAs.set(req, stampOf(actor));
  return actor;
}

function actorFor(db: DB, req: Request): Actor {
  const auth = req.headers.get('authorization');
  if (auth?.startsWith('Bearer ')) {
    const hash = sha256(auth.slice(7).trim());
    const row = db
      .query<
        {
          id: string;
          name: string;
          scopes: string;
          user_id: string | null;
          revoked_at: string | null;
        },
        [string]
      >('SELECT id, name, scopes, user_id, revoked_at FROM agent_tokens WHERE token_hash = ?')
      .get(hash);
    if (!row || row.revoked_at) throw unauthorized('unknown token');
    const user = row.user_id ? getUser(db, row.user_id) : null;
    if (row.user_id && (!user || user.disabled_at)) throw unauthorized('unknown token');
    db.query('UPDATE agent_tokens SET last_used_at = ? WHERE id = ?').run(now(), row.id);
    // A bound token can never outlive its person's own access: scopes are
    // capped by what the person could reach on THIS request, so a demotion
    // to guest (or a revoked grant) silences the agent the same moment it
    // silences the person. Mint-time refusal alone cannot promise that.
    let scopes = row.scopes.split(/\s+/).filter(Boolean);
    if (user) {
      const personScopes = scopesForUser(db, user);
      if (!personScopes.includes('*')) {
        scopes = scopes.filter((scope) => personScopes.includes(scope));
      }
    }
    return {
      kind: 'agent',
      id: row.id,
      name: row.name,
      scopes,
      user_id: row.user_id,
    };
  }

  const sessionId = sessionIdFor(req);
  if (sessionId) {
    const row = db
      .query<{ user_id: string; expires_at: string; acting_as: string | null }, [string]>(
        'SELECT user_id, expires_at, acting_as FROM sessions WHERE id = ?',
      )
      .get(sessionId);
    if (row && row.expires_at > now()) {
      const user = getUser(db, row.user_id);
      if (user && !user.disabled_at) {
        if (row.acting_as) {
          const target = getUser(db, row.acting_as);
          if (user.role === 'admin' && target && !target.disabled_at && target.role !== 'admin') {
            return {
              kind: 'user',
              user: target,
              scopes: scopesForUser(db, target),
              via: { id: user.id, name: user.name },
            };
          }
          db.query('UPDATE sessions SET acting_as = NULL WHERE id = ?').run(sessionId);
        }
        return { kind: 'user', user, scopes: scopesForUser(db, user) };
      }
    }
  }

  return { kind: 'anon', scopes: [] };
}

// ── login ────────────────────────────────────────────────────────────────────

function failuresSince(db: DB, column: 'user_id' | 'ip', value: string): number {
  const since = new Date(Date.now() - WINDOW_MIN * 60_000).toISOString();
  const row = db
    .query<{ n: number }, [string, string]>(
      `SELECT COUNT(*) AS n FROM login_attempts WHERE ${column} = ? AND ok = 0 AND at > ?`,
    )
    .get(value, since);
  return row?.n ?? 0;
}

/** Whether this person is currently stopped by either identity or address budget. */
export function isLocked(db: DB, user: User): boolean {
  if (failuresSince(db, 'user_id', user.id) >= MAX_FAILS_PER_USER) return true;
  const since = new Date(Date.now() - WINDOW_MIN * 60_000).toISOString();
  const ips = db
    .query<{ ip: string }, [string, string]>(
      `SELECT DISTINCT ip
         FROM login_attempts
        WHERE user_id = ? AND ip IS NOT NULL AND at > ?`,
    )
    .all(user.id, since);
  return ips.some(({ ip }) => failuresSince(db, 'ip', ip) >= MAX_FAILS_PER_IP);
}

/**
 * Clear both lockout budgets in one transaction: this person's rows, plus all
 * rows from every address they have used. One shared iPad unlocks in one press.
 */
export function clearLockout(db: DB, userId: string): void {
  const user = getUser(db, userId);
  if (!user) throw notFound('no such person');
  const ips = db
    .query<{ ip: string }, [string]>(
      'SELECT DISTINCT ip FROM login_attempts WHERE user_id = ? AND ip IS NOT NULL',
    )
    .all(userId)
    .map(({ ip }) => ip);

  db.transaction(() => {
    db.query('DELETE FROM login_attempts WHERE user_id = ?').run(userId);
    for (const ip of ips) db.query('DELETE FROM login_attempts WHERE ip = ?').run(ip);
  })();
}

function recordAttempt(db: DB, userId: string | null, ip: string, ok: boolean): number {
  const result = db.query(
    'INSERT INTO login_attempts (user_id, ip, ok, at) VALUES (?, ?, ?, ?)',
  ).run(
    userId,
    ip,
    ok ? 1 : 0,
    now(),
  );
  return Number(result.lastInsertRowid);
}

/**
 * Reserve one failure before either identity handling or password verification
 * yields the event loop. Unknown usernames spend the address budget without
 * gaining an identity budget; known users spend both.
 */
function reserveAttempt(db: DB, user: User | null, ip: string): number {
  return db.transaction(() => {
    if (failuresSince(db, 'ip', ip) >= MAX_FAILS_PER_IP) {
      throw tooMany('too many tries from this device — wait a few minutes');
    }
    if (user && failuresSince(db, 'user_id', user.id) >= MAX_FAILS_PER_USER) {
      throw tooMany(`too many tries — ${user.name} is locked out for a few minutes`);
    }
    return recordAttempt(db, user?.id ?? null, ip, false);
  })();
}

function markAttemptSucceeded(db: DB, attemptId: number): void {
  db.query('UPDATE login_attempts SET ok = 1 WHERE id = ?').run(attemptId);
}

export type LoginResult = { user: User; cookie: string };

/**
 * Verify a secret and open a session.
 *
 * A 429 blocks password verification once either applicable failure budget is
 * spent.
 */
export async function login(
  db: DB,
  username: string,
  secret: string,
  ip: string,
  userAgent: string | null,
  secure = false,
): Promise<LoginResult> {
  const user = getUserByUsername(db, username);
  const attemptId = reserveAttempt(db, user, ip);
  // An unknown user consumes the shared address budget and cannot bypass IP
  // throttling.
  if (!user) {
    throw unauthorized('that did not work');
  }

  if (user.disabled_at) throw unauthorized('that did not work');

  const ok = user.secret_hash ? await Bun.password.verify(secret, user.secret_hash) : false;
  if (!ok) throw unauthorized('that did not work');
  markAttemptSucceeded(db, attemptId);

  const raw = rid('sid') + crypto.randomUUID().replaceAll('-', '');
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  db.query(
    'INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)',
  ).run(sha256(raw), user.id, now(), expires, userAgent);

  // The trusted entrypoint tells us when TLS terminated at the tunnel. LAN HTTP
  // keeps working, while proxied HTTPS receives a browser-enforced Secure cookie.
  const cookie = sessionHeader(raw, secure, SESSION_DAYS * 86_400);
  return { user, cookie };
}

/** Invalidate server-side, then tell the browser to drop it. */
export function logout(db: DB, req: Request, secure = false): string[] {
  const sessionId = sessionIdFor(req);
  if (sessionId) db.query('DELETE FROM sessions WHERE id = ?').run(sessionId);
  return [...legacySessionClears(req, secure), sessionHeader('', true, 0)];
}

export type SessionRow = {
  id: string;
  name: string;
  user_agent: string | null;
  created_at: string;
  expires_at: string;
};

export function listSessions(db: DB): SessionRow[] {
  return db
    // guests: Keeper-only route: administrative records and identity management
    .query<SessionRow, [string]>(
      `SELECT s.id, u.name, s.user_agent, s.created_at, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.expires_at > ?
        ORDER BY s.created_at DESC, s.id`,
    )
    .all(now());
}

export function endSession(db: DB, sessionId: string): boolean {
  return db.query('DELETE FROM sessions WHERE id = ?').run(sessionId).changes > 0;
}

/** Disable/enable a person; disabling also kills every open session atomically. */
export function setDisabled(db: DB, userId: string, disabled: boolean): User {
  const user = getUser(db, userId);
  if (!user) throw notFound('no such person');

  db.transaction(() => {
    db.query('UPDATE users SET disabled_at = ? WHERE id = ?').run(
      disabled ? now() : null,
      userId,
    );
    if (disabled) db.query('DELETE FROM sessions WHERE user_id = ?').run(userId);
  })();
  return getUser(db, userId)!;
}

export type TokenRow = {
  id: string;
  name: string;
  scopes: string[];
  user_id: string | null;
  user_name: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

export function listTokens(db: DB): TokenRow[] {
  return db
    // guests: Keeper-only route: administrative records and identity management
    .query<Omit<TokenRow, 'scopes'> & { scopes: string }, []>(
      `SELECT t.id, t.name, t.scopes, t.user_id, u.name AS user_name,
              t.created_at, t.last_used_at, t.revoked_at
         FROM agent_tokens t
         LEFT JOIN users u ON u.id = t.user_id
        ORDER BY t.created_at DESC, t.id`,
    )
    .all()
    .map((row) => ({ ...row, scopes: row.scopes.split(/\s+/).filter(Boolean) }));
}

export function mintToken(
  db: DB,
  nameInput: string,
  scopesInput: string[],
  userIdInput?: unknown,
): {
  id: string;
  token: string;
  name: string;
  scopes: string[];
  user_id: string | null;
} {
  const name = requiredText(nameInput, 'name');
  if (!Array.isArray(scopesInput)) throw badRequest('scopes must be a list');
  if (!scopesInput.length) throw badRequest('choose at least one scope');

  const scopes = [...new Set(scopesInput)];
  const allowed = mintableScopes();
  for (const scope of scopes) {
    if (typeof scope !== 'string' || !allowed.includes(scope)) {
      throw badRequest(`scope ${String(scope)} cannot be minted`);
    }
  }

  let userId: string | null = null;
  let bound: User | null = null;
  if (userIdInput !== undefined && userIdInput !== null && userIdInput !== '') {
    if (typeof userIdInput !== 'string') throw badRequest('choose a person for this token');
    const user = getUser(db, userIdInput);
    if (!user || user.disabled_at) {
      throw badRequest('choose an active family member for this token');
    }
    userId = user.id;
    bound = user;
  }

  // A guest may hold a token (2026-11-02: Pat, the house's voice agent,
  // is a guest so she never reads as a family member). It can be minted only
  // with scopes the guest holds TODAY, for the same reason a keeper scope is
  // refused on a member below: a token armed with a room the guest was never
  // granted would wake silently the day somebody grants it. `resolveActor`
  // still caps the token by the guest's live grants on every request; this is
  // the mint-time lock beside it.
  if (bound && bound.role === 'guest') {
    const own = scopesForUser(db, bound);
    const beyond = scopes.find((scope) => !own.includes(scope));
    if (beyond !== undefined) {
      throw badRequest(`a guest's token carries only that guest's own rooms, and ${beyond} is not one`);
    }
  }

  // ISC-528. A keeper-by-proxy scope is a lane through a grown-up gate, so it
  // may only be handed to a token that acts FOR a grown-up. `keeperByProxy`
  // re-reads the role on every request regardless, which is where the lane is
  // actually enforced — this is the second lock, and it closes a different
  // hazard: without it a token can be ARMED MONTHS EARLY. Minted against a
  // member today, it would wake silently the moment that person is promoted,
  // with nothing in the log or on the desk saying which tokens just came alive.
  // Read live, like the gate: a promotion makes the same mint succeed.
  if (scopes.some(scope => PARENTS_ONLY_MODULES.has(scope.split(':')[0]!)) && (!bound || bound.role !== 'admin')) {
    throw badRequest('parents-only scopes need a token bound to an enabled Keeper');
  }
  const keeperAsked = scopes.filter((scope) => KEEPER_SCOPES.includes(scope));
  if (keeperAsked.length && (!bound || bound.role !== 'admin')) {
    throw badRequest(`the ${keeperAsked[0]} scope needs a token bound to a Keeper`);
  }

  const token =
    'bt_' +
    (
      crypto.randomUUID().replaceAll('-', '') +
      crypto.randomUUID().replaceAll('-', '')
    ).slice(0, 48);
  const id = rid('agent');
  db.query(
    `INSERT INTO agent_tokens
       (id, name, token_hash, scopes, created_at, last_used_at, revoked_at, user_id)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).run(id, name, sha256(token), scopes.join(' '), now(), userId);
  return { id, token, name, scopes, user_id: userId };
}

export function revokeToken(db: DB, id: string): boolean {
  return db
    .query('UPDATE agent_tokens SET revoked_at = ? WHERE id = ?')
    .run(now(), id).changes > 0;
}

export async function hashSecret(secret: string): Promise<string> {
  return Bun.password.hash(secret);
}

export function assertPassword(secret: unknown): asserts secret is string {
  if (typeof secret !== 'string' || secret.length < 8) {
    throw badRequest('a password needs at least 8 characters');
  }
}

export async function setSecret(db: DB, userId: string, secret: string): Promise<void> {
  assertPassword(secret);
  const hash = await hashSecret(secret);
  db.query('UPDATE users SET secret_hash = ? WHERE id = ?').run(hash, userId);
}
