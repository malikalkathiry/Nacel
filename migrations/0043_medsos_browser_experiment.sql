ALTER TABLE social_channels
  ADD COLUMN connection_mode text NOT NULL DEFAULT 'oauth'
    CHECK (connection_mode IN ('oauth', 'browser_eksperimen')),
  ADD COLUMN browser_checkpoint_reason text
    CHECK (browser_checkpoint_reason IS NULL OR char_length(btrim(browser_checkpoint_reason)) <= 300),
  ADD COLUMN browser_last_sync_at timestamptz,
  ADD COLUMN browser_daily_count integer NOT NULL DEFAULT 0 CHECK (browser_daily_count >= 0),
  ADD COLUMN browser_daily_date date,
  ADD COLUMN browser_snapshot jsonb;

ALTER TABLE social_channels DROP CONSTRAINT IF EXISTS social_channels_status_check;
ALTER TABLE social_channels ADD CONSTRAINT social_channels_status_check
  CHECK (status IN ('aktif', 'nonaktif', 'perlu_sambung_ulang', 'pilih_halaman', 'perlu_verifikasi'));

ALTER TABLE social_channels DROP CONSTRAINT IF EXISTS social_channels_check;
ALTER TABLE social_channels ADD CONSTRAINT social_channels_check
  CHECK (
    connection_mode = 'browser_eksperimen'
    OR status = 'pilih_halaman'
    OR platform IN ('threads', 'tiktok')
    OR page_name IS NOT NULL
  );

GRANT UPDATE (
  connection_mode,
  browser_checkpoint_reason,
  browser_last_sync_at,
  browser_daily_count,
  browser_daily_date,
  browser_snapshot
) ON social_channels TO nacel_app;

CREATE TABLE social_browser_connect_codes (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  channel_id uuid NOT NULL,
  created_by uuid NOT NULL,
  code_hash text NOT NULL CHECK (char_length(code_hash) = 64),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES social_channels (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, created_by) REFERENCES workspace_members (workspace_id, user_id)
);

CREATE UNIQUE INDEX social_browser_connect_codes_hash_key
  ON social_browser_connect_codes (code_hash);

CREATE INDEX social_browser_connect_codes_channel_idx
  ON social_browser_connect_codes (workspace_id, channel_id, expires_at)
  WHERE consumed_at IS NULL;

ALTER TABLE social_browser_connect_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_browser_connect_codes FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON social_browser_connect_codes
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

CREATE POLICY gate_only ON social_browser_connect_codes
  USING (current_user = 'nacel_gate')
  WITH CHECK (current_user = 'nacel_gate');

GRANT SELECT, INSERT, UPDATE (consumed_at), DELETE ON social_browser_connect_codes TO nacel_app;
GRANT SELECT, UPDATE ON social_browser_connect_codes TO nacel_gate;

CREATE POLICY gate_read ON social_channels
  FOR SELECT USING (current_user = 'nacel_gate');
GRANT SELECT ON social_channels TO nacel_gate;

CREATE FUNCTION consume_social_browser_connect_code(p_code_hash text)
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

ALTER FUNCTION consume_social_browser_connect_code(text) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION consume_social_browser_connect_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consume_social_browser_connect_code(text) TO nacel_app;
