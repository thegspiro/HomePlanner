import { ruleWords, type TaskRule } from '../../../shared/tasks-words.ts';
const DAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
export function TaskRepeat({rule,onChange}:{rule:TaskRule;onChange:(rule:TaskRule)=>void}) {
  const choose=(kind:string)=>{
    const interval=rule.freq==='once'?1:rule.interval,until=rule.freq==='once'?undefined:rule.until;
    onChange(kind==='once'?{freq:'once'}:kind==='weekdays'?{freq:'weekly',interval:1,weekdays:[1,2,3,4,5],until}:kind==='weekly'?{freq:'weekly',interval,weekdays:[1],until}:kind==='monthly'?{freq:'monthly',interval,monthday:1,until}:{freq:'daily',interval:1,until});
  };
  return <fieldset className="tasks-field"><legend className="label">How often</legend>
    <div className="tasks-chips">{[['daily','Every day'],['weekdays','Weekdays'],['weekly','Pick days'],['monthly','Monthly'],['once','Once']].map(([kind,label])=><button key={kind} type="button" className="btn btn-quiet" aria-pressed={kind==='weekdays'?rule.freq==='weekly'&&rule.interval===1&&rule.weekdays.join(',')==='1,2,3,4,5':kind===rule.freq} onClick={()=>choose(kind)}>{label}</button>)}</div>
    {rule.freq!=='once'?<label className="tasks-inline">Every <input type="number" min="1" max="365" value={rule.interval} onChange={e=>onChange({...rule,interval:Number(e.currentTarget.value)})}/>{rule.freq==='daily'?'day(s)':rule.freq==='weekly'?'week(s)':'month(s)'}</label>:<>
      <label className="tasks-field">Date (optional)<input type="date" disabled={rule.someday} value={rule.date??''} onChange={e=>onChange({freq:'once',...(e.currentTarget.value?{date:e.currentTarget.value}:{})})}/><span className="tasks-meta">{rule.someday?'It waits under No date until someone picks a day.':'Without a date, it stays until it is done.'}</span></label>
      <label className="tasks-toggle"><span>No date<small>For someday. Keeps it off the daily list.</small></span><input type="checkbox" checked={rule.someday===true} onChange={e=>onChange(e.currentTarget.checked?{freq:'once',someday:true}:{freq:'once'})}/></label>
    </>}
    {rule.freq==='weekly'?<div className="tasks-chips">{DAYS.map((day,index)=><button key={day} type="button" className="btn btn-quiet" aria-label={day} aria-pressed={rule.weekdays.includes(index)} onClick={()=>onChange({...rule,weekdays:rule.weekdays.includes(index)?rule.weekdays.filter(d=>d!==index):[...rule.weekdays,index].sort()})}>{day.slice(0,3)}</button>)}</div>:null}
    {rule.freq==='monthly'?<>
      <label className="tasks-field">On <select value={'monthday' in rule?'date':'weekday'} onChange={e=>onChange(e.currentTarget.value==='date'?{freq:'monthly',interval:rule.interval,monthday:1,until:rule.until}:{freq:'monthly',interval:rule.interval,ordinal:1,weekday:6,until:rule.until})}><option value="date">A date in the month</option><option value="weekday">A weekday in the month</option></select></label>
      {'monthday' in rule?<label className="tasks-inline">Day <input type="number" min="1" max="31" value={rule.monthday} onChange={e=>onChange({...rule,monthday:Number(e.currentTarget.value)})}/><span className="tasks-meta">Uses the last day in a shorter month.</span></label>:<div className="tasks-inline"><label>Which <select value={rule.ordinal} onChange={e=>onChange({...rule,ordinal:Number(e.currentTarget.value)})}>{[[1,'First'],[2,'Second'],[3,'Third'],[4,'Fourth'],[5,'Fifth'],[-1,'Last']].map(([n,label])=><option key={n} value={n}>{label}</option>)}</select></label><label>Weekday <select value={rule.weekday} onChange={e=>onChange({...rule,weekday:Number(e.currentTarget.value)})}>{DAYS.map((d,i)=><option key={d} value={i}>{d}</option>)}</select></label></div>}
    </>:null}
    {rule.freq!=='once'?<label className="tasks-field">End date (optional)<input type="date" value={rule.until??''} onChange={e=>{const {until:_,...rest}=rule;onChange(e.currentTarget.value?{...rest,until:e.currentTarget.value}:rest);}}/></label>:null}
    <p className="tasks-meta" aria-live="polite">{ruleWords(rule)}</p>
  </fieldset>;
}
