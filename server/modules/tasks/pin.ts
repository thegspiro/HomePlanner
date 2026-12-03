import type { DB } from '../../db.ts';
import type { Actor } from '../../auth.ts';
import { getUser } from '../../actor.ts';
import { badRequest, forbidden, HttpError } from '../../lib/http.ts';
import { sha256 } from '../../lib/ids.ts';
import { family, person } from './model.ts';
const IDLE_MS = 60000;
const pinWrites = new WeakMap<DB,Promise<void>>();
/** Serialise the async uniqueness check with publication in this server. */
export async function setPin(db: DB, user: string, pin: unknown, authorize: () => void = () => { }): Promise<void> {
  const pending=pinWrites.get(db)??Promise.resolve();
  const work=pending.catch(()=>{}).then(()=>writePin(db,user,pin,authorize));
  pinWrites.set(db,work);
  try{await work;}finally{if(pinWrites.get(db)===work)pinWrites.delete(db);}
}
async function writePin(db: DB, user: string, pin: unknown, authorize: () => void): Promise<void> {
  person(db, user);
  if (typeof pin !== 'string' || !/^\d{4}$/.test(pin))
    throw badRequest('a PIN is four digits');
  const hash = await Bun.password.hash(pin);
  // A child PIN can never accidentally acquire a parent's authority.
  for (const p of family(db).filter(p => p.id !== user)) {
    const existing = db.query<{
      pin_hash: string;
    }, [
      string
    ]>('SELECT pin_hash FROM tasks_pins WHERE user_id=?').get(p.id)?.pin_hash;
    if (existing && await Bun.password.verify(pin, existing))
      throw badRequest('choose a different PIN for each person');
  }
  db.transaction(() => {
    authorize();
    person(db,user);
    db.query('INSERT INTO tasks_pins(user_id,pin_hash) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET pin_hash=excluded.pin_hash').run(user, hash);
    db.query('DELETE FROM tasks_wall_sessions WHERE user_id=? OR by_person=?').run(user, user);
    db.query('DELETE FROM tasks_pin_attempts WHERE user_id=?').run(user);
  }).immediate();
}
export async function openWall(db: DB, user: string, pin: unknown) {
  person(db, user);
  const candidates = family(db).filter(p => p.id === user || p.role === 'admin');
  // Every candidate PIN has its own budget, shared across all target lists.
  const waiting = () => {
    const until = Math.max(0,...candidates.map(p => db.query<{wait_until:number},[string]>('SELECT wait_until FROM tasks_pin_attempts WHERE user_id=?').get(p.id)?.wait_until??0));
    return until > Date.now() ? {state:'wait' as const,wait_seconds:Math.ceil((until-Date.now())/1000)} : null;
  };
  const wait = waiting();
  if (wait) return wait;
  if (typeof pin !== 'string' || !/^\d{4}$/.test(pin))
    throw badRequest('a PIN is four digits');
  let by: string | null = null;
  for (const p of candidates) {
    const hash = db.query<{
      pin_hash: string;
    }, [
      string
    ]>('SELECT pin_hash FROM tasks_pins WHERE user_id=?').get(p.id)?.pin_hash;
    if (hash && await Bun.password.verify(pin, hash)) {
      if (db.query<{
        pin_hash: string;
      }, [
        string
      ]>('SELECT pin_hash FROM tasks_pins WHERE user_id=?').get(p.id)?.pin_hash !== hash)
        continue;
      if (p.id !== user && getUser(db, p.id)?.role !== 'admin')
        continue;
      by = p.id;
      break;
    }
  }
  // Attempts admitted before an async password check still obey a wait that
  // another completed attempt has since imposed.
  const currentWait=waiting();
  if(currentWait)return currentWait;
  if (!by) {
    let blocked=false;
    db.transaction(()=>{
      for(const candidate of candidates){
        const failures=(db.query<{failures:number},[string]>('SELECT failures FROM tasks_pin_attempts WHERE user_id=?').get(candidate.id)?.failures??0)+1;
        const limit=failures>=3;blocked ||= limit;
        db.query('INSERT INTO tasks_pin_attempts(user_id,failures,wait_until) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET failures=excluded.failures,wait_until=excluded.wait_until').run(candidate.id,limit?0:failures,limit?Date.now()+10000:0);
      }
    }).immediate();
    return { state: blocked ? 'wait' as const : 'wrong_pin' as const, wait_seconds: blocked ? 10 : 0 };
  }
  person(db, user);
  person(db, by);
  const token = crypto.randomUUID() + crypto.randomUUID(), parent = getUser(db, by)?.role === 'admin';
  db.transaction(() => {
    db.query('DELETE FROM tasks_wall_sessions WHERE expires_at<=?').run(Date.now());
    // A known child PIN must not clear a parent's accumulated failed guesses.
    db.query('DELETE FROM tasks_pin_attempts WHERE user_id=?').run(by);
    db.query('INSERT INTO tasks_wall_sessions(token_hash,user_id,by_person,parent,expires_at) VALUES (?,?,?,?,?)').run(sha256(token), user, by, Number(parent), Date.now() + IDLE_MS);
  }).immediate();
  return { state: 'open' as const, wall_session: token, expires_in: 60, parent, user_id: user };
}
export function wallActor(db: DB, req: Request): {
  actor: Actor;
  user: string;
  parent: boolean;
} {
  const token = req.headers.get('x-burrow-wall-session');
  if (!token || token.length > 200)
    throw forbidden('open your list with your PIN');
  const hash = sha256(token);
  const row = db.query<{
    user_id: string;
    by_person: string;
    parent: number;
    expires_at: number;
  }, [
    string
  ]>('SELECT * FROM tasks_wall_sessions WHERE token_hash=?').get(hash);
  if (!row || row.expires_at <= Date.now())
    throw new HttpError(403, 'open your list with your PIN');
  const actor = getUser(db, row.by_person), target = getUser(db, row.user_id);
  if (!actor || actor.disabled_at || actor.role === 'guest' || !target || target.disabled_at || target.role === 'guest' || (row.parent && actor.role !== 'admin'))
    throw forbidden('open your list again');
  if (req.method !== 'GET' && req.method !== 'HEAD')
    db.query('UPDATE tasks_wall_sessions SET expires_at=? WHERE token_hash=?').run(Date.now() + IDLE_MS, hash);
  return { actor: { kind: 'user', user: actor, scopes: [] }, user: row.user_id, parent: !!row.parent };
}
