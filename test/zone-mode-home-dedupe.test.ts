import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withoutZoneItems, zoneHomeSlot } from '../client/src/zone-mode.ts';

const root = join(import.meta.dir, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const today = {
  current_part: 'morning',
  items: [
    { id: 'z1', name: 'Kitchen zone', part: 'morning', done: false },
    { id: 'z2', name: 'Front Porch zone', part: 'morning', done: true },
    { id: 'z3', name: 'Stairs zone', part: 'anytime', done: false },
    { id: 'z4', name: 'Kitchen zone', part: 'evening', done: false },
    { id: 't1', name: 'Brush teeth', part: 'morning', done: false },
    { id: 't2', name: 'Read with Mum', part: 'evening', done: true },
  ],
};

describe('C28 a girl sees each zone once on her home while her countdown runs', () => {
  test('her ordinary list leaves out exactly the zones the countdown shows (this part and anytime), done or not', () => {
    const shown = withoutZoneItems(today as never, 'morning') as typeof today;
    expect(shown.items.map(i => i.id)).toEqual(['z4', 't1', 't2']);
    expect(shown.current_part).toBe('morning');
    expect(today.items).toHaveLength(6); // the original payload is not mutated
  });

  test('an evening zone stays on her list during a morning session (review round 2)', () => {
    const shown = withoutZoneItems(today as never, 'morning') as typeof today;
    expect(shown.items.some(i => i.id === 'z4' && i.part === 'evening')).toBe(true);
    const evening = withoutZoneItems(today as never, 'evening') as typeof today;
    expect(evening.items.map(i => i.id)).toEqual(['z1', 'z2', 't1', 't2']);
  });

  test('only the girl slot hides them: a parent card or no session leaves her list whole', () => {
    const running = { active: true, session: { id: 's' }, can_control: false } as never;
    const idle = { active: false, session: null, can_control: true } as never;
    expect(zoneHomeSlot('member', running)).toBe('girl');
    expect(zoneHomeSlot('member', idle)).toBe(null);
    expect(zoneHomeSlot('admin', idle)).toBe('card');
  });

  test('the home wires the countdown to the Tasks card, and the card filters only when told', () => {
    const home = read('client/src/screens/Home.tsx');
    expect(home).toContain('onGirlCountdown={setZoneCountdown}');
    expect(home).toContain('hideZones={zoneCountdown}');
    const tasks = read('client/src/screens/Tasks.tsx');
    expect(tasks).toContain('hideZones?withoutZoneItems(today,hideZones):today');
    expect(tasks).toContain('hideZones=null');
  });
});
