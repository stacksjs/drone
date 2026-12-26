-- Add RESTRICT foreign keys on public_safety_incident_members.granted_by and revoked_by.
PRAGMA foreign_keys=OFF;
BEGIN;
CREATE TABLE "_tmp_public_safety_incident_members" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "incident_id" INTEGER not null REFERENCES "public_safety_incidents"("id") ON DELETE RESTRICT,
  "user_id" INTEGER not null REFERENCES "users"("id") ON DELETE RESTRICT,
  "role" TEXT CHECK ("role" IN ('coordinator', 'pilot', 'observer', 'reviewer', 'evidence-custodian')) not null,
  "active" INTEGER not null default 1,
  "version" INTEGER not null default 1,
  "granted_by" INTEGER not null REFERENCES "users"("id") ON DELETE RESTRICT,
  "revoked_by" INTEGER REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" TEXT not null default CURRENT_TIMESTAMP,
  "updated_at" TEXT
);
INSERT INTO "_tmp_public_safety_incident_members" ("id", "incident_id", "user_id", "role", "active", "version", "granted_by", "revoked_by", "created_at", "updated_at")
SELECT "id", "incident_id", "user_id", "role", "active", "version", "granted_by", "revoked_by", "created_at", "updated_at" FROM "public_safety_incident_members";
DROP TABLE "public_safety_incident_members";
ALTER TABLE "_tmp_public_safety_incident_members" RENAME TO "public_safety_incident_members";
CREATE UNIQUE INDEX IF NOT EXISTS "public_safety_incident_members_public_safety_incident_m_19xt78z" ON "public_safety_incident_members" ("incident_id", "user_id");
PRAGMA foreign_key_check;
COMMIT;
PRAGMA foreign_keys=ON;
