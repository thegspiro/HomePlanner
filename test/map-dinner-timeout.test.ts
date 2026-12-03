import { expect, test } from 'bun:test';
import { requestTimeoutSeconds } from '../server/lib/request-timeout.ts';

test('B1016-ISC-5 dinner can await HA bootstrap plus service acceptance beyond Bun’s quiet limit', () => {
  expect(requestTimeoutSeconds('POST', '/api/m/map/dinner')).toBe(20);
});

test.each(['/api/m/map/dinner/', '/api/m/map//dinner'])(
  'B1016-ISC-5 router-equivalent dinner path keeps its bounded quiet allowance: %s', path => {
    expect(requestTimeoutSeconds('POST', path)).toBe(20);
  },
);

test('B1016-ISC-5 dinner allowance does not extend other methods or Map controls', () => {
  for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) expect(requestTimeoutSeconds(method, '/api/m/map/dinner')).toBeNull();
  for (const path of ['/api/m/map/dinner/extra', '/api/m/map/dinners', '/api/m/map/d%69nner', '/api/m/map/spells/cast', '/api/m/map/state']) {
    expect(requestTimeoutSeconds('POST', path)).toBeNull();
  }
});
