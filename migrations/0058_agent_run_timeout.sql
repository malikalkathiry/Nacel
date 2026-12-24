CREATE OR REPLACE FUNCTION reap_stale_agent_runs()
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
    SELECT x.workspace_id, x.id, x.status FROM agent_runs x
    WHERE (x.status = 'berjalan' AND (x.heartbeat_at < now() - interval '45 seconds' OR x.started_at < now() - interval '270 seconds'))
       OR (x.status = 'antre' AND x.created_at < now() - interval '2 minutes')
    ORDER BY x.created_at LIMIT 50 FOR UPDATE SKIP LOCKED
  LOOP
    IF close_agent_run(r.workspace_id, r.id, 'gagal',
      CASE WHEN r.status = 'antre' THEN 'antre_kedaluwarsa' ELSE 'worker_mati' END, NULL, 0, 0) THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  DELETE FROM run_tokens t WHERE t.created_at < now() - interval '1 day';
  RETURN v_count;
END
$$;

ALTER FUNCTION reap_stale_agent_runs() OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION reap_stale_agent_runs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reap_stale_agent_runs() TO nacel_worker;
