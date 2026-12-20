import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { requestTimeoutSeconds, TTS_PROVIDER_TIMEOUT_MS } from '../server/lib/request-timeout.ts';

// Found live on 2026-09-30: the first Play of Proverbs 31 took longer than Bun's 10 second
// quiet-request limit, so the family's phone got an empty reply for a clip that was still made.
test('making Dad\'s voice may stay quiet for longer than the provider is allowed to take', () => {
  const seconds = requestTimeoutSeconds('POST', '/api/m/devotions/narration/today');
  expect(seconds).not.toBeNull();
  expect(seconds! * 1000).toBeGreaterThan(TTS_PROVIDER_TIMEOUT_MS);
  // Bun.serve accepts at most 255 seconds.
  expect(seconds!).toBeLessThanOrEqual(255);
});

test('no other request gets a longer quiet limit', () => {
  expect(requestTimeoutSeconds('GET', '/api/m/devotions/narration/today')).toBeNull();
  expect(requestTimeoutSeconds('POST', '/api/m/devotions/read')).toBeNull();
  expect(requestTimeoutSeconds('POST', '/api/m/devotions/narration/today/')).toBeNull();
  expect(requestTimeoutSeconds('GET', '/')).toBeNull();
});

test('the server entry point applies the limit to the live request', () => {
  const entry = readFileSync(new URL('../server/index.ts', import.meta.url), 'utf8');
  expect(entry).toMatch(/requestTimeoutSeconds\(req\.method, new URL\(req\.url\)\.pathname\)/);
  expect(entry).toMatch(/srv\.timeout\(req, quietFor\)/);
});

// Wall beats F7: the wall's add may wait on four Google calls of 6 s each; Bun's quiet limit is 10 s.
test('the wall\'s add and a parent\'s writer check may stay quiet longer than their Google calls take', async () => {
  const { WRITER_TIMEOUT_MS } = await import('../server/modules/calendar/write/writer.ts');
  for (const path of ['/api/panel/m/calendar/wall/events', '/api/m/calendar/wall/check']) {
    expect(requestTimeoutSeconds('POST', path)! * 1000).toBeGreaterThan(4 * WRITER_TIMEOUT_MS);
  }
  expect(requestTimeoutSeconds('GET', '/api/panel/m/calendar/wall/events')).toBeNull();
  expect(requestTimeoutSeconds('POST', '/api/m/calendar/wall/switch')).toBeNull();
  // H2: a change and a removal of one event; never the list read, never two segments deep.
  for (const method of ['PATCH', 'DELETE']) {
    expect(requestTimeoutSeconds(method, '/api/panel/m/calendar/wall/events/family%3Ab0abc')! * 1000).toBeGreaterThan(4 * WRITER_TIMEOUT_MS);
    expect(requestTimeoutSeconds(method, '/api/panel/m/calendar/wall/events/a/b')).toBeNull();
  }
  // H3: Pat's voice add and the wall's Undo of it; the Undo bar's `shown` asks Google nothing and keeps the default.
  for (const path of ['/api/m/calendar/events/voice', '/api/panel/m/calendar/wall/events/family%3Ab0abc/undo']) {
    expect(requestTimeoutSeconds('POST', path)! * 1000).toBeGreaterThan(4 * WRITER_TIMEOUT_MS);
  }
  expect(requestTimeoutSeconds('POST', '/api/panel/m/calendar/wall/events/family%3Ab0abc/shown')).toBeNull();
});

test('the Keeper\'s Connections read outlasts its own probes (Home Assistant then Music Assistant, 5 s each, beside Immich)', () => {
  expect(requestTimeoutSeconds('GET', '/api/admin/connections')).toBe(25);
  expect(requestTimeoutSeconds('POST', '/api/admin/connections')).toBeNull();
});
