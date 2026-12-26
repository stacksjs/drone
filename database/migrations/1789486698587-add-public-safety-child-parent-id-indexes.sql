-- Composite (parent_id, id) indexes on public-safety child tables to avoid temp B-tree sorts during paginated scans and retirement.
CREATE INDEX IF NOT EXISTS "public_safety_retention_events_scope_id_id_idx" ON "public_safety_retention_events" ("scope_id", "id");
CREATE INDEX IF NOT EXISTS "public_safety_managed_artifact_events_artifact_id_id_idx" ON "public_safety_managed_artifact_events" ("artifact_id", "id");
CREATE INDEX IF NOT EXISTS "public_safety_managed_artifact_files_artifact_id_id_idx" ON "public_safety_managed_artifact_files" ("artifact_id", "id");
CREATE INDEX IF NOT EXISTS "public_safety_purge_events_purge_id_id_idx" ON "public_safety_purge_events" ("purge_id", "id");
CREATE INDEX IF NOT EXISTS "public_safety_purge_items_purge_id_id_idx" ON "public_safety_purge_items" ("purge_id", "id");
