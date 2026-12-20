CREATE TABLE shift_types (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  start_time time NOT NULL,
  end_time time NOT NULL,
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (start_time <> end_time)
);
CREATE INDEX shift_types_list_idx ON shift_types (workspace_id, start_time) WHERE archived_at IS NULL;

ALTER TABLE shift_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE shift_types FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON shift_types
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON shift_types TO nacel_app;
GRANT UPDATE (name, start_time, end_time, archived_at, version, updated_at)
  ON shift_types TO nacel_app;
