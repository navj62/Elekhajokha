// lib/import/ui is imported by client components. No module it reaches at
// runtime (type-only imports are erased) may be marked `import "server-only"`.
// `npm run build` proves the same for the pages; this catches it in `npm test`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const UI = path.join(ROOT, "lib/import/ui");

/** Runtime import specifiers of a file: skips `import type …` and `export type …`. */
function runtimeImports(source: string): string[] {
  const specs: string[] = [];
  const pattern = /^\s*(import|export)\s+(type\s+)?([^;]*?)\s*from\s+"([^"]+)";?/gm;
  for (const match of source.matchAll(pattern)) {
    if (match[2]) continue;
    specs.push(match[4] ?? "");
  }
  for (const match of source.matchAll(/^\s*import\s+"([^"]+)";?/gm)) specs.push(match[1] ?? "");
  return specs;
}

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(ROOT, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (base === null) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (existsSync(candidate) && candidate.match(/\.tsx?$/)) return candidate;
  }
  return null;
}

describe("lib/import/ui stays client-safe", () => {
  it("reaches no server-only module and no server package at runtime", () => {
    const seen = new Set<string>();
    const queue = readdirSync(UI).filter((name) => name.endsWith(".ts")).map((name) => path.join(UI, name));
    const problems: string[] = [];
    while (queue.length > 0) {
      const file = queue.pop() ?? "";
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      for (const spec of runtimeImports(source)) {
        if (spec === "server-only" || spec.startsWith("@prisma") || spec.startsWith("@clerk") || spec === "exceljs" || spec.startsWith("node:") || spec === "next/server") {
          problems.push(`${path.relative(ROOT, file)} imports ${spec}`);
          continue;
        }
        const next = resolve(file, spec);
        if (next) queue.push(next);
      }
    }
    expect(seen.size).toBeGreaterThan(10);
    expect(problems).toEqual([]);
  });
});
