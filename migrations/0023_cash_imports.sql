CREATE TABLE cash_import_batches (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  account_id uuid NOT NULL,
  file_name text NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 200),
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'draf' CHECK (status IN ('draf', 'selesai', 'dibatalkan')),
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  valid_rows integer NOT NULL DEFAULT 0 CHECK (valid_rows >= 0),
  skipped_rows integer NOT NULL DEFAULT 0 CHECK (skipped_rows >= 0),
  error_rows integer NOT NULL DEFAULT 0 CHECK (error_rows >= 0),
  imported_count integer NOT NULL DEFAULT 0 CHECK (imported_count >= 0),
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, account_id) REFERENCES cash_accounts (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX cash_import_batches_file_sha256_key
  ON cash_import_batches (workspace_id, account_id, file_sha256)
  WHERE status <> 'dibatalkan';

CREATE TABLE cash_import_rows (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  batch_id uuid NOT NULL,
  row_no integer NOT NULL CHECK (row_no > 0),
  trx_date date,
  direction text CHECK (direction IS NULL OR direction IN ('masuk', 'keluar')),
  amount_idr bigint CHECK (amount_idr IS NULL OR amount_idr > 0),
  external_ref text,
  description text,
  dedup_key text CHECK (dedup_key IS NULL OR dedup_key ~ '^[0-9a-f]{64}$'),
  row_status text NOT NULL CHECK (row_status IN ('siap', 'duplikat', 'galat', 'diimpor')),
  error_reason text,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, batch_id) REFERENCES cash_import_batches (workspace_id, id),
  UNIQUE (workspace_id, batch_id, row_no)
);
CREATE INDEX cash_import_rows_batch_idx ON cash_import_rows (workspace_id, batch_id);

ALTER TABLE cash_transactions
  ADD COLUMN import_batch_id uuid,
  ADD COLUMN dedup_key text CHECK (dedup_key IS NULL OR dedup_key ~ '^[0-9a-f]{64}$'),
  ADD FOREIGN KEY (workspace_id, import_batch_id) REFERENCES cash_import_batches (workspace_id, id);
CREATE UNIQUE INDEX cash_transactions_dedup_key
  ON cash_transactions (workspace_id, account_id, dedup_key)
  WHERE dedup_key IS NOT NULL AND status <> 'dibatalkan';

ALTER TABLE cash_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_import_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_import_batches
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE cash_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_import_rows
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON cash_import_batches, cash_import_rows TO nacel_app;
GRANT UPDATE (
  status, valid_rows, skipped_rows, error_rows, imported_count, version, updated_at
) ON cash_import_batches TO nacel_app;
GRANT UPDATE (row_status, error_reason) ON cash_import_rows TO nacel_app;
