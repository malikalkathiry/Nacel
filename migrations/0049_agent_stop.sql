CREATE FUNCTION stop_workspace_agent_runs() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_run uuid;
  v_count integer := 0;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  FOR v_run IN
    SELECT r.id FROM agent_runs r
    WHERE r.workspace_id = v_workspace AND r.status IN ('antre', 'berjalan') ORDER BY r.id FOR UPDATE
  LOOP
    IF close_agent_run(v_workspace, v_run, 'dihentikan', 'dihentikan', NULL, 0, 0) THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END
$$;

ALTER FUNCTION stop_workspace_agent_runs() OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION stop_workspace_agent_runs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stop_workspace_agent_runs() TO nacel_app;
