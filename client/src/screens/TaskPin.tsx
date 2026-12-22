import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api.ts';
import type { TaskPerson } from '../tasks-client.ts';
import { NumberPad } from '../wall/kit/NumberPad.tsx';
import { TaskPersonMark } from './TaskMarks.tsx';
import { byKids } from '../words.ts';

export function TaskOverlay({children,onClose,label}:{children:ReactNode;onClose:()=>void;label:string}) {
  const root=useRef<HTMLDivElement>(null),close=useRef(onClose);close.current=onClose;
  useEffect(()=>{const opener=document.activeElement as HTMLElement|null;(root.current?.querySelector<HTMLElement>('button,input')??root.current)?.focus();
    const focus=(event:FocusEvent)=>{if(event.target instanceof Node&&!root.current?.contains(event.target))root.current?.focus();};
    document.addEventListener('focusin',focus);return()=>{document.removeEventListener('focusin',focus);opener?.focus();};},[]);
  return <div className="tasks-overlay" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={root} onKeyDown={e=>{
    if(e.key==='Escape'){e.preventDefault();close.current();}
    if(e.key==='Tab'){const controls=Array.from(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,[tabindex="0"]')??[]).filter(el=>el.getClientRects().length);const first=controls[0],last=controls.at(-1);if(!first){e.preventDefault();return;}if(e.shiftKey&&(document.activeElement===first||document.activeElement===root.current)){e.preventDefault();last?.focus();}else if(!e.shiftKey&&(document.activeElement===last||document.activeElement===root.current)){e.preventDefault();first.focus();}}
  }}>{children}</div>;
}
export function TaskPin({person,parentEntry,onOpened,onBack}:{person:TaskPerson;parentEntry?:TaskPerson;onOpened:(session:{token:string;parent:boolean;user:string})=>void;onBack:()=>void}) {
  const [pin,setPin]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[wait,setWait]=useState(0);
  const mounted=useRef(true),pending=useRef(false),deadline=useRef(0),pinRef=useRef('');
  useEffect(()=>{mounted.current=true;const timer=setInterval(()=>setWait(Math.max(0,Math.ceil((deadline.current-Date.now())/1000))),250);return()=>{mounted.current=false;clearInterval(timer);};},[]);
  // A keyboard's digits, beside the pad's own keys (the wall is touch, a desk may type).
  const digit=(key:string)=>{
    if(pending.current||Date.now()<deadline.current)return;
    if(key==='back'){pinRef.current=pinRef.current.slice(0,-1);setPin(pinRef.current);return;}
    const value=pinRef.current+key;if(value.length>4)return;pinRef.current=value;setPin(value);setMessage('');
    if(value.length===4)void submit(value);
  };
  const submit=async(value:string)=>{
    if(pending.current||Date.now()<deadline.current)return;
    pending.current=true;setBusy(true);pinRef.current='';setPin('');
    try{const response=await api.openTasksWall(person.id,value);
      if(!mounted.current){if(response.state==='open')void api.tasksWall('/close',response.wall_session,'DELETE').catch(()=>{});return;}
      if(response.state==='open'){
        if(parentEntry&&!response.parent){await api.tasksWall('/close',response.wall_session,'DELETE');setMessage(byKids('Use a parent PIN to change the family lists.','Use a Keeper’s PIN for that.'));}
        else onOpened({token:response.wall_session,parent:response.parent,user:response.user_id});
      }else {deadline.current=Date.now()+response.wait_seconds*1000;setWait(response.wait_seconds);setMessage(response.state==='wait'?'Take a breath, then try again.':'That PIN did not open the list. Try again.');}
    }catch(error){if(mounted.current)setMessage(error instanceof Error?error.message:'The list could not be opened.');}
    finally{pending.current=false;if(mounted.current)setBusy(false);}
  };
  // The foundation's number pad (wall/kit/NumberPad.tsx): four dots and the count in words, the PIN sent at its fourth digit.
  const status=busy?'Opening…':wait?`Try again in ${wait} seconds.`:message;
  return <TaskOverlay label={`${parentEntry?.name??person.name} PIN`} onClose={onBack}><section className="card tasks-pin tasks-pin-card" onKeyDown={e=>{if(e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey)return;if(/^\d$/.test(e.key)){e.preventDefault();digit(e.key);}else if(e.key==='Backspace'){e.preventDefault();digit('back');}}}>
    <span className="tasks-pin-glyph" aria-hidden="true"><TaskPersonMark id={(parentEntry??person).id} name={(parentEntry??person).name} size={96}/></span>
    <NumberPad value={pin} onChange={value=>{pinRef.current=value;setPin(value);setMessage('');}} onComplete={value=>void submit(value)} disabled={busy||wait>0}
      heading={parentEntry&&parentEntry.id!==person.id?`${parentEntry.name}, your parent PIN · open ${person.name}’s list`:`${person.name}, your PIN`} note={<span role="status">{status||(parentEntry&&parentEntry.id===person.id?'Four numbers open the controls.':'Four numbers open your list.')}</span>}/>
    <button className="btn btn-quiet" onClick={onBack}>Back to the board</button>
  </section></TaskOverlay>;
}
