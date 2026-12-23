-- Closes two duplicate-label gaps in pledge_item_types that the existing
-- exact-case unique index (userId, label) cannot guarantee under concurrent
-- requests.
--
-- Gap 1 — same user, same label (different case):
--   Two simultaneous requests (e.g. a POST and an import commit chunk) can
--   each pass the app-level case-insensitive duplicate check and then both
--   reach the INSERT. The existing index only catches exact-case duplicates,
--   so "Ring" and "ring" for the same shop can both be created. A partial
--   unique index on (userId, lower(label)) closes this.
--
-- Gap 2 — custom type shadowing a system default:
--   Because the unique index treats NULL userId as DISTINCT from every other,
--   ("user1", "Ring") and (NULL, "Ring") do not conflict. The app-level POST
--   check prevents new shadows, but it is check-then-act and can be bypassed
--   by a concurrent request. Five such rows already exist in production from
--   a one-off import and are left in place — the trigger below only fires on
--   future inserts and updates.
--
-- Neither change drops the existing (userId, label) index, which Prisma
-- knows about. The new partial indexes are supplemental and not representable
-- in schema.prisma (Prisma does not support partial or expression indexes),
-- so they live here only. If you ever run prisma migrate dev on a fresh copy
-- of this database, re-run this migration file manually after the baseline.

-- 1a. Case-insensitive uniqueness for custom types.
CREATE UNIQUE INDEX "pledge_item_types_user_label_ci_key"
  ON "pledge_item_types" ("userId", lower("label"))
  WHERE "userId" IS NOT NULL;

-- 1b. Case-insensitive uniqueness for system defaults (userId IS NULL).
--     The seed script is idempotent and operator-run; this makes it a hard
--     guarantee rather than a convention.
CREATE UNIQUE INDEX "pledge_item_types_default_label_ci_key"
  ON "pledge_item_types" (lower("label"))
  WHERE "userId" IS NULL;

-- 2. Trigger: prevent a custom type from sharing a lowercase label with any
--    system default. Existing shadow rows are unaffected (triggers are
--    BEFORE INSERT OR UPDATE only). The trigger uses the index from 1b, so
--    the lookup is O(log n) on the defaults, not a full scan.

CREATE OR REPLACE FUNCTION pledge_item_type_no_default_shadow()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."userId" IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM "pledge_item_types"
       WHERE "userId" IS NULL
         AND lower("label") = lower(NEW."label")
     )
  THEN
    RAISE EXCEPTION 'Item type label matches a system default'
      USING ERRCODE = '23505',
            CONSTRAINT = 'pledge_item_types_no_default_shadow';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS pledge_item_type_no_default_shadow ON "pledge_item_types";

CREATE TRIGGER pledge_item_type_no_default_shadow
  BEFORE INSERT OR UPDATE ON "pledge_item_types"
  FOR EACH ROW EXECUTE FUNCTION pledge_item_type_no_default_shadow();
