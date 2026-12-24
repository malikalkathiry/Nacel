CREATE TABLE marketplace_shops (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  provider text NOT NULL CHECK (provider IN ('shopee', 'tiktok_shop')),
  external_shop_id text NOT NULL CHECK (char_length(btrim(external_shop_id)) BETWEEN 1 AND 80),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  mode text NOT NULL DEFAULT 'simulasi' CHECK (mode IN ('simulasi', 'tersambung', 'perlu_sambung_ulang')),
  sync_stock boolean NOT NULL DEFAULT false,
  sync_price boolean NOT NULL DEFAULT false,
  last_polled_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX marketplace_shops_external_key
  ON marketplace_shops (provider, lower(external_shop_id));

CREATE TABLE marketplace_items (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  shop_id uuid NOT NULL,
  product_id uuid NOT NULL,
  external_item_id text NOT NULL CHECK (char_length(btrim(external_item_id)) BETWEEN 1 AND 80),
  external_model_id text NOT NULL DEFAULT '0' CHECK (char_length(btrim(external_model_id)) BETWEEN 1 AND 80),
  source text NOT NULL CHECK (source IN ('pesanan', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, shop_id) REFERENCES marketplace_shops (workspace_id, id),
  FOREIGN KEY (workspace_id, product_id) REFERENCES products (workspace_id, id),
  UNIQUE (workspace_id, shop_id, external_item_id, external_model_id)
);
CREATE INDEX marketplace_items_product_idx ON marketplace_items (workspace_id, product_id);

CREATE TABLE marketplace_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  shop_id uuid NOT NULL,
  event_key text NOT NULL CHECK (char_length(event_key) BETWEEN 1 AND 200),
  source text NOT NULL CHECK (source IN ('webhook', 'polling')),
  kind text NOT NULL CHECK (kind IN ('pesanan', 'resi', 'pembatalan', 'pengembalian', 'lainnya')),
  external_order_id text CHECK (char_length(external_order_id) BETWEEN 1 AND 120),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'menunggu'
    CHECK (status IN ('menunggu', 'selesai', 'butuh_pemetaan', 'gagal', 'diabaikan')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text CHECK (char_length(last_error) <= 300),
  order_id uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, shop_id) REFERENCES marketplace_shops (workspace_id, id),
  FOREIGN KEY (workspace_id, order_id) REFERENCES sales_orders (workspace_id, id),
  UNIQUE (workspace_id, shop_id, event_key)
);
CREATE INDEX marketplace_events_due_idx ON marketplace_events (next_attempt_at) WHERE status = 'menunggu';

CREATE TABLE marketplace_sync_jobs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  shop_id uuid NOT NULL,
  product_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('stok', 'harga')),
  status text NOT NULL DEFAULT 'menunggu'
    CHECK (status IN ('menunggu', 'berjalan', 'selesai', 'gagal', 'disimulasikan')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  last_error text CHECK (char_length(last_error) <= 300),
  sent_value numeric(14, 3),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, shop_id) REFERENCES marketplace_shops (workspace_id, id),
  FOREIGN KEY (workspace_id, product_id) REFERENCES products (workspace_id, id)
);
CREATE UNIQUE INDEX marketplace_sync_jobs_open_key
  ON marketplace_sync_jobs (workspace_id, shop_id, product_id, kind)
  WHERE status = 'menunggu';
CREATE INDEX marketplace_sync_jobs_due_idx ON marketplace_sync_jobs (next_attempt_at) WHERE status = 'menunggu';

CREATE TABLE marketplace_tracking_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  order_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  dedup_key text NOT NULL CHECK (char_length(dedup_key) BETWEEN 1 AND 200),
  tracking_number text CHECK (char_length(tracking_number) BETWEEN 1 AND 120),
  courier text CHECK (char_length(courier) BETWEEN 1 AND 120),
  status text CHECK (char_length(status) BETWEEN 1 AND 60),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, order_id) REFERENCES sales_orders (workspace_id, id),
  FOREIGN KEY (workspace_id, shop_id) REFERENCES marketplace_shops (workspace_id, id),
  UNIQUE (workspace_id, dedup_key)
);
CREATE INDEX marketplace_tracking_order_idx ON marketplace_tracking_events (workspace_id, order_id);

ALTER TABLE sales_orders
  ADD COLUMN courier text CHECK (char_length(courier) BETWEEN 1 AND 120),
  ADD COLUMN tracking_number text CHECK (char_length(tracking_number) BETWEEN 1 AND 120),
  ADD COLUMN shipped_at timestamptz,
  ADD COLUMN marketplace_status text CHECK (char_length(marketplace_status) BETWEEN 1 AND 60),
  ADD COLUMN marketplace_shop_id uuid,
  ADD FOREIGN KEY (workspace_id, marketplace_shop_id) REFERENCES marketplace_shops (workspace_id, id);

ALTER TABLE marketplace_shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_shops FORCE ROW LEVEL SECURITY;
ALTER TABLE marketplace_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_items FORCE ROW LEVEL SECURITY;
ALTER TABLE marketplace_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_events FORCE ROW LEVEL SECURITY;
ALTER TABLE marketplace_sync_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_sync_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE marketplace_tracking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE marketplace_tracking_events FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON marketplace_shops
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON marketplace_items
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON marketplace_events
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON marketplace_sync_jobs
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON marketplace_tracking_events
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

CREATE POLICY gate_read ON marketplace_shops FOR SELECT USING (current_user = 'nacel_gate');
CREATE POLICY gate_read ON marketplace_items FOR SELECT USING (current_user = 'nacel_gate');
CREATE POLICY gate_read ON marketplace_events FOR SELECT USING (current_user = 'nacel_gate');
CREATE POLICY gate_only ON marketplace_sync_jobs
  USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT, INSERT ON marketplace_shops TO nacel_app;
GRANT UPDATE (name, sync_stock, sync_price, last_polled_at, version, updated_at)
  ON marketplace_shops TO nacel_app;
GRANT SELECT, INSERT ON marketplace_items TO nacel_app;
GRANT SELECT, INSERT ON marketplace_events TO nacel_app;
GRANT UPDATE (status, attempts, next_attempt_at, last_error, order_id, processed_at)
  ON marketplace_events TO nacel_app;
GRANT SELECT, INSERT ON marketplace_sync_jobs TO nacel_app;
GRANT UPDATE (status, attempts, next_attempt_at, started_at, last_error, sent_value, finished_at)
  ON marketplace_sync_jobs TO nacel_app;
GRANT SELECT, INSERT ON marketplace_tracking_events TO nacel_app;
GRANT UPDATE (courier, tracking_number, shipped_at, marketplace_status, marketplace_shop_id)
  ON sales_orders TO nacel_app;

GRANT SELECT ON marketplace_shops, marketplace_items, marketplace_events TO nacel_gate;
GRANT SELECT, INSERT ON marketplace_sync_jobs TO nacel_gate;

CREATE FUNCTION resolve_marketplace_shop(p_provider text, p_external_shop_id text)
RETURNS TABLE (shop_id uuid, workspace_id uuid, mode text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.id, s.workspace_id, s.mode
  FROM marketplace_shops s
  WHERE s.provider = p_provider AND lower(s.external_shop_id) = lower(p_external_shop_id)
$$;

CREATE FUNCTION list_marketplace_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT e.workspace_id FROM marketplace_events e
  WHERE e.status = 'menunggu' AND e.next_attempt_at <= now()
  UNION
  SELECT j.workspace_id FROM marketplace_sync_jobs j
  WHERE (j.status = 'menunggu' AND j.next_attempt_at <= now())
    OR (j.status = 'berjalan' AND j.started_at < now() - interval '10 minutes')
  UNION
  SELECT s.workspace_id FROM marketplace_shops s
  WHERE s.mode = 'tersambung' AND (s.last_polled_at IS NULL OR s.last_polled_at < now() - interval '5 minutes')
$$;

CREATE FUNCTION enqueue_marketplace_stock_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- A failure here must never block the stock write that fired it.
  BEGIN
    INSERT INTO marketplace_sync_jobs (workspace_id, shop_id, product_id, kind)
    SELECT DISTINCT i.workspace_id, i.shop_id, i.product_id, 'stok'
    FROM marketplace_items i
    JOIN marketplace_shops s ON s.workspace_id = i.workspace_id AND s.id = i.shop_id
    WHERE i.workspace_id = NEW.workspace_id AND i.product_id = NEW.product_id AND s.sync_stock
    ON CONFLICT (workspace_id, shop_id, product_id, kind) WHERE status = 'menunggu'
    DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'enqueue_marketplace_stock_sync: %', SQLERRM;
  END;
  RETURN NULL;
END
$$;

CREATE TRIGGER stock_movements_marketplace_sync AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION enqueue_marketplace_stock_sync();

CREATE FUNCTION enqueue_marketplace_price_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  -- A failure here must never block the price write that fired it.
  BEGIN
    INSERT INTO marketplace_sync_jobs (workspace_id, shop_id, product_id, kind)
    SELECT DISTINCT i.workspace_id, i.shop_id, i.product_id, 'harga'
    FROM marketplace_items i
    JOIN marketplace_shops s ON s.workspace_id = i.workspace_id AND s.id = i.shop_id
    WHERE i.workspace_id = NEW.workspace_id AND i.product_id = NEW.id AND s.sync_price
    ON CONFLICT (workspace_id, shop_id, product_id, kind) WHERE status = 'menunggu'
    DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'enqueue_marketplace_price_sync: %', SQLERRM;
  END;
  RETURN NULL;
END
$$;

CREATE TRIGGER products_marketplace_price_sync AFTER UPDATE OF sell_price_idr ON products
  FOR EACH ROW WHEN (OLD.sell_price_idr IS DISTINCT FROM NEW.sell_price_idr)
  EXECUTE FUNCTION enqueue_marketplace_price_sync();

ALTER FUNCTION resolve_marketplace_shop(text, text) OWNER TO nacel_gate;
ALTER FUNCTION list_marketplace_workspaces() OWNER TO nacel_gate;
ALTER FUNCTION enqueue_marketplace_stock_sync() OWNER TO nacel_gate;
ALTER FUNCTION enqueue_marketplace_price_sync() OWNER TO nacel_gate;

REVOKE ALL ON FUNCTION resolve_marketplace_shop(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION list_marketplace_workspaces() FROM PUBLIC;
REVOKE ALL ON FUNCTION enqueue_marketplace_stock_sync() FROM PUBLIC;
REVOKE ALL ON FUNCTION enqueue_marketplace_price_sync() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION resolve_marketplace_shop(text, text) TO nacel_app;
GRANT EXECUTE ON FUNCTION list_marketplace_workspaces() TO nacel_worker;
