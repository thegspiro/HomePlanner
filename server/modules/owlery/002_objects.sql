-- Positioned parchment objects are additive. Legacy letters remain NULL and
-- continue to read exclusively from body_text, ink_json, and stamps_json.
ALTER TABLE owlery_letters ADD COLUMN objects_json TEXT;
