import { afterEach, expect, test } from 'bun:test';
import { openDb } from '../server/db.ts';
import { collectExport } from '../server/export.ts';
import { allMigrations, MODULES, navigation } from '../server/modules/index.ts';
import { tasks } from '../server/modules/tasks/index.ts';
import { house, cleanupTasks } from './fixtures/tasks.ts';

afterEach(cleanupTasks);

// Gringotts ISA D8: gringotts took 11, shifting tasks to 15 and copywork to 16.
test('successor to chores-schema: tasks occupies index 6 immediately before map',()=>{
  expect(MODULES[6]).toBe(tasks);
  expect(MODULES[7]!.id).toBe('map');
  expect(MODULES.some(m=>m.id==='chores')).toBe(false);
  const {app}=house();
  expect(app.db.query("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'chores_%'").all()).toEqual([]);
  const without=MODULES.filter(m=>m.id!=='tasks');
  expect(without.length).toBe(MODULES.length-1);
  expect(navigation(without).some(n=>n.href==='/tasks')).toBe(false);
  expect(without.some(m=>m.widget===tasks.widget||m.panel===tasks.panel||m.routes===tasks.routes||m.panelApi===tasks.panelApi)).toBe(false);
  expect(collectExport(app.db).filter(f=>f.path.startsWith('tasks/'))).toHaveLength(7);
  expect(collectExport(app.db,without).some(f=>f.path.startsWith('tasks/'))).toBe(false);
  const db=openDb(':memory:',allMigrations(without));
  expect(db.query("SELECT name FROM sqlite_master WHERE name LIKE 'tasks_%'").all()).toEqual([]);db.close();
});

test('migration retires every real Chore Chart table without touching unrelated family rows',()=>{
  const db=openDb(':memory:');
  db.exec(`CREATE TABLE chores_chores(id TEXT PRIMARY KEY);CREATE TABLE chores_ticks(chore_id TEXT REFERENCES chores_chores(id));CREATE TABLE chores_assignments(chore_id TEXT REFERENCES chores_chores(id));CREATE TABLE chores_rotations(chore_id TEXT REFERENCES chores_chores(id));CREATE TABLE chores_jobs(id TEXT);CREATE TABLE chores_switches(id TEXT);INSERT INTO chores_chores VALUES ('old');INSERT INTO chores_ticks VALUES ('old');`);
  // Replay the real migration plan on a fileless database through its own schema.
  for(const migration of tasks.migrations) db.exec(migration.sql);
  expect(db.query("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'chores_%'").all()).toEqual([]);
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);db.close();
});
