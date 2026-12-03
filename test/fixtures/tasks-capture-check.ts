/** Assert the rendered fixture corpus, not inferred CSS. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
type Rect={x:number;y:number;width:number;height:number;bottom:number};
type Frame={name:string;width:number;height:number;scrollHeight:number;scrollWidth:number;zeroFlame:boolean;streaks:string[];cards:{rect:Rect;headings:string[];count:string;listHeight:number;listScroll:number;rows:{done:string;rect:Rect}[]}[];summaries:{scroll:number;height:number;text:string}[];parentRows:string[];chips:{labels:{rect:Rect}[];rect:Rect}[];pinKeys:Rect[]};
const root=process.argv[2];if(!root)throw new Error('usage: bun test/fixtures/tasks-capture-check.ts <capture-directory>');
const data=JSON.parse(readFileSync(join(root,'metrics.json'),'utf8')) as {captures:Frame[];errors:string[];external:string[];interactions:string[]};
const failures:string[]=[];
if(data.captures.length!==29)failures.push(`Incomplete capture corpus: ${data.captures.length}`);
if(data.errors.length||data.external.length)failures.push('Fixture had runtime errors or external requests');
if(data.interactions.length!==2)failures.push('Missing real parent tick/untick or grouped send-back interaction');
for(const frame of data.captures.filter(frame=>!frame.name.startsWith('reference-'))){
  if(frame.scrollWidth!==frame.width)failures.push(`${frame.name}: horizontal page overflow`);
  if(frame.zeroFlame)failures.push(`${frame.name}: zero streak flame`);
  if(frame.name.startsWith('wall-')){
    if(frame.cards.length!==6||frame.scrollHeight!==frame.height)failures.push(`${frame.name}: board does not fill its viewport`);
    const heights=frame.cards.map(card=>card.rect.height);if(Math.max(...heights)-Math.min(...heights)>1)failures.push(`${frame.name}: unequal cards`);
    for(const card of frame.cards){
      if(new Set(card.headings).size!==card.headings.length)failures.push(`${frame.name}: repeated part heading`);
      if(card.count!==`${card.rows.filter(row=>row.done==='false').length} leftof ${card.rows.length} today`)failures.push(`${frame.name}: incorrect own count`);
      if(card.listScroll>card.listHeight+1)failures.push(`${frame.name}: seeded rows unnecessarily scroll`);
      const first=card.rows.findIndex(row=>row.done==='true');if(first>=0&&card.rows.slice(first).some(row=>row.done!=='true'))failures.push(`${frame.name}: done rows are not last`);
    }
  }
  if(frame.name.startsWith('panel-')){if(frame.scrollHeight>1920||frame.summaries.length!==6)failures.push(`${frame.name}: panel height or summary corpus`);for(const row of frame.summaries)if(row.scroll>row.height+1||!row.text.includes('left'))failures.push(`${frame.name}: clipped summary`);}
  if(frame.name.startsWith('parent-')){if(frame.parentRows.length<3||new Set(frame.parentRows).size!==frame.parentRows.length)failures.push(`${frame.name}: duplicate parent task rows`);if(frame.chips.length!==7)failures.push(`${frame.name}: missing day chips`);for(const chip of frame.chips)if(chip.labels.length!==3||chip.labels.some((label,i)=>label.rect.width>chip.rect.width||label.rect.height>(i===1?24:16)))failures.push(`${frame.name}: chip label wraps`);}
  if(frame.name.startsWith('pin-')&&(frame.pinKeys.length!==12||frame.pinKeys.some(key=>key.width<84||key.height<84)))failures.push(`${frame.name}: PIN keys below 84px`);
}
if(!data.captures.find(frame=>frame.name==='girl-live-base')?.streaks.includes('3 day streak'))failures.push('Missing positive private streak rendering');
if(!data.captures.find(frame=>frame.name==='wall-done-base')?.cards.some(card=>card.rows.some(row=>row.done==='true')))failures.push('Missing completed-row rendering');
console.log(JSON.stringify({captures:data.captures.length,failures,interactions:data.interactions},null,2));
if(failures.length)process.exit(1);
