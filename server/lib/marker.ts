/**
 * The export's machine marker: a JSON value as unpadded base64url, carried in
 * an HTML comment beside the prose a person reads. Modules encode with
 * `encodeMarker`; restores read back with `decodeMarker`.
 */
export function encodeMarker(value: unknown): string {
  return encodeMarkerText(JSON.stringify(value));
}

/**
 * UTF-8 text as unpadded base64url, the inverse of `decodeMarkerText`. The
 * empty string encodes to `''`; a writer that needs the lone `-` for it
 * says so itself.
 */
export function encodeMarkerText(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

/**
 * Strict base64url to UTF-8 text: `null` for anything that is not the exact
 * canonical encoding of valid UTF-8. A lone `-` stands for the empty string.
 */
export function decodeMarkerText(value: string): string | null {
  if (value === '-') return '';
  if (
    !value ||
    value.length % 4 === 1 ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) {
    return null;
  }
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) return null;
  const decoded = bytes.toString('utf8');
  if (!Buffer.from(decoded, 'utf8').equals(bytes)) return null;
  return decoded;
}

/** The inverse of `encodeMarker` for an object marker; throws `malformedMessage` otherwise. */
export function decodeMarker(
  value: string,
  malformedMessage: string,
): Record<string, unknown> {
  const decoded = decodeMarkerText(value);
  let parsed: unknown = null;
  try {
    parsed = decoded === null ? null : JSON.parse(decoded);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(malformedMessage);
  }
  return parsed as Record<string, unknown>;
}
