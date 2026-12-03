/** Bounded offline browser fixture: real App + in-process API, no application
 * server, integrations or personal browser profile. bun test/fixtures/tasks-capture.ts <new-var-dir> */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo=resolve(import.meta.dir,'../..'),root=resolve(process.argv[2]??join(repo,'var/tasks-fix1-captures'));
if(!relative(join(repo,'var'),root)||relative(join(repo,'var'),root).startsWith('..'))throw new Error('Use a new directory under this worktree’s var');
mkdirSync(root);const assets=join(root,'assets');
for(const key of Object.keys(process.env))if(key.startsWith('BURROW_'))delete process.env[key];
Object.assign(process.env,{BURROW_MEDIA:join(root,'media'),BURROW_NARRATION:join(root,'narration'),BURROW_ANKI_MANIFEST:''});
const DateBase=Date;let at=DateBase.parse('2026-10-20T19:40:00Z');
globalThis.Date=class extends DateBase {constructor(value?:string|number|Date){super(typeof value==='string'?DateBase.parse(value):value instanceof DateBase?value.getTime():value??at);}static now(){return at;}} as DateConstructor;
const {createApp}=await import('../../server/app.ts'),{seedUsers,seedContent,userId}=await import('../../server/seed.ts');
const {COOKIE}=await import('../../server/auth.ts'),{sha256}=await import('../../server/lib/ids.ts');
const {tokenThemes}=await import('./christmas-looks.ts'),{LOOKS}=await import('../../shared/christmas.ts');
const app=createApp(':memory:');seedUsers(app.db);seedContent(app.db);
const cookies=new Map<string,string>();
function cookie(name:string){let value=cookies.get(name);if(!value){const raw=crypto.randomUUID();app.db.query("INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES(?,?,?,'2099-01-01')").run(sha256(raw),userId(name),new Date().toISOString());value=`${COOKIE}=${raw}`;cookies.set(name,value);}return value;}
async function call(name:string,path:string,method='GET',body?:unknown){const response=await app.fetch(new Request(`http://burrow.local${path}`,{method,headers:{host:'burrow.local',cookie:cookie(name),'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}));if(!response.ok)throw new Error(`${method} ${path}: ${response.status}`);return response;}
at=DateBase.parse('2026-10-24T19:40:00Z');
await call('Sam',`/api/m/tasks/people/${userId('Nora')}/pin`,'POST',{pin:'2468'});
await call('Sam',`/api/m/tasks/people/${userId('Sam')}/pin`,'POST',{pin:'3157'});
const build=await Bun.build({entrypoints:[join(repo,'client/src/main.tsx')],outdir:assets,target:'browser',naming:'[name].[ext]',external:['/map/*'],define:{'process.env.NODE_ENV':'"production"'}});
if(!build.success)throw new Error(build.logs.join('\n'));
const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/main.css"></head><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>';
type Message={id?:number;method?:string;sessionId?:string;result?:Record<string,unknown>;error?:{message:string};params?:Record<string,unknown>};
const chrome=Bun.spawn(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','--headless=new','--no-first-run','--disable-background-networking','--disable-sync','--disable-extensions','--disable-component-update','--disable-default-apps',`--user-data-dir=${join(root,'chrome-profile')}`,'--remote-debugging-port=0','about:blank'],{stdout:'ignore',stderr:'pipe'});
const reader=chrome.stderr.getReader();let stderr='',wsUrl='';
while(!wsUrl){const chunk=await reader.read();if(chunk.done)throw new Error('Headless browser exited before ready');stderr+=new TextDecoder().decode(chunk.value);wsUrl=/DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr)?.[1]??'';}
void (async()=>{while(!(await reader.read()).done){}reader.releaseLock();})();
const ws=new WebSocket(wsUrl);await new Promise<void>((yes,no)=>{ws.onopen=()=>yes();ws.onerror=()=>no(new Error('Browser connection failed'));});
let serial=0;const waiting=new Map<number,{yes:(value:Record<string,unknown>)=>void;no:(error:Error)=>void}>(),viewers=new Map<string,string>();
const errors:string[]=[],requests:string[]=[],external:string[]=[];
function rpc(method:string,params:Record<string,unknown>={},sessionId?:string):Promise<Record<string,unknown>>{const id=++serial;return new Promise((yes,no)=>{waiting.set(id,{yes,no});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
async function fulfill(session:string,params:Record<string,unknown>){
  const request=params.request as {url:string;method:string;headers:Record<string,string>;postData?:string},url=new URL(request.url),id=params.requestId;
  let response:Response;
  if(url.hostname==='tasks.fixture.invalid'&&url.pathname.startsWith('/api/')){requests.push(`${request.method} ${url.pathname}`);const headers=new Headers(request.headers);headers.set('host','burrow.local');headers.set('cookie',cookie(viewers.get(session)??'Nora'));if(headers.has('origin'))headers.set('origin','http://burrow.local');if(headers.has('referer'))headers.set('referer',`http://burrow.local${url.pathname}`);response=await app.fetch(new Request(`http://burrow.local${url.pathname}${url.search}`,{method:request.method,headers,...(request.postData===undefined?{}:{body:request.postData})}));}
  else if(url.hostname==='tasks.fixture.invalid'&&url.pathname.endsWith('.js'))response=new Response(readFileSync(join(assets,url.pathname.slice(1))),{headers:{'content-type':'text/javascript'}});
  else if(url.hostname==='tasks.fixture.invalid'&&url.pathname.endsWith('.css'))response=new Response(readFileSync(join(assets,url.pathname.slice(1))),{headers:{'content-type':'text/css'}});
  else if(url.hostname==='tasks.fixture.invalid'&&url.pathname.startsWith('/map/'))response=new Response(readFileSync(join(repo,'client/public',url.pathname)),{headers:{'content-type':'image/webp'}});
  else if(url.hostname==='tasks.fixture.invalid')response=new Response(html,{headers:{'content-type':'text/html'}});
  else if(url.protocol==='file:')response=new Response(readFileSync(fileURLToPath(url)),{headers:{'content-type':'text/html'}});
  else {external.push(url.origin);response=new Response('Fixture refuses external requests',{status:403});}
  await rpc('Fetch.fulfillRequest',{requestId:id,responseCode:response.status,responseHeaders:[...response.headers].map(([name,value])=>({name,value})),body:Buffer.from(await response.arrayBuffer()).toString('base64')},session);
}
ws.onmessage=event=>{const message=JSON.parse(String(event.data)) as Message;if(message.id){const waiter=waiting.get(message.id);waiting.delete(message.id);if(message.error)waiter?.no(new Error(message.error.message));else waiter?.yes(message.result??{});return;}if(message.method==='Fetch.requestPaused'&&message.sessionId)void fulfill(message.sessionId,message.params!).catch(error=>errors.push(String(error)));if(message.method==='Runtime.exceptionThrown')errors.push(JSON.stringify(message.params));};
const sleep=(ms:number)=>new Promise(yes=>setTimeout(yes,ms));
async function evaluate<T>(session:string,expression:string):Promise<T>{const value=await rpc('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},session);if(value.exceptionDetails)throw new Error(JSON.stringify(value.exceptionDetails));return (value.result as {value:T}).value;}
async function until(session:string,expression:string){for(let i=0;i<100;i++){if(await evaluate(session,expression))return;await sleep(50);}const failure=await evaluate(session,'({text:document.body.innerText,url:location.href})'),shot=await rpc('Page.captureScreenshot',{format:'png'},session);writeFileSync(join(root,'failure.png'),Buffer.from(String(shot.data),'base64'));writeFileSync(join(root,'failure.json'),JSON.stringify({expression,failure,errors,requests},null,2));throw new Error(`Fixture did not become ready: ${expression}`);}
type Capture={name:string;route:string;width:number;height:number;theme:string;viewer?:string;ready:string;action?:string;after?:string;reference?:string};
const captures:Record<string,unknown>[]=[],interactions:string[]=[],metricsExpression=`(()=>{const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom};};return {width:innerWidth,height:innerHeight,scrollHeight:document.documentElement.scrollHeight,scrollWidth:document.documentElement.scrollWidth,cards:[...document.querySelectorAll('.tasks-board-card')].map(e=>({rect:rect(e),headings:[...e.querySelectorAll('.tasks-part')].map(h=>h.textContent),count:e.querySelector('.tasks-own-count')?.textContent,rows:[...e.querySelectorAll('.tasks-board-row')].map(r=>({done:r.dataset.done,name:r.querySelector('.tasks-name').textContent,rect:rect(r)})),listHeight:e.querySelector('.tasks-board-items').clientHeight,listScroll:e.querySelector('.tasks-board-items').scrollHeight})),summaries:[...document.querySelectorAll('.tasks-summary-person')].map(e=>({text:e.textContent,rect:rect(e),scroll:e.scrollHeight,height:e.clientHeight})),parentRows:[...document.querySelectorAll('.tasks-parent-entry')].map(e=>e.dataset.taskId),chips:[...document.querySelectorAll('.tasks-week .btn')].map(e=>({text:e.innerText,rect:rect(e),labels:[...e.children].map(c=>({text:c.textContent,rect:rect(c)}))})),zeroFlame:document.body.textContent.includes('🔥 0'),streaks:[...document.querySelectorAll('.tasks-streak')].map(e=>e.getAttribute('aria-label')),pinKeys:[...document.querySelectorAll('.tasks-keys button')].map(rect)};})()`;
async function capture(item:Capture){const {targetId}=await rpc('Target.createTarget',{url:'about:blank'});const {sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true});const session=String(sessionId);viewers.set(session,item.viewer??'Nora');
  await rpc('Page.enable',{},session);await rpc('Runtime.enable',{},session);await rpc('Fetch.enable',{patterns:[{urlPattern:'*'}]},session);
  await rpc('Emulation.setDeviceMetricsOverride',{width:item.width,height:item.height,deviceScaleFactor:1,mobile:item.width===390},session);
  // The theme is the house's (Christmas ISC-51): throw the parent switch, and the session and wall payloads paint it.
  // A Christmas look is the viewer's own pick (the wall always wears the house look, Fireside red).
  const look=LOOKS.find(entry=>entry.theme===item.theme);
  app.db.query('INSERT OR REPLACE INTO christmas_setting(id,choice,set_on) VALUES(1,?,?)').run(item.theme==='halloween'?'halloween':look?'christmas':'off',new Date().toLocaleDateString('en-CA',{timeZone:'America/Chicago'}));
  app.db.query('DELETE FROM christmas_looks').run();if(look)app.db.query('INSERT INTO christmas_looks(user_id,look) VALUES(?,?)').run(userId(item.viewer??'Nora'),look.id);
  await rpc('Page.navigate',{url:item.reference??`http://tasks.fixture.invalid${item.route}`},session);await until(session,item.ready);
  if(item.action){await evaluate(session,`(async()=>{${item.action}})()`);await sleep(100);const selector=item.after??(item.name.startsWith('open-')?'.tasks-open .tasks-entry':item.name.startsWith('pin-')?'.tasks-pin':item.name.startsWith('record-')?'.tasks-record table':item.name.startsWith('task-sheet-')?'.tasks-today-controls':'.tasks-form');await until(session,`!!document.querySelector(${JSON.stringify(selector)})`);}
  await evaluate(session,'document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))');
  const metrics=await evaluate<Record<string,unknown>>(session,metricsExpression),shot=await rpc('Page.captureScreenshot',{format:'png',captureBeyondViewport:false},session);
  writeFileSync(join(root,item.name+'.png'),Buffer.from(String(shot.data),'base64'));captures.push({name:item.name,route:item.route,theme:item.theme,...metrics});
  if(Number(metrics.scrollHeight)>item.height+10&&item.width===390){const full=await rpc('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:item.width,height:Number(metrics.scrollHeight),scale:1}},session);writeFileSync(join(root,item.name+'-full.png'),Buffer.from(String(full.data),'base64'));}
  if(item.name==='task-sheet-base'){
    await evaluate(session,`document.querySelector('button[aria-label="Tick Living Room zone · Morning"]').click()`);await until(session,`!!document.querySelector('button[aria-label="Untick Living Room zone · Morning"][aria-pressed="true"]')`);
    const marked=await (await call('Sam',`/api/m/tasks/today?user=${userId('Maya')}`)).json();if(!marked.items.find((row:{name:string;part:string;done:boolean})=>row.name==='Living Room zone'&&row.part==='morning')?.done)throw new Error('Parent sheet tick did not reach the real API');
    await evaluate(session,`document.querySelector('button[aria-label="Untick Living Room zone · Morning"]').click()`);await until(session,`!!document.querySelector('button[aria-label="Tick Living Room zone · Morning"][aria-pressed="false"]')`);
    const undone=await (await call('Sam',`/api/m/tasks/today?user=${userId('Maya')}`)).json();if(undone.items.find((row:{name:string;part:string;done:boolean})=>row.name==='Living Room zone'&&row.part==='morning')?.done)throw new Error('Parent sheet undo did not reach the real API');interactions.push('Parent task-sheet tick and untick reached the real API for Maya');
    for(const part of ['Morning','Evening']){await evaluate(session,`document.querySelector('button[aria-label="Tick Living Room zone · ${part}"]').click()`);await until(session,`!!document.querySelector('button[aria-label="Untick Living Room zone · ${part}"]')`);}
    await evaluate(session,`[...document.querySelectorAll('button')].find(button=>button.textContent==='‹ Back').click()`);await until(session,`!!document.querySelector('button[aria-label="Send back Living Room zone · Morning + Evening"]')`);
    await evaluate(session,`document.querySelector('button[aria-label="Send back Living Room zone · Morning + Evening"]').click()`);await until(session,`!document.querySelector('button[aria-label="Send back Living Room zone · Morning + Evening"]')`);
    const sent=await (await call('Sam',`/api/m/tasks/today?user=${userId('Maya')}`)).json(),parts=sent.items.filter((row:{name:string})=>row.name==='Living Room zone');if(parts.length!==2||parts.some((row:{done:boolean;state:string})=>row.done||row.state!=='sent_back'))throw new Error('Grouped Send back did not reopen every part');interactions.push('One parent-row Send back reopened both Morning and Evening through the real API');
    for(const part of parts)await call('Sam','/api/m/tasks/marks','POST',{task_id:part.id,user_id:userId('Maya'),part:part.part,done:false});
  }
  await rpc('Target.closeTarget',{targetId});viewers.delete(session);
}
const click=(label:string)=>`[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(label)})).click()`;
try {
  // Every theme block in tokens.css (Christmas ISC-50), never a hard-coded list.
  for(const theme of tokenThemes()){
    for(const [width,height] of [[1200,1920],[1920,1080]])await capture({name:`wall-${width}-${theme}`,route:'/panel/tasks',width,height,theme,ready:'document.querySelectorAll(".tasks-board-card").length===6'});
    await capture({name:`panel-${theme}`,route:'/panel',width:1200,height:1920,theme,ready:'document.querySelectorAll(".tasks-summary-person").length===6'});
    await capture({name:`pin-${theme}`,route:'/panel/tasks',width:1200,height:1920,theme,ready:'document.querySelectorAll(".tasks-board-card").length===6',action:`document.querySelector('button[aria-label="Open Nora’s list with a PIN"]').click();`});
    await capture({name:`open-${theme}`,route:'/panel/tasks',width:1200,height:1920,theme,ready:'document.querySelectorAll(".tasks-board-card").length===6',action:`document.querySelector('button[aria-label="Open Nora’s list with a PIN"]').click();await new Promise(r=>setTimeout(r,50));for(const n of ['2','4','6','8']){document.querySelector('.tasks-keys button[aria-label="'+n+'"]').click();await new Promise(r=>setTimeout(r,30));}await new Promise(r=>setTimeout(r,250));`});
    await capture({name:`girl-${theme}`,route:'/tasks',width:390,height:844,theme,ready:'!!document.querySelector(".tasks-next")'});
    await capture({name:`parent-${theme}`,route:'/tasks/keeper',viewer:'Sam',width:390,height:844,theme,ready:'document.querySelectorAll(".tasks-parent-entry").length>0'});
    await capture({name:`add-${theme}`,route:'/tasks/keeper',viewer:'Sam',width:390,height:844,theme,ready:'document.querySelectorAll(".tasks-parent-entry").length>0',action:click('+ Add a task')});
    await capture({name:`record-${theme}`,route:'/tasks/keeper',viewer:'Sam',width:390,height:844,theme,ready:'document.querySelectorAll(".tasks-parent-entry").length>0',action:click('See the last two weeks')});
    await capture({name:`task-sheet-${theme}`,route:'/tasks/keeper',viewer:'Sam',width:390,height:844,theme,ready:'document.querySelectorAll(".tasks-parent-entry").length>0',action:click('Living Room zone')});
    for(const [state,width,height]of [['rest',1200,1920],['phone-girl',390,844],['phone-parent',390,844]] as const)await capture({name:`reference-${state}-${theme}`,route:state,width,height,theme,reference:`file://${join(repo,'design/tasks-wall-mockup.html')}?state=${state}&clean=1&theme=${theme}`,ready:'!!document.querySelector(".wall,.phone")'});
  }
  for(const day of ['2026-10-21','2026-10-22','2026-10-23']){at=DateBase.parse(`${day}T19:40:00Z`);await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_bed',part:'morning',done:true});}
  at=DateBase.parse('2026-10-24T19:40:00Z');
  await capture({name:'girl-live-base',route:'/tasks',width:390,height:844,theme:'base',ready:'!!document.querySelector(".tasks-streak")'});
  await call('Nora','/api/m/tasks/marks','POST',{task_id:'task_seed_bed',part:'morning',done:true});
  await capture({name:'wall-done-base',route:'/panel/tasks',width:1200,height:1920,theme:'base',ready:'!!document.querySelector(".tasks-board-done")'});
  await capture({name:'parent-done-base',route:'/tasks/keeper',viewer:'Sam',width:390,height:844,theme:'base',ready:'document.querySelectorAll(".tasks-parent-entry").length>0',action:`document.querySelector('.tasks-faces button[aria-label="Nora"]').click()`,after:'.tasks-parent-entry.is-done'});
  writeFileSync(join(root,'metrics.json'),JSON.stringify({captures,interactions,errors,external,requests},null,2));
  if(errors.length||external.length)throw new Error(`Fixture errors: ${JSON.stringify({errors,external})}`);
  console.log(`Captured ${captures.length} real App/reference states with an in-process API; metrics.json records geometry.`);
} finally {await rpc('Browser.close').catch(()=>{});ws.close();await chrome.exited;app.db.close();globalThis.Date=DateBase;}
