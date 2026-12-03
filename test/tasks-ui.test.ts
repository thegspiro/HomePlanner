import { afterEach, expect, test } from 'bun:test';
import { house, cleanupTasks } from './fixtures/tasks.ts';
import { userId } from '../server/seed.ts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TasksListView } from '../client/src/screens/TaskList.tsx';
import { TasksBoardView } from '../client/src/screens/TasksWall.tsx';
import { TaskParent } from '../client/src/screens/TaskParent.tsx';
import { TaskEditor } from '../client/src/screens/TaskEditor.tsx';
import { TaskRecord } from '../client/src/screens/TaskRecord.tsx';
import { TaskPin } from '../client/src/screens/TaskPin.tsx';
import type { TasksBoard, TasksToday, TasksKeeperPayload, TasksRecordPayload } from '../client/src/api.ts';
import { CHRISTMAS_THEMES, themeBlock, tokenThemes } from './fixtures/christmas-looks.ts';

// Christmas ISC-50: every contrast sweep in this file reads its theme list from design/tokens.css.
test('the contrast sweeps here cover every theme in design/tokens.css, the three Christmas looks included', () => {
  expect(tokenThemes()).toEqual(expect.arrayContaining(['base', 'halloween', ...CHRISTMAS_THEMES]));
  for (const theme of tokenThemes()) expect(themeBlock(theme).length, theme).toBeGreaterThan(100);
});

afterEach(cleanupTasks);

// Rewritten openly under Alex's decision of 2026-11-22 (run ISA wall-kit, Decisions Q8
// and Q19; ISC-150). The 2026-10-24 rule was "no points on any kid screen" and no cross-girl totals.
// Now Burrow Koin is a girl's own balance, which may be shown, and what a task pays, on her own list.
// Still refused: ranking, a leaderboard, sorting the girls by amount, a family total, and the private
// `worth` column by its own name.
test('Burrow Koin under Alex\'s 2026-11-22 decision: a balance per girl is allowed; no payload ranks, sorts or totals the girls',async()=>{
  const {app,call}=house();
  // Balances out of order in both directions, so a payload sorted by amount, most first or least
  // first, differs from family order (the Koin review's note that rising amounts let an ascending sort pass).
  const girls=['Maya','Leo','Nora','Eli'];
  const amounts=[21,7,42,14];
  girls.forEach((name,i)=>{
    app.db.query('INSERT INTO tasks_koin_people(user_id,earns,set_by,set_at) VALUES (?,1,?,?)').run(userId(name),userId('Sam'),new Date().toISOString());
    app.db.query("INSERT INTO tasks_koin(user_id,kind,amount,request_key,reason,by_person,actor,via,at) VALUES (?,'give',?,?,'A made-up reason',?,?,'phone',?)").run(userId(name),amounts[i],`ui-order-key-${i}`,userId('Sam'),`user:${userId('Sam')}`,new Date().toISOString());
  });
  const byAmount=(dir:1|-1)=>girls.map((name,i)=>({id:userId(name),n:amounts[i]!})).sort((a,b)=>dir*(a.n-b.n)).map(p=>p.id);
  expect(byAmount(1)).not.toEqual(girls.map(userId));expect(byAmount(-1)).not.toEqual(girls.map(userId));
  expect((await call('Sam','/api/m/tasks/tasks/task_seed_bed','PATCH',{worth:2})).status).toBe(200);
  const corpus=[];
  for(const path of ['/api/m/tasks/today',`/api/m/tasks/keeper?user=${userId('Nora')}`,`/api/m/tasks/record?user=${userId('Nora')}`,'/api/panel/m/tasks/today','/api/m/tasks/koin/family']){
    const response=await call('Sam',path);expect(response.status).toBe(200);corpus.push(await response.json());
  }
  expect(corpus.length).toBe(5);
  const text=JSON.stringify(corpus);expect(text.length).toBeGreaterThan(2000);
  expect(text).not.toMatch(/"(?:points|allowance|prize|leaderboard|rank|ranking|place|position|percentage|percent|total|totals|sum|worth|reward)"/i);
  // Allowed now, and present: her balance and what a task pays.
  expect(text).toContain('"balance"');expect(text).toContain('"pays"');
  // The girls stay in family order, never sorted by amount.
  const koin=corpus[4];
  expect(koin.people.map((p:any)=>p.id)).toEqual(girls.map(userId));
  expect(koin.people.map((p:any)=>p.balance)).toEqual(amounts);
  expect(koin.people.map((p:any)=>p.id)).not.toEqual(byAmount(1));expect(koin.people.map((p:any)=>p.id)).not.toEqual(byAmount(-1));
  const board=corpus[3];expect(board.lists).toHaveLength(4);
  for(const list of board.lists){expect(list.items.length).toBeGreaterThan(0);for(const item of list.items){expect(item).not.toHaveProperty('streak');expect(typeof item.flame).toBe('boolean');expect(['done','to_do','sent_back']).toContain(item.state);}}
  const keeper=corpus[1];expect(keeper.week).toHaveLength(7);expect(keeper.people).toHaveLength(6);expect(keeper.tasks.length).toBeGreaterThan(0);
});

test('the public board keeps the current part first even when it is done and a later part is unfinished',async()=>{
  const {call}=house(),girl=userId('Nora');
  await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_teeth',part:'morning',done:true});
  const board=await (await call('Sam','/api/panel/m/tasks/today')).json(),items=board.lists.find((p:any)=>p.id===girl).items;
  const lastMorning=items.findLastIndex((i:any)=>i.part==='morning'),firstEvening=items.findIndex((i:any)=>i.part==='evening');
  expect(lastMorning).toBeGreaterThanOrEqual(0);expect(firstEvening).toBeGreaterThan(lastMorning);
});

const render=(node:Parameters<typeof renderToStaticMarkup>[0])=>renderToStaticMarkup(node);
const noop=()=>{};
test('kid-screen successor: real populated personal, rest and PIN screens have no reward or ranking vocabulary',async()=>{
  const {call}=house(),girl=userId('Nora');
  await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_bed',part:'morning',done:true});
  const today:TasksToday=await (await call('Nora','/api/m/tasks/today')).json();
  const board:TasksBoard=await (await call('Nora','/api/panel/m/tasks/today')).json();
  const person=board.lists.find(p=>p.id===girl)!;
  const personal=render(createElement(TasksListView,{today,actions:{onMark:noop,onHear:noop}}));
  const rest=render(createElement(TasksBoardView,{board,onFace:noop,onParent:noop}));
  const pin=render(createElement(TaskPin,{person,onOpened:noop,onBack:noop}));
  const corpus=[personal,rest,pin];expect(corpus).toHaveLength(3);for(const html of corpus){expect(html.length).toBeGreaterThan(1000);expect(html).not.toMatch(/\b(?:points|allowance|prize|leaderboard|rank|ranking|percentage|percent|total|totals|worth|reward|overdue)\b/i);}
  expect(personal).toContain('Up next');expect(personal).toContain('Still to do');
  expect(personal).toMatch(/<details class="card tasks-done"><summary/);expect(personal).not.toMatch(/<details[^>]*tasks-done[^>]*open/);
  expect(personal.indexOf('Up next')).toBeLessThan(personal.indexOf('Still to do'));
  expect(personal).toContain('Untick Make your bed');expect(personal).toContain('is-done');expect(personal).toContain('aria-pressed="true"');
  expect(rest).not.toContain('tasks-streak');expect(rest).not.toMatch(/\d+ days/);expect(rest).toContain('habit, streak alive');
  // Restated for Burrow Koin's release G4 (2026-11-22): the PIN is the foundation's number pad, its twelve keys
  // (1 to 9, Clear, 0, Back) plus the one way back to the board, where it was twelve quiet keys and that button.
  expect(pin.match(/class="wall-kit-pad-key[ "]/g)?.length).toBe(12);expect(pin.match(/class="btn btn-quiet"/g)?.length).toBe(1);expect(pin).toContain('aria-modal="true"');
});

test('steps, sent-back notes and private streaks render from server fields; voice follows the person setting',async()=>{
  const {call}=house(),girl=userId('Maya');
  const task=await (await call('Sam','/api/m/tasks/tasks','POST',{name:'Fold the laundry',who:[girl],habit:true,steps:['Towels','Put away']})).json();
  await call('Maya','/api/m/tasks/marks','POST',{task_id:task.id,done:true});
  await call('Sam','/api/m/tasks/send-backs','POST',{task_id:task.id,user_id:girl,note:'Towels on the shelf'});
  const today:TasksToday=await (await call('Maya','/api/m/tasks/today')).json();
  const html=render(createElement(TasksListView,{today,actions:{onMark:noop,onHear:noop}}));
  expect(html).toContain('Towels on the shelf');expect(html).toContain('Towels');expect(html).not.toContain('0 day streak');expect(html).toContain('tasks-steps');
  const quiet=render(createElement(TasksListView,{today:{...today,read_aloud:false},actions:{onMark:noop,onHear:noop}}));
  expect(quiet).not.toContain('aria-label="Hear');
});

test('parent screens expose the selected girl, seven-day picker, daily defaults and direct record actions',async()=>{
  const {call}=house(),girl=userId('Nora');
  await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_bed',part:'morning',done:true});
  await call('Sam','/api/m/tasks/pardons','POST',{task_id:'task_seed_teeth',user_id:girl,day:'2026-10-24'});
  const payload:TasksKeeperPayload=await (await call('Sam',`/api/m/tasks/keeper?user=${girl}`)).json();
  const record:TasksRecordPayload=await (await call('Sam',`/api/m/tasks/record?user=${girl}`)).json();
  const person=payload.people.find(p=>p.id===girl)!;
  const parent=render(createElement(TaskParent,{payload,selectedDay:payload.today.day,busy:false,onPick:noop,onDay:noop,onEdit:noop,onAdd:noop,onRecord:noop,onSendBack:noop,onPin:async()=>{},onRead:noop}));
  expect(parent).toContain('Send back');expect(parent).toContain('Add a task for Nora');expect(parent.match(/class="btn btn-quiet" aria-pressed=/g)).toHaveLength(7);
  const editor=render(createElement(TaskEditor,{person,people:payload.people,readAloud:payload.read_aloud,busy:false,onSave:async()=>{},onBack:noop}));
  expect(editor).toContain('type="submit"');expect(editor).toContain('Every day');expect(editor).toContain('When in the day');expect(editor).toContain('Read it out loud');expect(editor).not.toContain('worth');
  const history=render(createElement(TaskRecord,{record,person,people:payload.people,busy:false,onPardon:noop,onSendBack:noop,onBack:noop}));
  expect(history).toContain('Restore streak for');expect(history).toContain('Undo pardon for');expect(history).toContain('Send back Make your bed');expect(history.match(/scope="col"/g)).toHaveLength(15);
});

test('Tasks UI uses token colours and shared atoms, with no inline styling or background transitions',()=>{
  const root=join(import.meta.dir,'..'),screens=join(root,'client/src/screens');
  const files=readdirSync(screens).filter(name=>/^(?:Task|useTasks).*\.(?:tsx|ts)$/.test(name));
  expect(files.length).toBeGreaterThanOrEqual(9);
  const sources=files.map(name=>readFileSync(join(screens,name),'utf8'));
  for(const source of sources){expect(source).not.toMatch(/style\s*=|#[\da-f]{3,8}\b|rgba?\(|hsla?\(/i);}
  const corpus=sources.join('\n');for(const atom of ['btn','card','page-title','label'])expect(corpus).toContain(atom);
  expect(corpus).not.toContain('crypto.randomUUID');
  const css=readFileSync(join(root,'client/src/tasks.css'),'utf8');expect(css.length).toBeGreaterThan(5000);
  expect(css).not.toMatch(/#[\da-f]{3,8}\b|rgba?\(|hsla?\(|transition[^;]*background/i);
  expect(css).not.toMatch(/color:\s*(?:white|black|red|green|teal|orange)\b/i);
  expect(css).toContain('height: 84px');expect(css).toContain('min-width: 84px');expect(css).toContain('100dvh');
  expect(css).toContain('.tasks-wall-page > .tasks-board-base');
  expect(css).not.toMatch(/\.tasks-wall-page\s*>\s*div\s*\{/);
  expect(css).toMatch(/\.tasks-overlay\s*\{\s*position:\s*fixed/);
  expect(css).toContain('touch-action: pan-y');expect(css).toContain('touch-action: pan-x');
  const wall=readFileSync(join(screens,'TasksWall.tsx'),'utf8');expect(wall).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
  expect(wall).not.toContain('onScrollCapture={touch}');
  for(const input of ['onPointerDownCapture','onPointerUpCapture','onTouchMoveCapture','onTouchEndCapture','onWheelCapture','onKeyDownCapture'])expect(wall).toContain(`${input}={touch}`);
  expect(readFileSync(join(screens,'Home.tsx'),'utf8')).toContain('<TasksTodayCard');
  // The 1920x1080 wall (run ISA burrow-wall-command-center) hosts the full board behind FAMILY, not a compact one on the home board.
  expect(readFileSync(join(root,'client/src/wall/views/WallFamily.tsx'),'utf8')).toMatch(/<TasksWall\s+initial=\{blocks\.tasks\}\s+hosted\s/);
  expect(readFileSync(join(root,'client/src/App.tsx'),'utf8')).toContain("path === '/panel/tasks'");
  expect(readFileSync(join(screens,'TasksKeeper.tsx'),'utf8')).not.toContain("key={editing?.id");
});

test('the actual Tasks text tokens clear 4.5:1 on their painted surfaces in both themes',()=>{
  const tokens=readFileSync(new URL('../design/tokens.css',import.meta.url),'utf8');
  const luminance=(hex:string)=>{const c=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return c[0]*.2126+c[1]*.7152+c[2]*.0722;};
  const pairs=[['ink','surface'],['ink','surface-2'],['ink-2','surface'],['ink-2','surface-2'],['ink-2','surface-3'],['accent-ink','surface-2'],['surface','accent'],['on-bg','bg'],['on-bg','bg-2'],['on-bg-2','bg'],['on-bg-2','bg-2'],['on-bg-3','bg'],['disabled-ink','disabled-bg']];
  expect(pairs.length).toBeGreaterThan(10);
  for (const theme of tokenThemes(tokens)){
    const section=themeBlock(theme, tokens);
    const value=(key:string)=>{const match=new RegExp(`--${key}:\\s*(#[a-fA-F0-9]{6})`).exec(section)?.[1];expect(match,`${theme} ${key}`).toBeDefined();return luminance(match!);};
    for(const [ink,ground] of pairs){const a=value(ink),b=value(ground);expect((Math.max(a,b)+.05)/(Math.min(a,b)+.05),`${theme} ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);}
  }
  const css=readFileSync(new URL('../client/src/tasks.css',import.meta.url),'utf8');
  expect(css).toMatch(/\.tasks-list \.card \.page-title[^{}]*\{\s*color: var\(--ink\)/);
  expect(css).not.toContain('var(--ink-3)');
});
