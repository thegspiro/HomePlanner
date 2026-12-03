-- THE DAILY BURROW'S NIGHT HOURS (run ISA wall-kit F5, ISC-49).
--
-- One row at most: when the wall rests each night, as HH:MM in the house's
-- zone on a 15-minute step, set by a parent on a signed-in phone. With no row
-- the wall rests from 9 PM to 6 AM. Durable: exported as `pensieve/front.json`
-- and restored by Pensieve's own restore.
CREATE TABLE pensieve_front (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  rest_from TEXT NOT NULL CHECK (rest_from GLOB '[0-2][0-9]:[0-5][0-9]' AND rest_from < '24:00' AND CAST(substr(rest_from, 4, 2) AS INTEGER) % 15 = 0),
  wake_at   TEXT NOT NULL CHECK (wake_at GLOB '[0-2][0-9]:[0-5][0-9]' AND wake_at < '24:00' AND CAST(substr(wake_at, 4, 2) AS INTEGER) % 15 = 0),
  set_by    TEXT NOT NULL REFERENCES users(id),
  set_at    TEXT NOT NULL,
  CHECK (rest_from <> wake_at)
);
