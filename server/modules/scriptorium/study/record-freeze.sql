-- THE RECORD FREEZE of the old Remembrall (P10a; ISA remembrall-study ISC-86, ISC-92).
--
-- Installed by the switch (study/switch.ts, step 8, inside its one transaction) and again at every
-- start once the switch has run. Every trigger raises only while the switch marker row exists, so a
-- database that has not switched (every test before the switch, a restore that writes the marker
-- last) is untouched by it. Once the marker exists, the old record (answers before the switch,
-- levels, schedules, guided events, dials, drafts) cannot be inserted into, changed or deleted by
-- anything: it stays exactly as the snapshot verified at the switch held it, and keeps exporting as
-- it always has. The new card store (scriptorium_*) is not frozen, and neither are ai_settings,
-- anki_switch, anki_publication and anki_deleted_notes.
--
-- A person cannot be deleted after the switch while she has rows here: users ON DELETE CASCADE
-- reaches these tables and the trigger refuses. People are disabled, never deleted (plan risk 6).
--
-- Fifteen tables, three triggers each. study/switch.ts FROZEN_TABLES names the same fifteen, and
-- test/remembrall-switch.test.ts checks the two agree.

-- decks
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_decks_insert BEFORE INSERT ON decks
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: decks is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_decks_update BEFORE UPDATE ON decks
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: decks is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_decks_delete BEFORE DELETE ON decks
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: decks is read only'); END;

-- deck_members
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_deck_members_insert BEFORE INSERT ON deck_members
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: deck_members is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_deck_members_update BEFORE UPDATE ON deck_members
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: deck_members is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_deck_members_delete BEFORE DELETE ON deck_members
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: deck_members is read only'); END;

-- notes
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_notes_insert BEFORE INSERT ON notes
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: notes is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_notes_update BEFORE UPDATE ON notes
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: notes is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_notes_delete BEFORE DELETE ON notes
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: notes is read only'); END;

-- cards
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_cards_insert BEFORE INSERT ON cards
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: cards is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_cards_update BEFORE UPDATE ON cards
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: cards is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_cards_delete BEFORE DELETE ON cards
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: cards is read only'); END;

-- review_state
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_review_state_insert BEFORE INSERT ON review_state
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: review_state is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_review_state_update BEFORE UPDATE ON review_state
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: review_state is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_review_state_delete BEFORE DELETE ON review_state
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: review_state is read only'); END;

-- reviews
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_reviews_insert BEFORE INSERT ON reviews
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: reviews is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_reviews_update BEFORE UPDATE ON reviews
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: reviews is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_reviews_delete BEFORE DELETE ON reviews
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: reviews is read only'); END;

-- verse_state
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_verse_state_insert BEFORE INSERT ON verse_state
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: verse_state is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_verse_state_update BEFORE UPDATE ON verse_state
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: verse_state is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_verse_state_delete BEFORE DELETE ON verse_state
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: verse_state is read only'); END;

-- scheduler_prefs
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_scheduler_prefs_insert BEFORE INSERT ON scheduler_prefs
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: scheduler_prefs is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_scheduler_prefs_update BEFORE UPDATE ON scheduler_prefs
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: scheduler_prefs is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_scheduler_prefs_delete BEFORE DELETE ON scheduler_prefs
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: scheduler_prefs is read only'); END;

-- scheduler_params
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_scheduler_params_insert BEFORE INSERT ON scheduler_params
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: scheduler_params is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_scheduler_params_update BEFORE UPDATE ON scheduler_params
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: scheduler_params is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_scheduler_params_delete BEFORE DELETE ON scheduler_params
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: scheduler_params is read only'); END;

-- guided_sessions
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_sessions_insert BEFORE INSERT ON guided_sessions
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_sessions is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_sessions_update BEFORE UPDATE ON guided_sessions
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_sessions is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_sessions_delete BEFORE DELETE ON guided_sessions
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_sessions is read only'); END;

-- guided_passages
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_passages_insert BEFORE INSERT ON guided_passages
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_passages is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_passages_update BEFORE UPDATE ON guided_passages
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_passages is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_passages_delete BEFORE DELETE ON guided_passages
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_passages is read only'); END;

-- guided_days
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_days_insert BEFORE INSERT ON guided_days
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_days is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_days_update BEFORE UPDATE ON guided_days
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_days is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_days_delete BEFORE DELETE ON guided_days
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_days is read only'); END;

-- guided_events
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_events_insert BEFORE INSERT ON guided_events
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_events is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_events_update BEFORE UPDATE ON guided_events
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_events is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_events_delete BEFORE DELETE ON guided_events
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_events is read only'); END;

-- guided_barriers
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_barriers_insert BEFORE INSERT ON guided_barriers
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_barriers is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_barriers_update BEFORE UPDATE ON guided_barriers
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_barriers is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_guided_barriers_delete BEFORE DELETE ON guided_barriers
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: guided_barriers is read only'); END;

-- draft_sets
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_draft_sets_insert BEFORE INSERT ON draft_sets
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: draft_sets is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_draft_sets_update BEFORE UPDATE ON draft_sets
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: draft_sets is read only'); END;
CREATE TRIGGER IF NOT EXISTS scriptorium_freeze_draft_sets_delete BEFORE DELETE ON draft_sets
WHEN EXISTS (SELECT 1 FROM scriptorium_switch WHERE id = 1)
BEGIN SELECT RAISE(ABORT, 'the old Remembrall record is kept as it was at the switch: draft_sets is read only'); END;
