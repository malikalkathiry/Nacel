ALTER TABLE social_channels
  ADD COLUMN external_account_id text CHECK (external_account_id IS NULL OR char_length(btrim(external_account_id)) BETWEEN 1 AND 128),
  ADD COLUMN external_page_id text CHECK (external_page_id IS NULL OR char_length(btrim(external_page_id)) BETWEEN 1 AND 128),
  ADD COLUMN available_pages jsonb,
  ADD COLUMN token_expires_at timestamptz,
  ADD COLUMN oauth_connected_at timestamptz,
  ADD COLUMN oauth_scopes text CHECK (oauth_scopes IS NULL OR char_length(btrim(oauth_scopes)) <= 500);

GRANT UPDATE (
  handle,
  external_account_id,
  external_page_id,
  available_pages,
  token_expires_at,
  oauth_connected_at,
  oauth_scopes
) ON social_channels TO nacel_app;

CREATE TABLE social_oauth_states (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  user_id uuid NOT NULL,
  session_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('facebook', 'instagram', 'threads', 'tiktok')),
  channel_id uuid,
  state_hash text NOT NULL CHECK (char_length(state_hash) = 64),
  verifier_ciphertext bytea,
  verifier_nonce bytea,
  verifier_key_version integer,
  code_hash text CHECK (code_hash IS NULL OR char_length(code_hash) = 64),
  redirect_uri text NOT NULL CHECK (char_length(btrim(redirect_uri)) BETWEEN 1 AND 500),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_members (workspace_id, user_id),
  FOREIGN KEY (workspace_id, channel_id) REFERENCES social_channels (workspace_id, id)
);

CREATE UNIQUE INDEX social_oauth_states_state_hash_key
  ON social_oauth_states (workspace_id, state_hash);

CREATE UNIQUE INDEX social_oauth_states_code_hash_key
  ON social_oauth_states (workspace_id, platform, code_hash)
  WHERE code_hash IS NOT NULL;

ALTER TABLE social_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_oauth_states FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON social_oauth_states
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT, DELETE ON social_oauth_states TO nacel_app;
GRANT UPDATE (consumed_at, code_hash, verifier_ciphertext, verifier_nonce, verifier_key_version) ON social_oauth_states TO nacel_app;
