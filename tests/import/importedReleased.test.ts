// A pledge closed by a file import has no release figures. The Released
// report must show "—" for them, leave them out of the interest and receivable
// totals, and its PDF must still fit (nothing clipped). Pure: no database.

import { describe, expect, it, vi } from "vitest";
import PDFDocument from "pdfkit";
// The report modules import the database client; these tests never query it.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { releasedPledgesTable } from "../../lib/reports/reportExport";
import { type PledgeReportRow, pledgeReportTotals } from "../../lib/reports/reportQueries";

const row = (over: Partial<PledgeReportRow> = {}): PledgeReportRow => ({
  customerName: "Ramesh Barde",
  pledgeDate: new Date("2025-04-03T00:00:00Z"),
  releaseDate: new Date("2025-10-01T00:00:00Z"),
  itemType: "Ring",
  itemName: "Ring",
  netWeight: 3.2,
  netWeightOfGold: 0,
  netWeightOfSilver: 0,
  grossWeight: 0,
  interestRate: 24,
  loanAmount: 5000,
  interestAccrued: 600,
  receivableAmount: 5600,
  marketValue: null,
  ltv: 61.2,
  status: "RELEASED",
  ...over,
});
const imported = (over: Partial<PledgeReportRow> = {}) =>
  row({ customerName: "Lata Kushwaha", itemName: "Kamarbandh +2", loanAmount: 7000, interestAccrued: 0, receivableAmount: null, ltv: null, noReleaseDetails: true, ...over });

describe("pledgeReportTotals with imported released pledges", () => {
  it("counts them and their loan, but not interest or receivable", () => {
    const totals = pledgeReportTotals([row(), imported()]);
    expect(totals).toMatchObject({ count: 2, loanAmount: 12000, interestAccrued: 600, receivableAmount: 5600 });
  });

  it("without any imported row the totals are what they were (null receivable still counts as the loan)", () => {
    const totals = pledgeReportTotals([row(), row({ receivableAmount: null, interestAccrued: 0, loanAmount: 2000 })]);
    expect(totals).toMatchObject({ interestAccrued: 600, receivableAmount: 7600 });
  });

  it("only imported rows: interest and receivable are 0, the loan is not", () => {
    expect(pledgeReportTotals([imported(), imported()])).toMatchObject({ count: 2, loanAmount: 14000, interestAccrued: 0, receivableAmount: 0 });
  });
});

describe("Released report table with an imported row", () => {
  const rows = [row(), imported()];
  const table = releasedPledgesTable(rows, pledgeReportTotals(rows));
  const col = (header: string) => table.columns.findIndex((c) => c.header === header);

  it("shows — (no number) for interest and receivable, and the label in Status", () => {
    const [normal, flagged] = table.rows;
    expect(normal![col("Interest")]).toMatchObject({ value: 600, display: "₹600" });
    expect(normal![col("Receivable")]).toMatchObject({ value: 5600 });
    expect(flagged![col("Interest")]).toEqual({ value: null, display: "—" });
    expect(flagged![col("Receivable")]).toEqual({ value: null, display: "—" });
    expect(normal![col("Status")].display).toBe("Released");
    expect(flagged![col("Status")]).toMatchObject({ display: "Imported — no release details", pdf: "Imported" });
  });

  it("the totals row and summary leave the imported row out", () => {
    expect(table.totals[col("Interest")].value).toBe(600);
    expect(table.totals[col("Receivable")].value).toBe(5600);
    expect(table.summary.find((s) => s.label === "Receivable")?.value).toBe("₹5,600");
  });

  it("explains the dashes in the filters line only when an imported row is present", () => {
    expect(table.filters).toContain("Imported: no release details, not in Interest/Receivable totals");
    const plain = releasedPledgesTable([row()], pledgeReportTotals([row()]));
    expect(plain.filters).toBe("Status: Released · Date range applies to release date");
  });

  it("every PDF cell fits its column on an A4 landscape page (nothing is clipped with …)", () => {
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0 });
    const pageW = doc.page.width - 80;
    const sum = table.columns.reduce((s, c) => s + c.pdfWidth, 0);
    const tooWide: string[] = [];
    table.rows.forEach((cells, r) =>
      table.columns.forEach((c, i) => {
        const text = cells[i]!.pdf ?? cells[i]!.display;
        const available = (c.pdfWidth / sum) * pageW - 8; // 4 pt padding each side
        if (doc.font("Helvetica").fontSize(8).widthOfString(text) > available) tooWide.push(`row ${r} ${c.header}`);
      }),
    );
    expect(tooWide).toEqual([]);
    expect(doc.font("Helvetica").fontSize(9).widthOfString(`Filters: ${table.filters}`)).toBeLessThan(pageW);
  });
});
