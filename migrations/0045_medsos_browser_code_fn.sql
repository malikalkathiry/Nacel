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
