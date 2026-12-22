import { byKids } from '../words.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, isRefusal, type TaskAheadItem, type TaskItem, type TasksToday } from '../api.ts';
import { kept } from '../kept.ts';
import { createTaskSpeaker, type TaskTransport } from '../tasks-client.ts';
import { TICK_TIMED_OUT, TickGuard, type TapPoint } from '../tick.ts';

export function useTaskSpeaker(request:TaskTransport,wallSession?:string) {
  const [voice,setVoice]=useState('');
  const mounted=useRef(true);
  const speaker=useMemo(()=>createTaskSpeaker(request,(path,signal)=>api.tasksAudio(path,signal,wallSession)),[request,wallSession]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;speaker.stop();};},[speaker]);
  const hear=async(item:TaskItem)=>{setVoice(byKids('Asking Daddy’s voice…', 'Asking for the reading…'));try{await speaker.speak(item.id);if(mounted.current)setVoice('');}catch(error){if(mounted.current)setVoice(error instanceof Error?error.message:byKids('Daddy’s voice could not be played.', 'The reading could not be played.'));}};
  return {voice,hear,stop:speaker.stop};
}
/** One page can show the same list twice (Zone Mode's own zones beside the Tasks card): a tick in one is news to the other at once. */
const TICKED='burrow:tasks-ticked';
type Ticked={source:object;today:TasksToday};
export function onTasksTicked(listener:(today:TasksToday,source:object)=>void):()=>void {
  if(typeof window==='undefined')return()=>{};
  const handle=(event:Event)=>{const detail=(event as CustomEvent<Ticked>).detail;if(detail)listener(detail.today,detail.source);};
  window.addEventListener(TICKED,handle);return()=>window.removeEventListener(TICKED,handle);
}
/** The tick guard's key for one control: a task's own box (its Up next Done is the same mark, so it shares it) or one step. */
export function taskTickKey(item:Pick<TaskItem,'id'|'part'>,step_id?:string):string {
  return step_id?`task:${item.id}:${item.part}:step:${step_id}`:`task:${item.id}:${item.part}`;
}
export function useTasksToday(initial?:TasksToday) {
  // Its own kept poll wins over the list handed in from a kept /api/home (ISA Decisions, the kept.ts probe lane's ruling (a)).
  const [today,setToday]=useState<TasksToday|null>(()=>kept(()=>api.tasksToday())??initial??null),[problem,setProblem]=useState(''),[,rerender]=useState(0);
  const mounted=useRef(true),revision=useRef(0),self=useRef({}),reload=useRef<()=>void>(()=>{});
  // One guard per list (smooth pass CONTRACT.md §11.2): only the tapped control waits for its save, and saves go in tap order.
  const [guard]=useState(()=>new TickGuard(()=>{if(mounted.current)rerender(n=>n+1);},{serial:true}));
  useEffect(()=>{mounted.current=true;let active=true;
    const load=()=>{const at=revision.current;if(!guard.idle())return;api.tasksToday().then(value=>{if(active&&at===revision.current)setToday(value);}).catch(error=>{if(!active)return;if(isRefusal(error))setToday(null);setProblem(error.message);});};
    reload.current=load;load();const timer=setInterval(load,60000);const visible=()=>{if(document.visibilityState==='visible')load();};document.addEventListener('visibilitychange',visible);
    const off=onTasksTicked((value,source)=>{if(active&&source!==self.current&&guard.idle()){revision.current++;setToday(value);}});
    return()=>{active=false;mounted.current=false;reload.current=()=>{};clearInterval(timer);document.removeEventListener('visibilitychange',visible);off();};
  },[]);
  const saving=(item:TaskItem,step_id?:string)=>guard.saving(taskTickKey(item,step_id));
  /** Resolves the server's list, or null when the tap was refused (already saving, or a double tap's second tap) or the save failed. */
  const mark=async(item:TaskItem,step_id?:string,at?:TapPoint):Promise<TasksToday|null>=>{
    if(!today)return null;
    const done=step_id?!item.steps.find(step=>step.id===step_id)?.done:!item.done,day=today.day;
    const value=await guard.run({key:taskTickKey(item,step_id),type:step_id?'task-step':item.habit?'habit':'task',at,
      write:()=>{revision.current++;if(mounted.current)setProblem('');return api.tasksRequest<TasksToday>(step_id?'/steps':'/marks','POST',{task_id:item.id,part:item.part,day,done,...(step_id?{step_id}:{})});},
      // A failed tick painted nothing (no task type runs ahead): say so, and read the list again in case the save landed.
      // At the timeout notice the write is still out, so the guard is not idle and that re-read waits.
      failed:message=>{if(!mounted.current)return;setProblem(message);reload.current();},
      // The answer is the list as saved: it is on screen before the box takes another tap (a box still drawn from before
      // the save would send the same mark again). A "not saved yet" notice is no longer true.
      landed:saved=>{if(mounted.current){setToday(saved);setProblem(shown=>shown===TICK_TIMED_OUT?'':shown);}}});
    if(!value)return null;
    if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent<Ticked>(TICKED,{detail:{source:self.current,today:value}}));
    return value;
  };
  /** An adult's Tomorrow, Later and No date: finish a one-time task early, or move it to a day (null: no date). */
  const aheadCall=async(item:TaskAheadItem,write:()=>Promise<TasksToday>)=>{
    const value=await guard.run({key:`ahead:${item.id}`,type:'task',write:()=>{revision.current++;if(mounted.current)setProblem('');return write();},
      failed:message=>{if(!mounted.current)return;setProblem(message);reload.current();},
      landed:saved=>{if(mounted.current){setToday(saved);setProblem(shown=>shown===TICK_TIMED_OUT?'':shown);}}});
    if(value&&typeof window!=='undefined')window.dispatchEvent(new CustomEvent<Ticked>(TICKED,{detail:{source:self.current,today:value}}));
  };
  const finish=(item:TaskAheadItem)=>today?aheadCall(item,()=>api.tasksRequest<TasksToday>('/marks','POST',{task_id:item.id,part:item.part,day:today.day,done:true})):Promise.resolve();
  const move=(item:TaskAheadItem,date:string|null)=>aheadCall(item,()=>api.tasksRequest<TasksToday>(`/tasks/${encodeURIComponent(item.id)}/when`,'POST',{date}));
  const savingAhead=(item:TaskAheadItem)=>guard.saving(`ahead:${item.id}`);
  return {today,problem,saving,mark,finish,move,savingAhead};
}
