// lib/import/ui/upload.ts
//
// The browser-side check before an upload: the same 4 MB cap and the same two
// file kinds as the server (lib/import/parse.ts IMPORT_LIMITS; a test keeps the
// numbers equal). The server checks again, on the content, not only the name.

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/**
 * For the file picker: both extensions and MIME types, so phones and desktop
 * pickers that filter by either still offer the files. Windows reports CSV as
 * application/vnd.ms-excel; an .xls picked that way is refused by the name check.
 */
export const UPLOAD_ACCEPT = [
  ".xlsx",
  ".csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
  "application/vnd.ms-excel",
].join(",");

export type FileProblem = "CLIENT_FILE_TYPE" | "CLIENT_FILE_TOO_LARGE";

export function fileProblem(file: { name: string; size: number }): FileProblem | null {
  const name = file.name.trim().toLowerCase();
  if (!name.endsWith(".xlsx") && !name.endsWith(".csv")) return "CLIENT_FILE_TYPE";
  if (file.size > MAX_UPLOAD_BYTES) return "CLIENT_FILE_TOO_LARGE";
  return null;
}
