-- Vouchers and home page banners, managed from the admin page.
CREATE TABLE vouchers (
  code TEXT PRIMARY KEY, type TEXT NOT NULL, value REAL NOT NULL DEFAULT 0, min_spend REAL NOT NULL DEFAULT 0,
  max_discount REAL NOT NULL DEFAULT 0, expires TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1
);
INSERT INTO vouchers (code, type, value, min_spend, max_discount) VALUES
  ('CAKE10', 'percent', 10, 50, 30), ('NEW5', 'fixed', 5, 30, 0), ('FREESHIP', 'ship', 0, 60, 0);
CREATE TABLE banners (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, image TEXT NOT NULL, link TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL DEFAULT 0
);
