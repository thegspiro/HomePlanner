/** Offline, isolated real-Chrome proof of /tasks/family. No personal profile or live DB.
 * bun test/fixtures/tasks-family-capture.ts <new directory under this worktree's var> */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const repo = resolve(import.meta.dir, '../..'), root = resolve(process.argv[2] ?? join(repo, 'var/tasks-family-capture'));
const inside = relative(join(repo, 'var'), root);
if (!inside || inside.startsWith('..') || inside.startsWith('/')) throw new Error('Use a new directory under this worktree’s var');
mkdirSync(root);
for (const key of Object.keys(process.env)) if (key.startsWith('BURROW_')) delete process.env[key];
Object.assign(process.env, { BURROW_TZ: 'America/Chicago', BURROW_MEDIA: join(root, 'media'), BURROW_NARRATION: join(root, 'narration'), BURROW_ANKI_MANIFEST: '' });
const DateBase = Date;
let at = DateBase.parse('2026-10-23T16:00:00Z');
globalThis.Date = class extends DateBase {
  constructor(value?: string | number | Date) { super(value instanceof DateBase ? value.getTime() : value ?? at); }
  static now() { return at; }
} as DateConstructor;
const { createApp } = await import('../../server/app.ts'), { seedUsers, userId } = await import('../../server/seed.ts');
const { COOKIE } = await import('../../server/auth.ts'), { sha256 } = await import('../../server/lib/ids.ts');
const { tokenThemes } = await import('./christmas-looks.ts');
const app = createApp(':memory:'); seedUsers(app.db);
const raw = crypto.randomUUID();
app.db.query("INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES (?,?,?,'2099-01-01')").run(sha256(raw), userId('Sam'), new Date().toISOString());
const cookie = `${COOKIE}=${raw}`;
async function call(path: string, body?: unknown) {
  const response = await app.fetch(new Request(`http://burrow.local/api/m/tasks${path}`, { method: body ? 'POST' : 'GET', headers: { cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  if (!response.ok) throw new Error(`Fixture ${path}: ${response.status}`);
  return response.json();
}
for (const day of ['23', '24', '25']) {
  at = DateBase.parse(`2026-10-${day}T23:00:00Z`);
  for (const name of ['Maya', 'Leo', 'Nora', 'Eli', 'Maya', 'Eli']) {
    for (const [task_id, part] of [['task_seed_bed', 'morning'], ['task_seed_teeth', 'morning'], ['task_seed_teeth', 'evening']]) {
      await call('/marks', { user_id: userId(name), task_id, part, done: true });
    }
  }
}
at = DateBase.parse('2026-10-26T23:00:00Z');
for (const name of ['Maya', 'Leo', 'Nora']) {
  const today = await call(`/today?user=${userId(name)}`);
  for (const item of today.items) if (name === 'Leo' || item.part === 'morning') await call('/marks', { user_id: userId(name), task_id: item.id, part: item.part, done: true });
}
const openTask=await call('/tasks', { name: 'Feed the dog', who: [userId('Maya')], parts: 4 });
const stepTask=await call('/tasks', {name:'__fixture__ repeated step save',who:[userId('Maya')],parts:4});
await call('/tasks', { name: '__fixture__ zero-streak habit', who: [userId('Eli')], habit: true });
await call('/send-backs', { task_id: 'task_seed_zone_3', user_id: userId('Nora'), part: 'evening', note: 'Mirror too' });
// Empty-day fixture without altering any durable checkout data.
app.db.query('UPDATE tasks_tasks SET archived_at=? WHERE id=?').run(new Date().toISOString(), 'task_seed_zone_10');
const { tasksIn, saveTask } = await import('../../server/modules/tasks/model.ts');
for (const task of tasksIn(app.db)) if (task.who.includes(userId('Eli'))) saveTask(app.db, { ...task, who: task.who.filter(id => id !== userId('Eli')) });
const build = await Bun.build({ entrypoints: [join(repo, 'client/src/main.tsx')], outdir: join(root, 'assets'), target: 'browser', naming: '[name].[ext]', external: ['/map/*'], define: { 'process.env.NODE_ENV': '"production"' } });
if (!build.success) throw new Error(build.logs.join('\n'));
const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/main.css"></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>';
const requests: string[] = [], errors: string[] = [];
let failNextSave=false,failNextPreference=false,failNextFamily=false;
let external = 0;
globalThis.fetch = (() => { external++; throw new Error('Capture fixture refuses external network'); }) as unknown as typeof fetch;
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/')) {
    requests.push(`${req.method} ${url.pathname}${url.search}`);
    if(failNextSave&&req.method==='PATCH'&&url.pathname.startsWith('/api/m/tasks/tasks/')){failNextSave=false;return new Response(JSON.stringify({error:'bad_request',message:'__fixture__ save refused'}),{status:400,headers:{'content-type':'application/json'}});}
    if(failNextPreference&&req.method==='PATCH'&&url.pathname.startsWith('/api/m/tasks/people/')){failNextPreference=false;return new Response(JSON.stringify({error:'bad_request',message:'__fixture__ preference refused'}),{status:400,headers:{'content-type':'application/json'}});}
    if(failNextFamily&&req.method==='GET'&&url.pathname==='/api/m/tasks/family'){failNextFamily=false;return new Response(JSON.stringify({error:'unavailable',message:'__fixture__ family refresh refused'}),{status:503,headers:{'content-type':'application/json'}});}
    const headers = new Headers(req.headers); headers.set('cookie', cookie); headers.set('host', 'burrow.local'); headers.delete('origin'); headers.delete('referer');
    return app.fetch(new Request(`http://burrow.local${url.pathname}${url.search}`, { method: req.method, headers, ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body: await req.arrayBuffer() }) }));
  }
  if (/^\/main\.(js|css)$/.test(url.pathname)) return new Response(Bun.file(join(root, 'assets', url.pathname)), { headers: { 'content-type': url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css' } });
  if (url.pathname.startsWith('/map/')) return new Response(Bun.file(join(repo, 'client/public', url.pathname)));
  return new Response(html, { headers: { 'content-type': 'text/html' } });
} });
const chrome = Bun.spawn(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-sync', '--disable-extensions', '--disable-component-update', '--disable-default-apps', `--user-data-dir=${join(root, 'chrome-profile')}`, '--remote-debugging-port=0', 'about:blank'], { stdout: 'ignore', stderr: 'pipe' });
let ws: WebSocket | undefined;
try {
  const reader = chrome.stderr.getReader(); let stderr = '', wsUrl = '';
  while (!wsUrl) { const chunk = await reader.read(); if (chunk.done) throw new Error('Chrome exited'); stderr += new TextDecoder().decode(chunk.value); wsUrl = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr)?.[1] ?? ''; }
  void (async () => { while (!(await reader.read()).done) {} })();
  ws = new WebSocket(wsUrl);
  await new Promise<void>((yes, no) => { ws!.onopen = () => yes(); ws!.onerror = () => no(new Error('Chrome connection failed')); });
  let serial = 0;
  const pending = new Map<number, { yes: (v: any) => void; no: (e: Error) => void }>();
  const rpc = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> => new Promise((yes, no) => { const id = ++serial; pending.set(id, { yes, no }); ws!.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
  ws.onmessage = event => { const message = JSON.parse(String(event.data)); if (message.id) { const p = pending.get(message.id); pending.delete(message.id); if (message.error) p?.no(new Error(message.error.message)); else p?.yes(message.result); } else if (message.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(message.params)); };
  const target = await rpc('Target.createTarget', { url: 'about:blank' }), { sessionId } = await rpc('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  const run = (method: string, params: Record<string, unknown> = {}) => rpc(method, params, sessionId);
  async function evaluate(expression: string) { const v = await run('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (v.exceptionDetails) throw new Error(JSON.stringify(v.exceptionDetails)); return v.result.value; }
  async function until(expression: string) { for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await Bun.sleep(50); } await capture('failure.png');writeFileSync(join(root,'failure.json'),JSON.stringify({expression,state:await evaluate("({text:document.body.innerText,focus:document.activeElement?.outerHTML,inputs:[...document.querySelectorAll('input')].map(e=>({value:e.value,type:e.type}))})"),errors},null,2));throw new Error(`Page did not become ready: ${expression}`); }
  async function click(selector: string,withoutFocus=false) {
    const rect = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+Math.min(24,r.height/2)}})()`);
    await run('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...rect });
    if(withoutFocus)await evaluate('document.activeElement.blur()');
    await run('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...rect });
  }
  async function key(key: string,code=key,modifiers=0){await run('Input.dispatchKeyEvent',{type:'keyDown',key,code,modifiers});await run('Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers});}
  async function fill(selector:string,text:string){await click(selector);await run('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:4,commands:['selectAll']});await key('Backspace');await run('Input.insertText',{text});await until(`document.querySelector(${JSON.stringify(selector)}).value===${JSON.stringify(text)}`);}
  function assert(value:unknown,message:string):asserts value{if(!value)throw new Error(message);}
  async function capture(name:string){const shot=await run('Page.captureScreenshot',{format:'png'});writeFileSync(join(root,name),Buffer.from(shot.data,'base64'));}
  await run('Runtime.enable'); await run('Page.enable');
  await run('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await run('Page.navigate', { url: `${server.url}tasks` });
  await until("[...document.querySelectorAll('button')].some(e=>e.textContent==='Family lists')");
  const familyButton = await evaluate("[...document.querySelectorAll('button')].find(e=>e.textContent==='Family lists').outerHTML");
  if (!familyButton) throw new Error('Missing Family lists link');
  await evaluate("[...document.querySelectorAll('button')].find(e=>e.textContent==='Family lists').setAttribute('data-fixture-family','')");
  await click('[data-fixture-family]');
  await until("location.pathname==='/tasks/family'&&document.querySelectorAll('.tasks-family-card').length===6");
  const metrics: unknown[] = [],interactions:string[]=[];
  // Every theme block in tokens.css (Christmas ISC-50), never a hard-coded list.
  for (const theme of tokenThemes()) {
    await evaluate(`document.documentElement.setAttribute('data-theme',${JSON.stringify(theme)});window.scrollTo(0,0)`);
    const shot = await run('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(root, `family-${theme}-390x844.png`), Buffer.from(shot.data, 'base64'));
    metrics.push(await evaluate(`(()=>{const cards=[...document.querySelectorAll('.tasks-family-card')];const lum=c=>{const v=c.match(/[\\d.]+/g).slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722};const text=[...document.querySelectorAll('.tasks-family *')].filter(e=>[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()));const contrast=text.map(e=>{let b=e;while(b&&getComputedStyle(b).backgroundColor==='rgba(0, 0, 0, 0)')b=b.parentElement;const a=lum(getComputedStyle(e).color),c=lum(getComputedStyle(b).backgroundColor);return {text:e.textContent,ratio:(Math.max(a,c)+.05)/(Math.min(a,c)+.05)}});return {theme:${JSON.stringify(theme)},width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth,names:cards.map(e=>e.querySelector('h2').textContent),cards:cards.map(e=>({name:e.querySelector('h2').textContent,text:e.innerText})),contrast}})()`));
    await evaluate('window.scrollTo(0,1200)');
    metrics.push(await evaluate("({scrolled:scrollY,scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth,stickyTop:document.querySelector('.mobile-topbar')?.getBoundingClientRect().top??null})"));
    const scrolled = await run('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(root, `family-${theme}-scrolled.png`), Buffer.from(scrolled.data, 'base64'));
  }
  assert(await evaluate("document.querySelectorAll('a button,a a').length===0"),'Nested interactive links');
  assert(await evaluate("document.body.textContent.includes('no streak yet')&&!/🔥\\s*0/.test(document.body.textContent)"),'Zero streak rendering');
  const badges=await evaluate("[...document.querySelectorAll('.tasks-family-streak')].map(e=>({text:e.textContent,fontSize:parseFloat(getComputedStyle(e).fontSize),weight:Number(getComputedStyle(e).fontWeight)}))");
  assert(badges.length>0&&badges.every((b:{fontSize:number;weight:number})=>b.fontSize>=18&&b.weight>=600),'Streaks lack body-sized visual weight');
  metrics.push({badges});
  const mayaCard=`.tasks-family-card:has(.tasks-family-person[href*="${userId('Maya')}"])`;
  const habitRow=`${mayaCard} .tasks-family-row[data-task-id="task_seed_bed"]`;
  const nameInput='.tasks-family-dialog input[maxlength="120"]';
  await click(habitRow);
  await until("document.querySelector('[role=dialog]')&&document.querySelector('.tasks-family-dialog input[maxlength=\"120\"]')?.value==='Make your bed'");
  assert(await evaluate("location.pathname==='/tasks/family'&&document.querySelector('[role=dialog]').contains(document.activeElement)"),'Focus did not move into dialog');
  assert(await evaluate("document.querySelector('.tasks-family-content').inert"),'Background is not inert');
  const modalMetrics=await evaluate(`(()=>{const d=document.querySelector('.tasks-family-dialog'),s=document.querySelector('.tasks-family-dialog-body'),r=d.getBoundingClientRect();return {width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,clientWidth:document.documentElement.clientWidth,left:r.left,right:r.right,top:r.top,bottom:r.bottom,scrollHeight:s.scrollHeight,clientHeight:s.clientHeight,bodyPosition:getComputedStyle(document.body).position,bodyTop:getComputedStyle(document.body).top}})()`);
  assert(modalMetrics.right<=390&&modalMetrics.left>=0&&modalMetrics.top>=0&&modalMetrics.bottom<=844,'Dialog does not fit phone');
  assert(modalMetrics.scrollWidth<=modalMetrics.clientWidth&&modalMetrics.scrollHeight>modalMetrics.clientHeight,'Dialog does not scroll internally');
  assert(modalMetrics.bodyPosition==='fixed','Background scroll is not locked');
  const lockedPosition=await evaluate("({y:scrollY,top:document.querySelector('.tasks-family-card').getBoundingClientRect().top})");
  await run('Input.dispatchMouseEvent',{type:'mouseWheel',x:3,y:700,deltaX:0,deltaY:600});
  await run('Input.dispatchMouseEvent',{type:'mouseWheel',x:195,y:400,deltaX:0,deltaY:500});
  await until("document.querySelector('.tasks-family-dialog-body').scrollTop>0");
  const afterWheel=await evaluate("({y:scrollY,top:document.querySelector('.tasks-family-card').getBoundingClientRect().top})");
  assert(afterWheel.y===lockedPosition.y&&afterWheel.top===lockedPosition.top,'Background moved under the dialog');
  await evaluate("(()=>{const buttons=[...document.querySelectorAll('[role=dialog] button:not(:disabled),[role=dialog] input:not(:disabled),[role=dialog] select:not(:disabled),[role=dialog] summary')].filter(e=>e.getClientRects().length);buttons.at(-1).focus()})()");
  await key('Tab');
  assert(await evaluate("document.activeElement===document.querySelector('.tasks-family-dialog-head button')"),'Tab did not wrap inside dialog');
  await key('Tab','Tab',8);
  assert(await evaluate("document.querySelector('[role=dialog]').contains(document.activeElement)&&document.activeElement!==document.querySelector('.tasks-family-dialog-head button')"),'Shift+Tab did not wrap inside dialog');
  await evaluate("document.querySelector('.tasks-family-dialog-body').scrollTop=0");
  for(const theme of tokenThemes()){
    await evaluate(`document.documentElement.setAttribute('data-theme',${JSON.stringify(theme)})`);
    const contrast=await evaluate(`(()=>{const lum=c=>{const v=c.match(/[\\d.]+/g).slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722};return [...document.querySelectorAll('.tasks-family-dialog *')].filter(e=>e.getClientRects().length&&[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())).map(e=>{let b=e;while(b&&getComputedStyle(b).backgroundColor==='rgba(0, 0, 0, 0)')b=b.parentElement;const a=lum(getComputedStyle(e).color),c=lum(getComputedStyle(b).backgroundColor);return {text:e.textContent,ratio:(Math.max(a,c)+.05)/(Math.min(a,c)+.05)}})})()`);
    assert(contrast.length>30&&contrast.every((c:{ratio:number})=>c.ratio>=4.5),'Modal text contrast failed');
    metrics.push({dialogTheme:theme,contrast});
    await capture(`family-modal-${theme}.png`);
  }
  await capture('family-modal-phone.png');
  interactions.push('Habit row opens editor without navigation; focus and Tab/Shift+Tab contained; background wheel blocked; dialog scrolls');
  const renamed='Make the bed __round2_fixture__';
  await fill(nameInput,renamed);
  assert(await evaluate(`document.querySelector(${JSON.stringify(nameInput)}).value===${JSON.stringify(renamed)}`),'Name draft was not entered');
  await evaluate(`window.__fixtureDraftInput=document.querySelector(${JSON.stringify(nameInput)});void 0`);
  failNextSave=true;
  await click('.tasks-family-dialog button[type=submit]');
  await until("[...document.querySelectorAll('[role=dialog] [role=alert]')].some(e=>e.textContent.includes('__fixture__ save refused'))&&!document.querySelector('.tasks-family-dialog button[type=submit]').disabled");
  assert(await evaluate(`document.querySelector(${JSON.stringify(nameInput)})===window.__fixtureDraftInput&&window.__fixtureDraftInput.value===${JSON.stringify(renamed)}`),'Failed save lost draft or remounted editor');
  assert((await call('/keeper?user='+userId('Maya'))).tasks.find((t:{id:string})=>t.id==='task_seed_bed').name==='Make your bed','Failed save unexpectedly changed stored task');
  await capture('family-modal-failed-save.png');
  interactions.push('Rejected save displays an error inside dialog and retains the same input node and draft; stored name unchanged');
  await click('.tasks-family-dialog button[type=submit]');
  await until(`${JSON.stringify(renamed)}===document.querySelector(${JSON.stringify(habitRow+' .tasks-family-task')})?.textContent&&!document.querySelector('.tasks-family-dialog button[type=submit]').disabled`);
  assert(await evaluate("document.querySelector('[role=dialog]')&&location.pathname==='/tasks/family'&&window.__fixtureDraftInput.isConnected"),'Save left family or remounted editor');
  interactions.push('Save renames shared task and refreshes family card without reload; editor remains open');
  const beforeDone=(await call('/family')).lists.find((p:{id:string})=>p.id===userId('Maya')).done;
  await click('.tasks-family-dialog button[aria-label^="Untick"][aria-label$="Morning"]');
  await until(`${JSON.stringify(String(beforeDone-1)+' of')}===document.querySelector(${JSON.stringify(mayaCard+' .tasks-family-count')}).textContent.slice(0,${String(beforeDone-1).length+3})&&document.querySelector(${JSON.stringify(habitRow+' .tasks-family-streak')}).textContent.includes('3 days')`);
  await click('.tasks-family-dialog button[aria-label^="Tick"][aria-label$="Morning"]');
  await until(`document.querySelector(${JSON.stringify(habitRow+' .tasks-family-streak')}).textContent.includes('4 days')&&!document.querySelector('.tasks-family-dialog button[type=submit]').disabled`);
  await click('.tasks-family-dialog .tasks-small');
  await until(`document.querySelector(${JSON.stringify(habitRow)}).textContent.includes('sent back')&&!document.querySelector('.tasks-family-dialog button[type=submit]').disabled`);
  await click('.tasks-family-dialog button[aria-label^="Tick"][aria-label$="Morning"]');
  await until(`document.querySelector(${JSON.stringify(habitRow+' .tasks-family-streak')}).textContent.includes('4 days')&&!document.querySelector('.tasks-family-dialog button[type=submit]').disabled`);
  await capture('family-modal-saved.png');
  interactions.push('Untick, tick, send back and redo refresh card counts, part state and streak');
  await key('Escape');
  await until("!document.querySelector('[role=dialog]')");
  assert(await evaluate(`document.activeElement===document.querySelector(${JSON.stringify(habitRow)})&&!document.documentElement.classList.contains('tasks-family-modal-open')&&!document.querySelector('.tasks-family-content').inert`),'Escape did not restore row focus or background scrolling');
  interactions.push('Escape closes editor, returns focus to the same habit row and releases scroll/inert locks');
  const zoneRow=`${mayaCard} .tasks-family-row[data-task-id="task_seed_zone_0"]`;
  await click(zoneRow,true);
  await until("document.querySelector('.tasks-family-dialog input[maxlength=\"120\"]')?.value==='Living Room zone'");
  assert(await evaluate("document.querySelectorAll('.tasks-family-dialog .tasks-today-controls .tasks-row').length===2"),'Zone did not show both due-part controls');
  await click('.tasks-family-dialog-head button');
  await until("!document.querySelector('[role=dialog]')");
  assert(await evaluate(`document.activeElement===document.querySelector(${JSON.stringify(zoneRow)})`),'Close did not return focus to zone row');
  assert((await call('/keeper?user='+userId('Maya'))).tasks.find((t:{id:string})=>t.id==='task_seed_zone_0').name==='Living Room zone','Zone display changed stored name');
  interactions.push('Zone row opens full stored name and both due parts; Close restores the activated row even when pointer activation did not focus it');
  const stepRow=`${mayaCard} .tasks-family-row[data-task-id="${stepTask.id}"]`;
  await click(stepRow);
  await until("document.querySelector('.tasks-family-dialog input[maxlength=\"120\"]')?.value==='__fixture__ repeated step save'");
  await evaluate("[...document.querySelectorAll('.tasks-family-dialog button')].find(e=>e.textContent==='+ Add a step').setAttribute('data-fixture-add-step','')");
  await click('[data-fixture-add-step]');
  const stepInput='.tasks-family-dialog .tasks-inline input[maxlength="120"]';
  await fill(stepInput,'__fixture__ first step');
  await click('.tasks-family-dialog button[type=submit]');
  await until("!document.querySelector('.tasks-family-dialog button[type=submit]').disabled");
  const firstStep=(await call('/keeper?user='+userId('Maya'))).tasks.find((t:{id:string})=>t.id===stepTask.id).steps[0];
  await call('/steps',{user_id:userId('Maya'),task_id:stepTask.id,part:'evening',step_id:firstStep.id,done:true});
  await fill(stepInput,'__fixture__ renamed step');
  // Regroup Open → Habits too, so Close must find the replacement task row.
  await evaluate("document.querySelectorAll('.tasks-family-dialog .tasks-toggle input')[0].setAttribute('data-fixture-habit','');document.querySelectorAll('.tasks-family-dialog .tasks-toggle input')[1].setAttribute('data-fixture-read','')");
  await click('[data-fixture-habit]');
  if(!await evaluate("document.querySelector('[data-fixture-read]').checked"))await click('[data-fixture-read]');
  failNextPreference=true;
  await click('.tasks-family-dialog button[type=submit]');
  await until("[...document.querySelectorAll('[role=dialog] [role=alert]')].some(e=>e.textContent.includes('__fixture__ preference refused'))&&!document.querySelector('.tasks-family-dialog button[type=submit]').disabled");
  let stepPayload=await call('/keeper?user='+userId('Maya'));
  const savedStep=stepPayload.tasks.find((t:{id:string})=>t.id===stepTask.id).steps[0];
  assert(savedStep.id===firstStep.id,'Repeated save replaced the saved step identity');
  assert(stepPayload.today.items.find((t:{id:string})=>t.id===stepTask.id).steps[0].done,'Repeated save lost step completion');
  assert(await evaluate(`document.querySelector(${JSON.stringify(stepInput)}).value==='__fixture__ renamed step'&&document.querySelector('[data-fixture-read]').checked`),'Partial save lost draft fields');
  await click('.tasks-family-dialog button[type=submit]');
  await until("!document.querySelector('.tasks-family-dialog button[type=submit]').disabled&&!document.querySelector('[role=dialog] [role=alert]')");
  stepPayload=await call('/keeper?user='+userId('Maya'));
  assert(stepPayload.read_aloud&&stepPayload.tasks.find((t:{id:string})=>t.id===stepTask.id).steps[0].id===firstStep.id,'Retry did not preserve step identity and finish preference save');
  await key('Escape');await until("!document.querySelector('[role=dialog]')");
  assert(await evaluate(`document.activeElement===document.querySelector(${JSON.stringify(stepRow)})`),'Regrouped task did not receive focus');
  interactions.push('New-step save, completion, rename, partial preference failure and retry preserve step identity, completion and draft');
  const openRow=`${mayaCard} .tasks-family-row[data-task-id="${openTask.id}"]`;
  await click(openRow);
  await until("document.querySelector('.tasks-family-dialog input[maxlength=\"120\"]')?.value==='Feed the dog'");
  await click('.tasks-family-dialog .btn-danger');
  await until(`!document.querySelector('[role=dialog]')&&!document.querySelector(${JSON.stringify(openRow)})`);
  assert(await evaluate("document.activeElement.matches('.tasks-family-person')"),'Archive did not restore fallback header focus');
  interactions.push('Open-task row opens editor; archive removes it and returns focus to parent header');
  await click(zoneRow);
  await until("document.querySelector('.tasks-family-dialog input[maxlength=\"120\"]')?.value==='Living Room zone'");
  failNextFamily=true;
  await click('.tasks-family-dialog button[type=submit]');
  await until("[...document.querySelectorAll('[role=dialog] [role=alert]')].some(e=>e.textContent.includes('__fixture__ family refresh refused'))&&!document.querySelector('.tasks-family-dialog button[type=submit]').disabled");
  assert(await evaluate("document.querySelectorAll('.tasks-family-card').length===0"),'Failed family read did not clear stale cards');
  await click('.tasks-family-dialog-head button');
  await until("!document.querySelector('[role=dialog]')");
  assert(await evaluate("document.activeElement===document.querySelector('.tasks-family-content > button')"),'Failed-refresh Close did not focus the live Back fallback');
  await evaluate("document.dispatchEvent(new Event('visibilitychange'))");
  await until("document.querySelectorAll('.tasks-family-card').length===6");
  interactions.push('Failed family refresh retains popup draft/error; Close focuses the live Back control; next refresh recovers cards');
  metrics.push({modal:modalMetrics,backgroundBefore:lockedPosition,backgroundAfter:afterWheel});
  await click(`.tasks-family-person[href*="${userId('Nora')}"]`);
  await until(`location.pathname==='/tasks/keeper'&&document.body.textContent.includes('Add a task for Nora')`);
  const selected = await evaluate("({url:location.pathname+location.search,selected:document.querySelector('.tasks-faces [aria-pressed=true]')?.getAttribute('aria-label')})");
  await click('.tasks-page > button');
  await until("location.pathname==='/tasks/family'&&document.querySelectorAll('.tasks-family-card').length===6");
  await click(`.tasks-family-person[href*="${userId('Maya')}"]`);
  await until("location.pathname==='/tasks/keeper'&&document.body.textContent.includes('Add a task for Maya')");
  await evaluate('history.back()');
  await until("location.pathname==='/tasks/family'&&document.querySelectorAll('.tasks-family-card').length===6");
  await run('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate('window.scrollTo(0,0)');
  const desktop = await run('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(root, 'family-desktop.png'), Buffer.from(desktop.data, 'base64'));
  const summary = { origin: String(server.url), metrics, selected, interactions, navigation: ['Tasks → Family lists', 'Nora header → Nora selected', 'Back button → family', 'Maya header → Maya selected', 'Browser Back → family'], errors, requests, external };
  writeFileSync(join(root, 'evidence.json'), JSON.stringify(summary, null, 2));
  for (const m of metrics as any[]) {
    if (m.scrollWidth > m.clientWidth) throw new Error('Horizontal overflow');
    if (m.contrast && (!m.contrast.length || m.contrast.some((c: { ratio: number }) => c.ratio < 4.5))) throw new Error('Insufficient contrast');
  }
  if (errors.length || external) throw new Error('Runtime error or external network attempt');
  console.log(JSON.stringify({ captures: 10, selected, interactions, navigation: summary.navigation, errors, external, evidence: join(root, 'evidence.json') }, null, 2));
  await rpc('Browser.close');
} finally {
  ws?.close(); chrome.kill(); await chrome.exited; await server.stop(true); app.db.close();
}
