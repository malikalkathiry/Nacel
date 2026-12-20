CREATE TABLE agent_attachments (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  run_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp', 'text/plain', 'text/csv')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 2097152),
  size_bytes integer GENERATED ALWAYS AS (octet_length(bytes)) STORED,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, run_id) REFERENCES agent_runs (workspace_id, id)
);
CREATE INDEX agent_attachments_run_idx ON agent_attachments (workspace_id, run_id);

ALTER TABLE agent_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON agent_attachments FOR SELECT USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY gate_only ON agent_attachments USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
GRANT SELECT (id, workspace_id, run_id, name, mime, size_bytes, created_at) ON agent_attachments TO nacel_app;
GRANT SELECT, INSERT ON agent_attachments TO nacel_gate;

CREATE FUNCTION attach_agent_file(p_run_id uuid, p_name text, p_mime text, p_bytes bytea)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_id uuid;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM agent_runs r WHERE r.workspace_id = v_workspace AND r.id = p_run_id AND r.status = 'antre'
  ) THEN
    RAISE EXCEPTION 'jalankan tidak ditemukan' USING ERRCODE = 'NA106';
  END IF;
  IF (SELECT count(*) FROM agent_attachments a WHERE a.workspace_id = v_workspace AND a.run_id = p_run_id) >= 3 THEN
    RAISE EXCEPTION 'lampiran terlalu banyak' USING ERRCODE = 'NA108';
  END IF;
  INSERT INTO agent_attachments (workspace_id, run_id, name, mime, bytes)
  VALUES (v_workspace, p_run_id, p_name, p_mime, p_bytes)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

CREATE FUNCTION agent_run_attachments(p_run_id uuid)
RETURNS TABLE (name text, mime text, bytes bytea)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT a.name, a.mime, a.bytes
  FROM agent_attachments a
  JOIN agent_runs r ON r.workspace_id = a.workspace_id AND r.id = a.run_id
  WHERE r.id = p_run_id AND r.status = 'berjalan'
  ORDER BY a.created_at, a.id
$$;

ALTER FUNCTION attach_agent_file(uuid, text, text, bytea) OWNER TO nacel_gate;
ALTER FUNCTION agent_run_attachments(uuid) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION attach_agent_file(uuid, text, text, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION agent_run_attachments(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION attach_agent_file(uuid, text, text, bytea) TO nacel_app;
GRANT EXECUTE ON FUNCTION agent_run_attachments(uuid) TO nacel_worker;
