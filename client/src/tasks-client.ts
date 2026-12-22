import { byKids } from './words.ts';
import type { SavedTask, TaskInput, TaskItem, TaskPart, TasksToday } from './api.ts';
import { pictureFor } from '../../shared/tasks-pictures.ts';
import { validateRule, type TaskRule } from '../../shared/tasks-words.ts';
import { documentRetired, onRetired } from './kept.ts';

/** Smooth pass round 3 (A5): the voice a task speaker owns is released the moment the document retires, so nothing
 *  keeps playing behind the neutral screen. A speaker is listed only while it holds a player or a fetch. */
const speaking = new Set<() => void>();
onRetired(() => { for (const stop of [...speaking]) stop(); });

export type TaskTransport = <T>(path: string, method?: string, body?: unknown) => Promise<T>;
export type TaskPerson = {id: string; name: string; glyph: string};
export type TaskOccurrence=Omit<TaskItem,'streak'>&{streak?:number|null};
export type TaskWallSession = {token:string;parent:boolean;user:string};
/** Both success and refusal belong to the session that made the request. */
export function wallSessionTransport(options:{current:()=>TaskWallSession|null;live:()=>boolean;close:()=>void;send:<T>(session:TaskWallSession,path:string,method:string,body?:unknown)=>Promise<T>}):TaskTransport {
  return async<T,>(path:string,method='GET',body?:unknown)=>{
    const opened=options.current();
    if(!opened||!options.live()){options.close();throw new Error('Open your list with your PIN again.');}
    try {
      const value=await options.send<T>(opened,path,method,body);
      if(options.current()!==opened)throw new Error('The wall list has closed.');
      if(!options.live()){options.close();throw new Error('Open your list with your PIN again.');}
      return value;
    } catch(error) {
      if(options.current()===opened&&error instanceof Error&&'status' in error&&error.status===403)options.close();
      throw error;
    }
  };
}
export const TASK_PART_LABEL = {morning:'Morning',afternoon:'Afternoon',evening:'Evening',anytime:'Any time today'};
export const taskKey = (item: {id:string;part:string}) => `${item.id}:${item.part}`;
/** Presentation order only; membership, due dates and turns remain server-owned. */
export function taskPartOrder(current:TaskPart):TaskPart[] {
  const parts:TaskPart[]=['morning','afternoon','evening'];
  const index=parts.indexOf(current);
  return index<0?['anytime',...parts]:[...parts.slice(index),'anytime',...parts.slice(0,index)];
}
export function taskPartGroups<T extends {part:TaskPart}>(items:T[],current:TaskPart) {
  return taskPartOrder(current).map(part=>({part,items:items.filter(item=>item.part===part)})).filter(group=>group.items.length);
}
export function taskRows<T extends {id:string;part:TaskPart;done:boolean}>(items:T[],current:TaskPart) {
  const rows=new Map<string,T[]>();
  for(const group of taskPartGroups(items,current))for(const item of group.items){const row=rows.get(item.id)??[];row.push(item);rows.set(item.id,row);}
  const chronological:TaskPart[]=['morning','afternoon','evening','anytime'];
  return [...rows.values()].map(parts=>({id:parts[0].id,parts,done:parts.every(item=>item.done),words:chronological.filter(part=>parts.some(item=>item.part===part)).map(part=>TASK_PART_LABEL[part]).join(' + ')}));
}
export function taskSections(today: TasksToday) {
  const open=taskPartGroups(today.items.filter(item=>!item.done),today.current_part).flatMap(group=>group.items);
  return {next:open[0],todo:open.slice(1),done:today.items.filter(item=>item.done)};
}
export function taskWeekday(day:string,short=false):string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US',{timeZone:'UTC',weekday:short?'short':'long'});
}
/** Calendar labels only. Due days, order, turns and streaks always come from the server. */
export function taskDayLabel(day: string, short=false): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US',{timeZone:'UTC',weekday:short?'short':'long',month:short?undefined:'long',day:'numeric'});
}
/** When a row is for: its part of the day, or the day an overdue one was for ("From Sunday", "From December 3"). */
export function taskWhenWords(item: Pick<TaskItem,'part'|'overdue_since'>, today: string): string {
  if(!item.overdue_since)return TASK_PART_LABEL[item.part];
  const days=Math.round((Date.parse(today)-Date.parse(item.overdue_since))/86_400_000);
  const from=`From ${days<7?taskWeekday(item.overdue_since):new Date(`${item.overdue_since}T12:00:00Z`).toLocaleDateString('en-US',{timeZone:'UTC',month:'long',day:'numeric'})}`;
  return item.part==='anytime'?from:`${from} · ${TASK_PART_LABEL[item.part]}`;
}
/** The day after a house day, as a day. */
export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T12:00:00Z`)+86_400_000).toISOString().slice(0,10);
}
export function taskDraft(user: string, saved?: SavedTask) {
  return {name:saved?.name??'',picture:saved?.picture??'',parts:saved?.parts??0,
    rule:saved?.rule??{freq:'daily',interval:1} as TaskRule,who:saved?[...saved.who]:[user],
    mode:saved?.mode??'each' as 'each'|'turns',start_person:saved?undefined:user as string|undefined,
    steps:saved?.steps.map(step=>({...step,persisted:true}))??[] as {id:string;name:string;persisted:boolean}[],habit:saved?.habit??false};
}
export type TaskDraft = ReturnType<typeof taskDraft>;
/** A successful task write gives new draft steps durable IDs, even if its
 * separate preference write fails. Preserve anything typed while awaiting it. */
export function acknowledgeTaskSteps(draft:TaskDraft,submitted:TaskDraft['steps'],saved:Pick<SavedTask,'steps'>):TaskDraft {
  const ids=new Map(submitted.filter(step=>step.name.trim()).map((step,i)=>[step.id,saved.steps[i]?.id]));
  const submittedIds=new Set(submitted.map(step=>step.id));
  // Blank submitted steps were removed; reusing their field creates a new step.
  return {...draft,steps:draft.steps.map(step=>{const id=ids.get(step.id);return id?{...step,id,persisted:true}:submittedIds.has(step.id)?{...step,persisted:false}:step;})};
}
export function taskInput(draft: TaskDraft): TaskInput {
  if (!draft.name.trim()) throw new Error('Give the task a name.');
  validateRule(draft.rule);
  return {...draft,name:draft.name.trim(),picture:draft.picture||pictureFor(draft.name),
    steps:draft.steps.filter(step=>step.name.trim()).map(step=>step.persisted?{id:step.id,name:step.name.trim()}:step.name.trim()),
    ...(draft.mode==='turns'&&draft.who.length&&draft.start_person?{start_person:draft.who.includes(draft.start_person)?draft.start_person:draft.who[0]}:{start_person:undefined})};
}

/** Remember a successful task write before the independent person preference,
    so retrying a failed preference edits the same task. The editor stays mounted. */
export async function saveTaskWithPreference(request:TaskTransport,input:{id?:string;task:TaskInput;user:string;read:boolean;previousRead:boolean;onSaved:(saved:SavedTask)=>void}) {
  const saved=await request<SavedTask>(input.id?`/tasks/${encodeURIComponent(input.id)}`:'/tasks',input.id?'PATCH':'POST',input.task);
  input.onSaved(saved);
  if(input.read!==input.previousRead)await request(`/people/${encodeURIComponent(input.user)}`,'PATCH',{read_aloud:input.read});
  return saved;
}

type IdleOptions = {now:()=>number;schedule:(fn:()=>void,ms:number)=>number;cancel:(id:number)=>void;onLock:()=>void;onTick?:(left:number)=>void;onKeepalive?:()=>void};
/** No network polling can keep a wall list open. The deadline advances only on human input. */
export function createWallIdleLock(options: IdleOptions) {
  let deadline=options.now()+60000,active=true,timer:number|undefined,keepaliveTimer:number|undefined,lastKeepalive=-Infinity;
  const stop=()=>{active=false;if(timer!==undefined)options.cancel(timer);if(keepaliveTimer!==undefined)options.cancel(keepaliveTimer);};
  const expire=()=>{if(!active)return;stop();options.onLock();};
  const left=()=>Math.max(0,Math.ceil((deadline-options.now())/1000));
  const check=()=>{if(!active)return;if(options.now()>=deadline){expire();return;}options.onTick?.(left());timer=options.schedule(check,Math.min(1000,deadline-options.now()));};
  const keepalive=()=>{keepaliveTimer=undefined;if(!active)return;if(options.now()>=deadline){expire();return;}lastKeepalive=options.now();options.onKeepalive?.();};
  const touch=()=>{if(!active)return false;if(options.now()>=deadline){expire();return false;}deadline=options.now()+60000;options.onTick?.(60);
    if(options.onKeepalive){
      const wait=lastKeepalive+10000-options.now();
      if(wait<=0){if(keepaliveTimer!==undefined)options.cancel(keepaliveTimer);keepalive();}
      // A trailing send preserves the final input in a burst without polling.
      else if(keepaliveTimer===undefined)keepaliveTimer=options.schedule(keepalive,wait);
    }
    return true;
  };
  timer=options.schedule(check,1000);
  return {touch,left,stop,check};
}

/** Owns one private audio URL; locking discards late generation results and aborts an audio fetch. */
export function createTaskSpeaker(request: TaskTransport, audio: (path:string,signal:AbortSignal)=>Promise<Blob>,
  player: (url:string)=>Pick<HTMLAudioElement,'play'|'pause'|'onended'> = url=>new Audio(url),
  urls: Pick<typeof URL,'createObjectURL'|'revokeObjectURL'> = URL) {
  let controller:AbortController|null=null,playing:ReturnType<typeof player>|null=null,url:string|null=null,readyId:string|null=null;
  const stop=()=>{speaking.delete(stop);controller?.abort();controller=null;playing?.pause();playing=null;if(url)urls.revokeObjectURL(url);url=null;readyId=null;};
  const play=async()=>{try{await playing!.play();}catch{throw new Error(byKids('Daddy’s voice is ready. Tap the picture again.', 'The reading is ready. Tap the picture again.'));}};
  return {stop,async speak(id:string) {
    if(documentRetired())return;
    // A phone can forget the original gesture during generation/fetch. Keep the
    // ready player so the next tap calls play synchronously, before any await.
    if(readyId===id&&playing&&url){await play();return;}
    stop();const current=new AbortController();controller=current;speaking.add(stop);
    const state=await request<{state:string;audio?:string;message?:string}>(`/tasks/${encodeURIComponent(id)}/narration`,'POST');
    if(current.signal.aborted)return;
    if(state.state!=='ready'||!state.audio)throw new Error(state.message??byKids('Daddy’s voice is not ready right now.', 'The reading is not ready right now.'));
    const blob=await audio(state.audio,current.signal);if(current.signal.aborted)return;
    url=urls.createObjectURL(blob);playing=player(url);readyId=id;playing.onended=stop;
    await play();
  }};
}
/** What a tick of this item pays her now in whole Burrow Koin, or null (wall beats F9, ISC-121). Her own list carries
 *  `pays`; the login-free board does not. Read here, beside the type, until the shared item type names the field. */
export function taskPays(item: TaskItem): number | null {
  const pays = (item as TaskItem & { pays?: unknown }).pays;
  return typeof pays === 'number' && Number.isInteger(pays) && pays > 0 ? pays : null;
}

/** One part of the day on her open list at the wall (wall beats ISC-73), and how it stands. */
export type WallListPage = { part: TaskPart; items: TaskItem[]; done: number; total: number; when: 'now' | 'earlier' | 'later' };
const DAY_PARTS: TaskPart[] = ['morning', 'afternoon', 'evening'];
/**
 * Her open list at the wall, one part of the day at a time (wall beats F8, ISC-73): the parts that
 * hold her tasks, in the day's order, each saying whether it is now, earlier or later, and `first`,
 * the part shown when the list opens: the current part, under its word. Tasks for any time of the day
 * stand on the current part's page, after its own. When the current part holds nothing for her, the
 * list opens on the next part with something still to do, else the first part.
 */
export function wallListPages(today: Pick<TasksToday, 'current_part' | 'items'>): { first: TaskPart | null; pages: WallListPage[] } {
  const now = DAY_PARTS.indexOf(today.current_part);
  const anytime = today.items.filter((item) => item.part === 'anytime');
  const pages: WallListPage[] = [];
  for (const [i, part] of DAY_PARTS.entries()) {
    const items = [...today.items.filter((item) => item.part === part), ...(i === now ? anytime : [])];
    if (!items.length) continue;
    pages.push({ part, items, done: items.filter((item) => item.done).length, total: items.length, when: i === now ? 'now' : i < now ? 'earlier' : 'later' });
  }
  // Outside the three parts (no current part), any-time tasks are a page of their own, shown first.
  if (now < 0 && anytime.length) pages.unshift({ part: 'anytime', items: anytime, done: anytime.filter((item) => item.done).length, total: anytime.length, when: 'now' });
  const current = pages.find((page) => page.when === 'now');
  const next = pages.find((page) => page.when === 'later' && page.done < page.total);
  return { first: (current ?? next ?? pages[0])?.part ?? null, pages };
}
