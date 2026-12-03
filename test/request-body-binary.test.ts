import { expect, test } from 'bun:test';
import { readRequestBody } from '../server/lib/request-body.ts';
import { HttpError } from '../server/lib/http.ts';

const binaryBody = (req: Request, options: { format: 'binary'; bytes: number }) => readRequestBody(req, options);

test('real HTTP binary reader refuses short and over-length chunks, and preserves exact non-text bytes', async () => {
  let accepted = 0;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    try {
      // The caller's declared chunk length is independent of transport framing.
      const bytes = Number(new URL(req.url).searchParams.get('bytes'));
      const parts: Uint8Array[] = [];
      for await (const part of await binaryBody(req, { format: 'binary', bytes })) {
        expect(part).toBeInstanceOf(Uint8Array);
        parts.push(part);
      }
      accepted++;
      return new Response(Buffer.concat(parts));
    } catch (error) {
      return new Response(error instanceof Error ? error.message : 'error', { status: error instanceof HttpError ? error.status : 500 });
    }
  } });
  try {
    const bytes = new Uint8Array([0xff, 0x00, 0xc0, 0x80, 0xfe]);
    for (const cap of [4, 6]) {
      const response = await fetch(new URL(`/?bytes=${cap}`, server.url), { method: 'POST', body: bytes });
      expect(response.status).toBe(400);
      expect(await response.text()).toMatch(cap === 4 ? /larger/ : /whole/);
      expect(accepted).toBe(0);
    }
    const exact = await fetch(new URL('/?bytes=5', server.url), { method: 'POST', body: bytes });
    expect(exact.status).toBe(200);
    expect(new Uint8Array(await exact.arrayBuffer())).toEqual(bytes);
    expect(accepted).toBe(1);
  } finally { await server.stop(true); }
});

test('binary reader requires a finite whole byte cap and cancels an incomplete or abandoned stream', async () => {
  for (const bytes of [undefined, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(binaryBody(new Request('http://burrow.local', { method: 'POST', body: 'x' }), { format: 'binary', bytes: bytes as number }))
      .rejects.toThrow(/byte/);
  }
  let cancelled = false;
  const req = new Request('http://burrow.local', { method: 'POST', body: new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array([0xff])); },
    cancel() { cancelled = true; },
  }) });
  for await (const part of await binaryBody(req, { format: 'binary', bytes: 2 })) {
    expect(part).toEqual(new Uint8Array([0xff])); break;
  }
  expect(cancelled).toBe(true);
});
