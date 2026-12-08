CREATE TABLE custom_requests (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT, phone TEXT, occasion TEXT, flavor TEXT,
  needed TEXT DEFAULT '', notes TEXT, status TEXT NOT NULL DEFAULT 'new', created INTEGER NOT NULL
);
CREATE INDEX idx_requests_user ON custom_requests(user_id);
