import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { createTaskSpeaker, createWallIdleLock, wallSessionTransport, saveTaskWithPreference, taskSections, taskDraft, taskInput, taskPartOrder, type TaskTransport } from '../client/src/tasks-client.ts';
import type { SavedTask, TaskItem, TasksToday } from '../client/src/api.ts';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { userId } from '../server/seed.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TasksBoardView } from '../client/src/screens/TasksWall.tsx';
import { TaskStreak } from '../client/src/screens/TaskList.tsx';
import { TaskParent } from '../client/src/screens/TaskParent.tsx';
import { TaskEditor } from '../client/src/screens/TaskEditor.tsx';
import type { TasksBoard, TasksKeeperPayload } from '../client/src/api.ts';
afterEach(cleanupTasks);

test('fix1: each board card has one heading per part and its own left/today count',async()=>{
  const {call}=house();setSystemTime(new Date('2026-10-24T19:40:00Z'));
  const board:TasksBoard=await (await call('Nora','/api/panel/m/tasks/today')).json();
  const html=renderToStaticMarkup(createElement(TasksBoardView,{board,onFace:()=>{},onParent:()=>{}}));
  const cards=html.split('<article class="card tasks-board-card"').slice(1).map(card=>card.split('</article>')[0]);
  expect(cards).toHaveLength(4);
  for(const [index,card] of cards.entries()){
    const person=board.lists[index];expect(person.items.length).toBeGreaterThan(0);
    for(const part of ['morning','evening'])expect(card.match(new RegExp(`class="label tasks-part[^\"]*">${part[0].toUpperCase()+part.slice(1)}`,'g'))).toHaveLength(1);
    expect(card).toContain(`${person.items.filter(item=>!item.done).length} left`);
    expect(card).toContain(`of ${person.items.length} today`);
  }
});

test('fix1: a zero streak has no flame while a live streak keeps its private number',()=>{
  const item:TaskItem={id:'a',name:'Bed',picture:'🛏️',part:'morning',day:'2026-10-24',done:false,state:'to_do',steps:[],note:null,habit:true,streak:0,your_turn:false,repeat:'every day'};
  expect(renderToStaticMarkup(createElement(TaskStreak,{item}))).toBe('');
  expect(renderToStaticMarkup(createElement(TaskStreak,{item:{...item,streak:4}}))).toContain('4 day streak');
});

test('fix1: the parent day list renders one row per task with its combined parts',async()=>{
  const {call}=house(),girl=userId('Maya');
  setSystemTime(new Date('2026-10-24T19:40:00Z'));
  const payload:TasksKeeperPayload=await (await call('Sam',`/api/m/tasks/keeper?user=${girl}`)).json();
  const noop=()=>{},html=renderToStaticMarkup(createElement(TaskParent,{payload,selectedDay:payload.today.day,busy:false,onPick:noop,onDay:noop,onEdit:noop,onAdd:noop,onRecord:noop,onSendBack:noop,onPin:async()=>{},onRead:noop}));
  const unique=new Set(payload.today.items.map(item=>item.id));expect(unique.size).toBeGreaterThan(2);
  expect(html.match(/class="tasks-parent-entry/g)).toHaveLength(unique.size);
  expect(html).toContain('Morning + Evening');expect(html).not.toContain('Tick ✓');
});

test('fix1: display order wraps later parts, any time, then earlier parts without changing server membership',()=>{
  expect(taskPartOrder('afternoon')).toEqual(['afternoon','evening','anytime','morning']);
  const base:TaskItem={id:'a',name:'Task',picture:'📝',part:'morning',day:'2026-10-24',done:false,state:'to_do',steps:[],note:null,habit:false,streak:null,your_turn:false,repeat:'every day'};
  const items=['morning','anytime','evening','afternoon'].map((part,i)=>({...base,id:String(i),part:part as TaskItem['part']}));
  const result=taskSections({day:base.day,current_part:'afternoon',user_id:'a',read_aloud:false,items});
  expect([result.next!,...result.todo].map(item=>item.part)).toEqual(taskPartOrder('afternoon'));
  expect(items.map(item=>item.part)).toEqual(['morning','anytime','evening','afternoon']);
});

test('fix1: completed rows follow all unfinished rows, with one part heading even for mixed completion',async()=>{
  const {call}=house();setSystemTime(new Date('2026-10-24T19:40:00Z'));
  await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_bed',part:'morning',done:true});
  const board:TasksBoard=await (await call('Nora','/api/panel/m/tasks/today')).json();
  const html=renderToStaticMarkup(createElement(TasksBoardView,{board,onFace:()=>{},onParent:()=>{}}));
  const card=html.split('<article class="card tasks-board-card"')[3]!.split('</article>')[0]!;
  expect(card.lastIndexOf('data-done="false"')).toBeLessThan(card.indexOf('data-done="true"'));
  expect(card.match(/class="label tasks-part[^\"]*">Morning/g)).toHaveLength(1);
  expect(card).toContain('tasks-board-row is-done');expect(card).toContain('<span class="tasks-box" data-tick="" aria-label="done"></span>');expect(card).not.toContain('✓');
});

test('fix1: parent tick and untick controls live inside the task sheet for every due part',async()=>{
  const {call}=house(),girl=userId('Maya');
  const payload:TasksKeeperPayload=await (await call('Sam',`/api/m/tasks/keeper?user=${girl}`)).json();
  const saved=payload.tasks.find(task=>task.name==='Kitchen zone')!,person=payload.people.find(p=>p.id===girl)!;
  const html=renderToStaticMarkup(createElement(TaskEditor,{person,people:payload.people,saved,readAloud:false,busy:false,onSave:async()=>{},onBack:()=>{},todayItems:payload.today.items.filter(item=>item.id===saved.id),onMark:()=>{},onSendBack:()=>{}}));
  expect(html).toContain('Today for Maya');expect(html).toContain('Tick Kitchen zone · Morning');expect(html).toContain('Tick Kitchen zone · Evening');
});

test('rapid wall inputs coalesce keepalive requests into ten-second windows without shortening local idle time',()=>{
  let now=0,id=0;
  const timers=new Map<number,{at:number;fn:()=>void}>(),sent:number[]=[];
  const lock=createWallIdleLock({now:()=>now,schedule:(fn,ms)=>{timers.set(++id,{at:now+ms,fn});return id;},cancel:key=>{timers.delete(key);},onLock:()=>{},onKeepalive:()=>{sent.push(now);}});
  const fireDue=()=>{for(const [key,timer] of [...timers])if(timer.at<=now){timers.delete(key);timer.fn();}};
  for(let i=0;i<50;i++){now=i*10;expect(lock.touch()).toBe(true);expect(lock.left()).toBe(60);}
  expect(sent).toEqual([0]);
  now=10000;fireDue();expect(sent).toEqual([0,10000]);
  now=20000;fireDue();expect(sent).toEqual([0,10000]);
  now=29500;expect(lock.touch()).toBe(true);expect(sent).toEqual([0,10000,29500]);
  now=29999;lock.touch();lock.stop();now=50000;fireDue();expect(sent).toEqual([0,10000,29500]);
});

test('wall locks at sixty seconds since the last touch, including a sleeping browser', () => {
  let now=0, tick=()=>{}, locks=0;
  const lock=createWallIdleLock({now:()=>now,schedule:fn=>{tick=fn;return 1;},cancel:()=>{},onLock:()=>locks++});
  now=59000; expect(lock.touch()).toBe(true);
  now=118999;tick();expect(locks).toBe(0);expect(lock.left()).toBe(1);
  now=119000;tick();expect(locks).toBe(1);expect(lock.touch()).toBe(false);
  tick();expect(locks).toBe(1);lock.stop();
});

test('a touch after a suspended minute locks rather than reviving an expired list',()=>{
  let now=0,locks=0;
  const lock=createWallIdleLock({now:()=>now,schedule:()=>1,cancel:()=>{},onLock:()=>locks++});
  now=61000;expect(lock.touch()).toBe(false);expect(locks).toBe(1);
});

test('a deferred keepalive after sleep cannot revive an expired wall session',()=>{
  let now=0,locks=0,sent=0;
  const callbacks:(()=>void)[]=[];
  const lock=createWallIdleLock({now:()=>now,schedule:fn=>{callbacks.push(fn);return callbacks.length;},cancel:()=>{},onLock:()=>{locks++;},onKeepalive:()=>{sent++;}});
  lock.touch();lock.touch();expect(sent).toBe(1);
  now=61000;for(const callback of callbacks)callback();
  expect(sent).toBe(1);expect(locks).toBe(1);expect(lock.touch()).toBe(false);
});

test('personal sections preserve the server order and fold finished items away',()=>{
  const base:TaskItem={id:'a',done:true,name:'Bed',picture:'🛏️',part:'morning',day:'2026-10-24',state:'done',steps:[],note:null,habit:true,streak:4,your_turn:false,repeat:'every day'};
  const items=[base,{...base,id:'b',done:false},{...base,id:'c',done:false}];
  expect(taskSections({items} as TasksToday)).toEqual({next:items[1],todo:[items[2]],done:[items[0]]});
});

test('a new daily task needs only its name after opening the selected girl’s form',()=>{
  const draft=taskDraft('nora');draft.name='Fold the laundry';
  expect(taskInput(draft)).toMatchObject({name:'Fold the laundry',picture:'fold',who:['nora'],rule:{freq:'daily',interval:1},parts:0,mode:'each'});
});

test('editor output creates new steps and preserves existing step identities and turn anchors on an edit',async()=>{
  const {call,app}=house(),girl=userId('Nora'),draft=taskDraft(girl);
  draft.name='Fold the laundry';draft.mode='turns';draft.who=[girl,userId('Leo')];
  draft.steps=[{id:'temporary-ui-key',name:'Towels',persisted:false}];
  const response=await call('Sam','/api/m/tasks/tasks','POST',taskInput(draft));expect(response.status).toBe(200);
  const saved:SavedTask=await response.json();expect(saved.steps[0].id).not.toBe('temporary-ui-key');
  const edit=taskDraft(girl,saved);expect(edit.start_person).toBeUndefined();
  edit.name='Fold and put away';edit.steps.push({id:'new-ui-key',name:'Put away',persisted:false});
  const changed=await call('Sam',`/api/m/tasks/tasks/${saved.id}`,'PATCH',taskInput(edit));expect(changed.status).toBe(200);
  const updated:SavedTask=await changed.json();expect(updated.steps[0].id).toBe(saved.steps[0].id);expect(updated.steps[1].name).toBe('Put away');expect(updated.turn_anchor).toBe(saved.turn_anchor);expect(updated.turn_offset).toBe(saved.turn_offset);
  expect(app.db.query('SELECT count(*) n FROM tasks_tasks WHERE id=?').get(saved.id)).toEqual({n:1});
});

test('task speaker uses the returned private audio path, plays once, and revokes its URL on stop',async()=>{
  const calls:string[]=[],revoked:string[]=[];let played=0,paused=0;
  const request:TaskTransport=async<T,>(path:string,method?:string)=>{calls.push(`${method} ${path}`);return {state:'ready',audio:'/api/panel/m/tasks/tasks/a/audio'} as T;};
  const speaker=createTaskSpeaker(request,async(path,signal)=>{expect(path).toBe('/api/panel/m/tasks/tasks/a/audio');expect(signal.aborted).toBe(false);return new Blob(['voice']);},()=>({play:async()=>{played++;},pause:()=>{paused++;},onended:null}),{createObjectURL:()=> 'blob:task',revokeObjectURL:url=>revoked.push(url)});
  await speaker.speak('a');expect(calls).toEqual(['POST /tasks/a/narration']);expect(played).toBe(1);speaker.stop();expect(paused).toBe(1);expect(revoked).toEqual(['blob:task']);
});

test('a phone that blocks async playback can play the ready clip on the next picture tap without another fetch',async()=>{
  let requests=0,fetches=0,plays=0,inGesture=false;
  const request:TaskTransport=async<T,>()=>{requests++;return {state:'ready',audio:'/api/m/tasks/tasks/a/audio'} as T;};
  const speaker=createTaskSpeaker(request,async()=>{fetches++;return new Blob(['voice']);},()=>({play:()=>{plays++;if(!inGesture)return Promise.reject(new Error('NotAllowedError'));return Promise.resolve();},pause:()=>{},onended:null}),{createObjectURL:()=> 'blob:ready',revokeObjectURL:()=>{}});
  await expect(speaker.speak('a')).rejects.toThrow('Tap the picture again');
  inGesture=true;const retry=speaker.speak('a');inGesture=false;await retry;
  expect(requests).toBe(1);expect(fetches).toBe(1);expect(plays).toBe(2);speaker.stop();
});

test('locking during voice generation or the audio fetch cannot start playback',async()=>{
  let finish:(value:unknown)=>void=()=>{},played=0;
  const request:TaskTransport=<T,>()=>new Promise<T>(resolve=>{finish=value=>resolve(value as T);});
  const speaker=createTaskSpeaker(request,async()=>new Blob(['voice']),()=>({play:async()=>{played++;},pause:()=>{},onended:null}));
  const work=speaker.speak('a');speaker.stop();finish({state:'ready',audio:'/api/m/tasks/tasks/a/audio'});await work;expect(played).toBe(0);
  let finishAudio:(blob:Blob)=>void=()=>{};
  const ready:TaskTransport=async<T,>()=>({state:'ready',audio:'/api/m/tasks/tasks/a/audio'} as T);
  const fetching=createTaskSpeaker(ready,()=>new Promise(resolve=>{finishAudio=resolve;}),()=>({play:async()=>{played++;},pause:()=>{},onended:null}));
  const pending=fetching.speak('a');await Promise.resolve();fetching.stop();finishAudio(new Blob(['voice']));await pending;expect(played).toBe(0);
});

test('a delayed response or refusal from an old wall session cannot replace or close the new one',async()=>{
  const old={token:'old',parent:false,user:'a'},next={token:'new',parent:false,user:'b'};
  let current:typeof old|null=old,closed=0,reject:(error:Error)=>void=()=>{},resolve:(value:unknown)=>void=()=>{};
  const request=wallSessionTransport({current:()=>current,live:()=>true,close:()=>{closed++;current=null;},send:<T,>()=>new Promise<T>((yes,no)=>{reject=no;resolve=value=>yes(value as T);})});
  const failed=request('/list');current=next;reject(Object.assign(new Error('Old session revoked'),{status:403}));await expect(failed).rejects.toThrow('Old session revoked');expect(current).toBe(next);expect(closed).toBe(0);
  current=old;const late=request('/list');current=next;resolve({items:['private old list']});await expect(late).rejects.toThrow('The wall list has closed');expect(current).toBe(next);expect(closed).toBe(0);
  const active=request('/list');reject(Object.assign(new Error('Current session revoked'),{status:403}));await expect(active).rejects.toThrow('Current session revoked');expect(current).toBeNull();expect(closed).toBe(1);
});

test('a wall response arriving after the idle deadline is discarded and the session closed',async()=>{
  let live=true,closed=0,finish:(value:unknown)=>void=()=>{};
  const request=wallSessionTransport({current:()=>session,live:()=>live,close:()=>{closed++;},send:<T,>()=>new Promise<T>(resolve=>{finish=value=>resolve(value as T);})});
  const session={token:'private-in-memory',parent:false,user:'a'},pending=request('/list');
  live=false;finish({items:['old day']});await expect(pending).rejects.toThrow('Open your list with your PIN again');expect(closed).toBe(1);
});

test('retry after a failed read-aloud preference keeps the submitted setting and never creates a second task',async()=>{
  const {call,app}=house(),user=userId('Nora'),draft=taskDraft(user);draft.name='Read together';
  let id:string|undefined,failPreference=true,creates=0;
  const request:TaskTransport=async<T,>(path:string,method='GET',body?:unknown)=>{
    if(path.startsWith('/people/')&&failPreference){failPreference=false;throw new Error('Preference connection failed');}
    if(path==='/tasks'&&method==='POST')creates++;
    const response=await call('Sam',`/api/m/tasks${path}`,method,body),value=await response.json();if(!response.ok)throw new Error(value.message);return value as T;
  };
  const input={task:taskInput(draft),user,read:true,previousRead:false,onSaved:(saved:SavedTask)=>{id=saved.id;}};
  await expect(saveTaskWithPreference(request,input)).rejects.toThrow('Preference connection failed');expect(id).toBeDefined();
  const recovered=await saveTaskWithPreference(request,{...input,id});expect(recovered.id).toBe(id!);expect(creates).toBe(1);
  expect(app.db.query('SELECT count(*) n FROM tasks_tasks WHERE name=?').get(draft.name)).toEqual({n:1});
  const today=await (await call('Nora','/api/m/tasks/today')).json();expect(today.read_aloud).toBe(true);
});
