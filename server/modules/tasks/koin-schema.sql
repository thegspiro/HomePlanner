-- Burrow Koin (run ISA wall-kit F9). A ledger in the Burrow's own database,
-- never a token, a wallet or money. A girl's balance is SUM(amount) over her
-- rows; no column anywhere holds a balance or a total that a row could
-- disagree with. Every CHECK below is written so that a NULL can never make it
-- pass (SQLite lets a CHECK whose value is NULL through), and every number is
-- held to typeof() = 'integer', so a fraction is refused, not stored as a real.
-- Every CHECK has a name, and SQLite puts that name in the refusal it makes, so
-- a test can tell which guard refused a row.

-- Who earns. Only a household member may have a row (the code refuses parents
-- and guests); a parent switches it on and off on a phone.
CREATE TABLE tasks_koin_people (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  earns INTEGER NOT NULL CONSTRAINT koin_earns_whole CHECK(typeof(earns) = 'integer' AND earns IN (0,1)),
  set_by TEXT NOT NULL REFERENCES users(id),
  set_at TEXT NOT NULL CONSTRAINT koin_set_at CHECK(length(set_at) BETWEEN 20 AND 40)
);

-- The shop's price list (a later release of this lane fills it). Items are
-- archived, never deleted, because a request row names the one it asked for.
CREATE TABLE tasks_koin_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CONSTRAINT koin_item_name CHECK(length(trim(name)) BETWEEN 1 AND 60),
  picture TEXT NOT NULL CONSTRAINT koin_item_picture CHECK(length(picture) BETWEEN 1 AND 40),
  price INTEGER NOT NULL CONSTRAINT koin_item_price_whole CHECK(typeof(price) = 'integer' AND price BETWEEN 1 AND 10000),
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- The ledger. Rows are added and never changed, removed or replaced.
--   earn       +pay     a tick paid her (task, day, part, round, the tick's event)
--   take_back  -earn    an untick or a send-back gave that earn back, exactly
--   give       +n       a parent gave by hand, with a reason (phone only)
--   take       -n       a parent took by hand, with a reason (phone only)
--   hold       -price   she asked for a shop item; the Koin is set aside at once
--   refund     +price   a hold given back: 'refused' (phone) or 'released'
--   spend      0        a parent's yes; it closes the hold (phone only)
CREATE TABLE tasks_koin (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CONSTRAINT koin_kind CHECK(kind IN ('earn','take_back','give','take','hold','refund','spend')),
  amount INTEGER NOT NULL CONSTRAINT koin_amount_whole CHECK(typeof(amount) = 'integer' AND abs(amount) <= 10000),
  task_id TEXT REFERENCES tasks_tasks(id),
  day TEXT CONSTRAINT koin_day CHECK(day IS NULL OR day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  part TEXT CONSTRAINT koin_part CHECK(part IS NULL OR part IN ('anytime','morning','afternoon','evening')),
  round INTEGER CONSTRAINT koin_round_whole CHECK(round IS NULL OR (typeof(round) = 'integer' AND round >= 0)),
  event_seq INTEGER REFERENCES tasks_events(seq) CONSTRAINT koin_event_seq_whole CHECK(event_seq IS NULL OR typeof(event_seq) = 'integer'),
  item_id TEXT REFERENCES tasks_koin_items(id),
  item_name TEXT CONSTRAINT koin_item_name_kept CHECK(item_name IS NULL OR length(item_name) BETWEEN 1 AND 60),
  request_key TEXT CONSTRAINT koin_request_key CHECK(request_key IS NULL OR length(request_key) BETWEEN 8 AND 80),
  decides INTEGER REFERENCES tasks_koin(seq) CONSTRAINT koin_decides_whole CHECK(decides IS NULL OR typeof(decides) = 'integer'),
  reason TEXT,
  by_person TEXT NOT NULL REFERENCES users(id),
  actor TEXT NOT NULL CONSTRAINT koin_actor CHECK(actor GLOB 'user:?*' OR actor GLOB 'agent:?*'),
  via TEXT NOT NULL CONSTRAINT koin_via CHECK(via IN ('wall','phone','agent')),
  at TEXT NOT NULL CONSTRAINT koin_at CHECK(length(at) BETWEEN 20 AND 40),
  -- An earn and a take-back name the tick they follow, whole; nothing else names one.
  CONSTRAINT koin_names_its_tick CHECK(CASE WHEN kind IN ('earn','take_back')
    THEN task_id IS NOT NULL AND day IS NOT NULL AND part IS NOT NULL AND round IS NOT NULL AND event_seq IS NOT NULL
    ELSE task_id IS NULL AND day IS NULL AND part IS NULL AND round IS NULL AND event_seq IS NULL END),
  -- A request names its item and the name it had; nothing else does.
  CONSTRAINT koin_names_its_item CHECK(CASE WHEN kind = 'hold' THEN item_id IS NOT NULL AND item_name IS NOT NULL ELSE item_id IS NULL AND item_name IS NULL END),
  -- A request and a hand entry carry the key a retry is matched by.
  CONSTRAINT koin_carries_key CHECK(CASE WHEN kind IN ('hold','give','take') THEN request_key IS NOT NULL ELSE request_key IS NULL END),
  -- A decision names the request it answers.
  CONSTRAINT koin_names_request CHECK(CASE WHEN kind IN ('refund','spend') THEN decides IS NOT NULL ELSE decides IS NULL END),
  -- A hand entry keeps its reason; a refund says which kind it is; nothing else has one.
  CONSTRAINT koin_reason CHECK(CASE kind
    WHEN 'give' THEN reason IS NOT NULL AND length(trim(reason)) BETWEEN 1 AND 140
    WHEN 'take' THEN reason IS NOT NULL AND length(trim(reason)) BETWEEN 1 AND 140
    WHEN 'refund' THEN reason IS NOT NULL AND reason IN ('refused','released')
    ELSE reason IS NULL END),
  CONSTRAINT koin_sign CHECK(CASE kind WHEN 'earn' THEN amount > 0 WHEN 'give' THEN amount > 0 WHEN 'refund' THEN amount > 0
    WHEN 'spend' THEN amount = 0 ELSE amount < 0 END),
  -- Only a parent signed in on a phone gives, takes, says yes or says no.
  CONSTRAINT koin_phone_only CHECK(via = 'phone' OR kind IN ('earn','take_back','hold') OR (kind = 'refund' AND reason IS 'released'))
);
CREATE INDEX tasks_koin_person ON tasks_koin(user_id, seq);
CREATE INDEX tasks_koin_task ON tasks_koin(task_id, day, user_id, part) WHERE task_id IS NOT NULL;
CREATE UNIQUE INDEX tasks_koin_once ON tasks_koin(task_id, user_id, day, part, round, kind) WHERE kind IN ('earn','take_back');
CREATE UNIQUE INDEX tasks_koin_decided ON tasks_koin(decides) WHERE decides IS NOT NULL;
CREATE UNIQUE INDEX tasks_koin_keyed ON tasks_koin(request_key) WHERE request_key IS NOT NULL;

CREATE TRIGGER tasks_koin_kept BEFORE UPDATE ON tasks_koin
BEGIN SELECT RAISE(ABORT, 'koin rows are kept as written'); END;

CREATE TRIGGER tasks_koin_forever BEFORE DELETE ON tasks_koin
BEGIN SELECT RAISE(ABORT, 'koin rows are kept forever'); END;

-- A replace-style write (INSERT OR REPLACE, REPLACE INTO) removes the row it
-- meets without firing the delete guard above, and puts its own row in that
-- row's place. So the table refuses any new row that would meet an existing one
-- on any of the four things a row is known by, each a unique index above: its
-- row number, its request key, the request it decides, and the task, girl, day,
-- part and round of an earn or a take-back. A plain insert that would meet one
-- is refused here too, before the unique index would refuse it.
CREATE TRIGGER tasks_koin_never_replaced BEFORE INSERT ON tasks_koin
BEGIN
  SELECT RAISE(ABORT, 'koin rows are never replaced or written twice')
  WHERE EXISTS (SELECT 1 FROM tasks_koin WHERE seq = NEW.seq)
     OR (NEW.request_key IS NOT NULL AND EXISTS (SELECT 1 FROM tasks_koin WHERE request_key = NEW.request_key))
     OR (NEW.decides IS NOT NULL AND EXISTS (SELECT 1 FROM tasks_koin WHERE decides = NEW.decides))
     OR (NEW.kind IN ('earn','take_back') AND EXISTS (SELECT 1 FROM tasks_koin WHERE kind = NEW.kind AND task_id = NEW.task_id
       AND user_id = NEW.user_id AND day = NEW.day AND part = NEW.part AND round = NEW.round));
END;

-- An earn after the first follows the take-back of the one before it, so earns
-- and take-backs of one task, girl, day and part alternate.
CREATE TRIGGER tasks_koin_earn_order BEFORE INSERT ON tasks_koin WHEN NEW.kind = 'earn' AND NEW.round > 0
BEGIN
  SELECT RAISE(ABORT, 'an earn follows the take-back before it')
  WHERE NOT EXISTS (SELECT 1 FROM tasks_koin WHERE kind = 'take_back' AND task_id = NEW.task_id
    AND user_id = NEW.user_id AND day = NEW.day AND part = NEW.part AND round = NEW.round - 1);
END;

-- A take-back gives back exactly what its own earn row paid.
CREATE TRIGGER tasks_koin_take_back_match BEFORE INSERT ON tasks_koin WHEN NEW.kind = 'take_back'
BEGIN
  SELECT RAISE(ABORT, 'a take-back gives back exactly its earn')
  WHERE NOT EXISTS (SELECT 1 FROM tasks_koin WHERE kind = 'earn' AND task_id = NEW.task_id
    AND user_id = NEW.user_id AND day = NEW.day AND part = NEW.part AND round = NEW.round AND amount = -NEW.amount);
END;

-- An earn or a take-back names the tick (or send-back) of that same task, girl, day and part.
CREATE TRIGGER tasks_koin_own_tick BEFORE INSERT ON tasks_koin WHEN NEW.kind IN ('earn','take_back')
BEGIN
  SELECT RAISE(ABORT, 'an earn or a take-back names its own tick')
  WHERE NOT EXISTS (SELECT 1 FROM tasks_events WHERE seq = NEW.event_seq AND task_id = NEW.task_id
    AND user_id = NEW.user_id AND day = NEW.day AND part = NEW.part);
END;

-- A yes or a no answers one of her own requests; a no gives back its whole price.
CREATE TRIGGER tasks_koin_decision BEFORE INSERT ON tasks_koin WHEN NEW.kind IN ('refund','spend')
BEGIN
  SELECT RAISE(ABORT, 'a decision answers her own request')
  WHERE NOT EXISTS (SELECT 1 FROM tasks_koin h WHERE h.seq = NEW.decides AND h.kind = 'hold'
    AND h.user_id = NEW.user_id AND (NEW.kind = 'spend' OR NEW.amount = -h.amount));
END;

-- A request or a hand take never makes a new debt (a take-back may, and is kept as one).
CREATE TRIGGER tasks_koin_no_new_debt BEFORE INSERT ON tasks_koin WHEN NEW.kind IN ('hold','take')
BEGIN
  SELECT RAISE(ABORT, 'that would take her below zero')
  WHERE (SELECT COALESCE(SUM(amount), 0) FROM tasks_koin WHERE user_id = NEW.user_id) + NEW.amount < 0;
END;

-- At most three requests wait at once.
CREATE TRIGGER tasks_koin_three_waiting BEFORE INSERT ON tasks_koin WHEN NEW.kind = 'hold'
BEGIN
  SELECT RAISE(ABORT, 'three requests are already waiting')
  WHERE (SELECT COUNT(*) FROM tasks_koin h WHERE h.kind = 'hold' AND h.user_id = NEW.user_id
    AND NOT EXISTS (SELECT 1 FROM tasks_koin d WHERE d.decides = h.seq)) >= 3;
END;
