-- Durable tombstones prevent an in-flight/old publication resurrecting a verse.
CREATE TABLE anki_deleted_notes (note_id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL);
CREATE TRIGGER anki_deleted_notes_publish AFTER INSERT ON anki_deleted_notes
BEGIN UPDATE anki_publication SET revision=revision+1 WHERE id=1; END;
CREATE TRIGGER anki_deleted_notes_no_reuse BEFORE INSERT ON notes
WHEN EXISTS (SELECT 1 FROM anki_deleted_notes WHERE note_id=NEW.id)
BEGIN SELECT RAISE(ABORT, 'This verse was deleted from every Anki; add it with a new identity'); END;
