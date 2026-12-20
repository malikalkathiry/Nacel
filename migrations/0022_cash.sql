CREATE TABLE cash_accounts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  account_type text NOT NULL CHECK (account_type IN ('kas', 'bank', 'marketplace')),
  account_number_last4 text
    CHECK (account_number_last4 IS NULL OR account_number_last4 ~ '^[0-9A-Za-z]{2,8}$'),
  opening_balance_idr bigint NOT NULL DEFAULT 0 CHECK (opening_balance_idr >= 0),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX cash_accounts_name_key
  ON cash_accounts (workspace_id, lower(btrim(name)))
  WHERE archived_at IS NULL;

CREATE TABLE cash_categories (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  kind text NOT NULL CHECK (kind IN ('masuk', 'keluar')),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, id, kind),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX cash_categories_kind_name_key
  ON cash_categories (workspace_id, kind, lower(btrim(name)))
  WHERE archived_at IS NULL;

CREATE TABLE cash_transactions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  seq integer NOT NULL CHECK (seq > 0),
  number text NOT NULL,
  account_id uuid NOT NULL,
  category_id uuid,
  direction text NOT NULL CHECK (direction IN ('masuk', 'keluar')),
  trx_kind text NOT NULL CHECK (trx_kind IN (
    'pendapatan_lain', 'setoran_pemilik', 'pembayaran_pelanggan',
    'beban_lain', 'penarikan_pemilik', 'pembayaran_pemasok', 'impor_mutasi'
  )),
  amount_idr bigint NOT NULL CHECK (amount_idr > 0),
  trx_date date NOT NULL DEFAULT CURRENT_DATE,
  external_ref text CHECK (external_ref IS NULL OR char_length(btrim(external_ref)) BETWEEN 1 AND 120),
  description text NOT NULL CHECK (char_length(btrim(description)) BETWEEN 1 AND 300),
  status text NOT NULL DEFAULT 'terbit'
    CHECK (status IN ('draf', 'terbit', 'dicocokkan', 'dibatalkan')),
  matched_transaction_id uuid,
  sales_order_id uuid,
  purchase_order_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, seq),
  UNIQUE (workspace_id, id, account_id),
  FOREIGN KEY (workspace_id, account_id) REFERENCES cash_accounts (workspace_id, id),
  FOREIGN KEY (workspace_id, category_id, direction) REFERENCES cash_categories (workspace_id, id, kind),
  FOREIGN KEY (workspace_id, matched_transaction_id) REFERENCES cash_transactions (workspace_id, id),
  FOREIGN KEY (workspace_id, sales_order_id) REFERENCES sales_orders (workspace_id, id),
  FOREIGN KEY (workspace_id, purchase_order_id) REFERENCES purchase_orders (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id),
  CHECK (matched_transaction_id IS DISTINCT FROM id),
  CHECK (
    (status = 'dicocokkan' AND matched_transaction_id IS NOT NULL)
    OR (status <> 'dicocokkan' AND matched_transaction_id IS NULL)
  ),
  CHECK (
    (direction = 'masuk' AND trx_kind IN ('pendapatan_lain', 'setoran_pemilik', 'pembayaran_pelanggan', 'impor_mutasi'))
    OR (direction = 'keluar' AND trx_kind IN ('beban_lain', 'penarikan_pemilik', 'pembayaran_pemasok', 'impor_mutasi'))
  )
);
CREATE INDEX cash_transactions_account_order_idx
  ON cash_transactions (workspace_id, account_id, trx_date, seq, id);
CREATE INDEX cash_transactions_status_idx
  ON cash_transactions (workspace_id, status, trx_date DESC, seq DESC);

CREATE VIEW cash_account_balances WITH (security_invoker = true) AS
SELECT
  a.workspace_id,
  a.id AS account_id,
  a.opening_balance_idr,
  COALESCE(SUM(t.amount_idr) FILTER (WHERE t.status = 'terbit' AND t.direction = 'masuk'), 0)::bigint AS posted_in_idr,
  COALESCE(SUM(t.amount_idr) FILTER (WHERE t.status = 'terbit' AND t.direction = 'keluar'), 0)::bigint AS posted_out_idr,
  (
    a.opening_balance_idr
    + COALESCE(SUM(t.amount_idr) FILTER (WHERE t.status = 'terbit' AND t.direction = 'masuk'), 0)
    - COALESCE(SUM(t.amount_idr) FILTER (WHERE t.status = 'terbit' AND t.direction = 'keluar'), 0)
  )::bigint AS balance_idr,
  COUNT(t.id) FILTER (WHERE t.status = 'draf')::integer AS uncategorized_count
FROM cash_accounts a
LEFT JOIN cash_transactions t
  ON t.workspace_id = a.workspace_id AND t.account_id = a.id
GROUP BY a.workspace_id, a.id, a.opening_balance_idr;

ALTER TABLE cash_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_accounts
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE cash_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_categories
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE cash_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_transactions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_transactions
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON cash_accounts TO nacel_app;
GRANT UPDATE (name, account_number_last4, archived_at, version, updated_at) ON cash_accounts TO nacel_app;
GRANT SELECT, INSERT ON cash_categories TO nacel_app;
GRANT UPDATE (name, archived_at, version, updated_at) ON cash_categories TO nacel_app;
GRANT SELECT, INSERT ON cash_transactions TO nacel_app;
GRANT UPDATE (
  category_id, trx_kind, status, matched_transaction_id,
  sales_order_id, purchase_order_id, version, updated_at
) ON cash_transactions TO nacel_app;
GRANT SELECT ON cash_account_balances TO nacel_app;
