ALTER TABLE posters
  ADD COLUMN revision_of uuid,
  ADD FOREIGN KEY (workspace_id, revision_of) REFERENCES posters (workspace_id, id);

CREATE INDEX posters_revision_of_idx
  ON posters (workspace_id, revision_of)
  WHERE revision_of IS NOT NULL;
