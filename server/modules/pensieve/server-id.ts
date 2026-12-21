/**
 * THE ONE RULE FOR AN IMMICH SERVER'S ID.
 *
 * `primary` is the `.env` server; a page server is `s` and one to nine digits
 * (`s2`, `s3`, … issued by `pensieve_server_seq`). Every place that reads a
 * server id (a URL, a cursor, a cache or clip file name, a restored file)
 * checks it with this rule, so an id one place accepts is never refused by
 * another. Kept in its own file, with no imports, so every Pensieve file can
 * use it without an import cycle.
 */

/** The `.env` server's id. */
export const PRIMARY_SERVER = 'primary';

/** A page server's id, as a regular-expression source (no anchors, no groups). */
export const PAGE_SERVER_ID = 's[0-9]{1,9}';

/** Any server's id, as a regular-expression source (one non-capturing group, no anchors). */
export const SERVER_ID = `(?:${PRIMARY_SERVER}|${PAGE_SERVER_ID})`;

const PAGE = new RegExp(`^${PAGE_SERVER_ID}$`);

/** A page server's id: `s` and one to nine digits. */
export function isPageServerId(raw: unknown): raw is string {
  return typeof raw === 'string' && PAGE.test(raw);
}

/** Any server's id: `primary`, or a page server's. */
export function isServerId(raw: unknown): raw is string {
  return raw === PRIMARY_SERVER || isPageServerId(raw);
}

/** A server id as a URL names it: `primary`, or `s` and digits. Null for anything else, before the registry is asked. */
export function serverParam(raw: unknown): string | null {
  return isServerId(raw) ? raw : null;
}
