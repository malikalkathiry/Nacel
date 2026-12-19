ALTER TABLE products ADD COLUMN sell_price_idr bigint CHECK (sell_price_idr IS NULL OR sell_price_idr >= 0);
