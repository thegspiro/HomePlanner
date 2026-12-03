import { badRequest } from './http.ts';
import { assertWellFormedJson } from './text.ts';

export type JsonBodyOptions = { optional?: boolean; invalidMessage?: string };
export type BinaryBodyOptions = { format: 'binary'; bytes: number };
export type BoundedBinaryBodyOptions = { format: 'binary'; maxBytes: number };

/** Byte-only ingress: never decode video bytes, and never buffer a whole chunk.
 * The caller must consume to completion before committing its write. Breaking
 * early cancels the transport; short, overlong and aborted bodies are errors.
 */
async function* binaryChunks(req: Request, bytes: number, exact = true): AsyncGenerator<Uint8Array> {
  if (!req.body) {
    if ((exact && bytes) || req.signal.aborted) throw badRequest('The chunk did not arrive whole. Try it again.');
    return;
  }
  const reader = req.body.getReader();
  let received = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  req.signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      if (req.signal.aborted) throw badRequest('The chunk did not arrive whole. Try it again.');
      const next = await reader.read();
      if (req.signal.aborted) throw badRequest('The chunk did not arrive whole. Try it again.');
      if (next.done) break;
      if (next.value.byteLength > bytes - received) throw badRequest('The chunk was larger than promised. Try it again.');
      received += next.value.byteLength;
      yield next.value;
    }
    if (exact && received !== bytes) throw badRequest('The chunk did not arrive whole. Try it again.');
  } finally {
    req.signal.removeEventListener('abort', abort);
    // Cancellation is advisory; a broken sender must not hold the upload lock.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** All inbound body decoding lives here, before any route can write its strings. */
export function readRequestBody(req: Request, options: BinaryBodyOptions): Promise<AsyncGenerator<Uint8Array>>;
export function readRequestBody(req: Request, options: BoundedBinaryBodyOptions): Promise<AsyncGenerator<Uint8Array>>;
export function readRequestBody(req: Request, options: { format: 'multipart' }): Promise<FormData>;
export function readRequestBody<T>(req: Request, options?: JsonBodyOptions): Promise<T>;
export async function readRequestBody(req: Request, options: JsonBodyOptions | BinaryBodyOptions | BoundedBinaryBodyOptions | { format: 'multipart' } = {}): Promise<unknown> {
  if ('format' in options) {
    if (options.format === 'binary') {
      const bytes = 'bytes' in options ? options.bytes : options.maxBytes;
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw badRequest('A whole, nonnegative byte cap is required.');
      return binaryChunks(req, bytes, 'bytes' in options);
    }
    let form: FormData;
    try { form = await req.formData(); }
    catch { throw badRequest('expected a multipart upload'); }
    for (const [key, value] of form) {
      assertWellFormedJson([key, typeof value === 'string' ? value : value.name]);
    }
    return form;
  }
  let parsed: unknown;
  try {
    const raw = await req.text();
    parsed = options.optional && !raw.trim() ? {} : JSON.parse(raw);
  } catch {
    throw badRequest(options.invalidMessage ?? 'expected a JSON body');
  }
  assertWellFormedJson(parsed);
  return parsed;
}
