/**
 * Immutable media only: refuses multi-range and omits If-Range and validators.
 * Callers write each file once, so a stale partial representation cannot occur.
 * `path` is trusted: callers build it from a DB row or a validated name, never from a request string.
 */
import { statSync } from 'node:fs';
import { notFound } from './http.ts';

export function rangeResponse(
  path: string,
  contentType: string,
  rangeHeader: string | null,
  extraHeaders?: Record<string, string>,
): Response {
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(path);
  } catch {
    throw notFound('that file is missing from disk');
  }
  if (!info.isFile()) throw notFound('that file is missing from disk');
  const size = info.size;
  const headers = new Headers(extraHeaders);
  headers.set('accept-ranges', 'bytes');
  headers.set('content-type', contentType);
  headers.set('content-length', String(size));

  const whole = () => new Response(Bun.file(path), { status: 200, headers });
  const refused = () => {
    headers.set('content-range', `bytes */${size}`);
    headers.set('content-length', '0');
    return new Response(null, { status: 416, headers });
  };

  const unit = /^bytes=(.*)$/i.exec((rangeHeader ?? '').trim());
  if (!unit) return whole();
  // RFC list syntax permits empty members, which do not count as ranges.
  const specs = unit[1].split(',').map((spec) => spec.trim()).filter(Boolean);
  if (specs.length > 1) return refused();
  if (specs.length === 0) return whole();
  const match = /^(\d*)-(\d*)$/.exec(specs[0]);
  if (!match || (!match[1] && !match[2])) return whole();

  // Compare decimal positions exactly before narrowing them to on-disk offsets.
  const first = match[1] ? BigInt(match[1]) : null;
  const last = match[2] ? BigInt(match[2]) : null;
  if (first !== null && last !== null && last < first) return whole();
  if (size === 0) return refused();
  const length = BigInt(size);
  let start: number;
  let end = size - 1;
  if (first === null) {
    const suffix = last!;
    if (suffix === 0n) return refused();
    start = suffix >= length ? 0 : Number(length - suffix);
  } else {
    if (first >= length) return refused();
    start = Number(first);
    if (last !== null && last < length) end = Number(last);
  }

  headers.set('content-range', `bytes ${start}-${end}/${size}`);
  headers.set('content-length', String(end - start + 1));
  return new Response(Bun.file(path).slice(start, end + 1), { status: 206, headers });
}
