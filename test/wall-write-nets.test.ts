/**
 * Every wall route that writes answers only inside BURROW_WALL_NETS (run ISA
 * wall-kit ISC-125; plan v3 section 7). The list comes from
 * the calendar's own `WALL_WRITE_ROUTES`, so a write route added there is
 * asked here too; later releases (change, remove, Undo, Pat's voice add)
 * extend it.
 */

import { afterAll, afterEach, expect, test } from 'bun:test';
import { WALL_WRITE_ROUTES } from '../server/modules/calendar/write/index.ts';
import { STUDIO_IP, WALL_IP, cleanupWall, configureWall, picnic, removeWallDir, wallHouse } from './fixtures/calendar-wall.ts';

afterEach(cleanupWall);
afterAll(removeWallDir);

test('the list of wall write routes is not empty', () => {
  expect(WALL_WRITE_ROUTES.length).toBeGreaterThan(0);
});

for (const route of WALL_WRITE_ROUTES) {
  test(`${route.method} ${route.path}: 404 outside the wall's networks, through the public door, and with the setting unset`, async () => {
    const h = wallHouse({ allow: true });
    configureWall();
    const session = h.pin('Alex', true);
    const ask = (ip: string, headers: Record<string, string> = {}) => h.app.fetch(new Request(`http://burrow.local/api/panel/m/calendar${route.path}`, {
      method: route.method,
      headers: { 'content-type': 'application/json', 'x-burrow-wall-session': session, ...headers },
      body: JSON.stringify(picnic()),
    }), ip);
    expect((await ask(STUDIO_IP)).status).toBe(404);
    expect((await ask(WALL_IP, { 'cf-connecting-ip': WALL_IP })).status).toBe(404);
    for (const setting of [undefined, '', 'not-a-network', '192.0.2.0/33']) {
      if (setting === undefined) delete process.env.BURROW_WALL_NETS;
      else process.env.BURROW_WALL_NETS = setting;
      expect((await ask(WALL_IP)).status, String(setting)).toBe(404);
    }
    expect(h.google.calls).toEqual([]);
    expect(h.audits()).toEqual([]);
    // Inside the networks the route answers, so the 404s above were the fence.
    process.env.BURROW_WALL_NETS = '192.0.2.0/24';
    expect((await ask(WALL_IP)).status).not.toBe(404);
  });
}
