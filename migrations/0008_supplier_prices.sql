CREATE TABLE supplier_prices (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  supplier_id uuid NOT NULL,
  product_id uuid NOT NULL,
  unit_price_idr bigint NOT NULL CHECK (unit_price_idr >= 0),
  min_qty numeric(14, 3) NOT NULL DEFAULT 1 CHECK (min_qty > 0),
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, supplier_id) REFERENCES suppliers (workspace_id, id),
  FOREIGN KEY (workspace_id, product_id) REFERENCES products (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX supplier_prices_key ON supplier_prices (workspace_id, supplier_id, product_id);

ALTER TABLE supplier_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_prices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON supplier_prices
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON supplier_prices TO nacel_app;
GRANT UPDATE (unit_price_idr, min_qty, updated_at) ON supplier_prices TO nacel_app;
