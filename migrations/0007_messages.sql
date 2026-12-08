CREATE TABLE messages (
  id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, buyer_id TEXT NOT NULL, sender TEXT NOT NULL,
  body TEXT NOT NULL, product_id TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_messages_shop ON messages (shop_id, buyer_id, created);
CREATE INDEX idx_messages_buyer ON messages (buyer_id, created);
