CREATE TABLE leads (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  business_name text CHECK (business_name IS NULL OR length(business_name) BETWEEN 1 AND 120),
  phone_e164 text CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  email text CHECK (email IS NULL OR length(email) <= 254),
  source text CHECK (source IS NULL OR length(source) BETWEEN 1 AND 80),
  notes text CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'baru' CHECK (status IN ('baru', 'dihubungi', 'tertarik', 'tidak_cocok')),
  converted_contact_id uuid,
  converted_deal_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, converted_contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (converted_deal_id IS NULL OR converted_contact_id IS NOT NULL)
);
CREATE INDEX leads_list_idx ON leads (workspace_id, status, created_at DESC);

ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE leads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON leads
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON leads TO nacel_app;
GRANT UPDATE (status, converted_contact_id, converted_deal_id, version, updated_at) ON leads TO nacel_app;
