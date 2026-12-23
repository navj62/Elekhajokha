// lib/import/catalogueOrder.ts
//
// The order the shop's item types are read in: standard types first, then the
// oldest. When the shop's list writes a name twice, indexCatalogue keeps the
// first, so staging and the commit must read the list in this one order or
// they could pick different types for the same name. Used by both.

import type { Prisma } from "@prisma/client";

export const CATALOGUE_ORDER = [
  { isDefault: "desc" },
  { createdAt: "asc" },
  { id: "asc" },
] as const satisfies Prisma.PledgeItemTypeOrderByWithRelationInput[];
