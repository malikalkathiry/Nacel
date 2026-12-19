REVOKE ALL ON users FROM nacel_app;

CREATE TABLE user_credentials (
  user_id uuid PRIMARY KEY REFERENCES users (id),
  password_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE demo_access_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  label text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_members (workspace_id, user_id)
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  demo_token_id uuid REFERENCES demo_access_tokens (id),
  user_agent text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_members (workspace_id, user_id)
);
CREATE INDEX sessions_demo_token_active_idx ON sessions (demo_token_id, created_at) WHERE revoked_at IS NULL;
CREATE INDEX sessions_user_active_idx ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_expires_idx ON sessions (expires_at) WHERE revoked_at IS NULL;

CREATE TABLE rate_limits (
  scope text NOT NULL,
  key_hash text NOT NULL,
  window_start timestamptz NOT NULL,
  hits integer NOT NULL CHECK (hits >= 0),
  PRIMARY KEY (scope, key_hash)
);

ALTER TABLE user_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY gate_only ON user_credentials
  USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');

ALTER TABLE demo_access_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_access_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY gate_only ON demo_access_tokens
  USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY gate_only ON sessions
  USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');

ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits FORCE ROW LEVEL SECURITY;
CREATE POLICY gate_only ON rate_limits
  USING (current_user = 'nacel_gate') WITH CHECK (current_user = 'nacel_gate');

GRANT INSERT ON users TO nacel_gate;
GRANT SELECT, INSERT, UPDATE ON user_credentials, demo_access_tokens, sessions, rate_limits TO nacel_gate;
GRANT DELETE ON sessions, rate_limits TO nacel_gate;

CREATE FUNCTION exchange_demo_token(
  p_token_hash text, p_session_hash text, p_ttl_seconds integer, p_user_agent text, p_max_active integer
) RETURNS TABLE (session_id uuid, user_id uuid, workspace_id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_token demo_access_tokens%ROWTYPE;
  v_expires timestamptz;
  v_session uuid;
BEGIN
  IF p_ttl_seconds < 1 OR p_max_active < 1 THEN
    RAISE EXCEPTION 'parameter sesi tidak valid';
  END IF;
  SELECT * INTO v_token FROM demo_access_tokens t
  WHERE t.token_hash = p_token_hash AND t.revoked_at IS NULL AND t.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM workspaces w WHERE w.id = v_token.workspace_id AND w.archived_at IS NULL
  ) THEN
    RETURN;
  END IF;
  v_expires := LEAST(now() + make_interval(secs => p_ttl_seconds), v_token.expires_at);
  UPDATE demo_access_tokens t SET use_count = t.use_count + 1, last_used_at = now()
  WHERE t.id = v_token.id;
  DELETE FROM sessions s
  WHERE s.id IN (
    SELECT a.id FROM sessions a
    WHERE a.expires_at < now() - interval '1 day' OR a.revoked_at < now() - interval '1 day'
    LIMIT 50
  );
  UPDATE sessions s SET revoked_at = now()
  WHERE s.revoked_at IS NULL AND s.id IN (
    SELECT a.id FROM sessions a
    WHERE a.demo_token_id = v_token.id AND a.revoked_at IS NULL AND a.expires_at > now()
    ORDER BY a.created_at DESC, a.id DESC
    OFFSET p_max_active - 1
  );
  INSERT INTO sessions (token_hash, user_id, workspace_id, demo_token_id, user_agent, expires_at)
  VALUES (p_session_hash, v_token.user_id, v_token.workspace_id, v_token.id, left(p_user_agent, 300), v_expires)
  RETURNING id INTO v_session;
  RETURN QUERY SELECT v_session, v_token.user_id, v_token.workspace_id, v_expires;
END
$$;

CREATE FUNCTION get_password_login(p_email text)
RETURNS TABLE (user_id uuid, password_hash text, workspace_id uuid, is_demo boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id, c.password_hash, m.workspace_id, m.is_demo
  FROM users u
  JOIN user_credentials c ON c.user_id = u.id
  JOIN LATERAL (
    SELECT wm.workspace_id, w.is_demo FROM workspace_members wm
    JOIN workspaces w ON w.id = wm.workspace_id
    WHERE wm.user_id = u.id AND w.archived_at IS NULL
    ORDER BY w.is_demo, w.created_at, w.id
    LIMIT 1
  ) m ON true
  WHERE lower(u.email) = lower(p_email)
$$;

CREATE FUNCTION create_password_session(
  p_user_id uuid, p_workspace_id uuid, p_session_hash text, p_ttl_seconds integer, p_user_agent text
) RETURNS TABLE (session_id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_expires timestamptz := now() + make_interval(secs => p_ttl_seconds);
  v_session uuid;
BEGIN
  IF p_ttl_seconds < 1 THEN
    RAISE EXCEPTION 'parameter sesi tidak valid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM user_credentials c WHERE c.user_id = p_user_id) THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
    WHERE m.user_id = p_user_id AND m.workspace_id = p_workspace_id AND w.archived_at IS NULL
  ) THEN
    RETURN;
  END IF;
  UPDATE sessions s SET revoked_at = now()
  WHERE s.revoked_at IS NULL AND s.id IN (
    SELECT a.id FROM sessions a
    WHERE a.user_id = p_user_id AND a.revoked_at IS NULL AND a.expires_at > now()
    ORDER BY a.created_at DESC, a.id DESC
    OFFSET 19
  );
  INSERT INTO sessions (token_hash, user_id, workspace_id, user_agent, expires_at)
  VALUES (p_session_hash, p_user_id, p_workspace_id, left(p_user_agent, 300), v_expires)
  RETURNING id INTO v_session;
  RETURN QUERY SELECT v_session, v_expires;
END
$$;

CREATE FUNCTION resolve_session(p_session_hash text)
RETURNS TABLE (
  session_id uuid, user_id uuid, workspace_id uuid, is_demo boolean, expires_at timestamptz,
  email text, user_name text, workspace_name text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.id, s.user_id, s.workspace_id, w.is_demo, s.expires_at, u.email, u.name, w.name
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  JOIN workspaces w ON w.id = s.workspace_id
  LEFT JOIN demo_access_tokens d ON d.id = s.demo_token_id
  WHERE s.token_hash = p_session_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND w.archived_at IS NULL
    AND (s.demo_token_id IS NULL OR (d.revoked_at IS NULL AND d.expires_at > now()))
$$;

CREATE FUNCTION revoke_session(p_session_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE sessions SET revoked_at = now() WHERE token_hash = p_session_hash AND revoked_at IS NULL;
  RETURN FOUND;
END
$$;

CREATE FUNCTION check_rate_limit(p_scope text, p_key_hash text, p_limit integer, p_window_seconds integer)
RETURNS TABLE (allowed boolean, retry_after integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_window interval := make_interval(secs => p_window_seconds);
  v_hits integer;
  v_start timestamptz;
BEGIN
  DELETE FROM rate_limits r
  WHERE r.ctid IN (
    SELECT x.ctid FROM rate_limits x WHERE x.window_start < now() - interval '1 day' LIMIT 20
  );
  INSERT INTO rate_limits AS r (scope, key_hash, window_start, hits)
  VALUES (p_scope, p_key_hash, now(), 1)
  ON CONFLICT (scope, key_hash) DO UPDATE SET
    window_start = CASE WHEN r.window_start <= now() - v_window THEN now() ELSE r.window_start END,
    hits = CASE WHEN r.window_start <= now() - v_window THEN 1 ELSE r.hits + 1 END
  RETURNING r.hits, r.window_start INTO v_hits, v_start;
  RETURN QUERY SELECT
    v_hits <= p_limit,
    CASE WHEN v_hits <= p_limit THEN 0
      ELSE GREATEST(ceil(extract(epoch FROM (v_start + v_window - now())))::integer, 1) END;
END
$$;

CREATE FUNCTION admin_create_demo_account(
  p_email text, p_name text, p_workspace_name text, p_slug text, p_password_hash text
) RETURNS TABLE (user_id uuid, workspace_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_workspace uuid;
BEGIN
  INSERT INTO users (email, name, email_verified, is_demo)
  VALUES (p_email, p_name, true, true)
  RETURNING id INTO v_user;
  INSERT INTO user_credentials (user_id, password_hash) VALUES (v_user, p_password_hash);
  v_workspace := create_workspace_for_user(v_user, p_workspace_name, p_slug, NULL, true);
  RETURN QUERY SELECT v_user, v_workspace;
END
$$;

CREATE FUNCTION admin_issue_demo_token(
  p_workspace_id uuid, p_user_id uuid, p_token_hash text, p_label text, p_expires_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO demo_access_tokens (token_hash, workspace_id, user_id, label, expires_at)
  VALUES (p_token_hash, p_workspace_id, p_user_id, p_label, p_expires_at)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

CREATE FUNCTION admin_revoke_demo_token(p_token_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE demo_access_tokens SET revoked_at = now() WHERE id = p_token_id AND revoked_at IS NULL;
  RETURN FOUND;
END
$$;

ALTER FUNCTION exchange_demo_token(text, text, integer, text, integer) OWNER TO nacel_gate;
ALTER FUNCTION get_password_login(text) OWNER TO nacel_gate;
ALTER FUNCTION create_password_session(uuid, uuid, text, integer, text) OWNER TO nacel_gate;
ALTER FUNCTION resolve_session(text) OWNER TO nacel_gate;
ALTER FUNCTION revoke_session(text) OWNER TO nacel_gate;
ALTER FUNCTION check_rate_limit(text, text, integer, integer) OWNER TO nacel_gate;
ALTER FUNCTION admin_create_demo_account(text, text, text, text, text) OWNER TO nacel_gate;
ALTER FUNCTION admin_issue_demo_token(uuid, uuid, text, text, timestamptz) OWNER TO nacel_gate;
ALTER FUNCTION admin_revoke_demo_token(uuid) OWNER TO nacel_gate;

REVOKE ALL ON FUNCTION exchange_demo_token(text, text, integer, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION get_password_login(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION create_password_session(uuid, uuid, text, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION revoke_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION check_rate_limit(text, text, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_create_demo_account(text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_issue_demo_token(uuid, uuid, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION admin_revoke_demo_token(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION exchange_demo_token(text, text, integer, text, integer) TO nacel_app;
GRANT EXECUTE ON FUNCTION get_password_login(text) TO nacel_app;
GRANT EXECUTE ON FUNCTION create_password_session(uuid, uuid, text, integer, text) TO nacel_app;
GRANT EXECUTE ON FUNCTION resolve_session(text) TO nacel_app;
GRANT EXECUTE ON FUNCTION revoke_session(text) TO nacel_app;
GRANT EXECUTE ON FUNCTION check_rate_limit(text, text, integer, integer) TO nacel_app;
GRANT EXECUTE ON FUNCTION admin_create_demo_account(text, text, text, text, text) TO nacel_migrator;
GRANT EXECUTE ON FUNCTION admin_issue_demo_token(uuid, uuid, text, text, timestamptz) TO nacel_migrator;
GRANT EXECUTE ON FUNCTION admin_revoke_demo_token(uuid) TO nacel_migrator;
