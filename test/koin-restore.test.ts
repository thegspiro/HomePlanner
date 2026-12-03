// Burrow Koin is exported as tasks/koin.json and restored through the Tasks module's
// own restore (run ISA wall-kit F9: ISC-86, ISC-151). Task names
// and reasons are made up.
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanupTasks, house } from './fixtures/tasks.ts';
import { koinHouse, koinLedger } from './fixtures/koin.ts';
import { userId } from '../server/seed.ts';
import { exportTasks, restoreTasks } from '../server/modules/tasks/restore.ts';
import { KOIN_EXPORT_PATH } from '../server/modules/tasks/koin-restore.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import type { DB } from '../server/db.ts';
import type { ExportFile } from '../server/module.ts';

afterEach(cleanupTasks);

const TABLES = ['tasks_koin', 'tasks_koin_people', 'tasks_koin_items'] as const;
const all = (db: DB) => Object.fromEntries(TABLES.map((t) => [t, db.query(`SELECT * FROM ${t} ORDER BY 1`).all()]));
const restore = (db: DB, files: ExportFile[]) => restoreTasks(db, files, peopleInDb(db), new TextNormalization());

const filled = koinLedger;

describe('export and restore', () => {
  test('every Koin row, person and item comes back exactly, and a second export is byte for byte the first', async () => {
    const { h } = await filled();
    const before = all(h.db);
    expect((before.tasks_koin as unknown[]).length).toBeGreaterThanOrEqual(10);
    expect(new Set((before.tasks_koin as { kind: string }[]).map((r) => r.kind))).toEqual(new Set(['earn', 'take_back', 'give', 'take', 'hold', 'refund', 'spend']));
    const files = exportTasks(h.db);
    const koin = files.find((f) => f.path === KOIN_EXPORT_PATH)!;
    expect(Object.keys(JSON.parse(koin.content!))).toEqual(['people', 'items', 'ledger']);
    // People travel by name, never by id, and no balance is written.
    expect(koin.content).not.toContain(userId('Nora'));
    expect(koin.content).toContain('person:Sam');
    expect(koin.content).not.toMatch(/"balance"|"total"/);
    expect(files.find((f) => f.path === 'tasks/list.md')!.content).not.toMatch(/koin/i);
    const target = house().app.db;
    restore(target, files);
    expect(all(target)).toEqual(before);
    expect(exportTasks(target)).toEqual(files);
  });

  test('a house that never used Burrow Koin exports no Koin file, as before', () => {
    const { app } = house();
    expect(exportTasks(app.db).map((f) => f.path)).not.toContain(KOIN_EXPORT_PATH);
  });

  test('a restore refuses a Burrow that already holds Koin rows, since a ledger row is never deleted', async () => {
    const { h } = await filled();
    const files = exportTasks(h.db);
    expect(() => restore(h.db, files)).toThrow('kept forever');
    const target = house().app.db;
    target.query("INSERT INTO tasks_koin_people(user_id,earns,set_by,set_at) VALUES (?,1,?,?)").run(userId('Eli'), userId('Sam'), new Date().toISOString());
    expect(() => restore(target, files)).toThrow('kept forever');
  });

  test('a restored row is judged again by the ledger\'s checks: a missing reason, a fraction or an earn out of order fails the restore', async () => {
    const { h } = await filled();
    const files = exportTasks(h.db);
    const edited = (change: (data: any) => void) => files.map((f) => {
      if (f.path !== KOIN_EXPORT_PATH) return f;
      const data = JSON.parse(f.content!); change(data);
      return { ...f, content: JSON.stringify(data) };
    });
    const cases: [string, (data: any) => void][] = [
      ['a give with no reason', (d) => { d.ledger.find((r: any) => r.kind === 'give').reason = null; }],
      ['a fraction', (d) => { d.ledger.find((r: any) => r.kind === 'give').amount = 4.5; }],
      ['an earn with no take-back before it', (d) => { d.ledger = d.ledger.filter((r: any) => r.kind !== 'take_back'); }],
      ['a give written as from the wall', (d) => { d.ledger.find((r: any) => r.kind === 'give').via = 'wall'; }],
      ['an unknown key', (d) => { d.ledger[0].balance = 1; }],
      ['rows out of order', (d) => { d.ledger.reverse(); }],
      ['a person nobody knows', (d) => { d.ledger[0].user_id = 'A Made-up Stranger'; }],
    ];
    for (const [what, change] of cases) {
      const target = house().app.db;
      expect(() => restore(target, edited(change)), what).toThrow(KOIN_EXPORT_PATH);
      // The restore is one transaction: nothing of it stays behind.
      expect(target.query('SELECT COUNT(*) AS n FROM tasks_koin').get(), what).toEqual({ n: 0 });
    }
  });

  test('an older export, with no Koin file and a task holding a fraction or more than 500, still restores and pays nothing until set again', async () => {
    const { h, id } = await filled();
    const files = exportTasks(h.db).filter((f) => f.path !== KOIN_EXPORT_PATH).map((f) => {
      if (f.path !== 'tasks/tasks.json' && f.path !== 'tasks/versions.json') return f;
      const rows = JSON.parse(f.content!);
      for (const row of rows) {
        const task = row.definition ?? row;
        if (task.id === id) task.worth = 0.5;
        if (task.id === 'task_seed_bed') task.worth = 600;
      }
      return { ...f, content: JSON.stringify(rows, null, 2) + '\n' };
    });
    const target = koinHouse();
    restore(target.db, files);
    expect(target.db.query<{ worth: number }, [string]>('SELECT worth FROM tasks_tasks WHERE id=?').get(id)!.worth).toBe(0.5);
    expect(target.db.query('SELECT COUNT(*) AS n FROM tasks_koin').get()).toEqual({ n: 0 });
    target.switchOn('Nora');
    await target.tick('Nora', 'task_seed_bed', true, 'morning');
    expect(target.rows('Nora')).toEqual([]);
    const family = await (await target.call('Sam', '/api/m/tasks/koin/family')).json() as any;
    expect(family.tasks.filter((t: any) => t.needs_setting).map((t: any) => t.id).sort()).toEqual([id, 'task_seed_bed'].sort());
    expect(family.tasks.find((t: any) => t.id === id).pays).toBeNull();
  });
});
