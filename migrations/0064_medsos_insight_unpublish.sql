ALTER TABLE social_channel_metrics DROP CONSTRAINT social_channel_metrics_status_check;
ALTER TABLE social_channel_metrics ADD CONSTRAINT social_channel_metrics_status_check
  CHECK (status IN ('tersedia', 'menunggu_sinkron', 'butuh_addon', 'tidak_tersedia', 'gagal'));

CREATE OR REPLACE FUNCTION list_social_insight_workspaces()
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
        AND m.fetched_at > now() - CASE
          WHEN m.status IN ('gagal', 'menunggu_sinkron') THEN interval '3 hours'
          ELSE interval '20 hours'
        END
    )
$$;

ALTER TABLE social_post_targets DROP CONSTRAINT social_post_targets_status_check;
ALTER TABLE social_post_targets ADD CONSTRAINT social_post_targets_status_check
  CHECK (status IN ('menunggu', 'menerbitkan', 'terbit', 'gagal', 'ditarik'));
ALTER TABLE social_post_targets
  ADD COLUMN provider_post_id text
    CHECK (provider_post_id IS NULL OR char_length(btrim(provider_post_id)) BETWEEN 1 AND 200);
GRANT UPDATE (provider_post_id) ON social_post_targets TO nacel_app;

GRANT DELETE ON social_channels TO nacel_app;
