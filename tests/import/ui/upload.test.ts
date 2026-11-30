import { describe, expect, it } from "vitest";
import { IMPORT_LIMITS } from "../../../lib/import/parse";
import { MAX_UPLOAD_BYTES, UPLOAD_ACCEPT, fileProblem } from "../../../lib/import/ui/upload";

describe("upload check in the browser", () => {
  it("uses the server's size cap", () => {
    expect(MAX_UPLOAD_BYTES).toBe(IMPORT_LIMITS.maxBytes);
  });

  it("accepts .xlsx and .csv by name, any case; refuses other files", () => {
    expect(fileProblem({ name: "Ledger.XLSX", size: 10 })).toBeNull();
    expect(fileProblem({ name: "ledger.csv", size: 10 })).toBeNull();
    for (const name of ["ledger.xls", "ledger.pdf", "ledger.xlsx.exe", "ledger", "ledger.numbers"]) {
      expect(fileProblem({ name, size: 10 })).toBe("CLIENT_FILE_TYPE");
    }
  });

  it("refuses a file over 4 MB; exactly 4 MB is fine", () => {
    expect(fileProblem({ name: "a.csv", size: MAX_UPLOAD_BYTES })).toBeNull();
    expect(fileProblem({ name: "a.csv", size: MAX_UPLOAD_BYTES + 1 })).toBe("CLIENT_FILE_TOO_LARGE");
  });

  it("the picker offers both extensions and MIME types", () => {
    for (const entry of [".xlsx", ".csv", "text/csv", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]) {
      expect(UPLOAD_ACCEPT.split(",")).toContain(entry);
    }
  });
});
