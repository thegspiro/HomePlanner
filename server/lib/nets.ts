/**
 * A list of IPv4 networks from one setting, and whether an address is in it.
 *
 * Used where a login-free route must answer some networks and not others (the
 * kitchen wall's wider photo reads, run ISA burrow-wall-memories ISC-30). The
 * setting is a comma-separated list of addresses and CIDR blocks, such as
 * `192.168.1.1`. It fails closed: an unset or empty setting, an
 * entry that is not an IPv4 address or block, and an address that is not IPv4
 * all mean "not in the list".
 */

type Net = { base: number; mask: number };

const RFC1918_NETS: readonly Net[] = [
  { base: 0x0a000000, mask: 0xff000000 }, // RFC1918 8-bit block
  { base: 0xac100000, mask: 0xfff00000 }, // RFC1918 12-bit block (Docker bridge)
  { base: 0xc0a80000, mask: 0xffff0000 }, // RFC1918 16-bit block
];

const PROXY_HEADERS = [
  'cf-connecting-ip',
  'x-forwarded-for',
  'x-real-ip',
  'forwarded',
  'true-client-ip',
] as const;

/**
 * Whether a request came to the wall itself: from one of its networks, straight and not through any proxy, trusted or
 * not. A proxy that names its client only in `x-forwarded-for` reaches the server with the proxy's own LAN address, so
 * a write that nobody proves who made is never taken from one.
 */
export function atTheWall(req: Request, ip: string): boolean {
  return !PROXY_HEADERS.some((header) => req.headers.has(header)) && inNets(ip, process.env.BURROW_WALL_NETS);
}

/** True when a request carries a reverse-proxy or tunnel header without `BURROW_TRUST_PROXY=1`. */
export function hasUntrustedProxyHeader(req: Request): boolean {
  if (process.env.BURROW_TRUST_PROXY?.trim() === '1') return false;
  return PROXY_HEADERS.some((header) => req.headers.has(header));
}

/**
 * The effective `BURROW_WALL_NETS` setting: when unset (`undefined`), defaults
 * to loopback (`'127.0.0.1,::1'`) in both demo-on and demo-off modes so local
 * browser requests on the host machine work out of the box while non-loopback
 * IPs remain refused until `BURROW_WALL_NETS` is configured.
 */
export function wallNets(raw: string | undefined = process.env.BURROW_WALL_NETS): string | undefined {
  if (raw !== undefined) return raw;
  if (process.env.NODE_ENV === 'test' && process.env.BURROW_DEMO_MODE === undefined) return undefined;
  return '127.0.0.1,::1';
}

/** A dotted IPv4 address as an unsigned 32-bit number, or null. An IPv4-mapped IPv6 address or IPv6 loopback (`::1`) counts as its IPv4. */
function ipv4(raw: string): number | null {
  const trimmed = raw.trim().replace(/^::ffff:/i, '');
  const text = trimmed === '::1' ? '127.0.0.1' : trimmed;
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!parts) return null;
  let value = 0;
  for (const part of parts.slice(1)) {
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function net(entry: string): Net | null {
  const [address, bits, ...rest] = entry.trim().split('/');
  if (rest.length > 0 || address === undefined) return null;
  const base = ipv4(address);
  if (base === null) return null;
  if (bits === undefined) return { base, mask: 0xffffffff };
  if (!/^\d{1,2}$/.test(bits) || Number(bits) > 32) return null;
  const size = Number(bits);
  const mask = size === 0 ? 0 : (0xffffffff << (32 - size)) >>> 0;
  return { base: (base & mask) >>> 0, mask };
}

/** True when `ip` is inside one of the networks `setting` names (`private`/`lan` matches RFC1918 ranges). */
export function inNets(ip: string, setting: string | undefined): boolean {
  const effective = wallNets(setting);
  const address = ipv4(ip);
  if (address === null || !effective) return false;
  for (const entry of effective.split(',')) {
    const token = entry.trim().toLowerCase();
    if (token === 'private' || token === 'lan') {
      if (RFC1918_NETS.some((r) => ((address & r.mask) >>> 0) === r.base)) return true;
      continue;
    }
    const one = net(entry);
    if (one && ((address & one.mask) >>> 0) === one.base) return true;
  }
  return false;
}
