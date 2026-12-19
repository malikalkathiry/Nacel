CREATE TABLE stock_locations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  parent_id uuid,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, parent_id) REFERENCES stock_locations (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX stock_locations_name_key
  ON stock_locations (workspace_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

ALTER TABLE stock_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_locations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stock_locations
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE stock_movements
  ADD COLUMN location_id uuid,
  ADD COLUMN batch text CHECK (char_length(batch) BETWEEN 1 AND 60),
  ADD COLUMN expires_on date,
  ADD FOREIGN KEY (workspace_id, location_id) REFERENCES stock_locations (workspace_id, id);
CREATE INDEX stock_movements_location_idx ON stock_movements (workspace_id, location_id);

CREATE VIEW stock_batches WITH (security_invoker = true) AS
SELECT workspace_id, product_id, location_id, batch, expires_on, SUM(qty_delta) AS quantity_on_hand
FROM stock_movements
GROUP BY workspace_id, product_id, location_id, batch, expires_on
HAVING SUM(qty_delta) <> 0;

GRANT SELECT, INSERT ON stock_locations TO nacel_app;
GRANT SELECT ON stock_batches TO nacel_app;
