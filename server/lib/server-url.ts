/** The address of a server on the house's own network, as a parent types it on the Connections page. */
import { badRequest } from './http.ts';

/** `http(s)://host[:port][/path]`, no credentials, no query or fragment; trailing slashes trimmed. */
export function cleanUrl(url: unknown): string {
  const raw = typeof url === 'string' ? url.trim() : '';
  const refuse = () => badRequest('the address is http:// or https://, a host, an optional port and path, with no user, password, query or fragment');
  if (!/^https?:\/\//i.test(raw) || /[?#\s]/.test(raw)) throw refuse();
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw refuse();
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.username || parsed.password || raw.includes('@')) {
    throw refuse();
  }
  const trimmed = raw.replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]/i.test(trimmed)) throw refuse();
  return trimmed;
}
