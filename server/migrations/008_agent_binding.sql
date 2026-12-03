ALTER TABLE agent_tokens ADD COLUMN user_id TEXT REFERENCES users(id);
