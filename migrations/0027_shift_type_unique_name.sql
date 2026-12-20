UPDATE shift_types t
SET name = left(btrim(t.name), 51) || ' ' || left(t.id::text, 8)
FROM (
  SELECT workspace_id, id,
    row_number() OVER (PARTITION BY workspace_id, lower(btrim(name)) ORDER BY created_at, id) AS rn
  FROM shift_types
  WHERE archived_at IS NULL
) d
WHERE t.workspace_id = d.workspace_id AND t.id = d.id AND d.rn > 1;

CREATE UNIQUE INDEX shift_types_active_name_key
  ON shift_types (workspace_id, lower(btrim(name)))
  WHERE archived_at IS NULL;
