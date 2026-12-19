CREATE TABLE agent_threads (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  user_id uuid NOT NULL,
  title text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_members (workspace_id, user_id)
);

CREATE TABLE agent_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  thread_id uuid NOT NULL,
  user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'antre' CHECK (status IN ('antre', 'berjalan', 'selesai', 'gagal', 'dihentikan')),
  model text,
  tokens_in integer NOT NULL DEFAULT 0,
  tokens_out integer NOT NULL DEFAULT 0,
  usage_recorded_at timestamptz,
  tool_calls_count integer NOT NULL DEFAULT 0,
  next_seq integer NOT NULL DEFAULT 1,
  worker_id text,
  heartbeat_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (id),
  FOREIGN KEY (workspace_id, thread_id) REFERENCES agent_threads (workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_members (workspace_id, user_id)
);
CREATE UNIQUE INDEX agent_runs_one_active_idx ON agent_runs (workspace_id) WHERE status IN ('antre', 'berjalan');
CREATE INDEX agent_runs_queue_idx ON agent_runs (created_at) WHERE status = 'antre';
CREATE INDEX agent_runs_thread_idx ON agent_runs (workspace_id, thread_id, created_at DESC);

CREATE TABLE agent_messages (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  thread_id uuid NOT NULL,
  run_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 8000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, thread_id) REFERENCES agent_threads (workspace_id, id),
  FOREIGN KEY (workspace_id, run_id) REFERENCES agent_runs (workspace_id, id)
);
CREATE INDEX agent_messages_thread_idx ON agent_messages (workspace_id, thread_id, created_at DESC);

CREATE TABLE agent_events (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  run_id uuid NOT NULL,
  seq integer NOT NULL,
  type text NOT NULL CHECK (type IN ('teks', 'tool', 'usulan', 'status')),
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 32768),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, run_id, seq),
  FOREIGN KEY (workspace_id, run_id) REFERENCES agent_runs (workspace_id, id)
);

CREATE TABLE run_tokens (
  token_hash text PRIMARY KEY,
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, run_id) REFERENCES agent_runs (workspace_id, id)
);

CREATE TABLE agent_usage (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  day date NOT NULL,
  runs integer NOT NULL DEFAULT 0,
  tokens_in bigint NOT NULL DEFAULT 0,
  tokens_out bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, day)
);

CREATE TABLE global_agent_usage (
  day date PRIMARY KEY,
  runs integer NOT NULL DEFAULT 0
);

CREATE TABLE agent_runtime (
  key text PRIMARY KEY,
  open_until timestamptz NOT NULL
);

ALTER TABLE proposals ADD COLUMN run_id uuid;
ALTER TABLE proposals ADD FOREIGN KEY (workspace_id, run_id) REFERENCES agent_runs (workspace_id, id);
CREATE INDEX proposals_run_idx ON proposals (workspace_id, run_id) WHERE run_id IS NOT NULL;

ALTER TABLE agent_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_threads FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_events FORCE ROW LEVEL SECURITY;
ALTER TABLE run_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_tokens FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_usage FORCE ROW LEVEL SECURITY;
ALTER TABLE global_agent_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE global_agent_usage FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_runtime ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_runtime FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_read ON agent_threads FOR SELECT USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_read ON agent_runs FOR SELECT USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_read ON agent_messages FOR SELECT USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_read ON agent_events FOR SELECT USING (workspace_id = (SELECT current_workspace_id()));

CREATE POLICY gate_only ON agent_threads USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY gate_only ON agent_runs USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY gate_only ON agent_messages USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY gate_only ON agent_events USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY gate_only ON run_tokens USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY gate_only ON agent_usage USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY gate_only ON global_agent_usage USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY gate_only ON agent_runtime USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT ON agent_threads, agent_runs, agent_messages, agent_events TO nacel_app;
GRANT SELECT, INSERT, UPDATE ON agent_threads, agent_runs, agent_messages, agent_events TO nacel_gate;
GRANT SELECT, INSERT, UPDATE ON run_tokens, agent_usage, global_agent_usage, agent_runtime TO nacel_gate;
GRANT DELETE ON run_tokens TO nacel_gate;

CREATE FUNCTION agent_day() RETURNS date
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$ SELECT (now() AT TIME ZONE 'Asia/Jakarta')::date $$;

CREATE FUNCTION push_agent_event(p_workspace uuid, p_run uuid, p_type text, p_payload jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_seq integer;
BEGIN
  UPDATE agent_runs r SET next_seq = r.next_seq + 1
  WHERE r.workspace_id = p_workspace AND r.id = p_run
  RETURNING r.next_seq - 1 INTO v_seq;
  IF v_seq IS NULL THEN
    RAISE EXCEPTION 'run tidak ditemukan';
  END IF;
  INSERT INTO agent_events (workspace_id, run_id, seq, type, payload) VALUES (p_workspace, p_run, v_seq, p_type, p_payload);
  RETURN v_seq;
END
$$;

CREATE FUNCTION close_agent_run(
  p_workspace uuid, p_run uuid, p_status text, p_error_code text, p_final_text text,
  p_tokens_in integer, p_tokens_out integer
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_run agent_runs%ROWTYPE;
BEGIN
  SELECT * INTO v_run FROM agent_runs r WHERE r.workspace_id = p_workspace AND r.id = p_run FOR UPDATE;
  IF NOT FOUND OR v_run.status NOT IN ('antre', 'berjalan') THEN
    RETURN false;
  END IF;
  IF p_final_text IS NOT NULL AND length(p_final_text) > 0 AND p_status = 'selesai' THEN
    INSERT INTO agent_messages (workspace_id, thread_id, run_id, role, content)
    VALUES (p_workspace, v_run.thread_id, p_run, 'assistant', left(p_final_text, 8000));
  END IF;
  UPDATE agent_runs r SET
    status = p_status,
    finished_at = now(),
    error_code = p_error_code,
    tokens_in = GREATEST(p_tokens_in, 0),
    tokens_out = GREATEST(p_tokens_out, 0),
    usage_recorded_at = now()
  WHERE r.workspace_id = p_workspace AND r.id = p_run;
  UPDATE run_tokens t SET revoked_at = now() WHERE t.run_id = p_run AND t.revoked_at IS NULL;
  INSERT INTO agent_usage (workspace_id, day, tokens_in, tokens_out)
  VALUES (p_workspace, agent_day(), GREATEST(p_tokens_in, 0), GREATEST(p_tokens_out, 0))
  ON CONFLICT (workspace_id, day) DO UPDATE SET
    tokens_in = agent_usage.tokens_in + EXCLUDED.tokens_in,
    tokens_out = agent_usage.tokens_out + EXCLUDED.tokens_out;
  PERFORM push_agent_event(p_workspace, p_run, 'status',
    jsonb_build_object('status', p_status, 'errorCode', p_error_code));
  RETURN true;
END
$$;

CREATE FUNCTION enqueue_agent_run(
  p_user_id uuid, p_thread_id uuid, p_prompt text, p_workspace_daily_limit integer,
  p_global_daily_limit integer, p_prompt_max integer
) RETURNS TABLE (run_id uuid, thread_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_paused boolean;
  v_archived timestamptz;
  v_thread uuid := p_thread_id;
  v_run uuid;
  v_count integer;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  SELECT w.agent_paused, w.archived_at INTO v_paused, v_archived
  FROM workspaces w WHERE w.id = v_workspace;
  IF NOT FOUND OR v_archived IS NOT NULL THEN
    RAISE EXCEPTION 'workspace tidak tersedia' USING ERRCODE = 'NA107';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM workspace_members m WHERE m.workspace_id = v_workspace AND m.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'pengguna bukan anggota workspace' USING ERRCODE = 'NA107';
  END IF;
  IF v_paused THEN
    RAISE EXCEPTION 'agen dijeda' USING ERRCODE = 'NA101';
  END IF;
  IF EXISTS (SELECT 1 FROM agent_runtime x WHERE x.key = 'circuit' AND x.open_until > now()) THEN
    RAISE EXCEPTION 'penyedia model penuh' USING ERRCODE = 'NA102';
  END IF;
  IF p_prompt IS NULL OR length(btrim(p_prompt)) = 0 OR length(p_prompt) > p_prompt_max THEN
    RAISE EXCEPTION 'isi pesan tidak valid' USING ERRCODE = 'NA105';
  END IF;
  IF v_thread IS NULL THEN
    INSERT INTO agent_threads (workspace_id, user_id, title)
    VALUES (v_workspace, p_user_id, left(btrim(p_prompt), 60))
    RETURNING id INTO v_thread;
  ELSIF NOT EXISTS (
    SELECT 1 FROM agent_threads t WHERE t.workspace_id = v_workspace AND t.id = v_thread AND t.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'percakapan tidak ditemukan' USING ERRCODE = 'NA106';
  END IF;
  INSERT INTO agent_runs (workspace_id, thread_id, user_id) VALUES (v_workspace, v_thread, p_user_id)
  RETURNING id INTO v_run;
  INSERT INTO agent_messages (workspace_id, thread_id, run_id, role, content)
  VALUES (v_workspace, v_thread, v_run, 'user', btrim(p_prompt));
  INSERT INTO agent_usage AS u (workspace_id, day, runs) VALUES (v_workspace, agent_day(), 1)
  ON CONFLICT (workspace_id, day) DO UPDATE SET runs = u.runs + 1 WHERE u.runs < p_workspace_daily_limit
  RETURNING u.runs INTO v_count;
  IF v_count IS NULL THEN
    RAISE EXCEPTION 'kuota harian workspace habis' USING ERRCODE = 'NA103';
  END IF;
  v_count := NULL;
  INSERT INTO global_agent_usage AS g (day, runs) VALUES (agent_day(), 1)
  ON CONFLICT (day) DO UPDATE SET runs = g.runs + 1 WHERE g.runs < p_global_daily_limit
  RETURNING g.runs INTO v_count;
  IF v_count IS NULL THEN
    RAISE EXCEPTION 'kuota harian layanan habis' USING ERRCODE = 'NA104';
  END IF;
  PERFORM push_agent_event(v_workspace, v_run, 'status', jsonb_build_object('status', 'antre'));
  RETURN QUERY SELECT v_run, v_thread;
END
$$;

CREATE FUNCTION resolve_run_token(p_hash text)
RETURNS TABLE (run_id uuid, workspace_id uuid, user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT r.id, r.workspace_id, r.user_id
  FROM run_tokens t
  JOIN agent_runs r ON r.workspace_id = t.workspace_id AND r.id = t.run_id
  JOIN workspaces w ON w.id = r.workspace_id
  WHERE t.token_hash = p_hash AND t.revoked_at IS NULL AND t.expires_at > now()
    AND r.status = 'berjalan' AND w.archived_at IS NULL AND NOT w.agent_paused
$$;

CREATE FUNCTION consume_run_tool_step(p_hash text, p_max_steps integer)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_run uuid;
  v_steps integer;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  SELECT t.run_id INTO v_run
  FROM run_tokens t
  JOIN agent_runs r ON r.workspace_id = t.workspace_id AND r.id = t.run_id
  JOIN workspaces w ON w.id = r.workspace_id
  WHERE t.token_hash = p_hash AND t.workspace_id = v_workspace AND t.revoked_at IS NULL
    AND t.expires_at > now() AND r.status = 'berjalan' AND w.archived_at IS NULL AND NOT w.agent_paused;
  IF v_run IS NULL THEN
    RAISE EXCEPTION 'token jalankan tidak berlaku' USING ERRCODE = 'NA201';
  END IF;
  UPDATE agent_runs r SET tool_calls_count = r.tool_calls_count + 1
  WHERE r.workspace_id = v_workspace AND r.id = v_run AND r.status = 'berjalan' AND r.tool_calls_count < p_max_steps
  RETURNING r.tool_calls_count INTO v_steps;
  IF v_steps IS NULL THEN
    RAISE EXCEPTION 'batas langkah tool tercapai' USING ERRCODE = 'NA202';
  END IF;
  RETURN v_run;
END
$$;

CREATE FUNCTION log_run_event(p_hash text, p_type text, p_payload jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_run uuid;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;
  IF p_type NOT IN ('tool', 'usulan') THEN
    RAISE EXCEPTION 'tipe event tidak diizinkan';
  END IF;
  SELECT t.run_id INTO v_run
  FROM run_tokens t
  JOIN agent_runs r ON r.workspace_id = t.workspace_id AND r.id = t.run_id
  WHERE t.token_hash = p_hash AND t.workspace_id = v_workspace AND t.revoked_at IS NULL
    AND t.expires_at > now() AND r.status = 'berjalan';
  IF v_run IS NULL THEN
    RAISE EXCEPTION 'token jalankan tidak berlaku' USING ERRCODE = 'NA201';
  END IF;
  RETURN push_agent_event(v_workspace, v_run, p_type, p_payload);
END
$$;

CREATE FUNCTION cancel_workspace_agent_runs()
RETURNS integer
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
    IF close_agent_run(v_workspace, v_run, 'dihentikan', 'agen_dijeda', NULL, 0, 0) THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END
$$;

CREATE FUNCTION list_queued_agent_runs(p_limit integer)
RETURNS TABLE (run_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT r.id FROM agent_runs r WHERE r.status = 'antre' ORDER BY r.created_at LIMIT LEAST(GREATEST(p_limit, 1), 50)
$$;

CREATE FUNCTION claim_agent_run(p_run_id uuid, p_worker text, p_token_hash text, p_token_ttl_seconds integer)
RETURNS TABLE (run_id uuid, workspace_id uuid, user_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_run agent_runs%ROWTYPE;
  v_paused boolean;
BEGIN
  IF p_token_ttl_seconds NOT BETWEEN 30 AND 600 THEN
    RAISE EXCEPTION 'ttl token tidak valid';
  END IF;
  SELECT w.agent_paused INTO v_paused
  FROM agent_runs r JOIN workspaces w ON w.id = r.workspace_id
  WHERE r.id = p_run_id AND r.status = 'antre';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT * INTO v_run FROM agent_runs r WHERE r.id = p_run_id AND r.status = 'antre' FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_paused THEN
    PERFORM close_agent_run(v_run.workspace_id, v_run.id, 'dihentikan', 'agen_dijeda', NULL, 0, 0);
    RETURN;
  END IF;
  UPDATE agent_runs r SET status = 'berjalan', worker_id = p_worker, started_at = now(), heartbeat_at = now()
  WHERE r.workspace_id = v_run.workspace_id AND r.id = v_run.id;
  INSERT INTO run_tokens (token_hash, workspace_id, run_id, expires_at)
  VALUES (p_token_hash, v_run.workspace_id, v_run.id, now() + make_interval(secs => p_token_ttl_seconds));
  PERFORM push_agent_event(v_run.workspace_id, v_run.id, 'status', jsonb_build_object('status', 'berjalan'));
  RETURN QUERY SELECT v_run.id, v_run.workspace_id, v_run.user_id;
END
$$;

CREATE FUNCTION agent_run_history(p_run_id uuid, p_limit integer)
RETURNS TABLE (role text, content text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT x.role, x.content FROM (
    SELECT m.role, m.content, m.created_at, m.id
    FROM agent_runs r
    JOIN agent_messages m ON m.workspace_id = r.workspace_id AND m.thread_id = r.thread_id
    WHERE r.id = p_run_id AND r.status = 'berjalan' AND m.created_at <= (
      SELECT min(u.created_at) FROM agent_messages u WHERE u.workspace_id = r.workspace_id AND u.run_id = r.id AND u.role = 'user'
    )
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT LEAST(GREATEST(p_limit, 1), 20)
  ) x ORDER BY x.created_at, x.id
$$;

CREATE FUNCTION heartbeat_agent_run(p_run_id uuid, p_worker text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_ok boolean;
BEGIN
  UPDATE agent_runs r SET heartbeat_at = now()
  WHERE r.id = p_run_id AND r.status = 'berjalan' AND r.worker_id = p_worker
  RETURNING true INTO v_ok;
  RETURN COALESCE(v_ok, false);
END
$$;

CREATE FUNCTION append_agent_text(p_run_id uuid, p_worker text, p_text text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid;
BEGIN
  SELECT r.workspace_id INTO v_workspace FROM agent_runs r
  WHERE r.id = p_run_id AND r.status = 'berjalan' AND r.worker_id = p_worker FOR UPDATE;
  IF v_workspace IS NULL THEN
    RETURN false;
  END IF;
  PERFORM push_agent_event(v_workspace, p_run_id, 'teks', jsonb_build_object('text', left(p_text, 4000)));
  RETURN true;
END
$$;

CREATE FUNCTION finish_agent_run(
  p_run_id uuid, p_worker text, p_status text, p_error_code text, p_final_text text,
  p_tokens_in integer, p_tokens_out integer
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid;
BEGIN
  IF p_status NOT IN ('selesai', 'gagal', 'dihentikan') THEN
    RAISE EXCEPTION 'status akhir tidak valid';
  END IF;
  SELECT r.workspace_id INTO v_workspace FROM agent_runs r
  WHERE r.id = p_run_id AND r.worker_id = p_worker AND r.status = 'berjalan' FOR UPDATE;
  IF v_workspace IS NULL THEN
    RETURN false;
  END IF;
  RETURN close_agent_run(v_workspace, p_run_id, p_status, p_error_code, p_final_text, p_tokens_in, p_tokens_out);
END
$$;

CREATE FUNCTION reap_stale_agent_runs()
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
    WHERE (x.status = 'berjalan' AND (x.heartbeat_at < now() - interval '45 seconds' OR x.started_at < now() - interval '150 seconds'))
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

CREATE FUNCTION open_agent_circuit(p_seconds integer)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO agent_runtime (key, open_until) VALUES ('circuit', now() + make_interval(secs => LEAST(GREATEST(p_seconds, 1), 600)))
  ON CONFLICT (key) DO UPDATE SET open_until = EXCLUDED.open_until
$$;

CREATE FUNCTION agent_circuit_remaining()
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(
    (SELECT GREATEST(ceil(extract(epoch FROM (x.open_until - now())))::integer, 0) FROM agent_runtime x WHERE x.key = 'circuit'), 0)
$$;

ALTER FUNCTION agent_day() OWNER TO nacel_gate;
ALTER FUNCTION push_agent_event(uuid, uuid, text, jsonb) OWNER TO nacel_gate;
ALTER FUNCTION close_agent_run(uuid, uuid, text, text, text, integer, integer) OWNER TO nacel_gate;
ALTER FUNCTION enqueue_agent_run(uuid, uuid, text, integer, integer, integer) OWNER TO nacel_gate;
ALTER FUNCTION resolve_run_token(text) OWNER TO nacel_gate;
ALTER FUNCTION consume_run_tool_step(text, integer) OWNER TO nacel_gate;
ALTER FUNCTION log_run_event(text, text, jsonb) OWNER TO nacel_gate;
ALTER FUNCTION cancel_workspace_agent_runs() OWNER TO nacel_gate;
ALTER FUNCTION list_queued_agent_runs(integer) OWNER TO nacel_gate;
ALTER FUNCTION claim_agent_run(uuid, text, text, integer) OWNER TO nacel_gate;
ALTER FUNCTION agent_run_history(uuid, integer) OWNER TO nacel_gate;
ALTER FUNCTION heartbeat_agent_run(uuid, text) OWNER TO nacel_gate;
ALTER FUNCTION append_agent_text(uuid, text, text) OWNER TO nacel_gate;
ALTER FUNCTION finish_agent_run(uuid, text, text, text, text, integer, integer) OWNER TO nacel_gate;
ALTER FUNCTION reap_stale_agent_runs() OWNER TO nacel_gate;
ALTER FUNCTION open_agent_circuit(integer) OWNER TO nacel_gate;
ALTER FUNCTION agent_circuit_remaining() OWNER TO nacel_gate;

REVOKE ALL ON FUNCTION agent_day() FROM PUBLIC;
REVOKE ALL ON FUNCTION push_agent_event(uuid, uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION close_agent_run(uuid, uuid, text, text, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION enqueue_agent_run(uuid, uuid, text, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_run_token(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION consume_run_tool_step(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION log_run_event(text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION cancel_workspace_agent_runs() FROM PUBLIC;
REVOKE ALL ON FUNCTION list_queued_agent_runs(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION claim_agent_run(uuid, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION agent_run_history(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION heartbeat_agent_run(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION append_agent_text(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION finish_agent_run(uuid, text, text, text, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION reap_stale_agent_runs() FROM PUBLIC;
REVOKE ALL ON FUNCTION open_agent_circuit(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION agent_circuit_remaining() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION enqueue_agent_run(uuid, uuid, text, integer, integer, integer) TO nacel_app;
GRANT EXECUTE ON FUNCTION resolve_run_token(text) TO nacel_app;
GRANT EXECUTE ON FUNCTION consume_run_tool_step(text, integer) TO nacel_app;
GRANT EXECUTE ON FUNCTION log_run_event(text, text, jsonb) TO nacel_app;
GRANT EXECUTE ON FUNCTION cancel_workspace_agent_runs() TO nacel_app;
GRANT EXECUTE ON FUNCTION agent_circuit_remaining() TO nacel_app;

GRANT EXECUTE ON FUNCTION list_queued_agent_runs(integer) TO nacel_worker;
GRANT EXECUTE ON FUNCTION claim_agent_run(uuid, text, text, integer) TO nacel_worker;
GRANT EXECUTE ON FUNCTION agent_run_history(uuid, integer) TO nacel_worker;
GRANT EXECUTE ON FUNCTION heartbeat_agent_run(uuid, text) TO nacel_worker;
GRANT EXECUTE ON FUNCTION append_agent_text(uuid, text, text) TO nacel_worker;
GRANT EXECUTE ON FUNCTION finish_agent_run(uuid, text, text, text, text, integer, integer) TO nacel_worker;
GRANT EXECUTE ON FUNCTION reap_stale_agent_runs() TO nacel_worker;
GRANT EXECUTE ON FUNCTION open_agent_circuit(integer) TO nacel_worker;

CREATE SCHEMA pgboss;
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA pgboss TO nacel_worker;
