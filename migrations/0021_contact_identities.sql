CREATE TABLE contact_identities (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  contact_id uuid NOT NULL,
  channel text NOT NULL
    CHECK (channel IN ('shopee', 'tokopedia', 'tiktok_shop', 'whatsapp', 'toko', 'lainnya')),
  handle text NOT NULL
    CHECK (char_length(btrim(handle)) BETWEEN 1 AND 120 AND handle = lower(btrim(handle))),
  verified boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX contact_identities_channel_handle_key
  ON contact_identities (workspace_id, channel, lower(handle));
CREATE INDEX contact_identities_contact_idx
  ON contact_identities (workspace_id, contact_id);

ALTER TABLE contact_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_identities FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON contact_identities
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT, DELETE ON contact_identities TO nacel_app;
GRANT UPDATE (version, updated_at) ON contact_identities TO nacel_app;
