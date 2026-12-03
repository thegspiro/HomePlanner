import { useState } from 'react';
import type { TaskSendBack } from '../api.ts';
import { TASK_PART_LABEL, taskKey, type TaskOccurrence } from '../tasks-client.ts';

export function TaskTodayControls({items,name,busy,onMark,onSendBack}:{items:TaskOccurrence[];name:string;busy:boolean;onMark:(item:TaskOccurrence)=>void;onSendBack:(input:TaskSendBack)=>void}) {
  const [note,setNote]=useState(''),[step,setStep]=useState('');
  if(!items.length)return null;
  return <fieldset className="tasks-field tasks-today-controls"><legend className="label">Today for {name}</legend>
    {items.map(item=><div key={taskKey(item)} className={item.done?'is-done':''}><div className="tasks-row">
      <button type="button" className="btn btn-quiet tasks-step" aria-pressed={item.done} aria-label={`${item.done?'Untick':'Tick'} ${item.name} · ${TASK_PART_LABEL[item.part]}`} disabled={busy} onClick={()=>onMark(item)}><span className="tasks-box" data-tick={item.done?'':undefined} aria-hidden="true"/><span className="tasks-name">{TASK_PART_LABEL[item.part]}</span><span className="tasks-meta">{item.done?'Done':'To do'}</span></button>
      {item.done?<button type="button" className="btn btn-quiet tasks-small" disabled={busy} onClick={()=>onSendBack({task_id:item.id,part:item.part,day:item.day,...(note.trim()?{note:note.trim()}:{}),...(step?{step_id:step}:{})})}>Send back</button>:null}
    </div></div>)}
    <details className="tasks-send-note"><summary>Send-back note or step (optional)</summary><label className="tasks-field">Note<input maxLength={240} value={note} onChange={e=>setNote(e.currentTarget.value)}/></label>{items[0]?.steps.length?<label className="tasks-field">Step<select value={step} onChange={e=>setStep(e.currentTarget.value)}><option value="">Whole task</option>{items[0].steps.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>:null}</details>
  </fieldset>;
}
