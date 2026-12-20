CREATE TABLE sales_orders (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  seq integer NOT NULL CHECK (seq > 0),
  number text NOT NULL,
  channel text NOT NULL
    CHECK (channel IN ('shopee', 'tokopedia', 'tiktok_shop', 'whatsapp', 'toko', 'lainnya')),
  external_ref text CHECK (char_length(external_ref) BETWEEN 1 AND 120),
  contact_id uuid,
  buyer_name text NOT NULL CHECK (char_length(buyer_name) BETWEEN 1 AND 120),
  buyer_phone text CHECK (char_length(buyer_phone) <= 32),
  buyer_handle text CHECK (char_length(buyer_handle) <= 120),
  buyer_censored boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'menunggu'
    CHECK (status IN ('menunggu', 'diproses', 'dikirim', 'ditahan', 'selesai', 'dibatalkan', 'diretur')),
  total_idr bigint NOT NULL CHECK (total_idr >= 0),
  ordered_on date NOT NULL DEFAULT CURRENT_DATE,
  target_on date,
  note text CHECK (char_length(note) <= 500),
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (NOT buyer_censored OR contact_id IS NULL)
);
CREATE UNIQUE INDEX sales_orders_seq_key ON sales_orders (workspace_id, seq);
CREATE UNIQUE INDEX sales_orders_external_ref_key
  ON sales_orders (workspace_id, channel, lower(external_ref))
  WHERE external_ref IS NOT NULL;
CREATE INDEX sales_orders_contact_idx ON sales_orders (workspace_id, contact_id)
  WHERE contact_id IS NOT NULL;

CREATE TABLE sales_order_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  order_id uuid NOT NULL,
  product_id uuid NOT NULL,
  qty numeric(14, 3) NOT NULL,
  unit_price_idr bigint NOT NULL,
  shipped_qty numeric(14, 3) NOT NULL DEFAULT 0,
  returned_qty numeric(14, 3) NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, order_id) REFERENCES sales_orders (workspace_id, id),
  FOREIGN KEY (workspace_id, product_id) REFERENCES products (workspace_id, id),
  UNIQUE (workspace_id, order_id, product_id),
  CHECK (
    qty > 0
    AND unit_price_idr >= 0
    AND shipped_qty >= 0
    AND shipped_qty <= qty
    AND returned_qty >= 0
    AND returned_qty <= shipped_qty
  )
);
CREATE INDEX sales_order_lines_order_idx ON sales_order_lines (workspace_id, order_id);

ALTER TABLE stock_movements
  ADD COLUMN so_line_id uuid,
  ADD FOREIGN KEY (workspace_id, so_line_id) REFERENCES sales_order_lines (workspace_id, id);
CREATE INDEX stock_movements_so_line_idx
  ON stock_movements (workspace_id, so_line_id)
  WHERE so_line_id IS NOT NULL;

ALTER TABLE sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_orders
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE sales_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_order_lines
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON sales_orders, sales_order_lines TO nacel_app;
GRANT UPDATE (status, contact_id, version, updated_at) ON sales_orders TO nacel_app;
GRANT UPDATE (shipped_qty, returned_qty) ON sales_order_lines TO nacel_app;
