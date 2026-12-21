ALTER TABLE social_channels DROP CONSTRAINT IF EXISTS social_channels_check;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'social_channels'
      AND column_name = 'connection_mode'
  ) THEN
    ALTER TABLE social_channels ADD CONSTRAINT social_channels_check
      CHECK (
        connection_mode = 'browser_eksperimen'
        OR status = 'pilih_halaman'
        OR platform IN ('instagram', 'threads', 'tiktok')
        OR page_name IS NOT NULL
      );
  ELSE
    ALTER TABLE social_channels ADD CONSTRAINT social_channels_check
      CHECK (
        status = 'pilih_halaman'
        OR platform IN ('instagram', 'threads', 'tiktok')
        OR page_name IS NOT NULL
      );
  END IF;
END
$$;
