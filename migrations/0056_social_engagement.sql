CREATE TABLE social_post_metrics (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  post_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  metric_date date NOT NULL,
  likes bigint CHECK (likes IS NULL OR likes >= 0),
  comments bigint CHECK (comments IS NULL OR comments >= 0),
  shares bigint CHECK (shares IS NULL OR shares >= 0),
  views bigint CHECK (views IS NULL OR views >= 0),
  reach bigint CHECK (reach IS NULL OR reach >= 0),
  source text NOT NULL CHECK (source IN ('zernio', 'composio')),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, post_id, channel_id, metric_date),
  FOREIGN KEY (workspace_id, post_id, channel_id)
    REFERENCES social_post_targets (workspace_id, post_id, channel_id) ON DELETE CASCADE
);

CREATE TABLE social_channel_metrics (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  channel_id uuid NOT NULL,
  metric_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('tersedia', 'tidak_tersedia', 'gagal')),
  reason text CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 1 AND 300),
  followers bigint CHECK (followers IS NULL OR followers >= 0),
  source text NOT NULL CHECK (source IN ('zernio', 'composio')),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, channel_id, metric_date),
  FOREIGN KEY (workspace_id, channel_id)
    REFERENCES social_channels (workspace_id, id) ON DELETE CASCADE
);

ALTER TABLE social_post_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_post_metrics FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON social_post_metrics
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE social_channel_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_channel_metrics FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON social_channel_metrics
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON social_post_metrics TO nacel_app;
GRANT UPDATE (likes, comments, shares, views, reach, source, fetched_at)
  ON social_post_metrics TO nacel_app;

GRANT SELECT, INSERT ON social_channel_metrics TO nacel_app;
GRANT UPDATE (status, reason, followers, source, fetched_at)
  ON social_channel_metrics TO nacel_app;

CREATE POLICY gate_read ON social_channel_metrics
  FOR SELECT
  USING (current_user = 'nacel_gate');

GRANT SELECT (workspace_id, channel_id, status, fetched_at) ON social_channel_metrics TO nacel_gate;
GRANT SELECT (id, monitor_weekly_insights) ON social_channels TO nacel_gate;

CREATE FUNCTION list_social_insight_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT c.workspace_id
  FROM social_channels c
  WHERE c.status = 'aktif'
    AND c.monitor_weekly_insights
    AND c.oauth_scopes IN ('composio_managed', 'zernio_managed')
    AND NOT EXISTS (
      SELECT 1
      FROM social_channel_metrics m
      WHERE m.workspace_id = c.workspace_id
        AND m.channel_id = c.id
        AND m.fetched_at > now() - CASE WHEN m.status = 'gagal' THEN interval '3 hours' ELSE interval '20 hours' END
    )
$$;

REVOKE ALL ON FUNCTION list_social_insight_workspaces() FROM PUBLIC;
ALTER FUNCTION list_social_insight_workspaces() OWNER TO nacel_gate;
GRANT EXECUTE ON FUNCTION list_social_insight_workspaces() TO nacel_worker;
