// lib/import/ui/bodies.ts
//
// Request bodies of the import routes, taken from the routes' own Zod schemas
// (lib/import/review/schemas.ts, pure), so a body the screens build is checked
// against what the server accepts at compile time.

import type { z } from "zod";
import type {
  AnswersPatchSchema,
  RowAnswerSchema,
  RowEditSchema,
  RowExcludeSchema,
  RowPlaceSchema,
} from "../review/schemas";

export type AnswersPatchBody = z.input<typeof AnswersPatchSchema>;
export type RowEditBody = z.input<typeof RowEditSchema>;
export type RowExcludeBody = z.input<typeof RowExcludeSchema>;
export type RowAnswerBody = z.input<typeof RowAnswerSchema>;
export type RowPlaceBody = z.input<typeof RowPlaceSchema>;
