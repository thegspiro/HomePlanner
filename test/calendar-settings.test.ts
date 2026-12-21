import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isCalendarDemo } from '../server/demo/index.ts';
import { feedConfig, missingClientMessage, oauthClientFor, wallClientFrom, wallConfig } from '../server/modules/calendar/feeds.ts';
import { CALENDAR_SETTINGS, anyCalendarSetting, calendarSetting, settingName, type CalendarSetting } from '../server/modules/calendar/settings.ts';
import { dormantReason } from '../server/modules/calendar/sync.ts';
import { parseArgs } from '../tools/calendar-auth.ts';

const PAIRS = Object.entries(CALENDAR_SETTINGS) as [CalendarSetting, string][];
const saved = new Map(PAIRS.flat().map((name) => [name, process.env[name]]));

function setOnly(values: Record<string, string>): void {
  for (const name of PAIRS.flat()) delete process.env[name];
  Object.assign(process.env, values);
}

afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('the calendar settings, by their new names and their old ones', () => {
  test.each(PAIRS)('%s is read, and so is %s', (fresh, old) => {
    expect(calendarSetting(fresh, { [fresh]: ' new ' })).toBe('new');
    expect(calendarSetting(fresh, { [old]: 'old' })).toBe('old');
    expect(calendarSetting(fresh, { [fresh]: 'new', [old]: 'old' })).toBe('new');
    // A blank line left in .env under the new name does not hide the old value.
    expect(calendarSetting(fresh, { [fresh]: '  ', [old]: 'old' })).toBe('old');
    expect(calendarSetting(fresh, {})).toBeNull();
  });

  test('a message says the name this house uses', () => {
    expect(settingName('HOUSE_CALENDAR_ID', {})).toBe('HOUSE_CALENDAR_ID');
    expect(settingName('HOUSE_CALENDAR_ID', { BURROW_CAL_FAMILY_CALENDAR_ID: 'x' })).toBe('BURROW_CAL_FAMILY_CALENDAR_ID');
    expect(settingName('HOUSE_CALENDAR_ID', { HOUSE_CALENDAR_ID: 'y', BURROW_CAL_FAMILY_CALENDAR_ID: 'x' })).toBe('HOUSE_CALENDAR_ID');
    setOnly({});
    expect(missingClientMessage('family')).toContain('HOUSE_CALENDAR_CLIENT_ID and HOUSE_CALENDAR_CLIENT_SECRET');
    setOnly({ BURROW_CAL_CLIENT_ID: 'half' });
    expect(missingClientMessage('family')).toContain('BURROW_CAL_CLIENT_ID and BURROW_CAL_CLIENT_SECRET');
  });

  test('the new names alone configure both feeds and the wall', () => {
    setOnly({
      HOUSE_CALENDAR_CLIENT_ID: 'id', HOUSE_CALENDAR_CLIENT_SECRET: 'secret',
      HOUSE_CALENDAR_ID: 'house@example.com', HOUSE_CALENDAR_READ_TOKEN: 'read',
      HOUSE_CALENDAR_WRITE_TOKEN: 'write', HOUSE_CALENDAR_WRITE_ACCOUNT: 'wall@example.com',
      WORK_CALENDAR_READ_TOKEN: 'work', WORK_CALENDAR_ID: 'job@example.com', WORK_CALENDAR_PERSON: 'sam', WORK_CALENDAR_LABEL: 'Sam',
    });
    const client = { clientId: 'id', clientSecret: 'secret' };
    expect(feedConfig('family')).toMatchObject({ configured: true, refreshToken: 'read', calendarId: 'house@example.com', client });
    expect(feedConfig('work')).toMatchObject({ configured: true, refreshToken: 'work', calendarId: 'job@example.com', username: 'sam', labelOverride: 'Sam', client });
    expect(wallConfig()).toEqual({ refreshToken: 'write', account: 'wall@example.com', client, familyCalendarId: 'house@example.com' });
    expect(dormantReason()).toBeNull();
  });

  test('the client is a pair from one naming, never half of each', () => {
    setOnly({ HOUSE_CALENDAR_CLIENT_ID: 'new-id', BURROW_CAL_CLIENT_SECRET: 'old-secret' });
    expect(oauthClientFor('family')).toBeNull();
    setOnly({ HOUSE_CALENDAR_CLIENT_ID: 'new-id', BURROW_CAL_CLIENT_ID: 'old-id', BURROW_CAL_CLIENT_SECRET: 'old-secret' });
    expect(oauthClientFor('family')).toEqual({ clientId: 'old-id', clientSecret: 'old-secret' });
    const both = { HOUSE_CALENDAR_CLIENT_ID: 'new-id', HOUSE_CALENDAR_CLIENT_SECRET: 'new-secret', BURROW_CAL_CLIENT_ID: 'old-id', BURROW_CAL_CLIENT_SECRET: 'old-secret' };
    setOnly(both);
    expect(oauthClientFor('family')).toEqual({ clientId: 'new-id', clientSecret: 'new-secret' });
    expect(wallClientFrom(both)?.names).toEqual(['HOUSE_CALENDAR_CLIENT_ID', 'HOUSE_CALENDAR_CLIENT_SECRET']);
    expect(parseArgs([], both)).toMatchObject({ clientId: 'new-id', clientSecret: 'new-secret' });
  });

  test('a new name ends the demo calendar as an old one does', () => {
    const demo = process.env.BURROW_DEMO_MODE;
    process.env.BURROW_DEMO_MODE = 'on';
    try {
      setOnly({});
      expect(isCalendarDemo()).toBe(true);
      setOnly({ HOUSE_CALENDAR_READ_TOKEN: 'read' });
      expect(anyCalendarSetting()).toBe(true);
      expect(isCalendarDemo()).toBe(false);
    } finally {
      if (demo === undefined) delete process.env.BURROW_DEMO_MODE;
      else process.env.BURROW_DEMO_MODE = demo;
    }
  });

  test('.env.example offers every setting by its new name and none by its old one', () => {
    const example = readFileSync(join(import.meta.dir, '../.env.example'), 'utf8');
    for (const [fresh, old] of PAIRS) {
      expect(example).toContain(`# ${fresh}=`);
      expect(example).not.toContain(`${old}=`);
    }
  });
});
