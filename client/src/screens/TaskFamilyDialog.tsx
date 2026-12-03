import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SavedTask, TaskInput, TaskSendBack, TasksKeeperPayload } from '../api.ts';
import { saveTaskWithPreference, type TaskOccurrence, type TaskPerson, type TaskTransport } from '../tasks-client.ts';
import { TaskEditor } from './TaskEditor.tsx';
import { TaskOverlay } from './TaskPin.tsx';

export function TaskFamilyDialog({person,taskId,request,onChange,onClose}:{person:TaskPerson;taskId:string;request:TaskTransport;onChange:()=>Promise<void>;onClose:()=>void}) {
  const [payload,setPayload]=useState<TasksKeeperPayload|null>(null),[busy,setBusy]=useState(false),[problem,setProblem]=useState('');
  const mounted=useRef(false),pending=useRef(false),generation=useRef(0),panel=useRef<HTMLElement>(null),close=useRef(onClose);close.current=onClose;
  const load=useCallback(async()=>{
    const seq=++generation.current;
    const value=await request<TasksKeeperPayload>(`/keeper?user=${encodeURIComponent(person.id)}`);
    if(mounted.current&&seq===generation.current)setPayload(value);
  },[request,person.id]);
  useEffect(()=>{
    mounted.current=true;
    void load().catch(error=>{if(mounted.current)setProblem(error instanceof Error?error.message:'The task could not be opened.');});
    return()=>{mounted.current=false;generation.current++;};
  },[load]);
  useEffect(()=>{
    const root=document.documentElement,scroll=window.scrollY,previous=root.style.getPropertyValue('--tasks-family-scroll-top'),background=document.getElementById('root'),wasInert=background?.inert??false;
    if(background)background.inert=true;
    root.style.setProperty('--tasks-family-scroll-top',`${-scroll}px`);root.classList.add('tasks-family-modal-open');
    return()=>{root.classList.remove('tasks-family-modal-open');if(background)background.inert=wasInert;if(previous)root.style.setProperty('--tasks-family-scroll-top',previous);else root.style.removeProperty('--tasks-family-scroll-top');window.scrollTo(0,scroll);};
  },[]);
  useEffect(()=>{const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();close.current();}};document.addEventListener('keydown',escape);return()=>document.removeEventListener('keydown',escape);},[]);
  const run=async(work:()=>Promise<unknown>,showError=true)=>{
    if(pending.current)return;
    pending.current=true;
    // A focused control that becomes disabled can send focus to the body.
    if(document.activeElement instanceof HTMLButtonElement&&panel.current?.contains(document.activeElement))panel.current.querySelector<HTMLElement>('button')?.focus();
    setBusy(true);setProblem('');
    try {
      // A task write may succeed before its separate read-aloud preference fails.
      // Refresh both views even then, while keeping this editor and its draft mounted.
      try {await work();} finally {
        const results=await Promise.allSettled([load(),onChange()]);
        const failed=results.find(result=>result.status==='rejected');
        if(failed?.status==='rejected')throw failed.reason;
      }
    }catch(error){if(mounted.current&&showError)setProblem(error instanceof Error?error.message:'The change could not be saved.');throw error;}
    finally{pending.current=false;if(mounted.current){setBusy(false);if(!panel.current?.contains(document.activeElement))panel.current?.querySelector<HTMLElement>('button')?.focus();}}
  };
  const act=(work:()=>Promise<unknown>)=>{void run(work).catch(()=>{});};
  const mark=(item:TaskOccurrence)=>act(()=>request('/marks','POST',{task_id:item.id,user_id:person.id,part:item.part,day:item.day,done:!item.done}));
  const sendBack=(input:TaskSendBack)=>act(()=>request('/send-backs','POST',{...input,user_id:person.id}));
  const save=(task:TaskInput,read:boolean,onSaved?:(saved:SavedTask)=>void)=>run(()=>saveTaskWithPreference(request,{id:taskId,task,user:person.id,read,previousRead:payload!.read_aloud,onSaved:saved=>{if(mounted.current)onSaved?.(saved);}}),false);
  const saved=payload?.tasks.find(task=>task.id===taskId);
  const content=<div className="tasks-page tasks-family-modal"><TaskOverlay label={`Change task for ${person.name}`} onClose={onClose}>
    <section className="card tasks-family-dialog" ref={panel}>
      <header className="tasks-family-dialog-head"><h2>{person.glyph} {person.name}’s task</h2><button type="button" className="btn btn-quiet" onClick={onClose}>Close</button></header>
      <div className="tasks-family-dialog-body">
        {problem?<p className="tasks-message" role="alert">{problem}</p>:null}
        {!payload?problem?<button type="button" className="btn btn-quiet" onClick={()=>{setProblem('');void load().catch(error=>{if(mounted.current)setProblem(error instanceof Error?error.message:'The task could not be opened.');});}}>Try again</button>:<p role="status">Opening the task…</p>:!saved||saved.archived_at?<p className="tasks-meta">This task is no longer available.</p>:<TaskEditor
          person={person} people={payload.people} saved={saved} readAloud={payload.read_aloud} busy={busy}
          todayItems={payload.today.items.filter(item=>item.id===taskId)} onMark={mark} onSendBack={sendBack}
          onSave={save} onBack={onClose} onArchive={()=>{void run(()=>request(`/tasks/${encodeURIComponent(taskId)}/archive`,'POST')).then(()=>{if(mounted.current)onClose();}).catch(()=>{});}}
        />}
      </div>
    </section>
  </TaskOverlay></div>;
  return typeof document==='undefined'?content:createPortal(content,document.body);
}
