CREATE TABLE sales_import_batches (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  channel text NOT NULL CHECK (channel IN ('shopee', 'tokopedia', 'tiktok_shop', 'lainnya')),
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'draf' CHECK (status IN ('draf', 'selesai', 'dibatalkan')),
  commit_mode text CHECK (commit_mode IN ('menunggu', 'terkirim_potong_stok')),
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  valid_rows integer NOT NULL DEFAULT 0 CHECK (valid_rows >= 0),
  skipped_rows integer NOT NULL DEFAULT 0 CHECK (skipped_rows >= 0),
  error_rows integer NOT NULL DEFAULT 0 CHECK (error_rows >= 0),
  imported_orders integer NOT NULL DEFAULT 0 CHECK (imported_orders >= 0),
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX sales_import_batches_file_sha256_key
  ON sales_import_batches (workspace_id, channel, file_sha256)
  WHERE status <> 'dibatalkan';

CREATE TABLE sales_import_rows (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  batch_id uuid NOT NULL,
  row_no integer NOT NULL CHECK (row_no > 0),
  external_ref text,
  ordered_on date,
  buyer_name text,
  buyer_phone text,
  buyer_handle text,
  buyer_censored boolean NOT NULL DEFAULT false,
  sku_raw text,
  product_name_raw text,
  product_id uuid,
  qty numeric(14, 3),
  unit_price_idr bigint,
  row_status text NOT NULL CHECK (row_status IN ('siap', 'duplikat', 'galat', 'diimpor')),
  error_reason text,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, batch_id) REFERENCES sales_import_batches (workspace_id, id),
  FOREIGN KEY (workspace_id, product_id) REFERENCES products (workspace_id, id),
  UNIQUE (workspace_id, batch_id, row_no),
  CHECK (
    row_status = 'galat'
    OR (external_ref IS NOT NULL AND char_length(btrim(external_ref)) BETWEEN 1 AND 120)
  )
);
CREATE INDEX sales_import_rows_batch_idx ON sales_import_rows (workspace_id, batch_id);

ALTER TABLE sales_orders
  ADD COLUMN import_batch_id uuid,
  ADD FOREIGN KEY (workspace_id, import_batch_id) REFERENCES sales_import_batches (workspace_id, id);

ALTER TABLE sales_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_import_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_import_batches
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE sales_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_import_rows
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON sales_import_batches, sales_import_rows TO nacel_app;
GRANT UPDATE (status, commit_mode, valid_rows, skipped_rows, error_rows, imported_orders, version, updated_at)
  ON sales_import_batches TO nacel_app;
GRANT UPDATE (row_status, error_reason) ON sales_import_rows TO nacel_app;
