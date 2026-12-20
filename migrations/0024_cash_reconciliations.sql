CREATE TABLE cash_reconciliations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  account_id uuid NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end >= period_start),
  statement_ending_balance_idr bigint NOT NULL,
  book_ending_balance_idr bigint,
  status text NOT NULL DEFAULT 'draf' CHECK (status IN ('draf', 'selesai', 'dibatalkan')),
  completed_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_by_type text CHECK (created_by_type IN ('user', 'agent', 'system')),
  created_by_id uuid,
  created_by_proposal_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, id, account_id),
  FOREIGN KEY (workspace_id, account_id) REFERENCES cash_accounts (workspace_id, id),
  FOREIGN KEY (workspace_id, created_by_proposal_id) REFERENCES proposals (workspace_id, id)
);
CREATE UNIQUE INDEX cash_reconciliations_open_account_key
  ON cash_reconciliations (workspace_id, account_id)
  WHERE status = 'draf';

CREATE TABLE cash_reconciliation_items (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  reconciliation_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  account_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, reconciliation_id, transaction_id),
  FOREIGN KEY (workspace_id, reconciliation_id, account_id)
    REFERENCES cash_reconciliations (workspace_id, id, account_id),
  FOREIGN KEY (workspace_id, transaction_id, account_id)
    REFERENCES cash_transactions (workspace_id, id, account_id)
);

ALTER TABLE cash_transactions
  ADD COLUMN reconciliation_id uuid,
  ADD COLUMN reconciled_at timestamptz,
  ADD FOREIGN KEY (workspace_id, reconciliation_id, account_id)
    REFERENCES cash_reconciliations (workspace_id, id, account_id),
  ADD CONSTRAINT cash_transactions_reconciled_terbit_check
    CHECK (reconciliation_id IS NULL OR status = 'terbit');

ALTER TABLE cash_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_reconciliations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_reconciliations
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

ALTER TABLE cash_reconciliation_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_reconciliation_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_reconciliation_items
  USING (workspace_id = (SELECT current_workspace_id()))
  WITH CHECK (workspace_id = (SELECT current_workspace_id()));

GRANT SELECT, INSERT ON cash_reconciliations TO nacel_app;
GRANT UPDATE (
  status, book_ending_balance_idr, completed_at, version, updated_at
) ON cash_reconciliations TO nacel_app;
GRANT SELECT, INSERT, DELETE ON cash_reconciliation_items TO nacel_app;
GRANT UPDATE (reconciliation_id, reconciled_at) ON cash_transactions TO nacel_app;
