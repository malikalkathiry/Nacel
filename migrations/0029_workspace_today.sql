CREATE FUNCTION workspace_today() RETURNS date
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT COALESCE(
    (SELECT (now() AT TIME ZONE w.timezone)::date FROM workspaces w WHERE w.id = current_workspace_id()),
    (now() AT TIME ZONE 'Asia/Jakarta')::date
  )
$$;

GRANT EXECUTE ON FUNCTION workspace_today() TO nacel_app, nacel_worker, nacel_gate;

ALTER TABLE sales_orders ALTER COLUMN ordered_on SET DEFAULT workspace_today();
ALTER TABLE cash_transactions ALTER COLUMN trx_date SET DEFAULT workspace_today();
