ALTER TABLE sales_order_lines ADD COLUMN canceled_qty numeric(14, 3) NOT NULL DEFAULT 0;
ALTER TABLE sales_order_lines ADD CONSTRAINT sales_order_lines_canceled_qty_check
  CHECK (canceled_qty >= 0 AND shipped_qty + canceled_qty <= qty) NOT VALID;
ALTER TABLE sales_order_lines VALIDATE CONSTRAINT sales_order_lines_canceled_qty_check;
GRANT UPDATE (canceled_qty) ON sales_order_lines TO nacel_app;
GRANT UPDATE (total_idr) ON sales_orders TO nacel_app;

DROP INDEX sales_orders_external_ref_key;
CREATE UNIQUE INDEX sales_orders_external_ref_key
  ON sales_orders (workspace_id, channel, lower(external_ref))
  WHERE external_ref IS NOT NULL AND status <> 'dibatalkan';

ALTER TABLE stock_locations ADD COLUMN sellable boolean NOT NULL DEFAULT true;
GRANT SELECT ON stock_locations TO nacel_gate;

CREATE VIEW stock_committed WITH (security_invoker = true) AS
SELECT l.workspace_id, l.product_id, SUM(l.qty - l.shipped_qty - l.canceled_qty) AS quantity_committed
FROM sales_order_lines l
JOIN sales_orders o ON o.workspace_id = l.workspace_id AND o.id = l.order_id
WHERE o.status IN ('menunggu', 'diproses', 'ditahan')
GROUP BY l.workspace_id, l.product_id;

CREATE VIEW stock_available WITH (security_invoker = true) AS
SELECT p.workspace_id,
  p.id AS product_id,
  COALESCE(s.quantity_sellable, 0) AS quantity_sellable,
  COALESCE(c.quantity_committed, 0) AS quantity_committed,
  COALESCE(s.quantity_sellable, 0) - COALESCE(c.quantity_committed, 0) AS quantity_available
FROM products p
LEFT JOIN (
  SELECT m.workspace_id, m.product_id, SUM(m.qty_delta) AS quantity_sellable
  FROM stock_movements m
  LEFT JOIN stock_locations l ON l.workspace_id = m.workspace_id AND l.id = m.location_id
  WHERE m.location_id IS NULL OR l.sellable
  GROUP BY m.workspace_id, m.product_id
) s ON s.workspace_id = p.workspace_id AND s.product_id = p.id
LEFT JOIN stock_committed c ON c.workspace_id = p.workspace_id AND c.product_id = p.id;

GRANT SELECT ON stock_committed, stock_available TO nacel_app;

ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_reason_check
  CHECK (reason IN ('penerimaan', 'penyesuaian', 'penjualan', 'retur', 'rusak', 'opname', 'transfer')) NOT VALID;
ALTER TABLE stock_movements VALIDATE CONSTRAINT stock_movements_reason_check;

CREATE OR REPLACE FUNCTION record_automation_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  s automation_settings%ROWTYPE;
  v_kind text;
  v_key text;
  v_entity uuid;
  v_min numeric;
  v_on_hand numeric;
BEGIN
  SELECT * INTO s FROM automation_settings x WHERE x.workspace_id = NEW.workspace_id;
  IF NOT FOUND OR NOT (s.low_stock OR s.new_order OR s.new_lead OR s.post_failed) THEN
    RETURN NULL;
  END IF;
  -- A failure here must never block the sale, lead, post or stock write that fired it.
  BEGIN
    IF TG_TABLE_NAME = 'leads' AND s.new_lead THEN
      v_kind := 'lead_baru';
      v_entity := NEW.id;
      v_key := 'lead_baru:' || NEW.id;
    ELSIF TG_TABLE_NAME = 'sales_orders' AND s.new_order THEN
      v_kind := 'pesanan_baru';
      v_entity := NEW.id;
      v_key := 'pesanan_baru:' || NEW.id;
    ELSIF TG_TABLE_NAME = 'social_posts' AND s.post_failed THEN
      v_kind := 'posting_gagal';
      v_entity := NEW.id;
      v_key := 'posting_gagal:' || NEW.id || ':' || NEW.version;
    ELSIF TG_TABLE_NAME = 'stock_movements' AND s.low_stock THEN
      IF NEW.location_id IS NOT NULL AND NOT COALESCE((
        SELECT l.sellable FROM stock_locations l
        WHERE l.workspace_id = NEW.workspace_id AND l.id = NEW.location_id
      ), true) THEN
        RETURN NULL;
      END IF;
      SELECT p.min_stock INTO v_min FROM products p
      WHERE p.workspace_id = NEW.workspace_id AND p.id = NEW.product_id
        AND p.archived_at IS NULL AND p.status = 'aktif';
      IF v_min IS NULL OR v_min <= 0 THEN
        RETURN NULL;
      END IF;
      SELECT COALESCE(sum(m.qty_delta), 0) INTO v_on_hand FROM stock_movements m
      LEFT JOIN stock_locations l ON l.workspace_id = m.workspace_id AND l.id = m.location_id
      WHERE m.workspace_id = NEW.workspace_id AND m.product_id = NEW.product_id
        AND (m.location_id IS NULL OR l.sellable);
      IF v_on_hand > v_min THEN
        RETURN NULL;
      END IF;
      v_kind := 'stok_menipis';
      v_entity := NEW.product_id;
      v_key := 'stok_menipis:' || NEW.product_id || ':' || (
        SELECT to_char(now() AT TIME ZONE w.timezone, 'YYYY-MM-DD') FROM workspaces w WHERE w.id = NEW.workspace_id
      );
    ELSE
      RETURN NULL;
    END IF;
    INSERT INTO automation_events (workspace_id, kind, dedup_key, entity_id)
    VALUES (NEW.workspace_id, v_kind, v_key, v_entity)
    ON CONFLICT (workspace_id, dedup_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'record_automation_event %: %', TG_TABLE_NAME, SQLERRM;
  END;
  RETURN NULL;
END
$$;

ALTER TABLE sales_import_rows ADD COLUMN marketplace_status text CHECK (char_length(marketplace_status) <= 80);
ALTER TABLE sales_import_rows DROP CONSTRAINT sales_import_rows_row_status_check;
ALTER TABLE sales_import_rows ADD CONSTRAINT sales_import_rows_row_status_check
  CHECK (row_status IN ('siap', 'duplikat', 'galat', 'diimpor', 'berubah', 'dilewati')) NOT VALID;
ALTER TABLE sales_import_rows VALIDATE CONSTRAINT sales_import_rows_row_status_check;
GRANT UPDATE (product_id) ON sales_import_rows TO nacel_app;

CREATE TABLE channel_listings (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  product_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('shopee', 'tokopedia', 'tiktok_shop', 'lainnya')),
  channel_sku text NOT NULL CHECK (char_length(btrim(channel_sku)) BETWEEN 1 AND 120),
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, product_id) REFERENCES products (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX channel_listings_sku_key ON channel_listings (workspace_id, channel, lower(channel_sku));
CREATE INDEX channel_listings_product_idx ON channel_listings (workspace_id, product_id);

ALTER TABLE channel_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_listings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON channel_listings
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT, DELETE ON channel_listings TO nacel_app;
GRANT UPDATE (version) ON channel_listings TO nacel_app;
