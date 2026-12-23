# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **The Burrow**, please report it responsibly through **[GitHub Private Vulnerability Reporting](https://github.com/theNetworkChuck/the-burrow/security/advisories/new)** rather than opening a public issue.

We inspect every report promptly and will coordinate a fix and disclosure timeline with you.

## Security Model & LAN Isolation

The Burrow is designed as a **local-first, self-hosted family command center** that runs on your home network (laptop, mini PC, NAS, Docker host, VM, or Raspberry Pi).

By default, the server binds `0.0.0.0:7780` (`BURROW_HOST=0.0.0.0`, `BURROW_PORT=7780`) so tablets, phones, and wall displays on your local machine or home LAN can reach it. **Never port-forward port `7780` directly to the public internet or expose `/panel` on an untrusted network.**

### 1. Reverse-Proxy & Public-Tunnel Guard (`/api/panel*` → 404)

The kitchen wall dashboard (`/panel` and `/api/panel/*`) is designed for a physical screen inside your home without requiring a username/password prompt to view today's schedule.

To prevent accidental exposure of the login-free wall over a public tunnel or untrusted reverse proxy:

- **Every `/api/panel` and `/api/panel/*` route automatically returns HTTP `404 Not Found`** whenever a request carries a reverse-proxy or tunnel forwarding header (`cf-connecting-ip`, `x-forwarded-for`, `x-real-ip`, `forwarded`, or `true-client-ip`), unless `BURROW_TRUST_PROXY=1` is explicitly set by the operator for a local LAN reverse proxy (`x-forwarded-for`, `x-real-ip`, `forwarded`, `true-client-ip`).
- **`cf-connecting-ip` is unconditionally refused on `/api/panel*`** even when `BURROW_TRUST_PROXY=1` is set, ensuring a Cloudflare Tunnel can never expose `/api/panel*`.
- Note that raw TCP port-forwarding at your router does not add HTTP proxy headers—never port-forward `7780` to the public internet.

### 2. Trusted Wall Subnets (`BURROW_WALL_NETS`)

`BURROW_WALL_NETS` enforces the source-address fence across **all login-free wall writes** — including Note pad saves (`POST /api/panel/m/owlery/note`), Timers (`POST /api/panel/m/map/timers/*`), Burrow Koin requests (`POST /api/panel/m/tasks/koin/requests`), Calendar wall adds, Map/Music device controls, and Pat voice webhooks — as well as full photo memories (`/api/panel/m/pensieve/memories`) and motion clips. It also fences the wall's house map: rooms, devices, who is about, the uploaded floor plan and camera snapshots:

- Even on a trusted network, the login-free wall can lock a door or close the garage but never unlock or open one. That takes an adult signed in as themselves and a confirmation, and an agent's token is refused.
- When `BURROW_WALL_NETS` is unset, it defaults to loopback (`127.0.0.1,::1`) so a local browser on the host machine works out of the box while requests from other network addresses are refused until configured.
- To allow a physical kitchen wall tablet or Raspberry Pi on your home LAN to perform wall writes and browse full photo memories, set `BURROW_WALL_NETS` to a comma-separated list of trusted LAN IPv4 addresses or CIDR blocks (for example, `127.0.0.1,::1,192.168.1.1/24`).
- `BURROW_WALL_NETS` also supports the `private` (or `lan`) token shorthand for RFC1918 private networks (such as `192.168.1.1/24`, `192.168.0.1/16`, or `10.0.0.1/8`), which `docker-compose.yml` uses so browsers reaching the container over the Docker bridge work out of the box.

### 3. Secrets, Fork Privacy & Exports

- Personal family rosters belong in `data/family.local.json` (which is gitignored and preferred automatically by `server/seed.ts`), so public GitHub forks never commit real children's names, birthdays, or PINs.
- Password hashes (`users.secret_hash`), 4-digit wall PIN hashes (`tasks_pins`), active session tokens (`sessions`), and agent tokens (`agent_tokens`) are never included in `bun run export` markdown/JSON snapshots.
- File uploads verify media content by magic bytes rather than trusting filename extensions.
- All incoming request bodies pass through `server/lib/request-body.ts`, which rejects malformed Unicode before any SQLite write.
