ALTER TABLE user_credentials ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;

DROP FUNCTION resolve_session(text);

CREATE FUNCTION resolve_session(p_session_hash text)
RETURNS TABLE (
  session_id uuid, user_id uuid, workspace_id uuid, is_demo boolean, expires_at timestamptz,
  email text, user_name text, workspace_name text, must_change_password boolean
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.id, s.user_id, s.workspace_id, w.is_demo, s.expires_at, u.email, u.name, w.name,
    coalesce(c.must_change_password, false)
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  JOIN workspaces w ON w.id = s.workspace_id
  LEFT JOIN user_credentials c ON c.user_id = s.user_id
  LEFT JOIN demo_access_tokens d ON d.id = s.demo_token_id
  WHERE s.token_hash = p_session_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND w.archived_at IS NULL
    AND (s.demo_token_id IS NULL OR (d.revoked_at IS NULL AND d.expires_at > now()))
$$;

CREATE OR REPLACE FUNCTION set_user_password(p_user_id uuid, p_password_hash text, p_keep_session_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE user_credentials
  SET password_hash = p_password_hash, must_change_password = false, updated_at = now()
  WHERE user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE sessions SET revoked_at = now()
  WHERE user_id = p_user_id AND revoked_at IS NULL AND token_hash <> p_keep_session_hash;
  RETURN true;
END
$$;

ALTER FUNCTION resolve_session(text) OWNER TO nacel_gate;
ALTER FUNCTION set_user_password(uuid, text, text) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION resolve_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_session(text) TO nacel_app;
