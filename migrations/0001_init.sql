CREATE TABLE users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, pass TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'buyer', shop_id TEXT, phone TEXT DEFAULT '', address TEXT DEFAULT ''
);
CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE shops (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, emoji TEXT DEFAULT '🧁', rating REAL DEFAULT 5,
  followers INTEGER DEFAULT 0, joined TEXT, about TEXT DEFAULT ''
);
CREATE TABLE products (
  id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, cat TEXT NOT NULL, name TEXT NOT NULL, emoji TEXT DEFAULT '🎂', hue INTEGER DEFAULT 0,
  price REAL NOT NULL, old_price REAL DEFAULT 0, options TEXT NOT NULL, stock INTEGER NOT NULL CHECK (stock >= 0),
  sold INTEGER DEFAULT 0, rating REAL DEFAULT 5, descr TEXT DEFAULT '', img TEXT DEFAULT '', updated INTEGER DEFAULT 0
);
CREATE INDEX idx_products_shop ON products(shop_id);
CREATE TABLE orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, shop_id TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL,
  items TEXT NOT NULL, subtotal REAL, shipping REAL, discount REAL, total REAL, ship TEXT, pay TEXT,
  name TEXT, phone TEXT, address TEXT, date TEXT, slot TEXT, msg TEXT DEFAULT '', note TEXT DEFAULT '', reviewed TEXT DEFAULT '{}'
);
CREATE INDEX idx_orders_user ON orders(user_id);
CREATE INDEX idx_orders_shop ON orders(shop_id);
CREATE TABLE reviews (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL, user_name TEXT, rating INTEGER NOT NULL, text TEXT, date TEXT
);
CREATE INDEX idx_reviews_product ON reviews(product_id);
