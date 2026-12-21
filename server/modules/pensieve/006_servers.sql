-- THE IMMICH SERVERS A PARENT ADDED ON THE PAGE.
--
-- The `.env` server is not a row: it is server `primary`, built from
-- BURROW_IMMICH_URL / BURROW_IMMICH_KEY. Each page server is one row here, id
-- `s2`, `s3`, … never reused: `pensieve_server_seq` keeps the last number
-- issued (one row at most), so a removed server's id is never handed out
-- again. The key is not here: it is sealed in `connection_secrets` under
-- `immich:<id>`. Durable: exported as `pensieve/servers.json` (no key) and
-- restored by Pensieve's own restore, keyless.
CREATE TABLE IF NOT EXISTS pensieve_servers (
  -- `s` and one to nine digits: the rule every URL checks (server-id.ts)
  id       TEXT PRIMARY KEY CHECK (id GLOB 's[0-9]*' AND id NOT GLOB 's*[^0-9]*' AND length(id) <= 10),
  name     TEXT NOT NULL,
  url      TEXT NOT NULL,
  position INTEGER NOT NULL,
  set_by   TEXT NOT NULL REFERENCES users(id),
  set_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pensieve_server_seq (
  id   INTEGER PRIMARY KEY CHECK (id = 1),
  last INTEGER NOT NULL
);
