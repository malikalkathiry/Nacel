CREATE POLICY gate_read ON social_channels
  FOR SELECT USING (current_user = 'nacel_gate');
GRANT SELECT ON social_channels TO nacel_gate;

CREATE FUNCTION list_due_social_browser_channels(
  p_limit integer,
  p_min_interval_seconds integer DEFAULT 45
)
RETURNS TABLE (
  id uuid,
  workspace_id uuid,
  platform text,
  handle text,
  status text,
  browser_last_sync_at timestamptz,
  browser_daily_count integer,
  browser_daily_date date,
  version integer
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    c.id,
    c.workspace_id,
    c.platform,
    c.handle,
    c.status,
    c.browser_last_sync_at,
    c.browser_daily_count,
    c.browser_daily_date,
    c.version
  FROM social_channels c
  WHERE c.connection_mode = 'browser_eksperimen'
    AND c.status = 'aktif'
    AND (c.monitor_comments OR c.monitor_mentions OR c.monitor_weekly_insights)
    AND EXISTS (
      SELECT 1 FROM workspaces w
      WHERE w.id = c.workspace_id
        AND w.archived_at IS NULL
    )
    AND EXISTS (
      SELECT 1 FROM workspace_secrets s
      WHERE s.workspace_id = c.workspace_id
        AND s.kind = 'medsos_browser:' || c.id::text
    )
    AND (
      c.browser_last_sync_at IS NULL
      OR c.browser_last_sync_at <= now() - make_interval(secs => GREATEST(p_min_interval_seconds, 0))
    )
  ORDER BY COALESCE(c.browser_last_sync_at, 'epoch'::timestamptz) ASC, c.updated_at ASC
  LIMIT LEAST(GREATEST(p_limit, 1), 10);
$$;

ALTER FUNCTION list_due_social_browser_channels(integer, integer) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION list_due_social_browser_channels(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_due_social_browser_channels(integer, integer) TO nacel_worker;

CREATE FUNCTION get_social_browser_channel_for_worker(p_channel_id uuid)
RETURNS TABLE (
  id uuid,
  workspace_id uuid,
  platform text,
  handle text,
  status text,
  connection_mode text,
  browser_last_sync_at timestamptz,
  browser_daily_count integer,
  browser_daily_date date,
  version integer
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    c.id,
    c.workspace_id,
    c.platform,
    c.handle,
    c.status,
    c.connection_mode,
    c.browser_last_sync_at,
    c.browser_daily_count,
    c.browser_daily_date,
    c.version
  FROM social_channels c
  WHERE c.id = p_channel_id
    AND c.connection_mode = 'browser_eksperimen'
    AND EXISTS (
      SELECT 1 FROM workspaces w
      WHERE w.id = c.workspace_id
        AND w.archived_at IS NULL
    );
$$;

ALTER FUNCTION get_social_browser_channel_for_worker(uuid) OWNER TO nacel_gate;
REVOKE ALL ON FUNCTION get_social_browser_channel_for_worker(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_social_browser_channel_for_worker(uuid) TO nacel_worker;
