import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { createUser, mintToken, setGrants } from '../server/auth.ts';
import { PAT_HOUSE_SCOPES } from '../server/lib/pat.ts';
import { dayOf, shiftDay, tz } from '../server/modules/calendar/time.ts';
import { seed, userId } from '../server/seed.ts';

const YAML_PATH = join(
  import.meta.dir,
  '..',
  'examples/video-577-pi-and-ha/home-assistant/pat-and-zone-mode.yaml',
);

type ParsedHaConfig = {
  rest_command?: Record<
    string,
    {
      url: string;
      method?: string;
      payload: string;
    }
  >;
  script?: Record<string, unknown>;
  automation?: unknown[];
};

let seq = 4321;

function evalJinjaValue(
  rawExpr: string,
  vars: Record<string, string | number>,
  today: string,
): string {
  const expr = rawExpr.trim();
  const parenMatch = /^\((.+)\)$/.exec(expr);
  if (parenMatch) {
    return evalJinjaValue(parenMatch[1]!, vars, today);
  }

  const defaultMatch = /^([a-zA-Z0-9_]+)\s*\|\s*default\((.+)\)$/.exec(expr);
  if (defaultMatch) {
    const varName = defaultMatch[1]!.trim();
    const val = vars[varName];
    if (val !== undefined) return String(val);
    return evalJinjaValue(defaultMatch[2]!, vars, today);
  }

  if (expr === "now().strftime('%Y%m%d%H%M%S')") {
    return '20261128120000';
  }
  if (expr === "now().strftime('%Y-%m-%d')") {
    return today;
  }
  if (/^range\(1000,\s*9999\)\s*\|\s*random$/.test(expr)) {
    seq += 1;
    return String(seq);
  }

  if ((expr.startsWith("'") && expr.endsWith("'")) || (expr.startsWith('"') && expr.endsWith('"'))) {
    return expr.slice(1, -1);
  }

  const val = vars[expr];
  return val !== undefined ? String(val) : '';
}

function renderJinjaPayload(
  template: string,
  vars: Record<string, string | number>,
  today: string,
): string {
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_all, rawExpr: string) => {
    const trimmed = rawExpr.trim();
    const toJsonMatch = /^(.+?)\s*\|\s*to_json$/.exec(trimmed);
    if (toJsonMatch) {
      const value = evalJinjaValue(toJsonMatch[1]!, vars, today);
      return JSON.stringify(value);
    }
    return evalJinjaValue(trimmed, vars, today);
  });
}

let tmp: string;
const ENV_KEYS = [
  'BURROW_DEMO_MODE',
  'BURROW_PAT_TOKEN_ID',
  'BURROW_PAT_USERNAME',
  'BURROW_WALL_NETS',
] as const;
let savedEnv: [string, string | undefined][];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'burrow-ha-yaml-'));
  savedEnv = ENV_KEYS.map((k) => [k, process.env[k]]);
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.BURROW_DEMO_MODE = 'on';
});

afterEach(() => {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tmp, { recursive: true, force: true });
});

describe('ISC-45, ISC-54 Home Assistant pat-and-zone-mode.yaml rest_command contract', () => {
  test('pat-and-zone-mode.yaml parses cleanly via Bun.YAML.parse and all 4 rest_command entries plus quoted speech return HTTP 200', async () => {
    const yamlText = readFileSync(YAML_PATH, 'utf8');
    const parsed = Bun.YAML.parse(yamlText) as ParsedHaConfig;
    expect(parsed.rest_command).toBeDefined();
    expect(parsed.script).toBeDefined();
    expect(parsed.script?.zone_mode).toBeDefined();
    expect(Array.isArray(parsed.automation)).toBe(true);
    expect(parsed.automation?.length).toBe(4);

    const restCommands = parsed.rest_command!;
    expect(Object.keys(restCommands)).toEqual([
      'burrow_dinner_voice',
      'burrow_countdown_voice',
      'burrow_calendar_event_voice',
      'burrow_zone_mode',
    ]);

    const app = createApp(join(tmp, 'ha.sqlite'));
    seed(app.db);
    try {
      const patUser = createUser(app.db, {
        name: 'Pat Voice',
        username: 'pat',
        role: 'guest',
        auth_kind: 'password',
        glyph: '🎙',
      });
      setGrants(app.db, patUser.id, ['calendar', 'grocery']);
      const patToken = mintToken(app.db, 'Pat HA Voice', [...PAT_HOUSE_SCOPES], patUser.id);
      const zoneToken = mintToken(
        app.db,
        'Pat Zone Mode',
        ['tasks:read', 'tasks:write', 'tasks:keeper'],
        userId('Alex'),
      );
      process.env.BURROW_PAT_USERNAME = 'pat';
      process.env.BURROW_PAT_TOKEN_ID = patToken.id;

      const today = dayOf(Date.now(), tz());
      const nextMonth = shiftDay(today, 14);

      const sampleVars: Record<string, string | number> = {
        dish: 'Homemade Chicken Fajitas',
        name: 'Summer Camping Trip',
        title: 'Family Game Night',
      };

      for (const [name, cmd] of Object.entries(restCommands)) {
        const vars =
          name === 'burrow_countdown_voice' ? { ...sampleVars, day: nextMonth } : sampleVars;
        const rendered = renderJinjaPayload(cmd.payload, vars, today);
        const parsedJson = JSON.parse(rendered) as Record<string, unknown>;
        expect(typeof parsedJson).toBe('object');

        const pathname = new URL(cmd.url).pathname;
        const token = name === 'burrow_zone_mode' ? zoneToken.token : patToken.token;
        const res = await app.fetch(
          new Request(`http://burrow.local${pathname}`, {
            method: cmd.method ?? 'POST',
            headers: {
              host: 'burrow.local',
              origin: 'http://burrow.local',
              authorization: `Bearer ${token}`,
              'content-type': 'application/json',
            },
            body: rendered,
          }),
          '127.0.0.1',
        );
        expect(res.status, `${name} (${pathname}) -> ${await res.clone().text()}`).toBe(200);
      }

      // ISC-54 / F05: spoken dish and event title containing double and single quotes produce valid JSON and store exact values
      const quotedDish = 'mac "n" cheese';
      const dinnerCmd = restCommands.burrow_dinner_voice!;
      const dinnerPayload = renderJinjaPayload(dinnerCmd.payload, { dish: quotedDish }, today);
      expect(() => JSON.parse(dinnerPayload)).not.toThrow();
      const dinnerRes = await app.fetch(
        new Request(`http://burrow.local${new URL(dinnerCmd.url).pathname}`, {
          method: dinnerCmd.method ?? 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            authorization: `Bearer ${patToken.token}`,
            'content-type': 'application/json',
          },
          body: dinnerPayload,
        }),
        '127.0.0.1',
      );
      expect(dinnerRes.status).toBe(200);
      const storedDish = app.db
        .query<{ dish: string }, [string]>('SELECT dish FROM grocery_dinners WHERE day = ?')
        .get(today);
      expect(storedDish?.dish).toBe(quotedDish);

      const quotedTitle = 'Dad\'s "Big" BBQ';
      const eventCmd = restCommands.burrow_calendar_event_voice!;
      const eventPayload = renderJinjaPayload(eventCmd.payload, { title: quotedTitle }, today);
      expect(() => JSON.parse(eventPayload)).not.toThrow();
      const eventRes = await app.fetch(
        new Request(`http://burrow.local${new URL(eventCmd.url).pathname}`, {
          method: eventCmd.method ?? 'POST',
          headers: {
            host: 'burrow.local',
            origin: 'http://burrow.local',
            authorization: `Bearer ${patToken.token}`,
            'content-type': 'application/json',
          },
          body: eventPayload,
        }),
        '127.0.0.1',
      );
      expect(eventRes.status).toBe(200);
      const storedEvent = app.db
        .query<{ title: string }, [string]>('SELECT title FROM calendar_events WHERE title = ?')
        .get(quotedTitle);
      expect(storedEvent?.title).toBe(quotedTitle);
    } finally {
      app.db.close();
    }
  });
});
