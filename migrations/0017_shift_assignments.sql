CREATE TABLE shift_assignments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  staff_id uuid NOT NULL,
  shift_type_id uuid NOT NULL,
  work_date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  status text NOT NULL DEFAULT 'draf' CHECK (status IN ('draf', 'dirilis')),
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, staff_id) REFERENCES staff_members (workspace_id, id),
  FOREIGN KEY (workspace_id, shift_type_id) REFERENCES shift_types (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (start_time <> end_time)
);
CREATE INDEX shift_assignments_staff_idx ON shift_assignments (workspace_id, staff_id, work_date);
CREATE INDEX shift_assignments_month_idx ON shift_assignments (workspace_id, work_date, status);

ALTER TABLE shift_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE shift_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON shift_assignments FOR SELECT
  USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_insert ON shift_assignments FOR INSERT
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_update ON shift_assignments FOR UPDATE
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_delete_draft ON shift_assignments FOR DELETE
  USING (workspace_id = (SELECT current_workspace_id()) AND status = 'draf');

GRANT SELECT, INSERT, DELETE ON shift_assignments TO nacel_app;
GRANT UPDATE (status, version, updated_at) ON shift_assignments TO nacel_app;
