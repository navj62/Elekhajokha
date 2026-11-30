// lib/import/commit/fingerprintSql.ts
//
// What undo compares. Each created customer and pledge gets a SHA-256 of the
// values the import wrote (ImportedRecord.fingerprint). Undo computes it again
// from the live rows: a different hash means the owner changed something
// since, and undo is refused.
//
// The hash is computed BY POSTGRES, with the one expression below, both at
// commit and at undo. So the two can never disagree about how a number or a
// date is written, and undo compares thousands of rows without downloading
// one of them.
//
// Only owner-editable values are hashed. Left out on purpose: `updatedAt`,
// `viewToken`, and the five `last*` risk columns that the evaluate-risk job
// rewrites on its own (an automatic update must never block undo). Blank and
// missing text count as the same value.
//
// A hash only: no personal data is copied anywhere. Server-only. Every
// fragment is constant SQL: no value from a request or a file is in it.

import "server-only";
import { Prisma } from "@prisma/client";

const hashOf = (parts: Prisma.Sql) => Prisma.sql`encode(sha256(convert_to(jsonb_build_array(${parts})::text, 'UTF8')), 'hex')`;

/** For a row of "customers" aliased `c`. */
export const CUSTOMER_FINGERPRINT = hashOf(Prisma.sql`
  coalesce(btrim(c."name"), ''), coalesce(btrim(c."region"), ''), coalesce(btrim(c."address"), ''),
  coalesce(btrim(c."mobile"), ''), coalesce(c."gender"::text, ''), coalesce(btrim(c."aadharNo"), ''),
  coalesce(btrim(c."remark"), ''), coalesce(btrim(c."idProofImg"), ''), coalesce(btrim(c."customerImg"), ''),
  c."isPinned", c."isPortalBlocked",
  coalesce(to_char(c."deletedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS'), '')`);

/** For a row of "pledges" aliased `p`, with its items in the order they were written. */
export const PLEDGE_FINGERPRINT = hashOf(Prisma.sql`
  p."customerId", to_char(p."pledgeDate", 'YYYY-MM-DD"T"HH24:MI:SS.MS'),
  p."loanAmount"::text, p."interestRate"::text, p."compoundingDuration"::text, p."allowCompounding", p."status"::text,
  coalesce(to_char(p."releaseDate", 'YYYY-MM-DD"T"HH24:MI:SS.MS'), ''),
  coalesce(p."salePrice"::text, ''), coalesce(p."durationMonths"::text, ''),
  coalesce(btrim(p."remark"), ''), coalesce(btrim(p."itemPhoto"), ''),
  p."netWeightOfGold"::text, p."netWeightOfSilver"::text,
  coalesce(p."totalInterest"::text, ''), coalesce(p."receivableAmount"::text, ''),
  (SELECT coalesce(jsonb_agg(jsonb_build_array(
            coalesce(btrim(i."itemType"), ''), i."metalType"::text, coalesce(btrim(i."itemName"), ''), i."quantity",
            i."grossWeight"::text, i."netWeight"::text, i."purity"::text, i."netWeightOfMetal"::text)
          ORDER BY i."createdAt", i."id"), '[]'::jsonb)
     FROM "pledge_items" i WHERE i."pledgeId" = p."id")`);

/**
 * A pledge still equals its IMPORTED audit row (the values it was created
 * with), and has exactly one. For a row of "pledges" aliased `p`.
 */
export const PLEDGE_MATCHES_AUDIT = Prisma.sql`(
  (SELECT count(*) FROM "pledge_audits" a WHERE a."pledgeId" = p."id" AND a."action" = 'IMPORTED') = 1
  AND EXISTS (
    SELECT 1 FROM "pledge_audits" a
    WHERE a."pledgeId" = p."id" AND a."action" = 'IMPORTED'
      AND a."principal" = p."loanAmount" AND a."interestRate" = p."interestRate"
      AND a."allowCompounding" = p."allowCompounding" AND a."compoundingDuration" = p."compoundingDuration"
      AND a."durationMonths" IS NOT DISTINCT FROM p."durationMonths"
      AND a."netWeightOfGold" = p."netWeightOfGold" AND a."netWeightOfSilver" = p."netWeightOfSilver"
      AND a."releaseDate" IS NOT DISTINCT FROM p."releaseDate"))`;
