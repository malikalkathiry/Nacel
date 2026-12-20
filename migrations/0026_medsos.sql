CREATE TABLE social_channels (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  platform text NOT NULL CHECK (platform IN ('facebook', 'instagram', 'threads', 'tiktok')),
  display_name text NOT NULL CHECK (char_length(btrim(display_name)) BETWEEN 1 AND 80),
  handle text NOT NULL CHECK (char_length(btrim(handle)) BETWEEN 1 AND 120),
  page_name text CHECK (page_name IS NULL OR char_length(btrim(page_name)) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'aktif'
    CHECK (status IN ('aktif', 'nonaktif', 'perlu_sambung_ulang', 'pilih_halaman')),
  note text CHECK (note IS NULL OR char_length(btrim(note)) <= 300),
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (status = 'pilih_halaman' OR platform IN ('threads', 'tiktok') OR page_name IS NOT NULL)
);

CREATE UNIQUE INDEX social_channels_platform_handle_key
  ON social_channels (workspace_id, platform, lower(btrim(handle)));

CREATE TABLE social_posts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  caption text NOT NULL CHECK (char_length(btrim(caption)) BETWEEN 1 AND 2200),
  poster_id uuid,
  scheduled_at timestamptz,
  status text NOT NULL DEFAULT 'draf'
    CHECK (status IN ('draf', 'terjadwal', 'terbit', 'gagal', 'kedaluwarsa', 'dibatalkan')),
  error_reason text CHECK (error_reason IS NULL OR char_length(btrim(error_reason)) <= 300),
  approved_by uuid,
  approved_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, poster_id) REFERENCES posters (workspace_id, id),
  FOREIGN KEY (workspace_id, approved_by) REFERENCES workspace_members (workspace_id, user_id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (status <> 'terjadwal' OR scheduled_at IS NOT NULL)
);

CREATE INDEX social_posts_schedule_idx
  ON social_posts (workspace_id, status, scheduled_at);

CREATE INDEX social_posts_created_idx
  ON social_posts (workspace_id, created_at DESC);

CREATE TABLE social_post_targets (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  post_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, post_id, channel_id),
  FOREIGN KEY (workspace_id, post_id) REFERENCES social_posts (workspace_id, id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES social_channels (workspace_id, id)
);

ALTER TABLE social_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_channels FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON social_channels
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE social_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_posts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON social_posts
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE social_post_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_post_targets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON social_post_targets
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON social_channels TO nacel_app;
GRANT UPDATE (display_name, page_name, status, note, version, updated_at)
  ON social_channels TO nacel_app;

GRANT SELECT, INSERT ON social_posts TO nacel_app;
GRANT UPDATE (title, caption, poster_id, scheduled_at, status, error_reason, approved_by, approved_at, version, updated_at)
  ON social_posts TO nacel_app;

GRANT SELECT, INSERT, DELETE ON social_post_targets TO nacel_app;
