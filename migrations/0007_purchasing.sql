CREATE TABLE suppliers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  phone_e164 text CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  email text CHECK (char_length(email) <= 254),
  address text CHECK (char_length(address) <= 500),
  lead_time_days integer CHECK (lead_time_days BETWEEN 0 AND 365),
  notes text CHECK (char_length(notes) <= 1000),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX suppliers_name_key ON suppliers (workspace_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE purchase_orders (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  seq integer NOT NULL CHECK (seq > 0),
  number text NOT NULL,
  supplier_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draf'
    CHECK (status IN ('draf', 'dipesan', 'ditahan', 'selesai', 'dibatalkan', 'hilang', 'retur')),
  total_idr bigint NOT NULL CHECK (total_idr >= 0),
  expected_on date,
  note text CHECK (char_length(note) <= 500),
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, supplier_id) REFERENCES suppliers (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX purchase_orders_seq_key ON purchase_orders (workspace_id, seq);
CREATE INDEX purchase_orders_supplier_idx ON purchase_orders (workspace_id, supplier_id);

CREATE TABLE purchase_order_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  po_id uuid NOT NULL,
  product_id uuid NOT NULL,
  qty numeric(14, 3) NOT NULL,
  unit_price_idr bigint NOT NULL,
  received_qty numeric(14, 3) NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, po_id) REFERENCES purchase_orders (workspace_id, id),
  FOREIGN KEY (workspace_id, product_id) REFERENCES products (workspace_id, id),
  CHECK (qty > 0 AND unit_price_idr >= 0 AND received_qty >= 0 AND received_qty <= qty)
);
CREATE INDEX purchase_order_lines_po_idx ON purchase_order_lines (workspace_id, po_id);

ALTER TABLE stock_movements
  ADD COLUMN po_line_id uuid,
  ADD FOREIGN KEY (workspace_id, po_line_id) REFERENCES purchase_order_lines (workspace_id, id);

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON suppliers
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_orders
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_order_lines
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON suppliers TO nacel_app;
GRANT SELECT, INSERT ON purchase_orders, purchase_order_lines TO nacel_app;
GRANT UPDATE (status, version, updated_at) ON purchase_orders TO nacel_app;
GRANT UPDATE (received_qty) ON purchase_order_lines TO nacel_app;
