import { useEffect, useRef, useState } from 'react';
import { api, type SavedTask, type TaskInput, type TaskSendBack, type TasksKeeperPayload, type TasksRecordPayload } from '../api.ts';
import { saveTaskWithPreference, type TaskOccurrence, type TaskTransport } from '../tasks-client.ts';
import { TaskEditor } from './TaskEditor.tsx';
import { TaskParent } from './TaskParent.tsx';
import { TaskRecord } from './TaskRecord.tsx';
import '../tasks.css';
import { DeskMasthead } from '../desk-head.tsx';
import { ZoneSettingsSection } from './ZoneSettings.tsx';
import { forgetOpened, initialOpened, openedIdentity, useOpened, type IdentityRecord } from '../navigation.ts';
import { saysGone } from '../read-failure.ts';

/** The task editor's opened level (O21): the task's id (null: a new task) and the person it was opened under. Never
 *  the task itself: the editor's starting copy comes from a family read that answered after the last write. */
type TaskEditorLevel = IdentityRecord<{ person: string; task: string | null }>;
/** The two-week record's opened level (O22): the person whose record it is. Never the record: it is read again. */
type TaskRecordLevel = string;

const editorLevel=(person:string,task:string|null):TaskEditorLevel=>openedIdentity({person,task});
const sameEditor=(a:TaskEditorLevel|null,b:TaskEditorLevel|null)=>a!==null&&b!==null&&a.person===b.person&&a.task===b.task;

/** `wall`: drawn at the kitchen wall (TasksWall), whose typeface has no emoji: people are marks and names, never glyphs. */
export function TasksKeeperArea({request=api.tasksRequest,initialUser='',onLeave,wall=false}:{request?:TaskTransport;initialUser?:string;onLeave?:()=>void;wall?:boolean}) {
  // A remount onto an open editor or record (a Back from another door) restores the person it was opened under, and
  // opens it again from a fresh read.
  const [reopenedEditor]=useState(()=>initialOpened<TaskEditorLevel>('tasks-keeper:editor'));
  const [reopenedRecord]=useState(()=>reopenedEditor===null?initialOpened<TaskRecordLevel>('tasks-keeper:record'):null);
  const [user,setUser]=useState(()=>reopenedEditor?.person??reopenedRecord??initialUser),[payload,setPayload]=useState<TasksKeeperPayload|null>(null);
  const [editorAt,setEditorAt]=useState<TaskEditorLevel|null>(reopenedEditor),[editing,setEditing]=useState<SavedTask|undefined>(undefined);
  const [recordOf,setRecordOf]=useState<TaskRecordLevel|null>(reopenedRecord),[record,setRecord]=useState<{person:string;value:TasksRecordPayload}|null>(null);
  const [day,setDay]=useState(''),[busy,setBusy]=useState(false),[problem,setProblem]=useState('');
  const mounted=useRef(true),inFlight=useRef(false),generation=useRef(0);
  // Writes this screen has started and finished (two counts each), and the count the last family read to land began
  // at: that read is fresh enough to hand the editor its starting copy only when no write has started since it went.
  const writes=useRef(0),payloadSince=useRef(-1),payloadNow=useRef(payload);payloadNow.current=payload;
  // An editor waiting for that fresh read (a Forward or a remount); the record's read in flight (any open or close
  // makes an older one's answer open nothing).
  const editorWaiting=useRef<TaskEditorLevel|null>(reopenedEditor?.task!=null?reopenedEditor:null),recordAsk=useRef(0);
  const editorAtNow=useRef(editorAt);editorAtNow.current=editorAt;
  const editorReady=editorAt!==null&&(editorAt.task===null||editing?.id===editorAt.task);
  const recordReady=recordOf!==null&&record?.person===recordOf;
  const view:'parent'|'edit'|'record'=editorReady?'edit':recordReady?'record':'parent';
  // The task editor and the two-week record are opened things (CONTRACT §8.1 O21, O22); on the wall they do nothing.
  useOpened<TaskEditorLevel>('tasks-keeper:editor',editorAt,next=>next===null?closeEditor():openEditor(next));
  useOpened<TaskRecordLevel>('tasks-keeper:record',recordOf,next=>next===null?closeRecord():reopenRecord(next));
  // The writes count each family read in flight began at: a waiting editor starts its own read unless one that began
  // after the last write is already out (fix8: a wait is never passive).
  const readsOut=useRef<number[]>([]);
  const load=async(id=user)=>{const seq=++generation.current,since=writes.current;readsOut.current.push(since);let value:TasksKeeperPayload;try{value=await request<TasksKeeperPayload>(`/keeper${id?`?user=${encodeURIComponent(id)}`:''}`);}catch(error){if(mounted.current&&seq===generation.current)editorReadFailed(error);throw error;}finally{readsOut.current.splice(readsOut.current.indexOf(since),1);}if(mounted.current&&seq===generation.current){setPayload(value);setDay(current=>value.week.some(d=>d.day===current)?current:value.today.day);payloadSince.current=since;if(since===writes.current)settleEditor(value);}return value;};
  useEffect(()=>{mounted.current=true;setPayload(null);setProblem('');void load(user).catch(error=>{if(mounted.current)setProblem(current=>current||error.message);});return()=>{mounted.current=false;generation.current++;};},[request,user]);
  useEffect(()=>{if(reopenedRecord!==null)readRecord(reopenedRecord,true);},[]);
  const run=async(work:()=>Promise<void>)=>{if(inFlight.current)return;inFlight.current=true;setBusy(true);setProblem('');try{await work();}catch(error){if(mounted.current)setProblem(error instanceof Error?error.message:'The change could not be saved.');throw error;}finally{inFlight.current=false;if(mounted.current)setBusy(false);}};
  const act=(work:()=>Promise<void>)=>{void run(work).catch(()=>{});};
  /** A write: every family read sent before it finished may show what it replaced. */
  const writing=async<T,>(work:()=>Promise<T>):Promise<T>=>{writes.current++;try{return await work();}finally{writes.current++;}};

  /** Open the editor from its identity: the path a tap and a Forward share. False when the person showing is someone
   *  else, or the task is gone (archived, or not in a fresh read). */
  function openEditor(level:TaskEditorLevel):boolean{
    editorWaiting.current=null;
    const shown=payloadNow.current;
    if(!shown||shown.user_id!==level.person)return false;
    recordAsk.current++;setRecordOf(null);
    if(level.task===null){setEditing(undefined);setEditorAt(level);return true;}
    if(payloadSince.current===writes.current){
      const task=shown.tasks.find(t=>t.id===level.task&&!t.archived_at);
      if(!task)return false;
      setEditing(task);setEditorAt(level);return true;
    }
    editorWaiting.current=level;editorAtNow.current=level;setEditing(undefined);setEditorAt(level);setProblem('');   // a read after the last write opens it
    ensureFreshPayload();
    return true;
  }
  /** A family read that began after the last write, unless one is already out; a failure is the waiting editor's. */
  function ensureFreshPayload(){if(!readsOut.current.includes(writes.current))void load().catch(()=>{});}
  /** The family read a waiting editor needed failed. An answer that the person or the page is gone or not hers forgets
   *  the level; any other failure keeps it and says so, and the next tap reads again. */
  function editorReadFailed(error:unknown){
    const wanted=editorWaiting.current;
    if(wanted===null)return;
    editorWaiting.current=null;
    if(!sameEditor(editorAtNow.current,wanted))return;
    if(saysGone(error)){forgetOpened('tasks-keeper:editor');closeEditor();return;}
    setProblem('That task could not be opened just now. Tap it again to try again.');
  }
  function closeEditor(){editorWaiting.current=null;editorAtNow.current=null;setEditorAt(null);setEditing(undefined);}
  /** A waiting editor, settled by the fresh family read that just answered. */
  function settleEditor(value:TasksKeeperPayload){
    const wanted=editorWaiting.current;
    if(wanted===null)return;
    editorWaiting.current=null;
    if(!sameEditor(editorAtNow.current,wanted))return;                 // closed or replaced meanwhile
    const task=value.user_id===wanted.person?value.tasks.find(t=>t.id===wanted.task&&!t.archived_at):undefined;
    if(task){setEditing(task);return;}
    forgetOpened('tasks-keeper:editor');closeEditor();
  }
  /** Read a person's two weeks; the record opens when it answers, unless a Back or another open came first. Reopened
   *  (Forward, remount): the level is already in the entry. A failure that says she is gone or not the parent's forgets
   *  it; any other keeps it with words, and the next tap on her two weeks reads again. */
  function readRecord(person:string,reopened:boolean){
    const ask=++recordAsk.current;
    if(reopened){setRecord(null);setRecordOf(person);}
    request<TasksRecordPayload>(`/record?user=${encodeURIComponent(person)}`).then(value=>{
      if(!mounted.current||recordAsk.current!==ask)return;
      setRecord({person,value});setRecordOf(person);
    },(error:unknown)=>{
      if(!mounted.current||recordAsk.current!==ask)return;
      if(reopened&&saysGone(error)){forgetOpened('tasks-keeper:record');setRecordOf(null);}
      setProblem(reopened&&!saysGone(error)?'The two weeks could not be read just now. Tap them again to try again.':error instanceof Error?error.message:'The record could not be opened.');
    });
  }
  function reopenRecord(person:string):boolean{
    if(payloadNow.current?.user_id!==person)return false;                // another person is selected: not hers to show
    closeEditor();readRecord(person,true);return true;
  }
  function closeRecord(){recordAsk.current++;setRecordOf(null);}
  /** The record showing, read again after a change made on it; only while it is still the one showing. */
  const rereadRecord=async(person:string)=>{const ask=recordAsk.current;const value=await request<TasksRecordPayload>(`/record?user=${encodeURIComponent(person)}`);if(mounted.current&&recordAsk.current===ask&&recordOf===person)setRecord({person,value});};

  const sendBack=(input:TaskSendBack,parts?:TaskOccurrence[])=>act(async()=>{const targets=parts?.map(part=>({...input,part:part.part,day:part.day}))??[input];try{await writing(async()=>{for(const target of targets)await request('/send-backs','POST',{...target,user_id:payload!.user_id});});}finally{await load();}if(view==='record')await rereadRecord(payload!.user_id);});
  const mark=(item:TaskOccurrence)=>act(async()=>{await writing(()=>request('/marks','POST',{task_id:item.id,user_id:payload!.user_id,part:item.part,day:payload!.today.day,done:!item.done}));await load();});
  // A save names the task its editor was opened on, and what it does after (the saved copy, closing the editor) lands
  // only while that editor is still the one open: a Back, a Forward or another task opened while it was out is never
  // closed or overwritten by it (fix9).
  const save=async(input:TaskInput,read:boolean)=>run(async()=>{
    let at=editorAtNow.current;
    await writing(()=>saveTaskWithPreference(request,{id:editing?.id,task:input,user:payload!.user_id,read,previousRead:payload!.read_aloud,onSaved:saved=>{if(mounted.current&&at!==null&&sameEditor(editorAtNow.current,at)){at=editorLevel(at.person,saved.id);editorAtNow.current=at;setEditing(saved);setEditorAt(at);}}}));
    await load();if(mounted.current&&sameEditor(editorAtNow.current,at))closeEditor();
  });
  const person=payload?.people.find(p=>p.id===payload.user_id);
  // onLeave marks the routed page (/tasks/keeper); the Keeper's Desk tab embeds
  // this area under its own masthead and keeps the phone head as is.
  return <div className="tasks-page">
    {onLeave?<DeskMasthead heading="Tasks" title="Tasks" sub="The Keeper's desk"/>:null}
    {onLeave?<button className="btn tasks-ground-button tasks-back" onClick={onLeave}>‹ Back to list</button>:null}
    {problem?<p className="tasks-message" role="alert">{problem}</p>:view==='parent'&&(editorAt!==null||recordOf!==null)?<p className="tasks-message" role="status">{editorAt!==null?'Opening the task…':'Opening the two weeks…'}</p>:null}
    {!payload||!person?<p role="status">Opening the family lists…</p>:view==='edit'?<TaskEditor wall={wall} todayItems={payload.today.items.filter(item=>item.id===editing?.id)} onMark={mark} onSendBack={sendBack} person={person} people={payload.people} saved={editing} readAloud={payload.read_aloud} busy={busy} onSave={save} onBack={closeEditor} onArchive={editing?()=>act(async()=>{const id=editing.id,at=editorAtNow.current;await writing(()=>request(`/tasks/${encodeURIComponent(id)}/archive`,'POST'));await load();if(mounted.current&&sameEditor(editorAtNow.current,at))closeEditor();}):undefined}/>:view==='record'&&record?<TaskRecord record={record.value} person={person} people={payload.people} busy={busy} onBack={closeRecord} onSendBack={sendBack} onPardon={(task_id,day,undo)=>act(async()=>{await writing(()=>request('/pardons',undo?'DELETE':'POST',{task_id,user_id:payload.user_id,day}));await rereadRecord(payload.user_id);await load();})}/>:<TaskParent key={payload.user_id} wall={wall} deskHead={!!onLeave} payload={payload} selectedDay={day} busy={busy} onPick={id=>{setUser(id);closeEditor();closeRecord();}} onDay={setDay} onEdit={saved=>{openEditor(editorLevel(payload.user_id,saved.id));}} onAdd={()=>{openEditor(editorLevel(payload.user_id,null));}} onRecord={()=>act(async()=>{const ask=++recordAsk.current,of=payload.user_id;const value=await request<TasksRecordPayload>(`/record?user=${encodeURIComponent(of)}`);if(mounted.current&&recordAsk.current===ask){closeEditor();setRecord({person:of,value});setRecordOf(of);}})} onSendBack={sendBack} onMark={mark} onPin={pin=>run(async()=>{await writing(()=>request(`/people/${encodeURIComponent(payload.user_id)}/pin`,'POST',{pin}));await load();})} onRead={read_aloud=>act(async()=>{await writing(()=>request(`/people/${encodeURIComponent(payload.user_id)}`,'PATCH',{read_aloud}));await load();})}/>}
    {/* Kept mounted (hidden) under an open editor or record, so Back finds the list at its full height and its spot (ISC-45). */}
    {payload?<div hidden={view!=='parent'}><ZoneSettingsSection request={request}/></div>:null}
  </div>;
}
