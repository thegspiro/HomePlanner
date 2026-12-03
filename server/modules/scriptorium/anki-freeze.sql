CREATE TRIGGER IF NOT EXISTS anki_freeze_reviews_insert BEFORE INSERT ON reviews
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_reviews_update BEFORE UPDATE ON reviews
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_reviews_delete BEFORE DELETE ON reviews
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') AND NOT (/* owner-delete:reviews:delete */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_verse_state_insert BEFORE INSERT ON verse_state
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_verse_state_update BEFORE UPDATE ON verse_state
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_verse_state_delete BEFORE DELETE ON verse_state
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') AND NOT (/* owner-delete:verse_state:delete */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_review_state_insert BEFORE INSERT ON review_state
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_review_state_update BEFORE UPDATE ON review_state
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_review_state_delete BEFORE DELETE ON review_state
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') AND NOT (/* owner-delete:review_state:delete */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_sessions_insert BEFORE INSERT ON guided_sessions
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_sessions_update BEFORE UPDATE ON guided_sessions
WHEN (EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')) AND NOT (/* owner-delete:guided_sessions:update */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_sessions_delete BEFORE DELETE ON guided_sessions
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_passages_insert BEFORE INSERT ON guided_passages
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_passages_update BEFORE UPDATE ON guided_passages
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_passages_delete BEFORE DELETE ON guided_passages
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') AND NOT (/* owner-delete:guided_passages:delete */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_days_insert BEFORE INSERT ON guided_days
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_days_update BEFORE UPDATE ON guided_days
WHEN (EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')) AND NOT (/* owner-delete:guided_days:update */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_days_delete BEFORE DELETE ON guided_days
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_events_insert BEFORE INSERT ON guided_events
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_events_update BEFORE UPDATE ON guided_events
WHEN (EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')) AND NOT (/* owner-delete:guided_events:update */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_events_delete BEFORE DELETE ON guided_events
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') AND NOT (/* owner-delete:guided_events:delete */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_barriers_insert BEFORE INSERT ON guided_barriers
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_barriers_update BEFORE UPDATE ON guided_barriers
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_guided_barriers_delete BEFORE DELETE ON guided_barriers
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') AND NOT (/* owner-delete:guided_barriers:delete */ 0)
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_scheduler_prefs_insert BEFORE INSERT ON scheduler_prefs
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_scheduler_prefs_update BEFORE UPDATE ON scheduler_prefs
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off') OR EXISTS (SELECT 1 FROM anki_switch WHERE user_id = NEW.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;
CREATE TRIGGER IF NOT EXISTS anki_freeze_scheduler_prefs_delete BEFORE DELETE ON scheduler_prefs
WHEN EXISTS (SELECT 1 FROM anki_switch WHERE user_id = OLD.user_id AND state <> 'off')
BEGIN SELECT RAISE(ABORT, 'Your verses are in Anki now: open the Remembrall'); END;



-- Same scoped exception for logical append-only verse evidence.
CREATE TRIGGER IF NOT EXISTS guided_events_no_delete BEFORE DELETE ON guided_events
WHEN NOT (/* owner-delete:guided_events:delete */ 0)
BEGIN SELECT RAISE(ABORT,'guided events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS guided_events_no_update BEFORE UPDATE ON guided_events
WHEN NOT (/* owner-delete:guided_events:update */ 0)
BEGIN SELECT RAISE(ABORT,'guided events are append-only'); END;
