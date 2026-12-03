-- COUNTDOWNS (run ISA wall-kit F4, ISC-34 to ISC-39,
-- ISC-106, ISC-107). Exported as `calendar/countdowns.json`.
--
-- The countdowns a parent added on a phone, or Pat by voice. An event
-- countdown names the mirror's event by its id (`family:<google id>`) and
-- NEVER stores its title: the title is read from the mirror when the
-- countdown is shown. A date countdown stores the name that was typed or said.
-- `day` is the day it counts to (for an event, the day it was first seen on);
-- no clock time is kept anywhere.
--
-- Birthdays and Christmas Day count down by themselves and are never stored.
-- A parent may hide one occurrence of one of them; that hide is the second
-- table, keyed by what it hides and the day it falls on.
CREATE TABLE calendar_countdowns (
  id       TEXT PRIMARY KEY CHECK (length(id) = 23 AND id GLOB 'cd_*' AND substr(id, 4) NOT GLOB '*[^0-9a-f]*'),
  kind     TEXT NOT NULL CHECK (kind IN ('event', 'date')),
  event_id TEXT CHECK (event_id IS NULL OR event_id GLOB 'family:?*' OR event_id GLOB 'work:?*'),
  name     TEXT CHECK (name IS NULL OR (length(trim(name)) BETWEEN 1 AND 40 AND name = trim(name))),
  day      TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  added_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  via      TEXT NOT NULL CHECK (via IN ('phone', 'voice')),
  CHECK (
    (kind = 'event' AND event_id IS NOT NULL AND name IS NULL)
    OR (kind = 'date' AND name IS NOT NULL AND event_id IS NULL)
  )
);

-- One countdown per event.
CREATE UNIQUE INDEX calendar_countdowns_event ON calendar_countdowns (event_id) WHERE event_id IS NOT NULL;

CREATE TABLE calendar_countdown_hidden (
  kind      TEXT NOT NULL CHECK (kind IN ('birthday', 'christmas')),
  person_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  day       TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  hidden_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  CHECK ((kind = 'birthday') = (person_id IS NOT NULL))
);

CREATE UNIQUE INDEX calendar_countdown_hidden_one ON calendar_countdown_hidden (kind, COALESCE(person_id, ''), day);
