import type { DB } from '../../db.ts';
import type { ExportFile, RestorePeople } from '../../module.ts';
import { TextNormalization } from '../../lib/text.ts';
import { exactKeys, jsonRows, validIso } from '../../lib/restore.ts';
import { validateRule, validTaskDay, ruleWords } from '../../../shared/tasks-words.ts';
import { tasksIn, type Task } from './model.ts';
import { seedTasks } from './seed.ts';
import { exportZone, restoreZone, ZONE_EXPORT_PATH } from './zone.ts';
import { anyKoin, exportKoin, KOIN_EXPORT_PATH, restoreKoin } from './koin-restore.ts';
import { clearVikunja, exportVikunja, restoreVikunja, VIKUNJA_EXPORT_PATH } from './vikunja/connection.ts';
const TASK_KEYS = ['id', 'name', 'picture', 'parts', 'rule', 'anchor', 'mode', 'who', 'steps', 'habit', 'worth', 'turn_anchor', 'turn_offset', 'archived_at', 'created_at'];
const FILES = ['tasks/tasks.json', 'tasks/versions.json', 'tasks/ledger.json', 'tasks/pardons.json', 'tasks/people.json', 'tasks/state.json', 'tasks/list.md'];
/**
 * Every Tasks file is read inside one read transaction, so the nightly export (a separate
 * process) never writes a Burrow Koin row that names a tick its own history file lacks.
 */
export function exportTasks(db: DB, text = new TextNormalization()): ExportFile[] {
  return db.transaction(() => exportTasksAtOnce(db, text))();
}
function exportTasksAtOnce(db: DB, text: TextNormalization): ExportFile[] {
  // guests: export/restore/migration: family data, people preserved by display name.
  const people = new Map(db.query<{
    id: string;
    name: string;
  }, [
  ]>('SELECT id,name FROM users').all().map(p => [p.id, text.line(p.name, `users:${p.id}:name`)]));
  const name = (id: string) => { const n = people.get(id); if (!n)
    throw new Error(`tasks: missing person ${id}`); return n; };
  // Assignments can outlive a deleted account even when it never made a mark.
  // Keep that roster slot explicitly; never discard it or invent a person.
  const task = (t: Task) => ({ ...t, who: t.who.map(id => people.has(id) ? name(id) : { former_id: id }) });
  const rows = tasksIn(db);
  const files: ExportFile[] = [];
  const json = (path: string, data: unknown) => files.push({ path: `tasks/${path}.json`, content: JSON.stringify(data, null, 2) + '\n' });
  json('tasks', rows.map(task));
  json('versions', db.query<{
    seq: number;
    task_id: string;
    day: string;
    definition: string;
  }, [
  ]>('SELECT * FROM tasks_versions ORDER BY seq').all().map(r => ({ ...r, definition: task(JSON.parse(r.definition)) })));
  json('ledger', db.query<Record<string, unknown>, [
  ]>('SELECT * FROM tasks_events ORDER BY seq').all().map(r => ({ ...r, user_id: name(String(r.user_id)), by_person: name(String(r.by_person)), actor: String(r.actor).startsWith('user:') ? `person:${name(String(r.actor).slice(5))}` : r.actor })));
  json('pardons', db.query<Record<string, unknown>, [
  ]>('SELECT * FROM tasks_pardons ORDER BY task_id,user_id,day').all().map(r => ({ ...r, user_id: name(String(r.user_id)), by_person: name(String(r.by_person)) })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  json('people', db.query<{
    user_id: string;
    read_aloud: number;
  }, [
  ]>('SELECT * FROM tasks_people').all().map(r => ({ ...r, user_id: name(r.user_id) })).sort((a, b) => a.user_id.localeCompare(b.user_id)));
  json('state', db.query<{
    key: string;
    value: string;
  }, [
  ]>('SELECT * FROM tasks_meta ORDER BY key').all());
  // Zone Mode's sessions, roll calls, moments and settings (Phase 48): present once used.
  const zone = exportZone(db, name);
  if (zone) files.push(zone);
  // Burrow Koin (wall beats F9): present once anything Koin exists. No balance is written in list.md.
  const koin = exportKoin(db, name);
  if (koin) files.push(koin);
  // Each adult's Vikunja connection, never its token: present once anyone has one.
  const vikunja = exportVikunja(db, name);
  if (vikunja) files.push(vikunja);
  files.push({ path: 'tasks/list.md', content: '# Tasks\n\nThe JSON files hold the complete dated record, including corrections. PINs and wall logins are deliberately absent.\n\n' + rows.map(t => `- ${text.line(t.name, `tasks:${t.id}:name`)} · ${ruleWords(t.rule)} · ${t.who.map(id=>people.get(id)??`Former family member (${id})`).join(', ') || 'unassigned'}${t.archived_at ? ' · archived' : ''}\n`).join('') });
  return files;
}
export function restoreTasks(db: DB, files: readonly ExportFile[], people: RestorePeople, _text: TextNormalization): void {
  if (!files.length) {
    seedTasks(db);
    return;
  }
  // The Zone Mode file is optional: exports from before Phase 48, or from a house that never ran it, have none.
  const zoneFile = files.find(f => f.path === ZONE_EXPORT_PATH);
  if (zoneFile && typeof zoneFile.content !== 'string')
    throw new Error(`${ZONE_EXPORT_PATH}: not a plain file`);
  // Burrow Koin's file is optional too: exports from before it, or from a house that never used it, have none.
  const koinFile = files.find(f => f.path === KOIN_EXPORT_PATH);
  if (koinFile && typeof koinFile.content !== 'string')
    throw new Error(`${KOIN_EXPORT_PATH}: not a plain file`);
  // The Vikunja connections' file is optional too: older exports, or a house that connected none, have none.
  const vikunjaFile = files.find(f => f.path === VIKUNJA_EXPORT_PATH);
  if (vikunjaFile && typeof vikunjaFile.content !== 'string')
    throw new Error(`${VIKUNJA_EXPORT_PATH}: not a plain file`);
  if (files.length !== FILES.length + (zoneFile ? 1 : 0) + (koinFile ? 1 : 0) + (vikunjaFile ? 1 : 0) || FILES.some(p => !files.some(f => f.path === p && typeof f.content === 'string')) || new Set(files.map(f => f.path)).size !== files.length)
    throw new Error('tasks/: incomplete or unknown export files');
  // A Burrow Koin row is never deleted, so a restore starts from a Burrow that holds none.
  if (anyKoin(db))
    throw new Error('tasks/: this Burrow already holds Burrow Koin rows, which are kept forever; restore into an empty Burrow');
  const read = (path: string) => jsonRows(files.find(f => f.path === `tasks/${path}.json`)!.content!, `tasks/${path}.json must hold rows`);
  const fail = (path: string): never => { throw new Error(`tasks/${path}.json: malformed row`); };
  const user = (value: unknown, path: string): string => { const id = people.byName(value); if (!id)
    fail(path); return id!; };
  const str = (x: unknown, max = 1000): x is string => typeof x === 'string' && x.length > 0 && x.length <= max;
  function decodeTask(row: Record<string, unknown>, file: string): Task {
    if (!exactKeys(row, TASK_KEYS) || !str(row.id) || !str(row.name, 120) || !str(row.picture, 16) || !Number.isInteger(row.parts) || Number(row.parts) < 0 || Number(row.parts) > 7 || !validTaskDay(row.anchor) || !validTaskDay(row.turn_anchor) || !Number.isInteger(row.turn_offset) || Number(row.turn_offset) < 0 || !['each', 'turns'].includes(String(row.mode)) || typeof row.habit !== 'boolean' || !(row.worth === null || (typeof row.worth === 'number' && Number.isFinite(row.worth) && row.worth >= 0)) || !(row.archived_at === null || validIso(row.archived_at)) || !validIso(row.created_at) || !Array.isArray(row.who) || new Set(row.who).size !== row.who.length || !Array.isArray(row.steps) || row.steps.length > 30)
      fail(file);
    try {
      validateRule(row.rule);
    }
    catch {
      fail(file);
    }
    if ((row.rule as Task['rule']).freq === 'once' && row.habit)
      fail(file);
    const steps = (row.steps as unknown[]).map(s => { if (!s || typeof s !== 'object' || Array.isArray(s) || !exactKeys(s as Record<string, unknown>, ['id', 'name']) || !str((s as any).id) || !str((s as any).name, 120))
      fail(file); return s as Task['steps'][number]; });
    if (new Set(steps.map(s => s.id)).size !== steps.length)
      fail(file);
    const who=(row.who as unknown[]).map(p=>{
      if(p&&typeof p==='object'&&!Array.isArray(p)&&exactKeys(p as Record<string,unknown>,['former_id'])&&str((p as Record<string,unknown>).former_id)&&!people.hasId((p as Record<string,unknown>).former_id))return String((p as Record<string,unknown>).former_id);
      return user(p,file);
    });
    if(new Set(who).size!==who.length)fail(file);
    return { ...row, who, steps } as Task;
  }
  db.transaction(() => {
    // First: its pairs name the tasks deleted below.
    clearVikunja(db);
    db.exec(`DELETE FROM tasks_zone_moments; DELETE FROM tasks_zone_girls;
    DELETE FROM tasks_zone_sessions; DELETE FROM tasks_zone_settings;
    DELETE FROM tasks_events; DELETE FROM tasks_pardons;
    DELETE FROM tasks_versions; DELETE FROM tasks_tasks; DELETE FROM tasks_people;
    DELETE FROM tasks_meta; DELETE FROM tasks_wall_sessions;
    DELETE FROM tasks_pin_attempts; DELETE FROM tasks_pins;`);
    const tasks = read('tasks').map(r => decodeTask(r, 'tasks'));
    const ids = new Set(tasks.map(t => t.id));
    if (ids.size !== tasks.length)
      fail('tasks');
    for (const t of tasks)
      db.query('INSERT INTO tasks_tasks(id,name,picture,parts,rule,anchor,mode,who,steps,habit,worth,turn_anchor,turn_offset,archived_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(t.id, t.name, t.picture, t.parts, JSON.stringify(t.rule), t.anchor, t.mode, JSON.stringify(t.who), JSON.stringify(t.steps), Number(t.habit), t.worth, t.turn_anchor, t.turn_offset, t.archived_at, t.created_at);
    const seq = (r: Record<string, unknown>, f: string) => { if (!Number.isSafeInteger(r.seq) || Number(r.seq) < 1 || !ids.has(String(r.task_id)))
      fail(f); };
    for (const r of read('versions')) {
      seq(r, 'versions');
      if (!exactKeys(r, ['seq', 'task_id', 'day', 'definition']) || !validTaskDay(r.day) || !r.definition || typeof r.definition !== 'object' || Array.isArray(r.definition))
        fail('versions');
      const t = decodeTask(r.definition as Record<string, unknown>, 'versions');
      if (t.id !== r.task_id)
        fail('versions');
      db.query('INSERT INTO tasks_versions(seq,task_id,day,definition) VALUES (?,?,?,?)').run(Number(r.seq), String(r.task_id), String(r.day), JSON.stringify(t));
    }
    for (const id of ids)
      if (!db.query('SELECT 1 FROM tasks_versions WHERE task_id=?').get(id))
        fail('versions');
    for (const r of read('ledger')) {
      seq(r, 'ledger');
      if (!exactKeys(r, ['seq', 'task_id', 'version_seq', 'user_id', 'day', 'part', 'kind', 'step_id', 'done', 'note', 'by_person', 'actor', 'at']) || !Number.isSafeInteger(r.version_seq) || !db.query('SELECT 1 FROM tasks_versions WHERE seq=? AND task_id=?').get(Number(r.version_seq),String(r.task_id)) || !validTaskDay(r.day) || !['anytime', 'morning', 'afternoon', 'evening'].includes(String(r.part)) || !['mark', 'step', 'send_back'].includes(String(r.kind)) || ![0, 1].includes(Number(r.done)) || typeof r.done !== 'number' || !(r.step_id === null || str(r.step_id)) || !(r.note === null || typeof r.note === 'string' && r.note.length <= 240) || !validIso(r.at) || !str(r.actor))
        fail('ledger');
      if (r.kind === 'step' && r.step_id === null)
        fail('ledger');
      const actor = String(r.actor).startsWith('person:') ? `user:${user(String(r.actor).slice(7), 'ledger')}` : String(r.actor);
      if (!/^(user|agent):.+$/.test(actor))
        fail('ledger');
      db.query('INSERT INTO tasks_events(seq,task_id,version_seq,user_id,day,part,kind,step_id,done,note,by_person,actor,at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(Number(r.seq), String(r.task_id),Number(r.version_seq), user(r.user_id, 'ledger'), String(r.day), String(r.part), String(r.kind), r.step_id as string | null, Number(r.done), r.note as string | null, user(r.by_person, 'ledger'), actor, String(r.at));
    }
    for (const r of read('pardons')) {
      if (!exactKeys(r, ['task_id', 'user_id', 'day', 'by_person', 'at']) || !ids.has(String(r.task_id)) || !validTaskDay(r.day) || !validIso(r.at))
        fail('pardons');
      db.query('INSERT INTO tasks_pardons(task_id,user_id,day,by_person,at) VALUES (?,?,?,?,?)').run(String(r.task_id), user(r.user_id, 'pardons'), String(r.day), user(r.by_person, 'pardons'), String(r.at));
    }
    for (const r of read('people')) {
      if (!exactKeys(r, ['user_id', 'read_aloud']) || !(r.read_aloud === 0 || r.read_aloud === 1))
        fail('people');
      db.query('INSERT INTO tasks_people(user_id,read_aloud) VALUES (?,?)').run(user(r.user_id, 'people'), Number(r.read_aloud));
    }
    const state=read('state');
    if(tasks.length&&state.length!==1)fail('state');
    for (const r of state) {
      if (!exactKeys(r, ['key', 'value']) || r.key !== 'seeded' || r.value !== '1')
        fail('state');
      db.query('INSERT INTO tasks_meta(key,value) VALUES (?,?)').run(String(r.key), String(r.value));
    }
    if (zoneFile)
      restoreZone(db, zoneFile.content!, value => people.byName(value), id => people.hasId(id));
    // After the task history, so each ledger row's tick exists and the ledger's checks judge it again.
    if (koinFile)
      restoreKoin(db, koinFile.content!, value => people.byName(value) ?? null);
    if (vikunjaFile)
      restoreVikunja(db, vikunjaFile.content!, value => people.byName(value));
  }).immediate();
}
