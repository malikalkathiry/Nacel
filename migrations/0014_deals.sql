CREATE TABLE deals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  contact_id uuid,
  organization_id uuid,
  stage text NOT NULL DEFAULT 'kualifikasi'
    CHECK (stage IN ('kualifikasi', 'kirim_contoh', 'penawaran', 'negosiasi', 'siap_ditutup', 'menang', 'kalah')),
  value_idr bigint CHECK (value_idr IS NULL OR value_idr BETWEEN 0 AND 1000000000000),
  lost_reason text CHECK (lost_reason IS NULL OR length(lost_reason) BETWEEN 1 AND 300),
  expected_close_date date,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, organization_id) REFERENCES organizations (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (stage = 'kalah' OR lost_reason IS NULL),
  CHECK (stage <> 'kalah' OR lost_reason IS NOT NULL)
);
CREATE INDEX deals_list_idx ON deals (workspace_id, stage, created_at DESC);
CREATE INDEX deals_contact_idx ON deals (workspace_id, contact_id);

ALTER TABLE leads
  ADD FOREIGN KEY (workspace_id, converted_deal_id) REFERENCES deals (workspace_id, id);

ALTER TABLE deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE deals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON deals
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON deals TO nacel_app;
GRANT UPDATE (stage, lost_reason, version, updated_at) ON deals TO nacel_app;
