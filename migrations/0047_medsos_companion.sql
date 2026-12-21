ALTER TABLE social_channels
  ADD COLUMN companion_last_seen_at timestamptz,
  ADD COLUMN companion_status_reason text
    CHECK (companion_status_reason IS NULL OR char_length(btrim(companion_status_reason)) <= 300);

GRANT UPDATE (companion_last_seen_at, companion_status_reason) ON social_channels TO nacel_app;

ALTER TABLE social_browser_connect_codes
  ADD COLUMN purpose text NOT NULL DEFAULT 'upload'
    CHECK (purpose IN ('upload', 'companion'));

CREATE OR REPLACE FUNCTION consume_social_browser_connect_code(p_code_hash text)
RETURNS TABLE (
  code_id uuid,
  workspace_id uuid,
  channel_id uuid,
  platform text,
  handle text,
  created_by uuid
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_code social_browser_connect_codes%ROWTYPE;
  v_channel social_channels%ROWTYPE;
BEGIN
  IF p_code_hash IS NULL OR char_length(p_code_hash) <> 64 THEN
    RETURN;
  END IF;
  SELECT * INTO v_code
  FROM social_browser_connect_codes c
  WHERE c.code_hash = p_code_hash
    AND c.purpose = 'upload'
    AND c.consumed_at IS NULL
    AND c.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM workspaces w WHERE w.id = v_code.workspace_id AND w.archived_at IS NULL
  ) THEN
    RETURN;
  END IF;
  SELECT * INTO v_channel
  FROM social_channels ch
  WHERE ch.workspace_id = v_code.workspace_id
    AND ch.id = v_code.channel_id
    AND ch.connection_mode = 'browser_eksperimen';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE social_browser_connect_codes c
  SET consumed_at = now()
  WHERE c.id = v_code.id;
  RETURN QUERY
    SELECT v_code.id, v_code.workspace_id, v_code.channel_id, v_channel.platform, v_channel.handle, v_code.created_by;
END
$$;

CREATE FUNCTION consume_social_companion_connect_code(p_code_hash text)
RETURNS TABLE (
  code_id uuid,
  workspace_id uuid,
  channel_id uuid,
  platform text,
  handle text,
  created_by uuid
)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  v_code social_browser_connect_codes%ROWTYPE;
  v_channel social_channels%ROWTYPE;
BEGIN
  IF p_code_hash IS NULL OR char_length(p_code_hash) <> 64 THEN
    RETURN;
  END IF;
  SELECT * INTO v_code
  FROM social_browser_connect_codes c
  WHERE c.code_hash = p_code_hash
    AND c.purpose = 'companion'
    AND c.consumed_at IS NULL
    AND c.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM workspaces w WHERE w.id = v_code.workspace_id AND w.archived_at IS NULL
  ) THEN
    RETURN;
  END IF;
  SELECT * INTO v_channel
  FROM social_channels ch
  WHERE ch.workspace_id = v_code.workspace_id
    AND ch.id = v_code.channel_id
    AND ch.connection_mode = 'browser_eksperimen';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE social_browser_connect_codes c
  SET consumed_at = now()
  WHERE c.id = v_code.id;
  RETURN QUERY
    SELECT v_code.id, v_code.workspace_id, v_code.channel_id, v_channel.platform, v_channel.handle, v_code.created_by;
END
$$;

ALTER FUNCTION consume_social_companion_connect_code(text) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION consume_social_companion_connect_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consume_social_companion_connect_code(text) TO nacel_app;

CREATE TABLE social_companion_tokens (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  channel_id uuid NOT NULL,
  created_by uuid NOT NULL,
  token_prefix text NOT NULL CHECK (char_length(token_prefix) BETWEEN 8 AND 20),
  token_hash text NOT NULL CHECK (char_length(token_hash) = 64),
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 80),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES social_channels (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, created_by) REFERENCES workspace_members (workspace_id, user_id)
);

CREATE UNIQUE INDEX social_companion_tokens_hash_key
  ON social_companion_tokens (token_hash);

CREATE INDEX social_companion_tokens_channel_idx
  ON social_companion_tokens (workspace_id, channel_id)
  WHERE revoked_at IS NULL;

ALTER TABLE social_companion_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_companion_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON social_companion_tokens
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

CREATE POLICY gate_only ON social_companion_tokens
  USING (current_user = 'nacel_gate')
  WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT, INSERT, UPDATE (revoked_at, last_seen_at), DELETE ON social_companion_tokens TO nacel_app;
GRANT SELECT ON social_companion_tokens TO nacel_gate;

CREATE FUNCTION resolve_social_companion_token(p_token_hash text)
RETURNS TABLE (
  token_id uuid,
  workspace_id uuid,
  channel_id uuid,
  created_by uuid,
  platform text,
  handle text,
  status text,
  connection_mode text,
  browser_last_sync_at timestamptz,
  browser_daily_count integer,
  browser_daily_date date,
  browser_checkpoint_reason text,
  companion_status_reason text,
  monitor_comments boolean,
  monitor_mentions boolean,
  monitor_weekly_insights boolean,
  version integer
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    t.id AS token_id,
    t.workspace_id,
    t.channel_id,
    t.created_by,
    ch.platform,
    ch.handle,
    ch.status,
    ch.connection_mode,
    ch.browser_last_sync_at,
    ch.browser_daily_count,
    ch.browser_daily_date,
    ch.browser_checkpoint_reason,
    ch.companion_status_reason,
    ch.monitor_comments,
    ch.monitor_mentions,
    ch.monitor_weekly_insights,
    ch.version
  FROM social_companion_tokens t
  JOIN social_channels ch
    ON ch.workspace_id = t.workspace_id
   AND ch.id = t.channel_id
  WHERE p_token_hash IS NOT NULL
    AND char_length(p_token_hash) = 64
    AND t.token_hash = p_token_hash
    AND t.revoked_at IS NULL
    AND ch.connection_mode = 'browser_eksperimen'
    AND EXISTS (
      SELECT 1 FROM workspaces w
      WHERE w.id = t.workspace_id
        AND w.archived_at IS NULL
    );
$$;

ALTER FUNCTION resolve_social_companion_token(text) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION resolve_social_companion_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_social_companion_token(text) TO nacel_app;
