CREATE TABLE crm_activities (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  contact_id uuid,
  lead_id uuid,
  deal_id uuid,
  kind text NOT NULL CHECK (kind IN ('catatan', 'panggilan', 'tahap', 'status', 'tugas')),
  direction text CHECK (direction IN ('masuk', 'keluar')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, lead_id) REFERENCES leads (workspace_id, id),
  FOREIGN KEY (workspace_id, deal_id) REFERENCES deals (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (num_nonnulls(contact_id, lead_id, deal_id) = 1),
  CHECK (direction IS NULL OR kind = 'panggilan')
);
CREATE INDEX crm_activities_contact_idx ON crm_activities (workspace_id, contact_id, occurred_at DESC) WHERE contact_id IS NOT NULL;
CREATE INDEX crm_activities_lead_idx ON crm_activities (workspace_id, lead_id, occurred_at DESC) WHERE lead_id IS NOT NULL;
CREATE INDEX crm_activities_deal_idx ON crm_activities (workspace_id, deal_id, occurred_at DESC) WHERE deal_id IS NOT NULL;

CREATE TABLE crm_tasks (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  notes text CHECK (notes IS NULL OR char_length(notes) BETWEEN 1 AND 1000),
  due_date date,
  priority text NOT NULL DEFAULT 'sedang' CHECK (priority IN ('rendah', 'sedang', 'tinggi')),
  status text NOT NULL DEFAULT 'terbuka' CHECK (status IN ('terbuka', 'selesai', 'dibatalkan')),
  completed_at timestamptz,
  contact_id uuid,
  lead_id uuid,
  deal_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, lead_id) REFERENCES leads (workspace_id, id),
  FOREIGN KEY (workspace_id, deal_id) REFERENCES deals (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (num_nonnulls(contact_id, lead_id, deal_id) <= 1),
  CHECK ((status = 'selesai') = (completed_at IS NOT NULL))
);
CREATE INDEX crm_tasks_open_idx ON crm_tasks (workspace_id, due_date NULLS LAST, created_at) WHERE status = 'terbuka';
CREATE INDEX crm_tasks_contact_idx ON crm_tasks (workspace_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX crm_tasks_lead_idx ON crm_tasks (workspace_id, lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX crm_tasks_deal_idx ON crm_tasks (workspace_id, deal_id) WHERE deal_id IS NOT NULL;

CREATE TABLE crm_tags (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX crm_tags_name_key ON crm_tags (workspace_id, lower(name));

CREATE TABLE crm_tag_links (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  tag_id uuid NOT NULL,
  contact_id uuid,
  lead_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, tag_id) REFERENCES crm_tags (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, lead_id) REFERENCES leads (workspace_id, id),
  CHECK (num_nonnulls(contact_id, lead_id) = 1)
);
CREATE UNIQUE INDEX crm_tag_links_contact_key ON crm_tag_links (workspace_id, tag_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE UNIQUE INDEX crm_tag_links_lead_key ON crm_tag_links (workspace_id, tag_id, lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX crm_tag_links_contact_idx ON crm_tag_links (workspace_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX crm_tag_links_lead_idx ON crm_tag_links (workspace_id, lead_id) WHERE lead_id IS NOT NULL;

CREATE TABLE crm_conversations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  channel text NOT NULL CHECK (channel IN (
    'shopee', 'tokopedia', 'tiktok_shop', 'toko', 'lainnya',
    'whatsapp', 'telepon', 'email', 'instagram', 'facebook', 'threads', 'tiktok'
  )),
  peer text NOT NULL CHECK (char_length(peer) BETWEEN 1 AND 200 AND peer = btrim(peer)),
  peer_name text CHECK (peer_name IS NULL OR char_length(peer_name) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'terbuka' CHECK (status IN ('terbuka', 'selesai')),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  last_direction text NOT NULL CHECK (last_direction IN ('masuk', 'keluar')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, channel, peer)
);
CREATE INDEX crm_conversations_list_idx ON crm_conversations (workspace_id, status, last_message_at DESC);

CREATE TABLE crm_messages (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  conversation_id uuid NOT NULL,
  channel text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('masuk', 'keluar')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  source text NOT NULL CHECK (source IN ('webhook', 'manual', 'kirim')),
  external_id text CHECK (external_id IS NULL OR char_length(external_id) BETWEEN 1 AND 200),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES crm_conversations (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (source <> 'webhook' OR external_id IS NOT NULL)
);
CREATE UNIQUE INDEX crm_messages_external_key ON crm_messages (workspace_id, channel, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX crm_messages_conversation_idx ON crm_messages (workspace_id, conversation_id, occurred_at DESC);

ALTER TABLE crm_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_activities FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_tags FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_tag_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_tag_links FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_conversations FORCE ROW LEVEL SECURITY;
ALTER TABLE crm_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_messages FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON crm_activities
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON crm_tasks
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON crm_tags
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON crm_tag_links
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON crm_conversations
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY tenant_isolation ON crm_messages
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON crm_activities TO nacel_app;
GRANT SELECT, INSERT ON crm_messages TO nacel_app;
GRANT SELECT, INSERT, DELETE ON crm_tags TO nacel_app;
GRANT SELECT, INSERT, DELETE ON crm_tag_links TO nacel_app;
GRANT SELECT, INSERT ON crm_tasks TO nacel_app;
GRANT UPDATE (title, notes, due_date, priority, status, completed_at, version, updated_at) ON crm_tasks TO nacel_app;
GRANT SELECT, INSERT ON crm_conversations TO nacel_app;
GRANT UPDATE (peer_name, status, last_message_at, last_direction, version, updated_at) ON crm_conversations TO nacel_app;
