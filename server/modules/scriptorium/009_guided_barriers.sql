-- A reset's undo boundary must outlive the note just like its answer evidence.
-- These are logical references, not progress and not cascading foreign keys.
CREATE TABLE guided_barriers (
  user_id TEXT NOT NULL,
  note_id TEXT NOT NULL,
  through_event_id INTEGER NOT NULL DEFAULT 0,
  content_through_event_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, note_id)
);
