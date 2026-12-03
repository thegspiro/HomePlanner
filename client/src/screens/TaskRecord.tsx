import type { TasksRecordPayload, TaskSendBack } from '../api.ts';
import { taskDayLabel, type TaskPerson } from '../tasks-client.ts';
import { TaskPictureMark } from './TaskMarks.tsx';
type RecordTask=TasksRecordPayload['tasks'][number];
type Cell=RecordTask['cells'][number];
/**
 * Each day's state as a mark of its own shape, beside its word in the key and in every cell's name: a drawn tick
 * (done), a cross, the letter P, a back arrow and a dot. Drawn the same on the phone and at the kitchen wall,
 * whose one typeface (P052) has no tick and no return arrow, so neither is ever a character here.
 */
const SYMBOL:Record<Cell['state'],string>={done:'',not_done:'×',pardoned:'P',sent_back:'←',not_due:'·'};
const WORDS={done:'done',not_done:'not done',pardoned:'pardoned',sent_back:'sent back',not_due:'not due'};
function DayMark({state}:{state:Cell['state']}){return state==='done'?<span className="tasks-tick-mark" aria-hidden="true"/>:<>{SYMBOL[state]}</>;}
export function TaskRecord({record,person,people,busy,onPardon,onSendBack,onBack}:{record:TasksRecordPayload;person:TaskPerson;people:TaskPerson[];busy:boolean;onPardon:(task:string,day:string,undo:boolean)=>void;onSendBack:(input:TaskSendBack)=>void;onBack:()=>void}) {
  const action=(task:RecordTask,cell:Cell)=>{
    if(cell.state==='done'){const part=cell.parts.find(p=>p.done);if(part)onSendBack({task_id:task.id,user_id:record.user_id,day:cell.day,part:part.part});}
    else onPardon(task.id,cell.day,cell.state==='pardoned');
  };
  const actionWords=(task:RecordTask,cell:Cell)=>`${cell.state==='done'?'Send back':cell.state==='pardoned'?'Undo pardon for':'Restore streak for'} ${task.name} · ${taskDayLabel(cell.day)}`;
  return <section className="tasks-phone">
    <header className="tasks-bar"><h1 className="page-title">{person.name}</h1><button className="btn btn-quiet" onClick={onBack}>‹ Back</button></header>
    <p className="tasks-sub">The last two weeks · tap a day not done or sent back to restore it, a pardoned day to undo the pardon, a done day to send it back.</p>
    <div className="card tasks-record"><div className="tasks-record-scroll" tabIndex={0} role="region" aria-label="Two-week task record; scroll sideways for every day">
      <table><caption className="tasks-sr">{person.name}’s last two weeks</caption><thead><tr><th scope="col">Task</th>{record.days.map(day=><th key={day} scope="col">{taskDayLabel(day,true)}</th>)}</tr></thead><tbody>{record.tasks.map(task=><tr key={task.id}>
        <th scope="row"><TaskPictureMark picture={task.picture} name={task.name} size={28}/> {task.name}{task.habit&&task.streak!==null&&task.streak>0?<small>{task.streak}-day streak</small>:null}</th>
        {task.cells.map(cell=><td key={cell.day} data-state={cell.state}>{cell.state==='not_due'?<span className="tasks-record-empty" aria-label="not due">·</span>:<button className={`btn btn-quiet tasks-cell tasks-cell-${cell.state}`} disabled={busy} aria-label={actionWords(task,cell)} title={`${WORDS[cell.state]} · ${actionWords(task,cell)}`} onClick={()=>action(task,cell)}><DayMark state={cell.state}/></button>}</td>)}
      </tr>)}</tbody></table>
    </div><div className="tasks-key">{Object.entries(WORDS).map(([key,word])=><span key={key}><b><DayMark state={key as Cell['state']}/></b> {word}</span>)}</div></div>
    <section className="card tasks-record-notes" aria-label="Record notes">{record.tasks.flatMap(task=>task.cells.filter(cell=>cell.state==='pardoned'||cell.state==='sent_back').map(cell=><p key={`${task.id}:${cell.day}`}>
      {task.name} · {taskDayLabel(cell.day,true)} · {cell.state==='pardoned'?`pardoned by ${people.find(p=>p.id===cell.pardon?.by_person)?.name??'a parent'}`:`sent back${cell.parts.filter(p=>p.sent_back&&p.note).map(p=>`: ${p.note}`).join('')}`}
    </p>))}<p className="tasks-meta">A pardon keeps the record and restores the streak. Undo removes the pardon. Scroll the record sideways to see every day.</p></section>
  </section>;
}
