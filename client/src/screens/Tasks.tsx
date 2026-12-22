import { api, type Person, type TasksToday } from '../api.ts';
import { DeskMasthead } from '../desk-head.tsx';
import { TasksListView } from './TaskList.tsx';
import { TasksAheadView } from './TasksAhead.tsx';
import { useTasksToday, useTaskSpeaker } from './useTasks.ts';
import { withoutZoneItems, type ZonePart } from '../zone-mode.ts';
import { placeNotice } from '../notice.ts';
import { kidsOff } from '../words.ts';
import { MyKoinButton } from './MyKoin.tsx';
import '../tasks.css';

// hideZones: the part of a child's running Zone Mode countdown, whose card above already lists those zones.
// showAhead: Tomorrow, Later and No date, on the Tasks page only; Today's card stays today.
export function TasksTodayCard({initial,deskHead=false,phoneTitle,hideZones=null,showAhead=false}:{initial?:TasksToday;deskHead?:boolean;phoneTitle?:string;hideZones?:ZonePart|null;showAhead?:boolean}) {
  const {today,problem,saving,mark,finish,move,savingAhead}=useTasksToday(initial),{voice,hear}=useTaskSpeaker(api.tasksRequest);
  return <div className="tasks-phone">
    {problem?<p ref={el=>placeNotice(el)} className="tasks-message page-notice" role="alert">{problem}</p>:null}
    <p className="tasks-message" role="status">{voice}</p>
    {today?<TasksListView today={hideZones?withoutZoneItems(today,hideZones):today} actions={{saving,onMark:mark,onHear:hear}} deskHead={deskHead} phoneTitle={phoneTitle} ahead={showAhead&&today.ahead?<TasksAheadView ahead={today.ahead} day={today.day} saving={savingAhead} onFinish={finish} onMove={move}/>:null}/>:<p role="status">Opening your list…</p>}
  </div>;
}
export function Tasks({me,go}:{me:Person;go:(href:string)=>void}) {
  return <div className="tasks-page">
    <DeskMasthead heading="Yours today" title="Tasks" sub="Yours today"/>
    {me.role==='admin'||kidsOff()?<nav className="tasks-bar">{me.role==='admin'?<button className="btn btn-quiet" onClick={()=>go('/tasks/family')}>Family lists</button>:null}{kidsOff()?<MyKoinButton key={me.id} go={go}/>:null}</nav>:null}
    <TasksTodayCard key={me.id} deskHead showAhead/>
  </div>;
}
