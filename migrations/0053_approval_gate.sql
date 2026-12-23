ALTER TABLE agent_runs ADD COLUMN tainted_at timestamptz;

CREATE FUNCTION mark_agent_run_tainted(p_run_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  UPDATE agent_runs r SET tainted_at = now()
  WHERE r.workspace_id = v_workspace AND r.id = p_run_id AND r.tainted_at IS NULL;
END
$$;

GRANT SELECT ON proposals TO nacel_gate;
GRANT UPDATE (status, updated_at) ON proposals TO nacel_gate;

CREATE POLICY gate_expire ON proposals
  USING (current_user = 'nacel_gate' AND status = 'menunggu' AND expires_at <= now())
  WITH CHECK (current_user = 'nacel_gate' AND status = 'kedaluwarsa');

CREATE FUNCTION sweep_expired_proposals()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  r record;
  v_count integer := 0;
BEGIN
  FOR r IN
    SELECT p.workspace_id, p.id FROM proposals p
    WHERE p.status = 'menunggu' AND p.expires_at <= now()
    ORDER BY p.expires_at LIMIT 100 FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM set_config('app.workspace_id', r.workspace_id::text, true);
    UPDATE proposals p SET status = 'kedaluwarsa', updated_at = now()
    WHERE p.workspace_id = r.workspace_id AND p.id = r.id AND p.status = 'menunggu';
    PERFORM append_audit('system', NULL, 'kedaluwarsa', 'proposal', r.id, r.id, NULL, NULL);
    v_count := v_count + 1;
  END LOOP;
  PERFORM set_config('app.workspace_id', '', true);
  RETURN v_count;
END
$$;

ALTER FUNCTION mark_agent_run_tainted(uuid) OWNER TO nacel_gate;
ALTER FUNCTION sweep_expired_proposals() OWNER TO nacel_gate;

REVOKE ALL ON FUNCTION mark_agent_run_tainted(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION sweep_expired_proposals() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION mark_agent_run_tainted(uuid) TO nacel_app;
GRANT EXECUTE ON FUNCTION sweep_expired_proposals() TO nacel_worker;
