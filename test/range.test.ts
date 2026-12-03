import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  closeSync, ftruncateSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpError } from '../server/lib/http.ts';
import { rangeResponse } from '../server/lib/range.ts';

let folder: string;
let file: string;
let empty: string;
let large: string;
const contentType = 'video/mp4';
const largeSize = 200 * 1024 * 1024;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'burrow-range-fixture-'));
  file = join(folder, '1000.bin');
  empty = join(folder, 'empty.bin');
  large = join(folder, 'sparse.bin');
  writeFileSync(file, Uint8Array.from({ length: 1000 }, (_, i) => i % 256));
  writeFileSync(empty, new Uint8Array());
  const fd = openSync(large, 'w');
  try {
    ftruncateSync(fd, largeSize);
  } finally {
    closeSync(fd);
  }
});

afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

// The fixture's independent rule is byte i = i % 256; no production parser is reused.
async function expectBytes(response: Response, first: number, count: number) {
  const body = new Uint8Array(await response.arrayBuffer());
  expect(body.length).toBe(count);
  for (let i = 0; i < count; i++) expect(body[i]).toBe((first + i) % 256);
}

describe('rangeResponse (brief B1016-ISC-58)', () => {
  test('no Range serves the whole 1000-byte file with 200', async () => {
    const response = rangeResponse(file, contentType, null);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('1000');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-type')).toBe(contentType);
    expect(response.headers.has('content-range')).toBe(false);
    expect(response.headers.has('etag')).toBe(false);
    expect(response.headers.has('last-modified')).toBe(false);
    await expectBytes(response, 0, 1000);
  });

  // Expected offsets and lengths are worked examples from the brief / RFC 9110.
  test.each([
    ['bytes=0-99', 'bytes 0-99/1000', '100', 0, 100],
    ['bytes=900-', 'bytes 900-999/1000', '100', 900, 100],
    ['bytes=-100', 'bytes 900-999/1000', '100', 900, 100],
    ['bytes=-5000', 'bytes 0-999/1000', '1000', 0, 1000],
    ['bytes=990-2000', 'bytes 990-999/1000', '10', 990, 10],
    ['bytes=999-999', 'bytes 999-999/1000', '1', 999, 1],
    ['BYTES=0-1', 'bytes 0-1/1000', '2', 0, 2],
    [' \tbytes= 0-1 \t', 'bytes 0-1/1000', '2', 0, 2],
    ['bytes=000-001', 'bytes 0-1/1000', '2', 0, 2],
    ['bytes=0-999999999999999999999999', 'bytes 0-999/1000', '1000', 0, 1000],
    ['bytes=-999999999999999999999999', 'bytes 0-999/1000', '1000', 0, 1000],
  ] as const)('%s serves the exact slice with 206', async (range, expectedRange, length, first, count) => {
    const response = rangeResponse(file, contentType, range);
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(expectedRange);
    expect(response.headers.get('content-length')).toBe(length);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-type')).toBe(contentType);
    await expectBytes(response, first, count);
  });

  test.each([
    'bytes=1000-', 'bytes=-0', 'bytes=0-1,5-6', 'bytes=0-1, 5-6, 9-10',
    'bytes=999999999999999999999999-',
  ])('%s is refused with a bodyless 416', async (range) => {
    const response = rangeResponse(file, contentType, range);
    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe('bytes */1000');
    expect(response.body).toBeNull();
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  test.each([
    '', ' \t', 'items=0-1', 'items=0-1,5-6', 'bytes=abc', 'bytes=5-2',
    'bytes=', 'bytes=-', 'bytes=1.5-2', 'bytes=+1-2', 'bytes=0 -1',
    'bytes=9007199254740993-9007199254740992',
  ])('invalid or absent %s is ignored with a whole-file 200', async (range) => {
    const response = rangeResponse(file, contentType, range);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('1000');
    expect(response.headers.has('content-range')).toBe(false);
    await expectBytes(response, 0, 1000);
  });

  test('an empty file without Range has a zero-length 200', async () => {
    const response = rangeResponse(empty, contentType, null);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('0');
    expect(response.headers.get('content-type')).toBe(contentType);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  test.each(['bytes=0-0', 'bytes=0-', 'bytes=-1', 'bytes=-0'])(
    'an empty file refuses %s with 416', async (range) => {
      const response = rangeResponse(empty, contentType, range);
      expect(response.status).toBe(416);
      expect(response.headers.get('content-range')).toBe('bytes */0');
      expect(response.body).toBeNull();
      expect((await response.arrayBuffer()).byteLength).toBe(0);
    },
  );

  test.each([[null, 200], ['bytes=0-99', 206], ['bytes=1000-', 416]] as const)(
    'extra headers survive Range %s (status %s)', async (range, status) => {
      const response = rangeResponse(file, contentType, range, {
        'cache-control': 'private', 'x-range-fixture': 'kept',
      });
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('private');
      expect(response.headers.get('x-range-fixture')).toBe('kept');
      await response.arrayBuffer();
    },
  );

  test.each(['missing', 'directory'] as const)('%s throws the existing 404 envelope', (kind) => {
    const path = kind === 'missing' ? join(folder, 'missing.bin') : folder;
    let caught: unknown;
    try {
      rangeResponse(path, contentType, null);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpError);
    expect(caught).toMatchObject({
      status: 404, code: 'not_found', message: 'that file is missing from disk',
    });
  });

  test.each([[null, 200], ['bytes=0-', 206]] as const)(
    '200 MB streams through status %s / %s with RSS growth below 100 MB',
    async (range, status) => {
      // A fresh process avoids a high RSS left by other suite tests hiding eager allocation.
      const source = `
        import { rangeResponse } from ${JSON.stringify(join(import.meta.dir, '../server/lib/range.ts'))};
        Bun.gc(true);
        const baseline = process.memoryUsage().rss;
        const response = rangeResponse(${JSON.stringify(large)}, 'video/mp4', ${JSON.stringify(range)});
        let peak = Math.max(baseline, process.memoryUsage().rss);
        const reader = response.body.getReader();
        let bytesRead = 0;
        let chunks = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            peak = Math.max(peak, process.memoryUsage().rss);
            if (done) break;
            bytesRead += value.byteLength;
            chunks++;
          }
        } finally {
          reader.releaseLock();
        }
        console.log(JSON.stringify({ status: response.status, length: response.headers.get('content-length'),
          bytesRead, chunks, growth: peak - baseline }));
      `;
      const child = Bun.spawn([process.execPath, '--eval', source], {
        stdout: 'pipe', stderr: 'pipe',
      });
      const [output, errors, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect(errors).toBe('');
      expect(exitCode).toBe(0);
      const measured = JSON.parse(output);
      expect(measured.status).toBe(status);
      expect(measured.length).toBe('209715200');
      expect(measured.bytesRead).toBe(largeSize);
      expect(measured.chunks).toBeGreaterThan(1);
      expect(measured.growth).toBeLessThan(100 * 1024 * 1024);
      console.log(`range RSS: status=${status} bytes=${measured.bytesRead} chunks=${measured.chunks} growth=${measured.growth}`);
    }, 30000,
  );

  test('source guard forbids whole-file materialization in the helper', () => {
    const source = readFileSync(join(import.meta.dir, '../server/lib/range.ts'), 'utf8');
    expect(source.length).toBeGreaterThan(0);
    for (const forbidden of ['arrayBuffer', 'readFileSync', '.text(', '.bytes(', 'Buffer']) {
      expect(source.includes(forbidden)).toBe(false);
    }
  });
});
