ALTER TABLE agent_threads ADD COLUMN hidden_at timestamptz;

CREATE FUNCTION hide_agent_threads(p_user_id uuid, p_thread_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_count integer;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  IF EXISTS (
    SELECT 1 FROM agent_runs r
    WHERE r.workspace_id = v_workspace AND r.user_id = p_user_id
      AND r.status IN ('antre', 'berjalan')
      AND (p_thread_id IS NULL OR r.thread_id = p_thread_id)
  ) THEN
    RAISE EXCEPTION 'agen masih bekerja' USING ERRCODE = '23505';
  END IF;
  UPDATE agent_threads t SET hidden_at = now()
  WHERE t.workspace_id = v_workspace AND t.user_id = p_user_id AND t.hidden_at IS NULL
    AND (p_thread_id IS NULL OR t.id = p_thread_id);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END
$$;

ALTER FUNCTION hide_agent_threads(uuid, uuid) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION hide_agent_threads(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hide_agent_threads(uuid, uuid) TO nacel_app;
