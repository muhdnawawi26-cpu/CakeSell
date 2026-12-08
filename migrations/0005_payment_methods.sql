-- FPX bank chosen on an order, and the shop's own DuitNow QR (static merchant QR payload)
ALTER TABLE orders ADD COLUMN bank TEXT NOT NULL DEFAULT '';
ALTER TABLE shops ADD COLUMN qr_payload TEXT NOT NULL DEFAULT '';
