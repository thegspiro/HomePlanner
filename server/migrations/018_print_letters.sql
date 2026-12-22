-- A letter from the Owlery printed on its reader's slip (HomePlanner, 2026-12-22).
-- `sender` is who wrote it, null for the wall's note, which names nobody; `words` are
-- the letter's typed words, null when it has none. A row's drawing stays in `ink`.
--
-- Rollback, with the server stopped:
--   DELETE FROM print_notes WHERE sender IS NOT NULL;
--   ALTER TABLE print_notes DROP COLUMN words;
--   ALTER TABLE print_notes DROP COLUMN sender;
--   DELETE FROM _migrations WHERE name = 'core/018_print_letters.sql';
ALTER TABLE print_notes ADD COLUMN sender TEXT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE print_notes ADD COLUMN words TEXT CHECK (words IS NULL OR length(trim(words)) > 0);
