-- Transient retry state; shared notes and memberships are the durable source.
CREATE TABLE anki_publication (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0, last_error TEXT, updated_at TEXT);
INSERT INTO anki_publication(id) VALUES(1);
CREATE TRIGGER anki_publish_notes_insert AFTER INSERT ON notes
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_publish_notes_update AFTER UPDATE ON notes
WHEN OLD.deck_id IS NOT NEW.deck_id OR OLD.kind IS NOT NEW.kind OR OLD.reference IS NOT NEW.reference OR OLD.text IS NOT NEW.text OR OLD.prompt IS NOT NEW.prompt OR OLD.masks IS NOT NEW.masks OR OLD.tags IS NOT NEW.tags OR OLD.media IS NOT NEW.media OR OLD.source IS NOT NEW.source OR OLD.sort IS NOT NEW.sort
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
-- UPDATE OF skips the absent extras column in old-schema migration drills.
-- Once migration 004 adds it, the same trigger tracks every real extras edit.
CREATE TRIGGER anki_publish_notes_extras AFTER UPDATE OF extras ON notes
WHEN OLD.extras IS NOT NEW.extras
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_publish_notes_delete AFTER DELETE ON notes
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_publish_decks_insert AFTER INSERT ON decks
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_publish_decks_update AFTER UPDATE ON decks
WHEN OLD.name IS NOT NEW.name OR OLD.description IS NOT NEW.description
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_publish_decks_delete AFTER DELETE ON decks
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_publish_deck_members_insert AFTER INSERT ON deck_members
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_publish_deck_members_update AFTER UPDATE ON deck_members
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_publish_deck_members_delete AFTER DELETE ON deck_members
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;

