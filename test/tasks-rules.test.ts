import { expect, test } from 'bun:test';
import { dueDays, dueDayCount, isDue } from '../server/modules/tasks/rules.ts';
import { shiftDay } from '../server/modules/calendar/time.ts';
import { parseRule, ruleWords, type TaskRule } from '../shared/tasks-words.ts';

test('24-month calendars keep daily, interval, weekly, monthly and once anchors', () => {
  const from = '2026-01-01', to = '2027-12-31';
  expect(dueDays({ freq: 'daily', interval: 1 }, from, from, to)).toHaveLength(730);
  expect(dueDays({ freq: 'daily', interval: 2 }, from, from, to)).toHaveLength(365);
  expect(dueDays({ freq: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5] }, from, from, to)).toHaveLength(522);
  const monthly = dueDays({ freq: 'monthly', interval: 1, monthday: 31 }, from, from, to);
  expect(monthly).toEqual(['2026-01-31','2026-02-28','2026-03-31','2026-04-30','2026-05-31','2026-06-30','2026-07-31','2026-08-31','2026-09-30','2026-10-31','2026-11-30','2026-12-31','2027-01-31','2027-02-28','2027-03-31','2027-04-30','2027-05-31','2027-06-30','2027-07-31','2027-08-31','2027-09-30','2027-10-31','2027-11-30','2027-12-31']);
  expect(dueDays({ freq: 'monthly', interval: 1, ordinal: 1, weekday: 6 }, from, from, to)).toEqual(['2026-01-03','2026-02-07','2026-03-07','2026-04-04','2026-05-02','2026-06-06','2026-07-04','2026-08-01','2026-09-05','2026-10-03','2026-11-07','2026-12-05','2027-01-02','2027-02-06','2027-03-06','2027-04-03','2027-05-01','2027-06-05','2027-07-03','2027-08-07','2027-09-04','2027-10-02','2027-11-06','2027-12-04']);
  expect(dueDays({ freq: 'weekly', interval: 2, weekdays: [3], until: '2026-02-28' }, from, from, to)).toEqual(['2026-01-14','2026-01-28','2026-02-11','2026-02-25']);
  expect(isDue({ freq: 'once', date: '2026-06-12' }, from, '2026-06-11')).toBe(false);
  expect(isDue({ freq: 'once', date: '2026-06-12' }, from, '2027-12-31')).toBe(true);
  expect(isDue({ freq: 'once' }, from, '2026-01-01')).toBe(true);
});

test('every picker rule round trips through plain words', () => {
  const rules: TaskRule[] = [{freq:'daily',interval:1},{freq:'daily',interval:3},{freq:'weekly',interval:1,weekdays:[1,2,3,4,5]},{freq:'weekly',interval:2,weekdays:[3]},{freq:'weekly',interval:3,weekdays:[2,6]},{freq:'monthly',interval:1,monthday:31},{freq:'monthly',interval:2,ordinal:-1,weekday:5},{freq:'monthly',interval:1,ordinal:1,weekday:6},{freq:'once'},{freq:'once',date:'2026-11-01'},{freq:'daily',interval:2,until:'2027-03-14'}];
  for (const rule of rules) expect(parseRule(ruleWords(rule))).toEqual(rule);
  expect(parseRule('every other Wednesday')).toEqual({freq:'weekly',interval:2,weekdays:[3]});
  expect(() => parseRule('FREQ=DAILY')).toThrow();
});

test('arithmetic turn counts match the enumerated calendar across every recurrence shape and clipped window',()=>{
  const rules:TaskRule[]=[{freq:'once'},{freq:'once',date:'2026-11-01'},{freq:'daily',interval:1},{freq:'daily',interval:3,until:'2027-03-14'},{freq:'weekly',interval:1,weekdays:[1,2,3,4,5]},{freq:'weekly',interval:3,weekdays:[0,2,6]},{freq:'monthly',interval:1,monthday:31},{freq:'monthly',interval:7,monthday:15,until:'2027-03-14'}];
  for(const ordinal of [-1,1,2,3,4,5])for(const weekday of [0,3,6])rules.push({freq:'monthly',interval:ordinal===5?3:1,ordinal,weekday});
  for(const anchor of ['2020-02-29','2026-01-01','2026-10-24'])for(const rule of rules)for(const [a,b] of [[-10,-1],[-10,730],[0,0],[3,37],[40,729],[90,70]]){
    const from=shiftDay(anchor,a!),to=shiftDay(anchor,b!);
    expect(dueDayCount(rule,anchor,from,to)).toBe(dueDays(rule,anchor,from,to).length);
  }
  const fifth:TaskRule={freq:'monthly',interval:1,ordinal:5,weekday:1};
  expect(dueDayCount(fifth,'2000-01-01','2000-01-01','2399-12-31')).toBe(1671);
  expect(dueDayCount(fifth,'2000-01-01','2000-01-01','2799-12-31')).toBe(3342);
  for(const rule of [fifth,{freq:'monthly',interval:1,ordinal:-1,weekday:2},{freq:'monthly',interval:1,monthday:31}] as TaskRule[])
    expect(dueDayCount(rule,'0000-01-01','0000-01-01','0001-12-31')).toBe(dueDays(rule,'0000-01-01','0000-01-01','0001-12-31').length);
});

test('every supported recurrence shape matches every due day across the full 2026–2027 calendar',()=>{
  // Independent calendar oracle: advance expected dates, while the engine
  // decides each candidate by its distance from the anchor. No engine helper
  // generates expected rows.
  const series=(first:string,step:number)=>{
    const result:string[]=[],date=new Date(`${first}T12:00:00Z`);
    while(date.getUTCFullYear()<2028){result.push(date.toISOString().slice(0,10));date.setUTCDate(date.getUTCDate()+step);}
    return result;
  };
  const daily=series('2026-01-01',1);
  const lastFridays=['2026-01-30','2026-02-27','2026-03-27','2026-04-24','2026-05-29','2026-06-26','2026-07-31','2026-08-28','2026-09-25','2026-10-30','2026-11-27','2026-12-25','2027-01-29','2027-02-26','2027-03-26','2027-04-30','2027-05-28','2027-06-25','2027-07-30','2027-08-27','2027-09-24','2027-10-29','2027-11-26','2027-12-31'];
  const cases:[TaskRule,string[]][]=[
    [{freq:'daily',interval:1},daily],
    [{freq:'daily',interval:3},series('2026-01-01',3)],
    [{freq:'weekly',interval:1,weekdays:[1,2,3,4,5]},daily.filter(d=>![0,6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()))],
    [{freq:'weekly',interval:2,weekdays:[2,6]},[...series('2026-01-03',14),...series('2026-01-13',14)].sort()],
    [{freq:'monthly',interval:2,monthday:15},['2026-01-15','2026-03-15','2026-05-15','2026-07-15','2026-09-15','2026-11-15','2027-01-15','2027-03-15','2027-05-15','2027-07-15','2027-09-15','2027-11-15']],
    [{freq:'monthly',interval:1,ordinal:-1,weekday:5},lastFridays],
    [{freq:'daily',interval:2,until:'2026-01-10'},['2026-01-01','2026-01-03','2026-01-05','2026-01-07','2026-01-09']],
    [{freq:'once'},daily],
    [{freq:'once',date:'2026-06-01'},series('2026-06-01',1)],
  ];
  for(const [rule,expected]of cases){expect(expected.length).toBeGreaterThan(0);expect(dueDays(rule,'2026-01-01','2026-01-01','2027-12-31')).toEqual(expected);}
});
