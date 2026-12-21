CREATE TABLE workspace_mcp_tokens (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 80),
  scope text NOT NULL CHECK (scope IN ('read', 'propose')),
  token_prefix text NOT NULL CHECK (char_length(token_prefix) BETWEEN 4 AND 16),
  token_hash text NOT NULL CHECK (char_length(token_hash) = 64),
  created_by uuid NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by) REFERENCES workspace_members (workspace_id, user_id)
);

CREATE UNIQUE INDEX workspace_mcp_tokens_hash_key
  ON workspace_mcp_tokens (token_hash);

CREATE INDEX workspace_mcp_tokens_ws_idx
  ON workspace_mcp_tokens (workspace_id, created_at DESC);

ALTER TABLE workspace_mcp_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_mcp_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON workspace_mcp_tokens
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

CREATE POLICY gate_all ON workspace_mcp_tokens
  USING (current_user = 'nacel_gate')
  WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT ON workspace_mcp_tokens TO nacel_app;
GRANT SELECT, INSERT, UPDATE (revoked_at, last_used_at) ON workspace_mcp_tokens TO nacel_gate;

CREATE FUNCTION create_mcp_token(
  p_label text,
  p_scope text,
  p_token_prefix text,
  p_token_hash text,
  p_created_by uuid,
  p_expires_at timestamptz
)
RETURNS TABLE (
  id uuid,
  label text,
  scope text,
  token_prefix text,
  expires_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_workspace uuid := current_workspace_id();
  v_active integer := 0;
BEGIN
  IF v_workspace IS NULL THEN
    RAISE EXCEPTION 'konteks workspace kosong';
  END IF;

  SELECT count(*)::integer INTO v_active
  FROM workspace_mcp_tokens t
  WHERE t.workspace_id = v_workspace
    AND t.revoked_at IS NULL
    AND t.expires_at > now();

  IF v_active >= 10 THEN
    RAISE EXCEPTION 'batas token MCP aktif tercapai' USING ERRCODE = 'NA401';
  END IF;

  RETURN QUERY
  INSERT INTO workspace_mcp_tokens (
    workspace_id, label, scope, token_prefix, token_hash, created_by, expires_at
  ) VALUES (
    v_workspace,
    btrim(p_label),
    p_scope,
    p_token_prefix,
    p_token_hash,
    p_created_by,
    p_expires_at
  )
  RETURNING
    workspace_mcp_tokens.id,
    workspace_mcp_tokens.label,
    workspace_mcp_tokens.scope,
    workspace_mcp_tokens.token_prefix,
    workspace_mcp_tokens.expires_at,
    workspace_mcp_tokens.created_at;
END
$$;

CREATE FUNCTION revoke_mcp_token(p_token_id uuid)
RETURNS boolean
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

  UPDATE workspace_mcp_tokens t
  SET revoked_at = now()
  WHERE t.workspace_id = v_workspace
    AND t.id = p_token_id
    AND t.revoked_at IS NULL;

  RETURN FOUND;
END
$$;

CREATE FUNCTION resolve_mcp_token(p_token_hash text)
RETURNS TABLE (
  token_id uuid,
  workspace_id uuid,
  user_id uuid,
  scope text
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_row workspace_mcp_tokens%ROWTYPE;
BEGIN
  SELECT * INTO v_row
  FROM workspace_mcp_tokens t
  WHERE t.token_hash = p_token_hash
    AND t.revoked_at IS NULL
    AND t.expires_at > now()
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE workspace_mcp_tokens t
  SET last_used_at = now()
  WHERE t.workspace_id = v_row.workspace_id
    AND t.id = v_row.id;

  RETURN QUERY SELECT v_row.id, v_row.workspace_id, v_row.created_by, v_row.scope;
END
$$;

REVOKE ALL ON FUNCTION create_mcp_token(text, text, text, text, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION revoke_mcp_token(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_mcp_token(text) FROM PUBLIC;

ALTER FUNCTION create_mcp_token(text, text, text, text, uuid, timestamptz) OWNER TO nacel_gate;
ALTER FUNCTION revoke_mcp_token(uuid) OWNER TO nacel_gate;
ALTER FUNCTION resolve_mcp_token(text) OWNER TO nacel_gate;

GRANT EXECUTE ON FUNCTION create_mcp_token(text, text, text, text, uuid, timestamptz) TO nacel_app;
GRANT EXECUTE ON FUNCTION revoke_mcp_token(uuid) TO nacel_app;
GRANT EXECUTE ON FUNCTION resolve_mcp_token(text) TO nacel_app;
