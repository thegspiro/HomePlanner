import { afterEach, expect, test } from 'bun:test';
import { acknowledgeTaskSteps, saveTaskWithPreference, taskDraft, taskInput, type TaskTransport } from '../client/src/tasks-client.ts';
import type { SavedTask } from '../client/src/api.ts';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { userId } from '../server/seed.ts';

afterEach(cleanupTasks);

test('saved step identities are acknowledged without losing edits or new steps made while saving', () => {
  const draft = taskDraft('girl-fixture');
  draft.steps = [{id:'existing',name:'Existing',persisted:true},{id:'local-new',name:'Submitted',persisted:false},{id:'blank',name:' ',persisted:true}];
  const submitted = draft.steps;
  const current = {...draft,name:'Still typing',steps:[draft.steps[0],{...draft.steps[1],name:'Renamed during save'},draft.steps[2],{id:'newer',name:'Added during save',persisted:false}]};
  const next = acknowledgeTaskSteps(current,submitted,{steps:[{id:'existing',name:'Existing'},{id:'server-new',name:'Submitted'}]});
  expect(next.name).toBe('Still typing');
  expect(next.steps).toEqual([
    {id:'existing',name:'Existing',persisted:true},
    {id:'server-new',name:'Renamed during save',persisted:true},
    {id:'blank',name:' ',persisted:false},
    {id:'newer',name:'Added during save',persisted:false},
  ]);
  expect(submitted[1].id).toBe('local-new');
  expect(current.steps[1].id).toBe('local-new');
});

test('a partial preference failure and renamed-step retry preserve actual saved identity and completion', async () => {
  const { call } = house(),girl=userId('Maya');
  const response=await call('Sam','/api/m/tasks/tasks','POST',{name:'__fixture__ step acknowledgement',who:[girl]});
  expect(response.status).toBe(200);
  const saved:SavedTask=await response.json();
  let draft=taskDraft(girl,saved),rejectPreference=true;
  draft.steps=[{id:'local-step',name:'First name',persisted:false}];
  const request:TaskTransport=async<T>(path:string,method='GET',body?:unknown)=>{
    if(rejectPreference&&path.startsWith('/people/'))throw new Error('__fixture__ preference refused');
    const value=await call('Sam',`/api/m/tasks${path}`,method,body);
    expect(value.status).toBe(200);
    return await value.json() as T;
  };
  const first=draft.steps;
  await expect(saveTaskWithPreference(request,{id:saved.id,task:taskInput(draft),user:girl,read:true,previousRead:false,onSaved:value=>{draft=acknowledgeTaskSteps(draft,first,value);}})).rejects.toThrow('__fixture__ preference refused');
  const stepId=draft.steps[0].id;
  expect(stepId).not.toBe('local-step');
  expect(draft.steps[0].persisted).toBe(true);
  expect((await call('Maya','/api/m/tasks/steps','POST',{task_id:saved.id,step_id:stepId,done:true})).status).toBe(200);
  draft.steps=[{...draft.steps[0],name:'Renamed after partial save'}];
  const second=draft.steps;rejectPreference=false;
  await saveTaskWithPreference(request,{id:saved.id,task:taskInput(draft),user:girl,read:true,previousRead:false,onSaved:value=>{draft=acknowledgeTaskSteps(draft,second,value);}});
  const today=await (await call('Maya','/api/m/tasks/today')).json();
  expect(draft.steps[0].id).toBe(stepId);
  expect(today.read_aloud).toBe(true);
  expect(today.items.find((item:{id:string})=>item.id===saved.id).steps).toEqual([{id:stepId,name:'Renamed after partial save',done:true}]);
  draft.steps=[{...draft.steps[0],name:''}];
  const removed=draft.steps;
  await saveTaskWithPreference(request,{id:saved.id,task:taskInput(draft),user:girl,read:true,previousRead:true,onSaved:value=>{draft=acknowledgeTaskSteps(draft,removed,value);}});
  expect(draft.steps[0].persisted).toBe(false);
  draft.steps=[{...draft.steps[0],name:'A new step after removal'}];
  const replacement=draft.steps;
  await saveTaskWithPreference(request,{id:saved.id,task:taskInput(draft),user:girl,read:true,previousRead:true,onSaved:value=>{draft=acknowledgeTaskSteps(draft,replacement,value);}});
  expect(draft.steps[0].persisted).toBe(true);
  expect(draft.steps[0].id).not.toBe(stepId);
  const latest=await (await call('Maya','/api/m/tasks/today')).json();
  expect(latest.items.find((item:{id:string})=>item.id===saved.id).steps).toEqual([{id:draft.steps[0].id,name:'A new step after removal',done:false}]);
});
