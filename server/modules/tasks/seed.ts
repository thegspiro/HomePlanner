import type { DB } from '../../db.ts';
import { family, saveTask, todayKey, type Task } from './model.ts';
import { pictureFor } from '../../../shared/tasks-pictures.ts';
import { instantOf, shiftDay } from '../calendar/time.ts';
import { isDemoMode } from '../../demo/index.ts';
import { readFamilyConfig } from '../../seed.ts';
import { anyKoin } from './koin-restore.ts';

export const ZONES: readonly [string, readonly string[]][] = readFamilyConfig().zones;

const STARTER_BALANCES = [12, 18, 9, 15] as const;

function shopPictureFor(name: string): string {
  if (/movie|popcorn|film/i.test(name)) return 'popcorn';
  if (/late|stay up|bedtime|moon/i.test(name)) return 'moon';
  if (/ice cream|cone|sundae/i.test(name)) return 'ice-cream';
  if (/pizza/i.test(name)) return 'pizza';
  if (/game|dice/i.test(name)) return 'dice';
  if (/paint|art/i.test(name)) return 'paint';
  if (/fort/i.test(name)) return 'fort';
  if (/camp/i.test(name)) return 'campfire';
  if (/park|kite/i.test(name)) return 'kite';
  if (/treat|cupcake/i.test(name)) return 'cupcake';
  return 'gift';
}

function habitIdFor(name: string, index: number): string {
  if (/bed/i.test(name)) return 'task_seed_bed';
  if (/teeth/i.test(name)) return 'task_seed_teeth';
  if (/read/i.test(name)) return 'task_seed_read';
  return `task_seed_habit_${index}`;
}

/** A new empty schema waits for the family bootstrap; an existing family seeds on migration. */
export function seedTasks(db: DB): void {
  if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks_meta'").get() === null)
    return;
  if (db.query("SELECT 1 FROM tasks_meta WHERE key='seeded'").get())
    return;
  const config = readFamilyConfig();
  const people = family(db);
  const kids = config.members.filter((m) => m.role === 'member');
  const ids = new Map(people.map((p) => [p.name, p.id]));
  if (kids.some((k) => !ids.has(k.name)))
    return;

  const demo = isDemoMode();
  const hasPins = demo && db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks_pins'").get() !== null;
  const pinHashes = new Map<string, string>();
  if (hasPins) {
    for (const member of config.members) {
      const uid = ids.get(member.name);
      if (uid && member.pin && /^\d{4}$/.test(member.pin)) {
        pinHashes.set(uid, Bun.password.hashSync(member.pin));
      }
    }
  }

  db.transaction(() => {
    if (db.query("SELECT 1 FROM tasks_meta WHERE key='seeded'").get())
      return;
    // A seed records its family day, not a millisecond within the migration.
    // Independent restores of the same legacy export must produce equal rows.
    const day = todayKey();
    const anchor = shiftDay(day, -7);
    const created_at = new Date(instantOf(anchor)).toISOString();
    const add = (id: string, name: string, who: string[], parts: number, habit: boolean, worth: number | null) => {
      const task: Task = {
        id,
        name,
        picture: pictureFor(name),
        who,
        parts,
        habit,
        rule: { freq: 'daily', interval: 1 },
        anchor,
        mode: 'each',
        steps: [],
        worth: demo ? worth : null,
        turn_anchor: anchor,
        turn_offset: 0,
        archived_at: null,
        created_at,
      };
      saveTask(db, task, anchor);
    };
    config.zones.forEach(([room, owners], i) =>
      add(`task_seed_zone_${i}`, `${room} zone`, owners.map((n) => ids.get(n)!).filter(Boolean), 5, false, 3),
    );
    const allKids = kids.map((k) => ids.get(k.name)!);
    config.habits.forEach(([name, rawParts, worth], i) => {
      const parts = rawParts === 2 && /teeth/i.test(name) ? 5 : rawParts;
      add(habitIdFor(name, i), name, allKids, parts, true, worth ?? null);
    });
    for (const p of people) {
      const cfgMember = config.members.find((m) => m.name === p.name);
      const readAloud = p.role === 'member' && cfgMember?.deck === false ? 1 : 0;
      db.query('INSERT OR IGNORE INTO tasks_people(user_id,read_aloud) VALUES (?,?)').run(p.id, readAloud);
    }
    for (const [uid, hash] of pinHashes) {
      db.query('INSERT OR IGNORE INTO tasks_pins(user_id,pin_hash) VALUES (?,?)').run(uid, hash);
    }

    const hasKoin = demo && db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks_koin'").get() !== null;
    const parentId = people.find((p) => p.role === 'admin')?.id ?? people[0]?.id;
    if (hasKoin && parentId && !anyKoin(db)) {
      const earningKids = kids.filter((k) => k.earnsKoin !== false);
      for (const kid of earningKids) {
        const uid = ids.get(kid.name)!;
        db.query('INSERT OR IGNORE INTO tasks_koin_people(user_id,earns,set_by,set_at) VALUES (?,1,?,?)')
          .run(uid, parentId, created_at);
      }
      config.shop.forEach(([itemName, price], i) => {
        db.query('INSERT OR IGNORE INTO tasks_koin_items(id,name,picture,price,archived_at,created_at,updated_at) VALUES (?,?,?,?,NULL,?,?)')
          .run(`item_seed_${i}`, itemName, shopPictureFor(itemName), price, created_at, created_at);
      });
      // Seed starter earn rows on past days so each kid has a ready balance right out of the box.
      earningKids.forEach((kid, idx) => {
        const uid = ids.get(kid.name)!;
        const target = STARTER_BALANCES[idx % STARTER_BALANCES.length]!;
        const zoneIdx = config.zones.findIndex(([, owners]) => owners.includes(kid.name));
        const taskId = zoneIdx >= 0 ? `task_seed_zone_${zoneIdx}` : 'task_seed_bed';
        const vRow = db.query<{ seq: number; worth: number | null }, [string]>(
          'SELECT v.seq, t.worth FROM tasks_versions v JOIN tasks_tasks t ON t.id = v.task_id WHERE v.task_id = ? ORDER BY v.seq DESC LIMIT 1',
        ).get(taskId);
        if (!vRow) return;
        const pay = vRow.worth && vRow.worth > 0 ? vRow.worth : 3;
        const count = Math.max(1, Math.round(target / pay));
        let remaining = target;
        for (let d = count; d >= 1 && remaining > 0; d--) {
          const earnDay = shiftDay(day, -d);
          const amount = d === 1 ? remaining : Math.min(pay, remaining);
          remaining -= amount;
          const ev = db.query(
            `INSERT INTO tasks_events(task_id,version_seq,user_id,day,part,kind,step_id,done,note,by_person,actor,at)
             VALUES (?,?,?,?,'morning','mark',NULL,1,NULL,?,?,?)`,
          ).run(taskId, vRow.seq, uid, earnDay, uid, `user:${uid}`, created_at);
          const eventSeq = Number(ev.lastInsertRowid);
          db.query(
            `INSERT INTO tasks_koin(user_id,kind,amount,task_id,day,part,round,event_seq,item_id,item_name,request_key,decides,reason,by_person,actor,via,at)
             VALUES (?,'earn',?,?,?,'morning',0,?,NULL,NULL,NULL,NULL,NULL,?,?,'wall',?)`,
          ).run(uid, amount, taskId, earnDay, eventSeq, uid, `user:${uid}`, created_at);
        }
      });
    }

    db.query("INSERT INTO tasks_meta(key,value) VALUES ('seeded','1')").run();
  }).immediate();
}
