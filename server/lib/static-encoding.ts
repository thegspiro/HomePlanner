import { brotliCompress, constants, gzip } from 'node:zlib';

/**
 * Compression for the built client's text files (smooth pass slice 2, run ISA
 * ISC-64…ISC-70, ISC-92).
 *
 * It wraps ONE response: the one `staticFile` builds in `handle()`. The API,
 * the Arcade byte proxy, media and the HTML document never pass through here
 * or pass through untouched, so their bytes and headers stay exactly as they
 * were. Only an allowlist of text types is ever encoded; images, fonts, audio,
 * video and anything already compressed are not on it.
 *
 * Each file is compressed once per server process and then served from
 * memory. The work is lazy (nothing at start-up) and runs on zlib's worker
 * threads, so a request never blocks the event loop while a file compresses.
 * Brotli at its best quality takes over a second on the 1.2 MB main script,
 * so no request waits for it while gzip is acceptable: gzip is served until
 * the brotli copy is ready.
 */

export type Coding = 'br' | 'gzip';

/** Bytes a Response can carry as its body. */
type Bytes = Uint8Array<ArrayBuffer>;

/** Exactly the text types `staticFile` can label (its TYPES table), minus HTML. */
const COMPRESSIBLE_TYPES = new Set(['text/javascript', 'text/css', 'application/json', 'image/svg+xml']);

/** When the client weighs two codings equally: brotli's copy is smaller (277 kB against 337 kB for the main script). */
const PREFERENCE: readonly Coding[] = ['br', 'gzip'];

/**
 * Distinct files kept. The built client holds a handful of compressible files;
 * the cap only matters to a dev server that outlives many rebuilds.
 */
const MAX_FILES = 256;

type Encoded = {
  /** The encoded bytes, null when encoding failed or did not make the file smaller. */
  bytes: Bytes | null;
  ready: boolean;
  done: Promise<void>;
};

type Kept = { length: number; hash: bigint; codings: Map<Coding, Encoded> };

const kept = new Map<string, Kept>();

/** The media type without its parameters, lower-cased. */
function mediaType(contentType: string | null): string {
  return (contentType ?? '').split(';')[0]!.trim().toLowerCase();
}

export function isCompressible(contentType: string | null): boolean {
  return COMPRESSIBLE_TYPES.has(mediaType(contentType));
}

const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

/**
 * The codings this server offers that the request accepts, best first.
 *
 * RFC 9110 §12.5.3: an entry's weight defaults to 1, `q=0` refuses it, and
 * `*` weighs every coding not named. An entry whose weight is malformed is
 * ignored rather than guessed at. No header, `identity`, `gzip;q=0` or only a
 * coding not offered here all yield nothing, and the plain file is served.
 */
export function acceptedCodings(header: string | null): Coding[] {
  if (!header) return [];
  const named = new Map<string, number>();
  for (const part of header.split(',')) {
    const [token, ...params] = part.split(';').map((s) => s.trim());
    if (!token) continue;
    let q = 1;
    let valid = true;
    for (const param of params) {
      const [key, value] = param.split('=').map((s) => s.trim());
      if (key?.toLowerCase() !== 'q') continue;
      if (value === undefined || !QVALUE.test(value)) valid = false;
      else q = Number(value);
    }
    if (valid) named.set(token.toLowerCase(), q);
  }
  const wildcard = named.get('*');
  return PREFERENCE
    .map((coding) => ({ coding, q: named.get(coding) ?? wildcard ?? 0 }))
    .filter(({ q }) => q > 0)
    // A stable sort keeps PREFERENCE order between equal weights.
    .sort((a, b) => b.q - a.q)
    .map(({ coding }) => coding);
}

function compress(coding: Coding, plain: Uint8Array): Promise<Bytes> {
  return new Promise((resolve, reject) => {
    const done = (err: Error | null, out: Buffer) => (err ? reject(err) : resolve(new Uint8Array(out)));
    if (coding === 'gzip') gzip(plain, { level: 9 }, done);
    else brotliCompress(plain, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
        [constants.BROTLI_PARAM_SIZE_HINT]: plain.length,
      },
    }, done);
  });
}

function start(path: string, coding: Coding, plain: Uint8Array): Encoded {
  const encoded: Encoded = { bytes: null, ready: false, done: Promise.resolve() };
  encoded.done = compress(coding, plain).then(
    (bytes) => { encoded.bytes = bytes.length < plain.length ? bytes : null; },
    (err: unknown) => { console.error(`static encoding: ${coding} of ${path} failed; serving it plain:`, err); },
  ).finally(() => { encoded.ready = true; });
  return encoded;
}

/** The kept entry for this path, replaced whenever the bytes it was made from differ. */
function keptFor(path: string, plain: Uint8Array): Kept {
  const hash = BigInt(Bun.hash(plain));
  const entry = kept.get(path);
  if (entry && entry.length === plain.length && entry.hash === hash) return entry;
  kept.delete(path);
  if (kept.size >= MAX_FILES) kept.delete(kept.keys().next().value!);
  const fresh: Kept = { length: plain.length, hash, codings: new Map() };
  kept.set(path, fresh);
  return fresh;
}

/**
 * Pick the bytes to send: the best accepted coding whose copy is ready. Every
 * accepted coding not yet started is started. When none is ready, the request
 * waits for one, gzip when it is accepted (about 17 ms on zlib's threads for
 * the main script), so no request waits for brotli while gzip will do.
 */
async function choose(path: string, plain: Uint8Array, accepted: Coding[]): Promise<{ coding: Coding; bytes: Bytes } | null> {
  const entry = keptFor(path, plain);
  const jobs = accepted.map((coding) => {
    let encoded = entry.codings.get(coding);
    if (!encoded) { encoded = start(path, coding, plain); entry.codings.set(coding, encoded); }
    return { coding, encoded };
  });
  const best = () => {
    const found = jobs.find(({ encoded }) => encoded.ready && encoded.bytes);
    return found ? { coding: found.coding, bytes: found.encoded.bytes! } : null;
  };
  const now = best();
  if (now) return now;
  const pending = jobs.find(({ coding, encoded }) => !encoded.ready && coding === 'gzip')
    ?? jobs.find(({ encoded }) => !encoded.ready);
  // Nothing pending and nothing ready: every accepted coding failed or did not shrink the file.
  if (!pending) return null;
  await pending.encoded.done;
  return best();
}

/**
 * Encode `res` (a `staticFile` response) for `req` when both allow it.
 *
 * - Not a 200, or not an allowlisted type: returned exactly as it came. This
 *   is the HTML document (its `Vary` stays `Cookie`), images and fonts.
 * - Allowlisted: it gains `Vary: Accept-Encoding` whatever is sent.
 * - A `Range` request, or one that accepts no coding offered here: the same
 *   response, plain bytes, no `Content-Encoding`.
 * - Otherwise: the kept encoded bytes, with `Content-Encoding`, the same
 *   status and cache headers, and the encoded length as `Content-Length`.
 */
export async function encodeStatic(req: Request, res: Response): Promise<Response> {
  if (res.status !== 200 || !isCompressible(res.headers.get('content-type'))) return res;
  res.headers.append('vary', 'Accept-Encoding');
  // Today a Range request for a client file gets the whole file with 200;
  // it keeps exactly that, and a byte range never applies to encoded bytes.
  const accepted = req.headers.has('range') ? [] : acceptedCodings(req.headers.get('accept-encoding'));
  if (accepted.length === 0) return res;
  const plain = new Uint8Array(await res.arrayBuffer());
  const chosen = await choose(new URL(req.url).pathname, plain, accepted);
  const headers = new Headers(res.headers);
  if (!chosen) return new Response(plain, { status: res.status, headers });
  headers.set('content-encoding', chosen.coding);
  headers.delete('content-length');
  return new Response(chosen.bytes, { status: res.status, headers });
}

/** Test seam: forget every kept file, so a test starts from a cold server. */
export function forgetEncodedFiles(): void {
  kept.clear();
}

/** Test seam: how many files are kept. */
export function encodedFileCount(): number {
  return kept.size;
}

/** Test seam: wait until every compression started so far has finished. */
export async function settleEncodedFiles(): Promise<void> {
  await Promise.all([...kept.values()].flatMap((entry) => [...entry.codings.values()].map((e) => e.done)));
}
