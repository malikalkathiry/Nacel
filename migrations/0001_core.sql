CREATE FUNCTION current_workspace_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v::uuid
  END
  FROM (SELECT NULLIF(pg_catalog.current_setting('app.workspace_id', true), '') AS v) AS setting
$$;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  email_verified boolean NOT NULL DEFAULT false,
  name text,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL,
  category text,
  timezone text NOT NULL DEFAULT 'Asia/Jakarta',
  currency text NOT NULL DEFAULT 'IDR',
  locale text NOT NULL DEFAULT 'id-ID',
  is_demo boolean NOT NULL DEFAULT false,
  agent_paused boolean NOT NULL DEFAULT false,
  agent_paused_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX workspaces_slug_key ON workspaces (lower(slug));

CREATE TABLE workspace_members (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  user_id uuid NOT NULL REFERENCES users (id),
  role text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON workspace_members (user_id);

CREATE TABLE organizations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  name text NOT NULL,
  industry text,
  website text,
  notes text,
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE contacts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  name text NOT NULL,
  business_name text,
  phone_e164 text,
  email text,
  source text,
  notes text,
  organization_id uuid,
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, organization_id) REFERENCES organizations (workspace_id, id)
);
CREATE INDEX contacts_name_idx ON contacts (workspace_id, name);

CREATE TABLE products (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  sku text,
  name text NOT NULL,
  unit text NOT NULL DEFAULT 'pcs',
  min_stock numeric(14, 3) NOT NULL DEFAULT 0,
  reorder_qty numeric(14, 3) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif', 'nonaktif')),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id)
);
CREATE UNIQUE INDEX products_sku_key ON products (workspace_id, sku) WHERE sku IS NOT NULL;

CREATE TABLE stock_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  product_id uuid NOT NULL,
  qty_delta numeric(14, 3) NOT NULL CHECK (qty_delta <> 0),
  reason text NOT NULL CHECK (reason IN ('penerimaan', 'penyesuaian', 'penjualan', 'retur', 'rusak')),
  source_key text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, product_id) REFERENCES products (workspace_id, id)
);
CREATE INDEX stock_movements_product_idx ON stock_movements (workspace_id, product_id);
CREATE UNIQUE INDEX stock_movements_source_key ON stock_movements (workspace_id, source_key) WHERE source_key IS NOT NULL;

CREATE VIEW stock_levels WITH (security_invoker = true) AS
SELECT workspace_id, product_id, SUM(qty_delta) AS quantity_on_hand
FROM stock_movements
GROUP BY workspace_id, product_id;

CREATE TABLE audit_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  seq bigint NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
  actor_id uuid,
  event_type text NOT NULL,
  entity_type text,
  entity_id uuid,
  proposal_id uuid,
  before jsonb,
  after jsonb,
  prev_hash text,
  hash text NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, seq)
);

CREATE TABLE audit_chain_heads (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces (id),
  last_seq bigint NOT NULL,
  last_hash text NOT NULL
);

ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;
CREATE POLICY workspaces_select ON workspaces FOR SELECT
  USING (id = (SELECT current_workspace_id()) OR current_user = 'nacel_gate');
CREATE POLICY workspaces_insert ON workspaces FOR INSERT
  WITH CHECK (current_user = 'nacel_gate');
CREATE POLICY workspaces_update ON workspaces FOR UPDATE
  USING (id = (SELECT current_workspace_id()))
  WITH CHECK (id = (SELECT current_workspace_id()));

ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_members FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_members_select ON workspace_members FOR SELECT
  USING (workspace_id = (SELECT current_workspace_id()) OR current_user = 'nacel_gate');
CREATE POLICY workspace_members_insert ON workspace_members FOR INSERT
  WITH CHECK (current_user = 'nacel_gate');

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON contacts
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_movements_select ON stock_movements FOR SELECT
  USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY stock_movements_insert ON stock_movements FOR INSERT
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_events_select ON audit_events FOR SELECT
  USING (workspace_id = (SELECT current_workspace_id()));
CREATE POLICY audit_events_insert ON audit_events FOR INSERT
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE audit_chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_chain_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_chain_heads
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

CREATE FUNCTION create_workspace_for_user(
  p_user_id uuid, p_name text, p_slug text, p_category text, p_is_demo boolean
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_id uuid := gen_random_uuid();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'pengguna tidak ditemukan' USING ERRCODE = '23503';
  END IF;
  INSERT INTO workspaces (id, name, slug, category, is_demo)
  VALUES (v_id, p_name, p_slug, p_category, COALESCE(p_is_demo, false));
  INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (v_id, p_user_id, 'owner');
  RETURN v_id;
END
$$;

CREATE FUNCTION is_workspace_member(p_user_id uuid, p_workspace_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM workspace_members WHERE workspace_id = p_workspace_id AND user_id = p_user_id
  )
$$;

CREATE FUNCTION resolve_user_workspaces(p_user_id uuid)
RETURNS TABLE (workspace_id uuid, name text, slug text, role text, is_demo boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT w.id, w.name, w.slug, m.role, w.is_demo
  FROM workspace_members m
  JOIN workspaces w ON w.id = m.workspace_id
  WHERE m.user_id = p_user_id AND w.archived_at IS NULL
  ORDER BY w.created_at
$$;

GRANT SELECT ON users TO nacel_gate;
GRANT SELECT, INSERT ON workspaces, workspace_members TO nacel_gate;

ALTER FUNCTION create_workspace_for_user(uuid, text, text, text, boolean) OWNER TO nacel_gate;
ALTER FUNCTION is_workspace_member(uuid, uuid) OWNER TO nacel_gate;
ALTER FUNCTION resolve_user_workspaces(uuid) OWNER TO nacel_gate;

REVOKE ALL ON FUNCTION create_workspace_for_user(uuid, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION is_workspace_member(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_user_workspaces(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_workspace_for_user(uuid, text, text, text, boolean) TO nacel_app;
GRANT EXECUTE ON FUNCTION is_workspace_member(uuid, uuid) TO nacel_app;
GRANT EXECUTE ON FUNCTION resolve_user_workspaces(uuid) TO nacel_app;
GRANT EXECUTE ON FUNCTION current_workspace_id() TO nacel_app, nacel_gate;

GRANT SELECT, INSERT ON users TO nacel_app;
GRANT UPDATE (name, email_verified) ON users TO nacel_app;
GRANT SELECT ON workspaces, workspace_members TO nacel_app;
GRANT UPDATE (name, category, timezone, currency, locale, agent_paused, agent_paused_at, archived_at)
  ON workspaces TO nacel_app;
GRANT SELECT, INSERT, UPDATE ON organizations, contacts, products TO nacel_app;
GRANT SELECT, INSERT ON stock_movements TO nacel_app;
GRANT SELECT ON stock_levels TO nacel_app;
GRANT SELECT, INSERT ON audit_events TO nacel_app;
GRANT SELECT, INSERT, UPDATE ON audit_chain_heads TO nacel_app;
