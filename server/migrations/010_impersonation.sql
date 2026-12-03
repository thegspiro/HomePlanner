-- Impersonation (2026-08-23): an admin may see the Burrow as a member or guest.
-- The session remembers whom; the audit log remembers who really acted.
ALTER TABLE sessions ADD COLUMN acting_as TEXT REFERENCES users(id);
ALTER TABLE audit_log ADD COLUMN via TEXT;
