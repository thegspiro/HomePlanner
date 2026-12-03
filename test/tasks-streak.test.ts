import { afterEach, expect, test, setSystemTime, spyOn } from 'bun:test';
import { streakOf } from '../server/modules/tasks/streak.ts';
import { streakFor, taskById } from '../server/modules/tasks/model.ts';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { userId } from '../server/seed.ts';

afterEach(cleanupTasks);

for(const mode of ['each','turns'] as const)test(`a recent miss bounds ${mode} streak history work even when the habit began years ago`,async()=>{
  const {app,call}=house(),user=userId('Nora');
  setSystemTime(new Date('2020-01-01T16:00:00Z'));
  const saved=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Long habit',who:mode==='turns'?[user,userId('Leo')]:[user],mode,habit:true})).json();
  setSystemTime(new Date('2026-10-24T16:00:00Z'));
  const task=taskById(app.db,saved.id),queries=spyOn(app.db,'query'),calendarWork=spyOn(Date.prototype,'toISOString');
  try{
    expect(streakFor(app.db,task,user,'2026-10-24')).toBe(0);
    expect(queries.mock.calls.length).toBeLessThan(20);
    expect(calendarWork.mock.calls.length).toBeLessThan(20);
  }finally{queries.mockRestore();calendarWork.mockRestore();}
});

test('streaks count completed due days, pardons bridge misses, today stays open', () => {
  const occurrences = [{day:'2026-10-30',parts:['morning','evening']},{day:'2026-11-01',parts:['morning','evening']},{day:'2026-11-03',parts:['morning','evening']}];
  const marks = [{day:'2026-10-30',part:'morning'},{day:'2026-10-30',part:'evening'},{day:'2026-11-03',part:'morning'},{day:'2026-11-03',part:'evening'}];
  expect(streakOf(occurrences,marks,[],'2026-11-04')).toBe(1);
  expect(streakOf(occurrences,marks,[{day:'2026-11-01'}],'2026-11-04')).toBe(3);
  expect(streakOf(occurrences,marks.slice(0,2),[],'2026-11-01')).toBe(1);
  expect(streakOf(occurrences,marks.slice(0,2),[],'2026-11-02')).toBe(0);
  expect(streakOf([{day:'2027-03-14',parts:['anytime']}],[{day:'2027-03-14',part:'anytime'}],[],'2027-03-15')).toBe(1);
});

test('database streaks retain pure due-day semantics across parts, pardon, send-back and open today',async()=>{
  const {call}=house(),user=userId('Nora');
  setSystemTime(new Date('2026-10-18T16:00:00Z'));
  const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Two-part habit',who:[user],parts:5,habit:true,rule:{freq:'weekly',interval:1,weekdays:[1,3,5]}})).json();
  const occurrences=['2026-10-19','2026-10-21','2026-10-23','2026-10-26','2026-10-28','2026-10-30'].map(day=>({day,parts:['morning','evening']}));
  const marks:{day:string;part:string}[]=[],pardons=[{day:'2026-10-21'}];
  for(let date=19;date<=31;date++){
    const day=`2026-10-${date}`;setSystemTime(new Date(`${day}T16:00:00Z`));
    if(date===21)expect((await call('Sam','/api/m/tasks/pardons','POST',{task_id:task.id,user_id:user,day})).status).toBe(200);
    if([19,23,26,28,30].includes(date))for(const part of date===23?['morning']:['morning','evening']){
      expect((await call('Nora','/api/m/tasks/marks','POST',{task_id:task.id,part,done:true})).status).toBe(200);marks.push({day,part});
    }
    if(date===28){
      expect((await call('Sam','/api/m/tasks/send-backs','POST',{task_id:task.id,user_id:user,part:'evening'})).status).toBe(200);
      marks.splice(marks.findIndex(mark=>mark.day===day&&mark.part==='evening'),1);
    }
    const row=(await (await call('Sam',`/api/m/tasks/record?user=${user}`)).json()).tasks.find((row:any)=>row.id===task.id);
    expect(row).toBeDefined();expect(row.streak).toBe(streakOf(occurrences,marks,pardons.filter(p=>p.day<=day),day));
  }
});
