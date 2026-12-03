import { afterEach, expect, test, setSystemTime } from 'bun:test';
import { userId } from '../server/seed.ts';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { instantOf } from '../server/modules/calendar/time.ts';
import { tasks } from '../server/modules/tasks/index.ts';
import { getUser } from '../server/actor.ts';
import { mintToken } from '../server/auth.ts';
afterEach(cleanupTasks);

test('a parent demoted while the request body arrives cannot commit a task',async()=>{
  const {app}=house(),id=userId('Sam');
  const route=tasks.routes.find(r=>r.method==='POST'&&r.path==='/tasks')!;
  const actor={kind:'user' as const,user:getUser(app.db,id)!,scopes:['*']};
  await expect(route.handler({db:app.db,actor,req:new Request('http://burrow.local/api/m/tasks/tasks'),url:new URL('http://burrow.local/api/m/tasks/tasks'),ip:'127.0.0.1',params:{},body:async<T>()=>{app.db.query("UPDATE users SET role='member' WHERE id=?").run(id);return {name:'Should be refused'} as T;}})).rejects.toThrow();
  expect(app.db.query("SELECT * FROM tasks_tasks WHERE name='Should be refused'").get()).toBeNull();
});

test('each girl has independent parts and steps; unticks preserve the ledger; send-back and pardon are dated',async()=>{
  const {app,call}=house();
  const add=await call('Sam','/api/m/tasks/tasks','POST',{name:'Practice piano',who:[userId('Nora'),userId('Leo')],parts:5,habit:true,steps:['Scales','Song']});
  expect(add.status).toBe(200);const task=await add.json();
  const mark={task_id:task.id,user_id:userId('Nora'),part:'morning'};
  expect((await call('Leo','/api/m/tasks/marks','POST',{...mark,done:true})).status).toBe(403);
  for(const step of task.steps) expect((await call('Nora','/api/m/tasks/steps','POST',{...mark,step_id:step.id,done:true})).status).toBe(200);
  let list=await (await call('Nora','/api/m/tasks/today')).json();
  expect(list.items.find((i:any)=>i.id===task.id&&i.part==='morning').done).toBe(true);
  expect((await call('Nora','/api/m/tasks/marks','POST',{...mark,day:'2026-10-25',done:true})).status).toBe(400);
  expect((await call('Sam','/api/m/tasks/send-backs','POST',{...mark,step_id:task.steps[1].id,note:'Try the ending'})).status).toBe(200);
  list=await (await call('Nora','/api/m/tasks/today')).json();expect(list.items.find((i:any)=>i.id===task.id&&i.part==='morning').state).toBe('sent_back');
  expect((await call('Sam','/api/m/tasks/pardons','POST',{task_id:task.id,user_id:userId('Nora'),day:'2026-10-24'})).status).toBe(200);
  const record=await (await call('Sam',`/api/m/tasks/record?user=${userId('Nora')}`)).json();
  expect(record.days).toHaveLength(14);expect(record.tasks.find((t:any)=>t.id===task.id).cells.at(-1).state).toBe('pardoned');
  expect(app.db.query('SELECT * FROM tasks_events WHERE task_id=?').all(task.id)).toHaveLength(3);
  expect(app.db.query("SELECT * FROM audit_log WHERE action='tasks.send_back'").get()).toMatchObject({actor:`user:${userId('Sam')}`});
});

test('interval anchors survive edits and turn roster edits preserve today without rewriting yesterday',async()=>{
  const {call}=house(),a=userId('Leo'),m=userId('Nora'),c=userId('Maya');
  const created=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Water plants',who:[a,m],mode:'turns',rule:'every other day',start_person:m})).json();
  setSystemTime(new Date('2026-10-26T16:00:00Z'));
  let list=await (await call('Leo','/api/m/tasks/today')).json();expect(list.items.some((i:any)=>i.id===created.id)).toBe(true);
  const edited=await (await call('Sam',`/api/m/tasks/tasks/${created.id}`,'PATCH',{name:'Water all plants',parts:5,steps:['Inside','Outside']})).json();expect(edited.anchor).toBe('2026-10-24');
  expect((await call('Sam',`/api/m/tasks/tasks/${created.id}/assign`,'POST',{who:[m,c,a]})).status).toBe(200);
  list=await (await call('Leo','/api/m/tasks/today')).json();expect(list.items.filter((i:any)=>i.id===created.id)).toHaveLength(2);
  const record=await (await call('Sam',`/api/m/tasks/record?user=${m}`)).json();expect(record.tasks.find((t:any)=>t.id===created.id).cells.find((c:any)=>c.day==='2026-10-24').state).toBe('not_done');
  setSystemTime(new Date('2026-10-28T16:00:00Z'));
  list=await (await call('Nora','/api/m/tasks/today')).json();expect(list.items.some((i:any)=>i.id===created.id)).toBe(true);
});

test('semantically unchanged structured rules preserve the anchor despite JSON key or BYDAY order',async()=>{
  const {call}=house(),who=[userId('Nora')];
  const daily=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Plants',who,rule:'every other day'})).json();
  const weekly=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Bins',who,rule:{freq:'weekly',interval:2,weekdays:[2,6]}})).json();
  setSystemTime(new Date('2026-10-25T16:00:00Z'));
  const changed=await (await call('Sam',`/api/m/tasks/tasks/${daily.id}`,'PATCH',{name:'Water plants',rule:{interval:2,freq:'daily'}})).json();
  expect(changed.anchor).toBe('2026-10-24');
  const equivalent=await (await call('Sam',`/api/m/tasks/tasks/${weekly.id}`,'PATCH',{rule:{weekdays:[6,2],interval:2,freq:'weekly'}})).json();
  expect(equivalent.anchor).toBe('2026-10-24');
});

test('a Saturday weekday-roster edit advances Monday past Friday’s person',async()=>{
  const {call}=house(),a=userId('Leo'),b=userId('Nora'),c=userId('Maya');
  setSystemTime(new Date('2026-10-23T16:00:00Z'));
  const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Weekday table',who:[a,b],mode:'turns',start_person:a,rule:{freq:'weekly',interval:1,weekdays:[1,2,3,4,5]}})).json();
  expect((await (await call('Leo','/api/m/tasks/today')).json()).items.some((i:any)=>i.id===task.id)).toBe(true);
  setSystemTime(new Date('2026-10-24T16:00:00Z'));
  expect((await call('Sam',`/api/m/tasks/tasks/${task.id}/assign`,'POST',{who:[a,b,c]})).status).toBe(200);
  setSystemTime(new Date('2026-10-26T16:00:00Z'));
  expect((await (await call('Nora','/api/m/tasks/today')).json()).items.some((i:any)=>i.id===task.id)).toBe(true);
  expect((await (await call('Leo','/api/m/tasks/today')).json()).items.some((i:any)=>i.id===task.id)).toBe(false);
});

for(const scenario of [
  {created:'2026-10-23',edit:'2026-10-23',removed:false,next:'Nora'},
  {created:'2026-10-24',edit:'2026-10-25',removed:false,next:'Leo'},
  {created:'2026-10-23',edit:'2026-10-24',removed:true,next:'Nora'},
])test(`weekday roster reanchor preserves the next turn for ${JSON.stringify(scenario)}`,async()=>{
  const {call}=house(),a=userId('Leo'),b=userId('Nora'),c=userId('Maya');
  setSystemTime(new Date(`${scenario.created}T16:00:00Z`));
  const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Weekday table',who:[a,b],mode:'turns',start_person:a,rule:{freq:'weekly',interval:1,weekdays:[1,2,3,4,5]}})).json();
  setSystemTime(new Date(`${scenario.edit}T16:00:00Z`));
  expect((await call('Sam',`/api/m/tasks/tasks/${task.id}/assign`,'POST',{who:scenario.removed?[b,c]:[a,b,c]})).status).toBe(200);
  setSystemTime(new Date('2026-10-26T16:00:00Z'));
  expect((await (await call(scenario.next,'/api/m/tasks/today')).json()).items.some((i:any)=>i.id===task.id)).toBe(true);
});

test('archiving preserves the completed archive-day record and its streak, including the next day',async()=>{
  const {call}=house(),girl=userId('Nora');
  const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Read the chapter',who:[girl],habit:true})).json();
  await call('Nora','/api/m/tasks/marks','POST',{task_id:task.id,done:true});
  expect((await call('Sam',`/api/m/tasks/tasks/${task.id}/archive`,'POST')).status).toBe(200);
  for(const today of ['2026-10-24','2026-10-25']){
    setSystemTime(new Date(`${today}T16:00:00Z`));
    const record=await (await call('Sam',`/api/m/tasks/record?user=${girl}`)).json(),row=record.tasks.find((t:any)=>t.id===task.id);
    expect(row.cells.find((c:any)=>c.day==='2026-10-24').state).toBe('done');expect(row.streak).toBe(1);
    const list=await (await call('Nora','/api/m/tasks/today')).json();expect(list.items.some((i:any)=>i.id===task.id)).toBe(false);
  }
});

test('big check fills steps, untick preserves evidence, recurring resets and one-offs stay until complete',async()=>{
  const {app,call}=house(),m=userId('Nora');
  const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'One clean van',who:[m],rule:'once',steps:['Seats','Floor']})).json();
  const target={task_id:task.id,done:true};
  setSystemTime(new Date('2026-10-25T16:00:00Z'));
  let list=await (await call('Nora','/api/m/tasks/today')).json();expect(list.items.some((i:any)=>i.id===task.id)).toBe(true);
  let marked=await (await call('Nora','/api/m/tasks/marks','POST',target)).json();expect(marked.items.find((i:any)=>i.id===task.id).steps.every((s:any)=>s.done)).toBe(true);
  await call('Nora','/api/m/tasks/marks','POST',{...target,done:false});
  expect(app.db.query('SELECT * FROM tasks_events WHERE task_id=?').all(task.id)).toHaveLength(2);
  marked=await (await call('Nora','/api/m/tasks/marks','POST',target)).json();expect(marked.items.find((i:any)=>i.id===task.id).done).toBe(true);
  await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_bed',part:'morning',done:true});
  setSystemTime(new Date('2026-10-26T16:00:00Z'));
  list=await (await call('Nora','/api/m/tasks/today')).json();expect(list.items.some((i:any)=>i.id===task.id)).toBe(false);expect(list.items.find((i:any)=>i.id==='task_seed_bed').done).toBe(false);
});

test('a completed one-off stays complete across parts and steps edits, on the same day or the next',async()=>{
  const {call}=house(),girl=userId('Nora');
  for(const editSameDay of [false,true]){
    const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Clean the van',who:[girl],rule:'once',parts:1,steps:['Seats']})).json();
    await call('Nora','/api/m/tasks/marks','POST',{task_id:task.id,part:'morning',done:true});
    if(!editSameDay)setSystemTime(new Date('2026-10-25T16:00:00Z'));
    await call('Sam',`/api/m/tasks/tasks/${task.id}`,'PATCH',{parts:4,steps:['Seats','Floor']});
    if(editSameDay){
      const record=await (await call('Sam',`/api/m/tasks/record?user=${girl}`)).json();
      expect(record.tasks.find((t:any)=>t.id===task.id).cells.at(-1).state).toBe('done');
      expect((await call('Nora','/api/m/tasks/marks','POST',{task_id:task.id,part:'morning',done:false})).status).toBe(200);
      const undone=await (await call('Nora','/api/m/tasks/today')).json();expect(undone.items.find((i:any)=>i.id===task.id).done).toBe(false);
      expect((await call('Nora','/api/m/tasks/marks','POST',{task_id:task.id,part:'morning',done:true})).status).toBe(200);
    }
    setSystemTime(new Date('2026-10-26T16:00:00Z'));
    const list=await (await call('Nora','/api/m/tasks/today')).json();
    expect(list.items.some((i:any)=>i.id===task.id)).toBe(false);
    setSystemTime(new Date('2026-10-24T16:00:00Z'));
  }
});

test('an unredone send-back breaks the habit at the boundary; pardon and undo change only forgiveness',async()=>{
  const {app,call}=house(),girl=userId('Nora');
  const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Read a book',who:[girl],habit:true})).json();
  await call('Nora','/api/m/tasks/marks','POST',{task_id:task.id,done:true});
  await call('Sam','/api/m/tasks/send-backs','POST',{task_id:task.id,user_id:girl,note:'The last page'});
  setSystemTime(new Date('2026-10-25T16:00:00Z'));
  const streak=async()=>{const list=await (await call('Nora','/api/m/tasks/today')).json();return list.items.find((i:any)=>i.id===task.id).streak;};
  expect(await streak()).toBe(0);
  const b={task_id:task.id,user_id:girl,day:'2026-10-24'};
  const before=app.db.query('SELECT * FROM tasks_events WHERE task_id=? ORDER BY seq').all(task.id);
  await call('Sam','/api/m/tasks/pardons','POST',b);expect(await streak()).toBe(1);
  await call('Sam','/api/m/tasks/pardons','DELETE',b);expect(await streak()).toBe(0);
  expect(app.db.query('SELECT * FROM tasks_events WHERE task_id=? ORDER BY seq').all(task.id)).toEqual(before);
});

for(const day of ['2026-11-01','2027-03-14'])test(`every part stays tickable at 23:59 on the house DST day ${day}`,async()=>{
  const {call}=house();setSystemTime(new Date(instantOf(day,'23:59:00')));
  const late=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Late new habit',who:[userId('Nora')],habit:true})).json();
  const marked=await (await call('Nora','/api/m/tasks/marks','POST',{task_id:late.id,done:true})).json();
  expect(marked.items.find((i:any)=>i.id===late.id).streak).toBe(1);
  for(const part of ['morning','evening']){
    const response=await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_teeth',part,done:true});expect(response.status).toBe(200);expect((await response.json()).day).toBe(day);
  }
  setSystemTime(new Date(instantOf(day,'23:59:00')+60_000));
  const list=await (await call('Nora','/api/m/tasks/today')).json();expect(list.day).not.toBe(day);expect(list.items.filter((i:any)=>i.id==='task_seed_teeth').every((i:any)=>!i.done)).toBe(true);
});

test('parents have personal task lists: Helper adds for Alex, Alex and Butler read and tick it with zero Koin and off the wall board',async()=>{
  const {app,call}=house(),sam=userId('Sam'),alex=userId('Alex');
  const helper=mintToken(app.db,'Helper',['tasks:read','tasks:write','tasks:keeper'],sam).token;
  const butler=mintToken(app.db,'Butler',['tasks:read','tasks:write','tasks:keeper'],alex).token;
  const bearer=(token:string,path:string,method='GET',body?:unknown)=>app.fetch(new Request(`http://burrow.local${path}`,{method,headers:{host:'burrow.local',authorization:`Bearer ${token}`,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}));
  const add=await bearer(helper,'/api/m/tasks/tasks','POST',{name:'Call the plumber',who:[alex],rule:'once',parts:1});
  expect(add.status).toBe(200);
  const created=await add.json();
  expect(created.who).toEqual([alex]);
  // Alex (cookie and Butler) sees it in /today, and Alex's keeper view includes it.
  const alexToday=await (await call('Alex','/api/m/tasks/today')).json();
  expect(alexToday.items.some((i:any)=>i.id===created.id&&i.done===false)).toBe(true);
  const butlerToday=await (await bearer(butler,`/api/m/tasks/today?user=${alex}`)).json();
  expect(butlerToday.items.some((i:any)=>i.id===created.id)).toBe(true);
  const keeper=await (await call('Alex',`/api/m/tasks/keeper?user=${alex}`)).json();
  expect(keeper.user_id).toBe(alex);
  expect(keeper.today.items.some((i:any)=>i.id===created.id)).toBe(true);
  // Kitchen wall board keeps only the four kids.
  const board=await (await call('Alex','/api/panel/m/tasks/today')).json();
  expect(board.lists.map((l:any)=>l.id)).not.toContain(alex);
  expect(board.lists.map((l:any)=>l.id)).not.toContain(sam);
  // Alex ticks it off; parents never earn Koin.
  const tick=await call('Alex','/api/m/tasks/marks','POST',{task_id:created.id,user_id:alex,part:'morning',done:true});
  expect(tick.status).toBe(200);
  expect((await tick.json()).items.find((i:any)=>i.id===created.id).done).toBe(true);
  expect(app.db.query('SELECT * FROM tasks_koin WHERE user_id=?').all(alex)).toEqual([]);
});

test('a parent can clear task worth with null or 0 on create and edit',async()=>{
  const {app,call}=house(),nora=userId('Nora');
  const created=await call('Sam','/api/m/tasks/tasks','POST',{name:'Tidy books',who:[nora],worth:null});
  expect(created.status).toBe(200);
  const task=await created.json();
  expect(app.db.query<{worth:number|null},[string]>('SELECT worth FROM tasks_tasks WHERE id=?').get(task.id)!.worth).toBeNull();
  expect((await call('Sam',`/api/m/tasks/tasks/${task.id}`,'PATCH',{worth:5})).status).toBe(200);
  expect(app.db.query<{worth:number|null},[string]>('SELECT worth FROM tasks_tasks WHERE id=?').get(task.id)!.worth).toBe(5);
  const cleared=await call('Sam',`/api/m/tasks/tasks/${task.id}`,'PATCH',{worth:null});
  expect(cleared.status).toBe(200);
  expect(app.db.query<{worth:number|null},[string]>('SELECT worth FROM tasks_tasks WHERE id=?').get(task.id)!.worth).toBeNull();
  expect((await call('Sam',`/api/m/tasks/tasks/${task.id}`,'PATCH',{worth:0})).status).toBe(200);
  expect(app.db.query<{worth:number|null},[string]>('SELECT worth FROM tasks_tasks WHERE id=?').get(task.id)!.worth).toBeNull();
});
