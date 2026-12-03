import { setSystemTime } from 'bun:test';
import { createApp } from '../../server/app.ts';
import { COOKIE } from '../../server/auth.ts';
import { seedUsers, userId } from '../../server/seed.ts';
import { sha256 } from '../../server/lib/ids.ts';

const apps:ReturnType<typeof createApp>[]=[];
export function cleanupTasks(){for(const app of apps.splice(0))app.db.close();setSystemTime();}
export function house() {
  setSystemTime(new Date('2026-10-24T16:00:00Z'));
  const app=createApp(':memory:');apps.push(app);seedUsers(app.db);
  const cookies=new Map<string,string>();
  const call=async(name:string,path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>{
    let cookie=cookies.get(name);
    if(!cookie){const raw=crypto.randomUUID();app.db.query("INSERT INTO sessions(id,user_id,created_at,expires_at) VALUES (?,?,?,'2099-01-01')").run(sha256(raw),userId(name),new Date().toISOString());cookie=`${COOKIE}=${raw}`;cookies.set(name,cookie);}
    return app.fetch(new Request(`http://burrow.local${path}`,{method,headers:{host:'burrow.local',cookie,'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})}));
  };
  return {app,call};
}
