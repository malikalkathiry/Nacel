DROP FUNCTION IF EXISTS list_due_imap_connectors(integer, integer);
DROP FUNCTION IF EXISTS get_imap_connector_for_worker(uuid);
DROP FUNCTION IF EXISTS list_due_social_browser_channels(integer, integer);
DROP FUNCTION IF EXISTS get_social_browser_channel_for_worker(uuid);
DROP FUNCTION IF EXISTS consume_social_browser_connect_code(text);
DROP FUNCTION IF EXISTS consume_social_companion_connect_code(text);
DROP FUNCTION IF EXISTS resolve_social_companion_token(text);

DROP TABLE IF EXISTS social_companion_tokens;
DROP TABLE IF EXISTS social_browser_connect_codes;
DROP TABLE IF EXISTS workspace_connectors;

DROP POLICY IF EXISTS gate_read ON cash_accounts;
REVOKE SELECT ON cash_accounts FROM nacel_gate;
DROP POLICY IF EXISTS gate_read ON social_channels;
REVOKE SELECT ON social_channels FROM nacel_gate;

ALTER TABLE social_channels DROP CONSTRAINT IF EXISTS social_channels_check;
ALTER TABLE social_channels DROP CONSTRAINT IF EXISTS social_channels_status_check;

ALTER TABLE social_channels
  DROP COLUMN IF EXISTS connection_mode,
  DROP COLUMN IF EXISTS browser_checkpoint_reason,
  DROP COLUMN IF EXISTS browser_last_sync_at,
  DROP COLUMN IF EXISTS browser_daily_count,
  DROP COLUMN IF EXISTS browser_daily_date,
  DROP COLUMN IF EXISTS browser_snapshot,
  DROP COLUMN IF EXISTS companion_last_seen_at,
  DROP COLUMN IF EXISTS companion_status_reason;

ALTER TABLE social_channels ADD CONSTRAINT social_channels_status_check
  CHECK (status IN ('aktif', 'nonaktif', 'perlu_sambung_ulang', 'pilih_halaman'));

ALTER TABLE social_channels ADD CONSTRAINT social_channels_check
  CHECK (
    status = 'pilih_halaman'
    OR platform IN ('instagram', 'threads', 'tiktok')
    OR page_name IS NOT NULL
  );
