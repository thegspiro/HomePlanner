import { daySpan, shiftDay } from '../calendar/time.ts';
import type { TaskRule } from '../../../shared/tasks-words.ts';
export { validTaskDay } from '../../../shared/tasks-words.ts';
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const monday = (day: string) => shiftDay(day, -((weekday(day) + 6) % 7));
export function isDue(rule: TaskRule, anchor: string, day: string): boolean {
  if (day < anchor)
    return false;
  if (rule.freq === 'once')
    return !rule.someday && day >= (rule.date ?? anchor);
  if (rule.until && day > rule.until)
    return false;
  if (rule.freq === 'daily')
    return (daySpan(anchor, day) - 1) % rule.interval === 0;
  if (rule.freq === 'weekly')
    return ((daySpan(monday(anchor), monday(day)) - 1) / 7) % rule.interval === 0 && rule.weekdays.includes(weekday(day));
  const [y, m, d] = day.split('-').map(Number) as [
    number,
    number,
    number
  ];
  const [ay, am] = anchor.split('-').map(Number) as [
    number,
    number
  ];
  if (((y - ay) * 12 + m - am) % rule.interval !== 0)
    return false;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if ('monthday' in rule)
    return d === Math.min(rule.monthday, last);
  if (weekday(day) !== rule.weekday)
    return false;
  return rule.ordinal === -1 ? d + 7 > last : Math.ceil(d / 7) === rule.ordinal;
}
export function dueDays(rule: TaskRule, anchor: string, from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = shiftDay(day, 1))
    if (isDue(rule, anchor, day))
      days.push(day);
  return days;
}
export function dueDayCount(rule:TaskRule,anchor:string,from:string,to:string):number {
  let start=from>anchor?from:anchor;
  const end=rule.freq!=='once'&&rule.until&&rule.until<to?rule.until:to;
  if(start>end)return 0;
  const series=(first:string,period:number)=>Math.max(0,Math.floor((daySpan(first,end)-1)/period)-Math.max(0,Math.ceil((daySpan(first,start)-1)/period))+1);
  if(rule.freq==='once')return rule.someday?0:Math.max(0,daySpan(rule.date&&rule.date>start?rule.date:start,end));
  if(rule.freq==='daily')return series(anchor,rule.interval);
  if(rule.freq==='weekly')return rule.weekdays.reduce((count,day)=>count+series(shiftDay(monday(anchor),(day+6)%7),rule.interval*7),0);

  // Existing isDue uses Date.UTC's special years 0–99. Preserve that bounded
  // legacy range exactly; later Gregorian months repeat every 400 years.
  let legacy=0;
  if(start<'0100-01-01'){
    legacy=dueDays(rule,anchor,start,end<'0100-01-01'?end:'0099-12-31').length;
    start='0100-01-01';if(start>end)return legacy;
  }
  const month=(day:string)=>Number(day.slice(0,4))*12+Number(day.slice(5,7))-1;
  const base=month(anchor),first=Math.max(0,Math.ceil((month(start)-base)/rule.interval)),last=Math.floor((month(end)-base)/rule.interval);
  if(first>last)return legacy;
  let count='ordinal' in rule&&rule.ordinal===5?fifthMonthCount(rule,base,first,last):last-first+1;
  const firstDay=monthlyDay(rule,base+first*rule.interval),lastDay=monthlyDay(rule,base+last*rule.interval);
  if(firstDay&&firstDay<start)count--;
  if(lastDay&&lastDay>end)count--;
  return legacy+count;
}

type MonthlyRule=Extract<TaskRule,{freq:'monthly'}>;
function monthlyDay(rule:MonthlyRule,month:number):string|null {
  const year=Math.floor(month/12),m=month%12+1,prefix=`${String(year).padStart(4,'0')}-${String(m).padStart(2,'0')}`;
  const last=new Date(Date.UTC(year,m,0)).getUTCDate();
  const weekdayOf=(day:number)=>new Date(`${prefix}-${String(day).padStart(2,'0')}T12:00:00Z`).getUTCDay();
  const day='monthday' in rule?Math.min(rule.monthday,last):rule.ordinal===-1?last-(weekdayOf(last)-rule.weekday+7)%7:1+(rule.weekday-weekdayOf(1)+7)%7+(rule.ordinal-1)*7;
  return day<=last?`${prefix}-${String(day).padStart(2,'0')}`:null;
}
const fifthCycles=new Map<string,number[]>();
/** A fifth weekday can be absent. Count one fixed Gregorian cycle, cached in
 * a bounded table, rather than scanning however many years a task has lived. */
function fifthMonthCount(rule:MonthlyRule,base:number,first:number,last:number):number {
  const key=`${base%4800}:${rule.interval}:${'weekday' in rule?rule.weekday:0}`;
  let prefix=fifthCycles.get(key);
  if(!prefix){
    const gcd=(a:number,b:number):number=>b?gcd(b,a%b):a;
    const period=4800/gcd(4800,rule.interval);prefix=[0];
    for(let i=0;i<period;i++)prefix.push(prefix[i]!+Number(!!monthlyDay(rule,24000+(base+i*rule.interval)%4800)));
    if(fifthCycles.size>=32)fifthCycles.delete(fifthCycles.keys().next().value!);
    fifthCycles.set(key,prefix);
  }
  const period=prefix.length-1,total=(length:number)=>Math.floor(length/period)*prefix[period]!+prefix[length%period]!;
  return total(last+1)-total(first);
}
