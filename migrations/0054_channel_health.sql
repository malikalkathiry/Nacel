CREATE POLICY gate_read ON social_channels
  FOR SELECT
  USING (current_user = 'nacel_gate');

GRANT SELECT (workspace_id, status, oauth_scopes) ON social_channels TO nacel_gate;

CREATE FUNCTION list_social_channel_health_workspaces()
RETURNS TABLE (workspace_id uuid)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT c.workspace_id
  FROM social_channels c
  WHERE c.status = 'aktif' AND c.oauth_scopes IN ('composio_managed', 'zernio_managed')
$$;

REVOKE ALL ON FUNCTION list_social_channel_health_workspaces() FROM PUBLIC;
ALTER FUNCTION list_social_channel_health_workspaces() OWNER TO nacel_gate;
GRANT EXECUTE ON FUNCTION list_social_channel_health_workspaces() TO nacel_worker;

ALTER TABLE social_channels NO FORCE ROW LEVEL SECURITY;

UPDATE social_channels
SET status = 'perlu_sambung_ulang',
    note = 'Sambungan lama sudah dihapus dan belum pernah terhubung ke akun; sambungkan lewat Koneksi.',
    version = version + 1,
    updated_at = now()
WHERE status = 'nonaktif'
  AND external_account_id IS NULL
  AND external_page_id IS NULL
  AND oauth_connected_at IS NULL;

ALTER TABLE social_channels FORCE ROW LEVEL SECURITY;
