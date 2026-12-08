-- Online payments (Stripe hosted checkout). Card / bank details are entered on Stripe's page and never stored here.
ALTER TABLE orders ADD COLUMN paid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN stripe_session TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN pay_by INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_orders_session ON orders(stripe_session);
