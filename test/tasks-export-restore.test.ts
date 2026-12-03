import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { writeExport } from '../server/export.ts';
import { openDb } from '../server/db.ts';
import { allMigrations } from '../server/modules/index.ts';
import { restore, countOf, contentDifferences } from '../server/restore-drill.ts';
import { exportTasks } from '../server/modules/tasks/restore.ts';
import { restoreTasks } from '../server/modules/tasks/restore.ts';
import { peopleInDb } from '../server/lib/restore.ts';
import { TextNormalization } from '../server/lib/text.ts';
import { userId, seedContent } from '../server/seed.ts';

afterEach(cleanupTasks);

test('restore refuses a missing first-boot marker atomically instead of allowing reseed over edited tasks',async()=>{
  const {app,call}=house();
  await call('Sam','/api/m/tasks/tasks/task_seed_bed','PATCH',{name:'Keep my edited bed task'});
  const original=exportTasks(app.db),broken=original.map(f=>f.path==='tasks/state.json'?{...f,content:'[]\n'}:f);
  expect(()=>restoreTasks(app.db,broken,peopleInDb(app.db),new TextNormalization())).toThrow('tasks/state.json');
  expect(exportTasks(app.db)).toEqual(original);
});

test('permanent ledger, historical task definitions, pardons, worth and PIN-less preferences survive a byte-identical restore',async()=>{
  const {app,call}=house(),girl=userId('Nora');
  seedContent(app.db);
  const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Piano',who:[girl],habit:true,worth:7,steps:['Scales']})).json();
  expect(task).not.toHaveProperty('worth');
  const b={task_id:task.id,user_id:girl,done:true};
  await call('Nora','/api/m/tasks/marks','POST',b);
  await call('Sam','/api/m/tasks/send-backs','POST',{...b,note:'Again please'});
  await call('Nora','/api/m/tasks/steps','POST',{...b,step_id:task.steps[0].id});
  await call('Sam','/api/m/tasks/pardons','POST',{...b,day:'2026-10-24'});
  const root=mkdtempSync(join(tmpdir(),'tasks-restore-'));
  try{
    const out=join(root,'export');writeExport(app.db,out);
    const target=join(root,'restored.sqlite');restore(out,target,join(root,'media'));
    const db=openDb(target,allMigrations());
    try{
      expect(countOf(db)).toEqual(countOf(app.db));expect(contentDifferences(app.db,db)).toEqual([]);
      expect(exportTasks(db)).toEqual(exportTasks(app.db));
      expect(db.query('SELECT worth FROM tasks_tasks WHERE id=?').get(task.id)).toEqual({worth:7});
      expect(db.query('SELECT * FROM tasks_events WHERE task_id=?').all(task.id)).toHaveLength(3);
      expect(db.query('SELECT * FROM tasks_pardons WHERE task_id=?').all(task.id)).toHaveLength(1);
      expect(db.query('SELECT * FROM tasks_pins').all()).toEqual([]);
    }finally{db.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('demoting a family person to guest preserves their durable Tasks records through export and restore',async()=>{
  const {app,call}=house(),girl=userId('Nora');
  await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_bed',part:'morning',done:true});
  app.db.query("UPDATE users SET role='guest' WHERE id=?").run(girl);
  const original=exportTasks(app.db);
  expect(()=>restoreTasks(app.db,original,peopleInDb(app.db),new TextNormalization())).not.toThrow();
  expect(exportTasks(app.db)).toEqual(original);
  expect((await call('Nora','/api/m/tasks/today')).status).toBe(403);
});
