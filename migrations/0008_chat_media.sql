ALTER TABLE messages ADD COLUMN media_id TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN media_type TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN media_mime TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN media_size INTEGER NOT NULL DEFAULT 0;
CREATE TABLE media (id TEXT NOT NULL, chunk INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (id, chunk));
CREATE INDEX idx_messages_media ON messages (media_id);
