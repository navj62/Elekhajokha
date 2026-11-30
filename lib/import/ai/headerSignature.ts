// lib/import/ai/headerSignature.ts
//
// Stable fingerprint of a sheet's header row, for the per-shop mapping cache
// (stored on Import.headerSignature). Pure: nothing is persisted here.

import "server-only";
import { createHash } from "node:crypto";

const PLACEHOLDER = /^column \d+$/;

/** A header as the signature compares it: no BOM, NFC, single spaces, lower case. */
export function normalizeHeader(header: string): string {
  return header.replace(/^\ufeff/, "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Case, spacing and BOM differences do not change the signature; column order
 * and wording do. Empty headers and the parser's "Column N" placeholders are
 * ignored, so a stray blank column does not break a cache hit.
 */
export function headerSignature(headers: readonly string[]): string {
  const normalized = headers.map(normalizeHeader).filter((h) => h !== "" && !PLACEHOLDER.test(h));
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}
