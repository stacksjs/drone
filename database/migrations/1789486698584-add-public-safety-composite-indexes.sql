-- Composite indexes for public-safety purge polling, item selection, audit history, review deletion and source cleanup.
CREATE INDEX IF NOT EXISTS "public_safety_purges_next_eligible_id_idx" ON "public_safety_purges" ("next_eligible_at_iso", "id");
CREATE INDEX IF NOT EXISTS "public_safety_purge_items_purge_kind_state_ordinal_idx" ON "public_safety_purge_items" ("purge_id", "kind", "state", "ordinal");
CREATE INDEX IF NOT EXISTS "public_safety_audits_incident_action_sequence_idx" ON "public_safety_audits" ("incident_id", "action", "sequence");
CREATE INDEX IF NOT EXISTS "public_safety_reviews_previous_review_id_idx" ON "public_safety_reviews" ("previous_review_id");
CREATE INDEX IF NOT EXISTS "public_safety_managed_artifacts_source_id_idx" ON "public_safety_managed_artifacts" ("source_id");
