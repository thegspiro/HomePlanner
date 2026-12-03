ALTER TABLE users ADD COLUMN username TEXT;
UPDATE users SET username = slug || '.local' WHERE username IS NULL;
CREATE UNIQUE INDEX idx_users_username ON users(username);
UPDATE users SET auth_kind = 'password' WHERE auth_kind = 'pin';
