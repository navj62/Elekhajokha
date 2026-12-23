// Commit, resume, undo and the pledge-delete change against the import-dev
// database: real routes, real Prisma, real transactions. Only Clerk's auth()
// is mocked; the AI is not configured, so nothing leaves the machine.
//
// Opt-in: skipped unless IMPORT_DB_TESTS=1.
//   IMPORT_DB_TESTS=1 npx vitest run tests/import/commit.db.test.ts
// Guarded twice: assertDbTarget refuses anything but a dev host, and this file
// refuses anything but the import-dev branch. Every row hangs off throwaway
// `imptest_` users, deleted at the end. Fixtures are made-up people, and the
// sample file from samples/ (never a real ledger).
//
// One test runs the real evaluate-risk route. That job works on the whole
// book, so it also refreshes the cached risk columns of the other (dev copy)
// pledges on import-dev, exactly as its nightly run does.

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { FieldKey } from "../../lib/import/ai/fields";
import { metalContent } from "../../lib/weights";

const RUN = process.env.IMPORT_DB_TESTS === "1";
const IMPORT_DEV_ENDPOINT = "ep-super-poetry-azphjvpi";
const CRON_SECRET = "import-db-test-cron-secret-0123456789abcdef";
/** How long a race test waits for the other request to be blocked before it fails. Less than the 5 s limit of the app routes' transactions. */
const BLOCK_WAIT_MS = 4_000;

const session = vi.hoisted(() => ({ clerkUserId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: session.clerkUserId }) }));
// The real cash book. A race test can hold a money route open inside its own transaction, just before its cash entry.
const cash = vi.hoisted(() => ({ before: null as null | ((tx: Prisma.TransactionClient) => Promise<void>) }));
vi.mock("@/lib/cashBook", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../lib/cashBook")>();
  const recordCashEntries: typeof real.recordCashEntries = async (tx, ...rest) => {
    await cash.before?.(tx);
    return real.recordCashEntries(tx, ...rest);
  };
  return { ...real, recordCashEntries };
});

type Reply = { status: number; body: Record<string, unknown> };
type Shop = { id: string; clerkUserId: string };
type Values = Record<string, unknown>;
type Staged = { id: string; kind: string; rowNumber: number; customerRef: string | null; pledgeRef: string | null; data: { values: Values; link?: { customerId: string } | null } };

let prisma: PrismaClient;
let h: typeof import("./api/harness");
let service: typeof import("../../lib/import/commit/service");
let store: typeof import("../../lib/import/commit/store");
let app: {
  pledge: typeof import("../../app/api/customers/[customerId]/pledges/[pledgeId]/route");
  payments: typeof import("../../app/api/customers/[customerId]/pledges/[pledgeId]/transactions/route");
  customer: typeof import("../../app/api/customers/[customerId]/route");
  pin: typeof import("../../app/api/customers/[customerId]/pin/route");
  portal: typeof import("../../app/api/customers/[customerId]/toggle-portal/route");
  pledges: typeof import("../../app/api/customers/[customerId]/pledges/route");
  sell: typeof import("../../app/api/customers/[customerId]/pledges/[pledgeId]/sell/route");
  list: typeof import("../../app/api/pledgeList/route");
  reports: typeof import("../../app/api/reports/pledges/route");
  summary: typeof import("../../app/api/customers/[customerId]/financial-summary/route");
  risk: typeof import("../../app/api/cron/evaluate-risk/route");
};

const RUN_TAG = `imptest_${Date.now().toString(36)}`;
const users: Shop[] = [];

async function shop(tag: string): Promise<Shop> {
  const clerkUserId = `${RUN_TAG}_${tag}`;
  const user = await prisma.user.create({
    data: { clerkUserId, username: clerkUserId, subscriptionStatus: "active", subscriptionEndDate: new Date("2099-01-01T00:00:00Z") },
    select: { id: true, clerkUserId: true },
  });
  users.push(user);
  session.clerkUserId = user.clerkUserId;
  return user;
}

const reply = async (response: Response): Promise<Reply> => ({ status: response.status, body: (await response.json()) as Record<string, unknown> });
const jsonRequest = (method: string, body: unknown) =>
  new Request("http://test/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const dec = (value: unknown) => new Prisma.Decimal(String(value));
const istDay = (value: Date) => value.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

// A ledger with a release date, a status and a sale price next to the harness's columns.
const HEAD = () => [...h.HEADERS, "Released", "Status", "Sale"];
const FIELDS = (): Partial<Record<FieldKey, string>> => ({
  ...h.COLUMNS,
  "pledge.releaseDate": "Released",
  "pledge.status": "Status",
  "pledge.salePrice": "Sale",
});
const row = (over: Record<string, string> = {}) => [...h.line(over), over.Released ?? "", over.Status ?? "", over.Sale ?? ""];

/** Uploads the rows and confirms the mapping: IN_REVIEW. */
async function review(lines: string[][]): Promise<string> {
  const uploaded = await h.api.upload(h.csv(lines, HEAD()));
  if (uploaded.status !== 201) throw new Error(`upload failed: ${uploaded.status}`);
  const id = String(uploaded.body.importId);
  const confirmed = await h.api.confirm(id, "ROW_PER_PLEDGE", FIELDS());
  if (confirmed.status !== 200) throw new Error(`confirm failed: ${confirmed.status} ${String(confirmed.body.code)}`);
  return id;
}

/** Chunks until done. Returns the last reply and how long each chunk took. */
async function chunks(id: string): Promise<{ last: Reply; ms: number[] }> {
  const ms: number[] = [];
  for (let n = 0; n < 200; n += 1) {
    const t = performance.now();
    const last = await h.api.chunk(id);
    ms.push(performance.now() - t);
    if (last.status !== 200 || last.body.done === true) return { last, ms };
  }
  throw new Error("commit did not finish");
}

async function commit(id: string): Promise<Reply> {
  const started = await h.api.commit(id);
  if (started.status !== 200) throw new Error(`start failed: ${started.status} ${String(started.body.code)}`);
  const { last } = await chunks(id);
  if (last.status !== 200) throw new Error(`chunk failed: ${last.status} ${String(last.body.code)}`);
  return last;
}

/** What a shop holds in the real tables. */
async function holdings(user: Shop) {
  const [customers, pledges, items, audits, types, cash, payments] = await Promise.all([
    prisma.customer.count({ where: { userId: user.id } }),
    prisma.pledge.count({ where: { customer: { userId: user.id } } }),
    prisma.pledgeItem.count({ where: { pledge: { customer: { userId: user.id } } } }),
    prisma.pledgeAudit.count({ where: { pledge: { customer: { userId: user.id } } } }),
    prisma.pledgeItemType.count({ where: { userId: user.id } }),
    prisma.cashEntry.count({ where: { userId: user.id } }),
    prisma.transaction.count({ where: { pledge: { customer: { userId: user.id } } } }),
  ]);
  return { customers, pledges, items, audits, types, cash, payments };
}

const pledgeCtx = (customerId: string, pledgeId: string) => ({ params: Promise.resolve({ customerId, pledgeId }) });
const undoCodes = (r: Reply) => (r.body.reasons as { code: string }[]).map((reason) => reason.code).sort();

describe.skipIf(!RUN)("import commit against import-dev", () => {
  beforeAll(async () => {
    await import("dotenv/config");
    const { assertDbTarget } = await import("@/lib/dbGuard");
    assertDbTarget(process.env.DATABASE_URL, "tests/import/commit.db.test.ts");
    const host = new URL(process.env.DATABASE_URL ?? "").hostname;
    if (!host.startsWith(IMPORT_DEV_ENDPOINT)) throw new Error("import DB tests run only on the import-dev branch");

    vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");

    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
    vi.stubEnv("AI_BASE_URL", "");
    vi.stubEnv("AI_API_KEY", "");
    vi.stubEnv("AI_MODEL", "");
    vi.stubEnv("CRON_SECRET", CRON_SECRET);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    prisma = (await import("@/lib/prisma")).prisma;
    h = await import("./api/harness");
    service = await import("../../lib/import/commit/service");
    store = await import("../../lib/import/commit/store");
    app = {
      pledge: await import("../../app/api/customers/[customerId]/pledges/[pledgeId]/route"),
      payments: await import("../../app/api/customers/[customerId]/pledges/[pledgeId]/transactions/route"),
      customer: await import("../../app/api/customers/[customerId]/route"),
      pin: await import("../../app/api/customers/[customerId]/pin/route"),
      portal: await import("../../app/api/customers/[customerId]/toggle-portal/route"),
      pledges: await import("../../app/api/customers/[customerId]/pledges/route"),
      sell: await import("../../app/api/customers/[customerId]/pledges/[pledgeId]/sell/route"),
      list: await import("../../app/api/pledgeList/route"),
      reports: await import("../../app/api/reports/pledges/route"),
      summary: await import("../../app/api/customers/[customerId]/financial-summary/route"),
      risk: await import("../../app/api/cron/evaluate-risk/route"),
    };
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    const ids = users.map((user) => user.id);
    // Audit rows are Restrict-protected: they go before the users' pledges can cascade.
    await prisma.pledgeAudit.deleteMany({ where: { pledge: { customer: { userId: { in: ids } } } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    vi.unstubAllEnvs();
  }, 120_000);

  it("a sample file, committed whole: counts, exact values, dates, audits, and nothing in the cash book", async () => {
    const owner = await shop("sample");
    const fileName = "1_php_ledger_export.csv";
    const samples = path.resolve(__dirname, "../../samples");
    const key = JSON.parse(readFileSync(path.join(samples, "expected", fileName.replace(/\.\w+$/, ".json")), "utf8")) as {
      layout: string;
      fields: Partial<Record<FieldKey, string | null>>;
    };
    const uploaded = await h.api.upload(new Uint8Array(readFileSync(path.join(samples, fileName))), fileName);
    expect(uploaded.status).toBe(201);
    const id = String(uploaded.body.importId);
    let stage = (await h.api.confirm(id, key.layout, key.fields)).body;

    // The owner's fixture answers (tests/import/stage/samples.stage.test.ts), given through the API.
    const gold = /ring|tops|टॉप्स|एरिंग|अंगूठी|मंगलसूत्र|mani|hasli|हंसली/i;
    const answers: Record<string, unknown> = {
      region: { mode: "ONE", value: "Nepanagar" },
      address: { mode: "USE_REGION" },
      rateUnit: "MONTHLY",
      compounding: { allowCompounding: false, compoundingDuration: "YEARLY" },
      singleWeight: true,
      purity: { mode: "DEFAULT", gold: "91.6", silver: "80" },
      duration: "PERIODS",
      invalidMobiles: true,
    };
    type Question = { id: string; peopleRows?: { subject: string; differs: string }[] };
    type TypeLine = { key: string; cleaned: string; needsMetal: boolean; needsType: boolean; suggestedType?: string };
    /** Answers the review tables that are open, the way the fixture does. */
    const answerTables = async (first: Record<string, unknown> = {}) => {
      const metalByType: Record<string, string> = {};
      const itemTypes: Record<string, unknown> = {};
      const samePerson: Record<string, boolean> = {};
      const lines = ((await h.api.read(id, "?itemTypes=1")).body.stage as { itemTypeLines: TypeLine[] }).itemTypeLines;
      for (const line of lines) {
        if (line.needsMetal) metalByType[line.key] = gold.test(line.key + line.cleaned) ? "GOLD" : "SILVER";
        if (line.needsType) itemTypes[line.key] = line.suggestedType ? { action: "MAP", label: line.suggestedType } : { action: "CREATE", label: line.cleaned };
      }
      for (const question of stage.openQuestions as Question[]) {
        for (const line of question.peopleRows ?? []) if (line.differs !== "existing") samePerson[line.subject] = true;
      }
      stage = (await h.api.answers(id, { ...first, metalByType, itemTypes, samePerson })).body;
    };
    await answerTables(answers);
    expect(stage.openQuestions).toEqual([]);

    // The rows that still carry an error are excluded, as the owner would: broken pledges first, then broken
    // customers. An exclusion can re-open a review-table line (its anchor row is gone); it is answered again.
    for (let round = 0; round < 80 && (stage.blockers as { blocked: boolean }).blocked; round += 1) {
      if ((stage.openQuestions as Question[]).length > 0) {
        const open = (stage.openQuestions as Question[]).map((question) => question.id).join();
        await answerTables();
        if ((stage.openQuestions as Question[]).map((question) => question.id).join() === open) break;
        continue;
      }
      let first: { data: { rowRef: string } } | undefined;
      for (const kind of ["PLEDGE", "CUSTOMER"]) {
        const broken = (await h.api.read(id, `?kind=${kind}&filter=problems&pageSize=1`)).body.rows as { rows: { data: { rowRef: string } }[] };
        first ??= broken.rows[0];
      }
      if (!first) break;
      stage = (await h.api.exclude(id, { action: "exclude", rowRef: first.data.rowRef })).body;
    }
    if ((stage.blockers as { blocked: boolean }).blocked) {
      // Numbers and question ids only.
      console.log("[sample still blocked]", JSON.stringify(stage.blockers), (stage.openQuestions as Question[]).map((question) => question.id));
    }
    expect(stage.blockers).toMatchObject({ blocked: false });

    const started = await h.api.commit(id);
    expect(started.status).toBe(200);
    // Start staged the import again; these are the rows the chunks read.
    const staged = (await prisma.importRow.findMany({ where: { importId: id }, orderBy: [{ rowNumber: "asc" }, { id: "asc" }] })) as unknown as Staged[];
    const of = (kind: string) => staged.filter((entry) => entry.kind === kind);
    const total = started.body.total as { customers: number; pledges: number; items: number };
    expect(total).toEqual({ customers: of("CUSTOMER").length, pledges: of("PLEDGE").length, items: of("ITEM").length });
    expect(total.pledges).toBeGreaterThan(30);

    const { last } = await chunks(id);
    expect(last).toMatchObject({ status: 200, body: { status: "COMMITTED", done: true } });

    // Counts in the real tables equal the staged counts.
    const have = await holdings(owner);
    expect(have).toMatchObject({ customers: total.customers, pledges: total.pledges, items: total.items, audits: total.pledges, cash: 0, payments: 0 });
    const newTypes = ((await prisma.import.findUnique({ where: { id } }))?.staged as { stage: { newItemTypes: string[] } }).stage.newItemTypes;
    expect(have.types).toBe(newTypes.length);
    expect(newTypes.length).toBeGreaterThan(0);

    const records = await prisma.importedRecord.findMany({ where: { importId: id } });
    const entityOf = new Map(records.map((record) => [`${record.entityType}:${record.importRowId}`, record.entityId]));
    expect(records.filter((record) => record.entityType !== "ITEM_TYPE")).toHaveLength(total.customers + total.pledges);
    expect(records.every((record) => record.entityType === "ITEM_TYPE" || /^[0-9a-f]{64}$/.test(record.fingerprint ?? ""))).toBe(true);

    // Every pledge: amounts, rate, weights and purity equal the staged text exactly; dates are the file's days in IST.
    const pledges = await prisma.pledge.findMany({
      where: { customer: { userId: owner.id } },
      include: { items: { orderBy: { createdAt: "asc" } }, pledgeAudits: true, customer: true },
    });
    const pledgeById = new Map(pledges.map((pledge) => [pledge.id, pledge]));
    const firstDay = new Map<string, string>();
    let released = 0;
    for (const stagedPledge of of("PLEDGE")) {
      const v = stagedPledge.data.values;
      const pledge = pledgeById.get(entityOf.get(`PLEDGE:${stagedPledge.id}`) ?? "");
      if (!pledge) throw new Error("a staged pledge has no real pledge");
      expect(pledge.loanAmount.equals(dec(v.loanAmount))).toBe(true);
      expect(pledge.interestRate.equals(dec(v.interestRate))).toBe(true);
      expect(pledge.compoundingDuration).toBe(v.compoundingDuration);
      expect(pledge.allowCompounding).toBe(false);
      expect(pledge.status).toBe(v.status);
      expect(pledge.calculationVersion).toBe(1);
      expect(pledge.durationMonths === null ? null : pledge.durationMonths.toString()).toBe(v.durationMonths == null ? null : dec(v.durationMonths).toString());
      // Dates: midnight UTC of the day in the file, i.e. that same day in India; createdAt is backdated to it.
      expect(pledge.pledgeDate.toISOString()).toBe(`${String(v.pledgeDate)}T00:00:00.000Z`);
      expect(istDay(pledge.pledgeDate)).toBe(v.pledgeDate);
      expect(pledge.createdAt.getTime()).toBe(pledge.pledgeDate.getTime());
      // Nothing was calculated: release figures and the risk cache are empty.
      expect([pledge.totalInterest, pledge.receivableAmount, pledge.salePrice, pledge.lastEvaluatedAt, pledge.lastAmountOwed]).toEqual([null, null, null, null, null]);
      if (v.status === "RELEASED") {
        released += 1;
        expect(istDay(pledge.releaseDate as Date)).toBe(v.releaseDate);
      } else expect(pledge.releaseDate).toBeNull();

      const stagedItems = of("ITEM").filter((item) => item.pledgeRef === stagedPledge.pledgeRef && item.customerRef === stagedPledge.customerRef);
      expect(pledge.items).toHaveLength(stagedItems.length);
      let goldSum = new Prisma.Decimal(0);
      let silverSum = new Prisma.Decimal(0);
      stagedItems.forEach((stagedItem, index) => {
        const iv = stagedItem.data.values;
        const item = pledge.items[index];
        if (!item) throw new Error("missing item");
        expect(item.grossWeight.equals(dec(iv.grossWeight))).toBe(true);
        expect(item.netWeight.equals(dec(iv.netWeight))).toBe(true);
        expect(item.purity.equals(dec(iv.purity))).toBe(true);
        expect(item.metalType).toBe(iv.metalType);
        expect(item.itemType.toLowerCase()).toBe(String(iv.itemType).toLowerCase());
        const metal = new Prisma.Decimal(metalContent(iv.netWeight, iv.purity).toFixed(3));
        expect(item.netWeightOfMetal.equals(metal)).toBe(true);
        expect(item.createdAt.getTime()).toBe(pledge.pledgeDate.getTime() + index);
        if (iv.metalType === "GOLD") goldSum = goldSum.plus(metal);
        else silverSum = silverSum.plus(metal);
      });
      expect(pledge.netWeightOfGold.equals(goldSum)).toBe(true);
      expect(pledge.netWeightOfSilver.equals(silverSum)).toBe(true);

      // Exactly one audit, IMPORTED, with the values the pledge was created with.
      expect(pledge.pledgeAudits).toHaveLength(1);
      const audit = pledge.pledgeAudits[0];
      expect(audit).toMatchObject({ action: "IMPORTED", allowCompounding: false, calculationVersion: 1, totalInterest: null, receivableAmount: null, goldPricePerGram: null, marketValueAtRelease: null, ltvAtRelease: null });
      expect(audit?.principal.equals(pledge.loanAmount)).toBe(true);
      expect(audit?.interestRate.equals(pledge.interestRate)).toBe(true);
      expect(audit?.netWeightOfGold.equals(pledge.netWeightOfGold)).toBe(true);

      const ref = String(stagedPledge.customerRef);
      const day = String(v.pledgeDate);
      if (!firstDay.has(ref) || day < String(firstDay.get(ref))) firstDay.set(ref, day);
    }
    expect(released).toBeGreaterThan(0);

    // Every created customer: the staged details, backdated to their earliest imported pledge.
    const customers = new Map((await prisma.customer.findMany({ where: { userId: owner.id } })).map((customer) => [customer.id, customer]));
    for (const stagedCustomer of of("CUSTOMER")) {
      const v = stagedCustomer.data.values;
      const customer = customers.get(entityOf.get(`CUSTOMER:${stagedCustomer.id}`) ?? "");
      if (!customer) throw new Error("a staged customer has no real customer");
      expect([customer.name, customer.region, customer.address]).toEqual([v.name, v.region, v.address]);
      expect(customer.mobile).toBe(v.mobile ?? null);
      expect(istDay(customer.createdAt)).toBe(firstDay.get(String(stagedCustomer.customerRef)));
    }

    // Finished: the summary is saved and everything that held file contents is gone.
    const done = await prisma.import.findUnique({ where: { id } });
    expect(done).toMatchObject({ status: "COMMITTED", error: null, fileAnswers: null });
    expect(done?.committedAt).toBeInstanceOf(Date);
    expect(done?.counts).toEqual({
      customersCreated: total.customers,
      customersLinked: 0,
      pledges: total.pledges,
      items: total.items,
      itemTypesCreated: newTypes.length,
      rowsExcluded: (stage.excludedRows as number) ?? 0,
    });
    expect(last.body.counts).toEqual(done?.counts);
    expect(await prisma.importRow.count({ where: { importId: id } })).toBe(0);
    expect(await prisma.importRowChange.count({ where: { importId: id } })).toBe(0);
    expect(await prisma.importSource.count({ where: { importId: id } })).toBe(0);
    // A chunk after the end changes nothing.
    expect(await h.api.chunk(id)).toMatchObject({ status: 200, body: { done: true, status: "COMMITTED" } });
    expect(await holdings(owner)).toEqual(have);

    // The app's own pledge list shows them, newest pledge date first.
    const listed = await reply(await app.list.GET(new NextRequest("http://test/api/pledgeList?take=100")));
    expect(listed.status).toBe(200);
    expect(listed.body.total).toBe(total.pledges);
    const rows = listed.body.pledges as { id: string; pledgeDate: string; status: string; loanAmount: number }[];
    expect(rows).toHaveLength(Math.min(100, total.pledges));
    expect(rows.every((entry) => pledgeById.has(entry.id))).toBe(true);
    expect(rows.map((entry) => entry.pledgeDate)).toEqual([...rows.map((entry) => entry.pledgeDate)].sort().reverse());
    const releasedOnly = await reply(await app.list.GET(new NextRequest("http://test/api/pledgeList?status=RELEASED&take=100")));
    expect(releasedOnly.body.total).toBe(released);

    // A RELEASED pledge with no RELEASED audit row: the existing screens answer, with empty release figures.
    const closed = pledges.find((pledge) => pledge.status === "RELEASED");
    if (!closed) throw new Error("no released pledge");
    const detail = await reply(await app.pledge.GET(new Request("http://test/x"), pledgeCtx(closed.customerId, closed.id)));
    expect(detail).toMatchObject({ status: 200, body: { closingAudit: null, pledge: { status: "RELEASED", receivableAmount: null, totalInterest: null } } });
    const report = await reply(await app.reports.GET(new NextRequest("http://test/api/reports/pledges?status=released")));
    expect(report.status).toBe(200);
    expect((report.body.rows as unknown[]).length).toBe(released);
    const summary = await app.summary.GET(new Request("http://test/x"), { params: Promise.resolve({ customerId: closed.customerId }) });
    expect(summary.status).toBe(200);
  }, 300_000);

  it("double start: one wins, the other is refused; two chunks at once write nothing twice", async () => {
    const owner = await shop("double");
    const id = await review([row(), row({ No: "A-102", Name: "Lata Kushwaha" }), row({ No: "A-103", Name: "Gita Solanki" })]);
    const starts = await Promise.all([h.api.commit(id), h.api.commit(id)]);
    expect(starts.map((entry) => entry.status).sort()).toEqual([200, 409]);

    const both = await Promise.all([h.api.chunk(id), h.api.chunk(id)]);
    expect(both.map((entry) => entry.status)).toEqual([200, 200]);
    expect(both.every((entry) => entry.body.done === true)).toBe(true);
    // Whichever answered second found it committed: it carries the same saved counts, as does any later chunk.
    const counts = { customersCreated: 3, customersLinked: 0, pledges: 3, items: 3, itemTypesCreated: 0, rowsExcluded: 0 };
    expect(both.map((entry) => entry.body.counts)).toEqual([counts, counts]);
    expect(await h.api.chunk(id)).toMatchObject({ status: 200, body: { status: "COMMITTED", done: true, counts } });
    expect(await holdings(owner)).toMatchObject({ customers: 3, pledges: 3, items: 3, audits: 3 });
    expect(await prisma.importedRecord.count({ where: { importId: id } })).toBe(6);
  }, 120_000);

  it("a failure part-way, then resume: exactly one of everything", async () => {
    const owner = await shop("resume");
    const existing = await prisma.customer.create({ data: { userId: owner.id, name: "Gita Solanki", region: "Khargone", address: "Old Road" } });
    const id = await review([
      row(),
      row({ No: "A-102", Name: "Lata Kushwaha" }),
      row({ No: "A-103", Name: "Mohan Verma" }),
      row({ No: "A-104", Name: "Gita Solanki" }),
      row({ No: "A-105", Name: "Sunil Yadav" }),
    ]);
    // Row 5's name matches the existing customer: the owner links it.
    const linked = await h.api.answers(id, { existingCustomers: { "customer:5": { action: "LINK", customerId: existing.id } } });
    expect(linked.body.blockers).toMatchObject({ blocked: false });
    expect((await h.api.commit(id)).status).toBe(200);

    const small = { pledges: 2, customers: 2 };
    expect(await service.runChunk(owner.id, id, small)).toMatchObject({ done: false, progress: { pledges: { done: 2, total: 5 } } });

    // The linked customer disappears before the chunk that needs it.
    await prisma.customer.update({ where: { id: existing.id }, data: { deletedAt: new Date() } });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await h.api.chunk(id);
    expect(failed).toEqual({ status: 500, body: { error: "The import stopped. Nothing was lost.", code: "COMMIT_FAILED", reason: "LINKED_CUSTOMER_GONE" } });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Gita|Solanki/);
    log.mockRestore();
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "FAILED", error: "A customer this import links to (file row 5) was deleted. Undo this import, then import the file again." });
    // The failed chunk rolled back whole: still the two pledges of the first chunk.
    expect(await holdings(owner)).toMatchObject({ pledges: 2, items: 2, audits: 2 });
    // A failed import can be neither chunked nor edited.
    expect(await h.api.chunk(id)).toMatchObject({ status: 409, body: { code: "NOT_COMMITTING" } });
    expect((await h.api.edit(id, { rowRef: "pledge:2", field: "pledge.loanAmount", value: "1" })).status).toBe(409);

    await prisma.customer.update({ where: { id: existing.id }, data: { deletedAt: null } });
    expect(await h.api.resume(id)).toEqual({ status: 200, body: { status: "COMMITTING" } });
    const { last } = await chunks(id);
    expect(last).toMatchObject({ status: 200, body: { done: true, counts: { customersCreated: 4, customersLinked: 1, pledges: 5, items: 5 } } });

    // Exactly one of each: 4 new customers + the linked one, 5 pledges, one record per staged row.
    expect(await holdings(owner)).toMatchObject({ customers: 5, pledges: 5, items: 5, audits: 5, cash: 0, payments: 0 });
    const records = await prisma.importedRecord.findMany({ where: { importId: id } });
    expect(records).toHaveLength(10);
    expect(new Set(records.map((record) => `${record.entityType}:${record.importRowId}`)).size).toBe(10);
    expect(new Set(records.map((record) => record.entityId)).size).toBe(10);
    // The linked customer got its pledge and was not written.
    const after = await prisma.customer.findUnique({ where: { id: existing.id }, include: { pledges: true } });
    expect(after).toMatchObject({ name: "Gita Solanki", address: "Old Road", createdAt: existing.createdAt });
    expect(after?.pledges).toHaveLength(1);
  }, 180_000);

  it("a customer of an earlier chunk deleted between chunks: the stop names its file row, and undo is the way out", async () => {
    const owner = await shop("customer_gone");
    const existing = await prisma.customer.create({ data: { userId: owner.id, name: "Gita Solanki", region: "Khargone", address: "Old Road" } });
    const id = await review([
      row(),
      row({ No: "A-102", Name: "Gita Solanki" }),
      row({ No: "A-103", Name: "Gita Solanki" }),
    ]);
    const linked = await h.api.answers(id, { existingCustomers: { "customer:3": { action: "LINK", customerId: existing.id } } });
    expect(linked.body.blockers).toMatchObject({ blocked: false });
    expect((await h.api.commit(id)).status).toBe(200);
    expect(await service.runChunk(owner.id, id, { pledges: 2, customers: 2 })).toMatchObject({ done: false });

    // The linked customer and the pledge the first chunk gave them are removed for good.
    await prisma.pledgeAudit.deleteMany({ where: { pledge: { customerId: existing.id } } });
    await prisma.customer.delete({ where: { id: existing.id } });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await h.api.chunk(id)).toMatchObject({ status: 500, body: { reason: "LINKED_CUSTOMER_GONE" } });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Gita|Solanki/);
    log.mockRestore();
    const message = "A customer this import links to (file row 3) was deleted. Undo this import, then import the file again.";
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "FAILED", error: message });
    expect(await h.api.undo(id)).toMatchObject({ status: 200, body: { removed: { pledges: 1, customers: 1 } } });
    expect(await holdings(owner)).toMatchObject({ customers: 0, pledges: 0 });
  }, 120_000);

  it("a created item type deleted between chunks: the commit stops naming it, and continues once the owner re-creates it", async () => {
    const owner = await shop("type_gone");
    const id = await review([row({ Item: "Kamarbandh" }), row({ No: "A-102", Name: "Lata Kushwaha", Item: "Kamarbandh" })]);
    const answered = await h.api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } });
    expect(answered.body.blockers).toMatchObject({ blocked: false });
    expect((await h.api.commit(id)).status).toBe(200);
    expect(await service.runChunk(owner.id, id, { pledges: 1, customers: 1 })).toMatchObject({ done: false });

    // The owner deletes the new type before the second pledge, which uses it, is written.
    const created = await prisma.pledgeItemType.findFirstOrThrow({ where: { userId: owner.id, label: "Kamarbandh" } });
    await prisma.pledgeItemType.delete({ where: { id: created.id } });
    const message = 'The item type "Kamarbandh" was deleted. Re-create this item type, or undo the import.';
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const stopped = { status: 500, body: { error: "The import stopped. Nothing was lost.", code: "COMMIT_FAILED", reason: "ITEM_TYPE_GONE" } };
    expect(await h.api.chunk(id)).toEqual(stopped);
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "FAILED", error: message });

    // Resume without re-creating it: the same stop, never a type brought back behind the owner's back.
    expect((await h.api.resume(id)).status).toBe(200);
    expect(await h.api.chunk(id)).toEqual(stopped);
    expect(await prisma.pledgeItemType.count({ where: { userId: owner.id } })).toBe(0);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Kamarbandh|Lata/);
    log.mockRestore();

    // The owner re-creates it (in another case): resume links to it and finishes.
    const again = await prisma.pledgeItemType.create({ data: { label: "kamarbandh", userId: owner.id, isDefault: false } });
    expect((await h.api.resume(id)).status).toBe(200);
    const { last } = await chunks(id);
    expect(last).toMatchObject({ status: 200, body: { done: true, counts: { pledges: 2, itemTypesCreated: 0 } } });
    expect(await prisma.importedRecord.findFirst({ where: { importId: id, entityType: "ITEM_TYPE" } })).toMatchObject({ entityId: again.id, action: "LINKED" });
    const labels = await prisma.pledgeItem.findMany({ where: { pledge: { customer: { userId: owner.id } } }, select: { itemType: true } });
    expect(labels.map((item) => item.itemType).sort()).toEqual(["Kamarbandh", "kamarbandh"]);

    // Undo leaves the owner's own type alone.
    expect(await h.api.undo(id)).toMatchObject({ status: 200, body: { removed: { pledges: 2, itemTypes: 0, itemTypesKept: 0 } } });
    expect(await prisma.pledgeItemType.count({ where: { id: again.id } })).toBe(1);
  }, 180_000);

  it("several deleted item types: one message names them all, also those of pledges of later chunks", async () => {
    const owner = await shop("types_gone");
    const id = await review([
      row({ Item: "Kamarbandh" }),
      row({ No: "A-102", Name: "Lata Kushwaha", Item: "Nath" }),
      row({ No: "A-103", Name: "Mohan Verma", Item: "Kamarbandh" }),
      row({ No: "A-104", Name: "Sunil Yadav", Item: "Bajuband" }),
      row({ No: "A-105", Name: "Gita Solanki" }),
    ]);
    const answered = await h.api.answers(id, {
      itemTypes: Object.fromEntries(["Kamarbandh", "Nath", "Bajuband"].map((label) => [label.toLowerCase(), { action: "CREATE", label }])),
    });
    expect(answered.body.blockers).toMatchObject({ blocked: false });
    expect((await h.api.commit(id)).status).toBe(200);
    const one = { pledges: 1, customers: 1 };
    expect(await service.runChunk(owner.id, id, one)).toMatchObject({ done: false });
    await prisma.pledgeItemType.deleteMany({ where: { userId: owner.id } });

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(service.runChunk(owner.id, id, one)).rejects.toMatchObject({ code: "COMMIT_FAILED", extra: { reason: "ITEM_TYPE_GONE" } });
    const error = async () => (await prisma.import.findUnique({ where: { id } }))?.error;
    expect(await error()).toBe('The item types "Nath", "Kamarbandh" and "Bajuband" were deleted. Re-create these item types, or undo the import.');

    // One is re-created: the next stop names only what is still missing.
    await prisma.pledgeItemType.create({ data: { label: "Nath", userId: owner.id, isDefault: false } });
    expect((await h.api.resume(id)).status).toBe(200);
    expect(await service.runChunk(owner.id, id, one)).toMatchObject({ done: false });
    await expect(service.runChunk(owner.id, id, one)).rejects.toMatchObject({ extra: { reason: "ITEM_TYPE_GONE" } });
    expect(await error()).toBe('The item types "Kamarbandh" and "Bajuband" were deleted. Re-create these item types, or undo the import.');
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Kamarbandh|Nath|Bajuband/);
    log.mockRestore();
    await prisma.pledgeItemType.createMany({ data: ["Kamarbandh", "Bajuband"].map((label) => ({ label, userId: owner.id, isDefault: false })) });
    expect((await h.api.resume(id)).status).toBe(200);
    expect((await chunks(id)).last).toMatchObject({ status: 200, body: { done: true, counts: { pledges: 5 } } });
  }, 180_000);

  it.each([
    // "कड़ी" typed with the precomposed U+095C; the file and the import have U+0921 U+093C.
    ["a Hindi type re-created with a precomposed letter", "क\u0921\u093Cी", "क\u095Cी"],
    ["a type re-created with two spaces", "Nath Set", "Nath  Set"],
  ])("%s is recognised on resume", async (name, label, again) => {
    const owner = await shop(`type_${name.replace(/\W+/g, "_")}`);
    expect(again).not.toBe(label);
    const id = await review([row({ Item: label }), row({ No: "A-102", Name: "Lata Kushwaha", Item: label })]);
    const open = (await h.api.read(id, "?itemTypes=1")).body.stage as { itemTypeLines: { key: string }[] };
    const key = open.itemTypeLines[0]?.key ?? "";
    const answered = await h.api.answers(id, { itemTypes: { [key]: { action: "CREATE", label } } });
    expect(answered.body.blockers).toMatchObject({ blocked: false });
    expect((await h.api.commit(id)).status).toBe(200);
    expect(await service.runChunk(owner.id, id, { pledges: 1, customers: 1 })).toMatchObject({ done: false });

    const created = await prisma.pledgeItemType.findFirstOrThrow({ where: { userId: owner.id } });
    expect(created.label).toBe(label);
    await prisma.pledgeItemType.delete({ where: { id: created.id } });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await h.api.chunk(id)).toMatchObject({ status: 500, body: { reason: "ITEM_TYPE_GONE" } });
    log.mockRestore();

    const recreated = await prisma.pledgeItemType.create({ data: { label: again, userId: owner.id, isDefault: false } });
    expect((await h.api.resume(id)).status).toBe(200);
    expect((await chunks(id)).last).toMatchObject({ status: 200, body: { done: true, counts: { pledges: 2, itemTypesCreated: 0 } } });
    expect(await prisma.importedRecord.findFirst({ where: { importId: id, entityType: "ITEM_TYPE" } })).toMatchObject({ entityId: recreated.id, action: "LINKED" });
    // The second pledge carries the catalogue's spelling; nothing was created beside it.
    const labels = (await prisma.pledgeItem.findMany({ where: { pledge: { customer: { userId: owner.id } } }, select: { itemType: true } })).map((item) => item.itemType);
    expect(labels.sort()).toEqual([label, again].sort());
    expect(await prisma.pledgeItemType.count({ where: { userId: owner.id } })).toBe(1);
  }, 180_000);

  it("undo removes exactly what the import created and keeps linked customers", async () => {
    const owner = await shop("undo");
    const existing = await prisma.customer.create({ data: { userId: owner.id, name: "Gita Solanki", region: "Khargone", address: "Old Road" } });
    const old = await prisma.pledge.create({
      data: {
        customerId: existing.id,
        pledgeDate: new Date("2025-01-10"),
        loanAmount: "9000",
        interestRate: "24",
        compoundingDuration: "YEARLY",
        status: "ACTIVE",
        items: { create: [{ itemType: "Ring", metalType: "GOLD", grossWeight: "5", netWeight: "4", purity: "91.6", netWeightOfMetal: "3.664" }] },
      },
    });
    const id = await review([
      row({ Item: "Kamarbandh" }),
      row({ No: "A-102", Name: "Lata Kushwaha", Item: "Nath" }),
      row({ No: "A-103", Name: "Gita Solanki" }),
      row({ No: "A-104", Name: "Mohan Verma", Released: "2026-06-01" }),
    ]);
    const answered = await h.api.answers(id, {
      existingCustomers: { "customer:4": { action: "LINK", customerId: existing.id } },
      itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" }, nath: { action: "CREATE", label: "Nath" } },
    });
    expect(answered.body.blockers).toMatchObject({ blocked: false });
    const before = await holdings(owner);
    expect(before).toMatchObject({ customers: 1, pledges: 1, items: 1, audits: 0, types: 0 });

    const done = await commit(id);
    expect(done.body.counts).toMatchObject({ customersCreated: 3, customersLinked: 1, pledges: 4, itemTypesCreated: 2 });
    expect(await holdings(owner)).toMatchObject({ customers: 4, pledges: 5, items: 5, audits: 4, types: 2 });
    // One of the new types is now also used by a pledge the import did not create.
    await prisma.pledgeItem.create({ data: { pledgeId: old.id, itemType: "Kamarbandh", metalType: "SILVER", grossWeight: "50", netWeight: "45", purity: "80", netWeightOfMetal: "36" } });

    const undone = await h.api.undo(id);
    expect(undone).toEqual({ status: 200, body: { status: "UNDONE", removed: { pledges: 4, customers: 3, itemTypes: 1, itemTypesKept: 1 } } });

    // Back to what the shop had, plus the item added by hand and the type it uses.
    expect(await holdings(owner)).toEqual({ ...before, items: 2, types: 1 });
    expect((await prisma.pledgeItemType.findMany({ where: { userId: owner.id } })).map((type) => type.label)).toEqual(["Kamarbandh"]);
    const kept = await prisma.customer.findUnique({ where: { id: existing.id }, include: { pledges: true } });
    expect(kept).toMatchObject({ name: "Gita Solanki", address: "Old Road", updatedAt: existing.updatedAt });
    expect(kept?.pledges.map((pledge) => pledge.id)).toEqual([old.id]);
    // The import stays as history, with its records.
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "UNDONE" });
    expect((await prisma.import.findUnique({ where: { id } }))?.undoneAt).toBeInstanceOf(Date);
    expect(await prisma.importedRecord.count({ where: { importId: id } })).toBe(10);
    expect(await h.api.undo(id)).toMatchObject({ status: 409, body: { code: "NOT_UNDOABLE" } });
  }, 180_000);

  it("undo of a FAILED import leaves no item text of the file in Import.staged, like finish", async () => {
    const owner = await shop("undo_strip");
    const id = await review([
      row({ Item: "Payal (N)" }),
      row({ No: "A-102", Name: "Lata Kushwaha", Item: "Zanjeer Payal" }),
      row({ No: "A-103", Name: "Meena Sahu", Item: "Kamarbandh" }),
    ]);
    await h.api.answers(id, {
      itemTypes: { "zanjeer anklet": { action: "MAP", label: "Anklet" }, kamarbandh: { action: "CREATE", label: "Kamarbandh" } },
    });
    const before = JSON.stringify((await prisma.import.findUnique({ where: { id } }))?.staged);
    expect(before).toContain("Zanjeer Payal");
    expect(before).toMatch(/"newItemTypes": ?\["Kamarbandh"\]/);
    expect((await h.api.commit(id)).status).toBe(200);
    await service.runChunk(owner.id, id, { pledges: 1, customers: 1 });
    await prisma.import.update({ where: { id }, data: { status: "FAILED" } });

    expect((await h.api.undo(id)).status).toBe(200);
    const after = await prisma.import.findUnique({ where: { id } });
    expect(after).toMatchObject({ status: "UNDONE" });
    const text = JSON.stringify(after?.staged);
    expect(text).not.toContain("Payal");
    expect(text).not.toContain("Kamarbandh");
    expect(after?.staged).toMatchObject({ stage: { openQuestions: [], notices: [], itemTypeLines: [], itemTypeList: [], newItemTypes: [] } });
    // The numbers stay for the list, as after a commit.
    expect(after?.staged).toMatchObject({ stage: { counts: { pledges: 3 } } });
  }, 120_000);

  it("undo keeps a created item type that an inventory item uses, and removes the one nothing uses", async () => {
    const owner = await shop("undo_inventory");
    const id = await review([row({ Item: "Kamarbandh" }), row({ No: "A-102", Name: "Lata Kushwaha", Item: "Nath" })]);
    const answered = await h.api.answers(id, {
      itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" }, nath: { action: "CREATE", label: "Nath" } },
    });
    expect(answered.body.blockers).toMatchObject({ blocked: false });
    await commit(id);
    expect(await holdings(owner)).toMatchObject({ pledges: 2, types: 2 });

    // The shop bought a Kamarbandh directly: an inventory item carries the label.
    await prisma.inventoryItem.create({
      data: {
        ownerId: owner.id,
        sourceType: "DIRECT_PURCHASE",
        description: "Kamarbandh",
        itemType: "Kamarbandh",
        metalType: "Silver",
        grossWeight: "100",
        acquiredCost: "5000",
        sellerName: "Test Seller",
      },
    });

    const undone = await h.api.undo(id);
    expect(undone).toEqual({ status: 200, body: { status: "UNDONE", removed: { pledges: 2, customers: 2, itemTypes: 1, itemTypesKept: 1 } } });
    expect((await prisma.pledgeItemType.findMany({ where: { userId: owner.id } })).map((type) => type.label)).toEqual(["Kamarbandh"]);
    expect(await prisma.inventoryItem.count({ where: { ownerId: owner.id } })).toBe(1);
    // A committed import's stored list of new types is emptied by undo too.
    expect((await prisma.import.findUnique({ where: { id } }))?.staged).toMatchObject({ stage: { newItemTypes: [] } });
  }, 120_000);

  it("undo keeps a created item type that an item writes in another case or spacing", async () => {
    const owner = await shop("undo_labelkey");
    const existing = await prisma.customer.create({ data: { userId: owner.id, name: "Gita Solanki", region: "Khargone", address: "Old Road" } });
    const old = await prisma.pledge.create({
      data: {
        customerId: existing.id,
        pledgeDate: new Date("2025-01-10"),
        loanAmount: "9000",
        interestRate: "24",
        compoundingDuration: "YEARLY",
        status: "ACTIVE",
        items: { create: [{ itemType: "Ring", metalType: "GOLD", grossWeight: "5", netWeight: "4", purity: "91.6", netWeightOfMetal: "3.664" }] },
      },
    });
    const id = await review([
      row({ Item: "Nath Set" }),
      row({ No: "A-102", Name: "Lata Kushwaha", Item: "Kamarbandh" }),
      row({ No: "A-103", Name: "Mohan Verma", Item: "Bajuband" }),
    ]);
    const answered = await h.api.answers(id, {
      itemTypes: {
        "nath set": { action: "CREATE", label: "Nath Set" },
        kamarbandh: { action: "CREATE", label: "Kamarbandh" },
        bajuband: { action: "CREATE", label: "Bajuband" },
      },
    });
    expect(answered.body.blockers).toMatchObject({ blocked: false });
    await commit(id);
    expect(await holdings(owner)).toMatchObject({ pledges: 4, types: 3 });

    // A pledge the import did not create says "nath set"; an inventory item says "  KAMARBANDH ".
    await prisma.pledgeItem.create({ data: { pledgeId: old.id, itemType: "nath set", metalType: "GOLD", grossWeight: "8", netWeight: "7", purity: "91.6", netWeightOfMetal: "6.412" } });
    await prisma.inventoryItem.create({
      data: {
        ownerId: owner.id,
        sourceType: "DIRECT_PURCHASE",
        description: "Kamarbandh",
        itemType: "  KAMARBANDH ",
        metalType: "Silver",
        grossWeight: "100",
        acquiredCost: "5000",
        sellerName: "Test Seller",
      },
    });

    const undone = await h.api.undo(id);
    expect(undone).toEqual({ status: 200, body: { status: "UNDONE", removed: { pledges: 3, customers: 3, itemTypes: 1, itemTypesKept: 2 } } });
    expect((await prisma.pledgeItemType.findMany({ where: { userId: owner.id }, orderBy: { label: "asc" } })).map((type) => type.label)).toEqual([
      "Kamarbandh",
      "Nath Set",
    ]);
  }, 120_000);

  it("undo is refused after a payment, a release, an edit and a new pledge, and removes nothing", async () => {
    const owner = await shop("refuse");
    const id = await review([
      row(),
      row({ No: "A-102", Name: "Lata Kushwaha" }),
      row({ No: "A-103", Name: "Mohan Verma" }),
      row({ No: "A-104", Name: "Sunil Yadav" }),
    ]);
    await commit(id);
    const have = await holdings(owner);
    const pledges = await prisma.pledge.findMany({ where: { customer: { userId: owner.id } }, include: { customer: true } });
    const of = (name: string) => {
      const found = pledges.find((pledge) => pledge.customer.name === name);
      if (!found) throw new Error(`no pledge for ${name}`);
      return found;
    };

    // A payment, through the app's own route.
    const paid = of("Ramesh Barde");
    const payment = await app.payments.POST(jsonRequest("POST", { amount: "500", type: "REPAYMENT_INTEREST" }), pledgeCtx(paid.customerId, paid.id));
    expect(payment.status).toBeLessThan(300);
    let refused = await h.api.undo(id);
    expect(refused).toMatchObject({ status: 409, body: { code: "UNDO_BLOCKED", error: "This import can no longer be undone." } });
    expect(undoCodes(refused)).toEqual(["HAS_CASH_ENTRIES", "HAS_PAYMENTS"]);
    expect(refused.body.reasons).toContainEqual({ code: "HAS_PAYMENTS", count: 1, message: "1 payment has been recorded on imported pledges." });

    // A release.
    const freed = of("Lata Kushwaha");
    const release = await app.pledge.PATCH(jsonRequest("PATCH", { releaseDate: "2026-10-01", allowCompounding: false, compoundingDuration: "YEARLY" }), pledgeCtx(freed.customerId, freed.id));
    expect(release.status).toBe(200);
    refused = await h.api.undo(id);
    expect(undoCodes(refused)).toEqual(["HAS_CASH_ENTRIES", "HAS_PAYMENTS", "PLEDGE_CHANGED", "PLEDGE_CLOSED"]);

    // An edit of a created customer, and a pledge added by hand to another.
    const edited = of("Mohan Verma");
    const patch = await app.customer.PATCH(jsonRequest("PATCH", { address: "New Colony" }), { params: Promise.resolve({ customerId: edited.customerId }) });
    expect(patch.status).toBe(200);
    await prisma.pledge.create({
      data: { customerId: of("Sunil Yadav").customerId, pledgeDate: new Date("2026-11-01"), loanAmount: "1000", interestRate: "24", compoundingDuration: "YEARLY", status: "ACTIVE" },
    });
    refused = await h.api.undo(id);
    expect(undoCodes(refused)).toEqual(["CUSTOMER_CHANGED", "CUSTOMER_HAS_OTHER_PLEDGES", "HAS_CASH_ENTRIES", "HAS_PAYMENTS", "PLEDGE_CHANGED", "PLEDGE_CLOSED"]);
    // No reason carries a name.
    expect(JSON.stringify(refused.body)).not.toMatch(/Ramesh|Lata|Mohan|Sunil/);

    // Nothing was removed, and the import is still committed.
    expect(await holdings(owner)).toMatchObject({ customers: have.customers, pledges: have.pledges + 1, items: have.items });
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "COMMITTED", undoneAt: null });
  }, 180_000);

  it("undo is refused after a pin, a portal block and a sale to inventory, each for its own reason", async () => {
    const owner = await shop("refuse_more");
    const id = await review([row(), row({ No: "A-102", Name: "Lata Kushwaha" }), row({ No: "A-103", Name: "Mohan Verma" })]);
    await commit(id);
    const pledges = await prisma.pledge.findMany({ where: { customer: { userId: owner.id } }, include: { customer: true } });
    const of = (name: string) => {
      const found = pledges.find((pledge) => pledge.customer.name === name);
      if (!found) throw new Error(`no pledge for ${name}`);
      return found;
    };
    const customerCtx = (customerId: string) => ({ params: Promise.resolve({ customerId }) });
    const reasons = async () => {
      const refused = await h.api.undo(id);
      expect(refused.status).toBe(409);
      return refused.body.reasons as { code: string; count: number }[];
    };

    // Pinning a created customer is an owner action.
    expect((await app.pin.PATCH(new Request("http://test/x", { method: "PATCH" }), customerCtx(of("Ramesh Barde").customerId))).status).toBe(200);
    expect(await reasons()).toMatchObject([{ code: "CUSTOMER_CHANGED", count: 1 }]);

    // So is blocking a created customer's portal.
    expect((await app.portal.PATCH(new Request("http://test/x", { method: "PATCH" }), customerCtx(of("Lata Kushwaha").customerId))).status).toBe(200);
    expect(await reasons()).toMatchObject([{ code: "CUSTOMER_CHANGED", count: 2 }]);

    // Selling an imported pledge to inventory, through the app's own route.
    const sold = of("Mohan Verma");
    const sale = await app.sell.POST(jsonRequest("POST", { buyPrice: 4000, saleDate: new Date().toISOString() }), pledgeCtx(sold.customerId, sold.id));
    expect(sale.status).toBeLessThan(300);
    const after = await reasons();
    expect(after).toContainEqual(expect.objectContaining({ code: "HAS_INVENTORY", count: 1 }));
    expect(after.map((reason) => reason.code).sort()).toEqual(["CUSTOMER_CHANGED", "HAS_CASH_ENTRIES", "HAS_INVENTORY", "PLEDGE_CHANGED", "PLEDGE_CLOSED"]);

    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "COMMITTED" });
    expect(await prisma.inventoryItem.count({ where: { ownerId: owner.id, sourcePledgeId: sold.id } })).toBe(1);
  }, 180_000);

  it("undo is refused by a cash entry on a created customer, even after the pledge it came from is deleted", async () => {
    const owner = await shop("refuse_cash");
    const id = await review([row()]);
    await commit(id);
    const customer = await prisma.customer.findFirstOrThrow({ where: { userId: owner.id } });

    // The owner adds a pledge for the imported customer (a cash entry), then deletes it (a reversal).
    const fd = new FormData();
    fd.set("loanAmount", "1000");
    fd.set("interestRate", "24");
    fd.set("compoundingDuration", "YEARLY");
    fd.set("pledgeDate", "2026-11-01");
    fd.set("items", JSON.stringify([{ itemType: "Ring", metalType: "GOLD", grossWeight: "10", netWeight: "9", purity: "91.6" }]));
    const created = await app.pledges.POST(new NextRequest(`http://test/api/customers/${customer.id}/pledges`, { method: "POST", body: fd }), {
      params: Promise.resolve({ customerId: customer.id }),
    });
    expect(created.status).toBe(201);
    const pledgeId = ((await created.json()) as { id: string }).id;
    const removed = await app.pledge.DELETE(new Request("http://test/x", { method: "DELETE" }), pledgeCtx(customer.id, pledgeId));
    expect(removed.status).toBe(200);
    expect(await prisma.cashEntry.count({ where: { userId: owner.id, customerId: customer.id } })).toBeGreaterThan(0);

    // No other pledge is left, nothing else changed: the cash entries alone refuse undo.
    const refused = await h.api.undo(id);
    expect(refused.status).toBe(409);
    expect(undoCodes(refused)).toEqual(["HAS_CASH_ENTRIES"]);
    expect(await holdings(owner)).toMatchObject({ customers: 1, pledges: 1 });
  }, 180_000);

  it("the fingerprint is the same in an Asia/Kolkata database session", async () => {
    const owner = await shop("fingerprint_tz");
    const id = await review([row({ Released: "2026-06-01" }), row({ No: "A-102", Name: "Lata Kushwaha" })]);
    await commit(id);
    const { CUSTOMER_FINGERPRINT, PLEDGE_FINGERPRINT } = await import("../../lib/import/commit/fingerprintSql");

    const rows = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Kolkata'`;
      const zone = await tx.$queryRaw<{ zone: string }[]>`SELECT current_setting('TimeZone') AS zone`;
      const pledges = await tx.$queryRaw<{ stored: string | null; now: string }[]>`
        SELECT d."fingerprint" AS stored, ${PLEDGE_FINGERPRINT} AS now
        FROM "pledges" p
        JOIN "customers" c ON c."id" = p."customerId" AND c."userId" = ${owner.id}
        JOIN "imported_records" d ON d."entityId" = p."id" AND d."importId" = ${id} AND d."entityType" = 'PLEDGE'`;
      const customers = await tx.$queryRaw<{ stored: string | null; now: string }[]>`
        SELECT d."fingerprint" AS stored, ${CUSTOMER_FINGERPRINT} AS now
        FROM "customers" c
        JOIN "imported_records" d ON d."entityId" = c."id" AND d."importId" = ${id} AND d."entityType" = 'CUSTOMER'
        WHERE c."userId" = ${owner.id}`;
      return { zone: zone[0]?.zone, pledges, customers };
    });
    expect(rows.zone).toBe("Asia/Kolkata");
    expect(rows.pledges).toHaveLength(2);
    expect(rows.customers).toHaveLength(2);
    for (const entry of [...rows.pledges, ...rows.customers]) {
      expect(entry.stored).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.now).toBe(entry.stored);
    }
    // And undo, which recomputes them, finds nothing changed.
    expect(await h.api.undo(id)).toMatchObject({ status: 200, body: { removed: { pledges: 2, customers: 2 } } });
  }, 120_000);

  it("the risk job's automatic updates do not block undo; an owner edit does", async () => {
    const first = await shop("risk_a");
    const freeId = await review([row(), row({ No: "A-102", Name: "Lata Kushwaha" })]);
    await commit(freeId);
    const second = await shop("risk_b");
    const editedId = await review([row(), row({ No: "A-102", Name: "Lata Kushwaha" })]);
    await commit(editedId);

    // The real job, over the whole book.
    const run = await reply(await app.risk.POST(new NextRequest("http://test/api/cron/evaluate-risk", { method: "POST", headers: { "x-cron-secret": CRON_SECRET } })));
    expect(run.status).toBe(200);
    expect(run.body.skipped).not.toBe(true);
    for (const owner of [first, second]) {
      const pledges = await prisma.pledge.findMany({ where: { customer: { userId: owner.id } } });
      expect(pledges).toHaveLength(2);
      // It really wrote to the imported pledges.
      for (const pledge of pledges) {
        expect(pledge.lastEvaluatedAt).toBeInstanceOf(Date);
        expect(pledge.lastAmountOwed).not.toBeNull();
      }
    }

    // Shop B: an owner edit after the job → refused, and for that reason only.
    session.clerkUserId = second.clerkUserId;
    const customer = await prisma.customer.findFirst({ where: { userId: second.id, name: "Lata Kushwaha" } });
    if (!customer) throw new Error("no customer");
    const patch = await app.customer.PATCH(jsonRequest("PATCH", { mobile: "9876543210" }), { params: Promise.resolve({ customerId: customer.id }) });
    expect(patch.status).toBe(200);
    const refused = await h.api.undo(editedId);
    expect(refused.status).toBe(409);
    expect(refused.body.reasons).toEqual([{ code: "CUSTOMER_CHANGED", count: 1, message: "1 imported customer has been changed since the import." }]);
    expect(await holdings(second)).toMatchObject({ customers: 2, pledges: 2 });

    // Shop A: only the job touched it → undo is allowed.
    session.clerkUserId = first.clerkUserId;
    expect(await h.api.undo(freeId)).toMatchObject({ status: 200, body: { status: "UNDONE", removed: { pledges: 2, customers: 2 } } });
    expect(await holdings(first)).toMatchObject({ customers: 0, pledges: 0, items: 0, audits: 0 });
  }, 300_000);

  it("delete route: a pledge with only an IMPORTED audit is deletable; any other audit, or a closed pledge, is refused", async () => {
    const owner = await shop("delete");
    const id = await review([
      row(),
      row({ No: "A-102", Name: "Lata Kushwaha" }),
      row({ No: "A-103", Name: "Mohan Verma", Released: "2026-06-01" }),
    ]);
    await commit(id);
    const pledges = await prisma.pledge.findMany({ where: { customer: { userId: owner.id } }, include: { customer: true } });
    const of = (name: string) => {
      const found = pledges.find((pledge) => pledge.customer.name === name);
      if (!found) throw new Error(`no pledge for ${name}`);
      return found;
    };
    const remove = async (pledge: { id: string; customerId: string }) =>
      reply(await app.pledge.DELETE(new Request("http://test/x", { method: "DELETE" }), pledgeCtx(pledge.customerId, pledge.id)));

    // Another shop cannot delete it.
    await shop("delete_other");
    expect((await remove(of("Ramesh Barde"))).status).toBe(404);
    session.clerkUserId = owner.clerkUserId;

    // Any other audit row still blocks, and the IMPORTED row stays with it.
    const guarded = of("Lata Kushwaha");
    const extra = await prisma.pledgeAudit.create({
      data: { pledgeId: guarded.id, action: "RECALCULATED", principal: "5000", interestRate: "24", allowCompounding: true, compoundingDuration: "YEARLY", calculationVersion: 1, netWeightOfGold: "0", netWeightOfSilver: "0" },
    });
    expect(await remove(guarded)).toMatchObject({ status: 400, body: { error: "AUDIT_RECORDS_EXIST", auditCount: 1 } });
    expect(await prisma.pledgeAudit.count({ where: { pledgeId: guarded.id } })).toBe(2);
    // An imported RELEASED pledge is closed: refused as any released pledge.
    expect((await remove(of("Mohan Verma"))).status).toBe(400);

    // Only an IMPORTED audit: deleted like a freshly created pledge, with its audit row and items.
    const plain = of("Ramesh Barde");
    expect(await remove(plain)).toEqual({ status: 200, body: { success: true } });
    expect(await prisma.pledge.count({ where: { id: plain.id } })).toBe(0);
    expect(await prisma.pledgeAudit.count({ where: { pledgeId: plain.id } })).toBe(0);
    expect(await prisma.pledgeItem.count({ where: { pledgeId: plain.id } })).toBe(0);
    expect(await holdings(owner)).toMatchObject({ pledges: 2, cash: 0 });

    // Undo skips the pledge that is already gone, and removes the rest once the extra audit is not there.
    expect(undoCodes(await h.api.undo(id))).toEqual(["PLEDGE_CLOSED"]);
    await prisma.pledgeAudit.delete({ where: { id: extra.id } });
    expect(await h.api.undo(id)).toMatchObject({ status: 200, body: { removed: { pledges: 2, customers: 3 } } });
    expect(await holdings(owner)).toMatchObject({ customers: 0, pledges: 0, audits: 0 });
  }, 180_000);

  it("imported closed pledges say 'no release details' on the detail API and the Released report; an in-app release does not", async () => {
    const owner = await shop("noreleasedetails");
    const id = await review([
      row({ Released: "2026-09-01" }), // imported RELEASED
      row({ No: "A-102", Name: "Lata Kushwaha", Status: "Sold", Sale: "4000.50" }), // imported SOLD
      row({ No: "A-103", Name: "Mohan Verma" }), // imported ACTIVE, released in the app below
      row({ No: "A-104", Name: "Sunil Yadav" }), // imported ACTIVE, left alone
    ]);
    await commit(id);
    const pledges = await prisma.pledge.findMany({ where: { customer: { userId: owner.id } }, include: { customer: true } });
    const of = (name: string) => {
      const found = pledges.find((pledge) => pledge.customer.name === name);
      if (!found) throw new Error(`no pledge for ${name}`);
      return found;
    };
    const detail = async (pledge: { id: string; customerId: string }) => {
      const reply = await app.pledge.GET(new Request("http://test/x"), pledgeCtx(pledge.customerId, pledge.id));
      expect(reply.status).toBe(200);
      return ((await reply.json()) as { pledge: Record<string, unknown> }).pledge;
    };

    // Imported RELEASED and SOLD: flagged. The sale price is the stored value.
    expect(await detail(of("Ramesh Barde"))).toMatchObject({ status: "RELEASED", importedNoRelease: true, receivableAmount: null });
    expect(await detail(of("Lata Kushwaha"))).toMatchObject({ status: "SOLD", importedNoRelease: true, receivableAmount: null, salePrice: "4000.5" });
    // Imported ACTIVE: open, so not flagged.
    expect(await detail(of("Sunil Yadav"))).toMatchObject({ status: "ACTIVE", importedNoRelease: false });

    // Released in the app: a real RELEASED audit exists, so the real figures show and the flag is false.
    const open = of("Mohan Verma");
    const release = await app.pledge.PATCH(jsonRequest("PATCH", { releaseDate: "2026-10-01", allowCompounding: false, compoundingDuration: "YEARLY" }), pledgeCtx(open.customerId, open.id));
    expect(release.status).toBe(200);
    expect(await detail(open)).toMatchObject({ status: "RELEASED", importedNoRelease: false });

    // The Released report: two rows with figures-or-not, totals only from the one with figures.
    const report = await reply(await app.reports.GET(new NextRequest("http://test/api/reports/pledges?status=released")));
    expect(report.status).toBe(200);
    const rows = report.body.rows as { customerName: string; noReleaseDetails?: boolean; interestAccrued: number; loanAmount: number }[];
    expect(rows.map((r) => [r.customerName, r.noReleaseDetails === true]).sort()).toEqual([
      ["Mohan Verma", false],
      ["Ramesh Barde", true],
    ]);
    const real = rows.find((r) => r.customerName === "Mohan Verma");
    const totals = report.body.totals as { count: number; loanAmount: number; interestAccrued: number; receivableAmount: number };
    expect(real?.interestAccrued).toBeGreaterThan(0);
    expect(totals.count).toBe(2);
    expect(totals.loanAmount).toBe(10000); // both loans count
    expect(totals.interestAccrued).toBe(real?.interestAccrued); // only the pledge with figures
    expect(totals.receivableAmount).toBe(5000 + (real?.interestAccrued ?? 0));
  }, 180_000);

  it("another shop cannot see the flag of a pledge it does not own", async () => {
    const owner = await shop("flag_owner");
    const id = await review([row({ Released: "2026-09-01" })]);
    await commit(id);
    const pledge = await prisma.pledge.findFirstOrThrow({ where: { customer: { userId: owner.id } } });
    await shop("flag_other");
    const reply = await app.pledge.GET(new Request("http://test/x"), pledgeCtx(pledge.customerId, pledge.id));
    expect(reply.status).toBe(404);
  }, 120_000);

  it("another shop cannot chunk, resume or undo a committed import, in the real database", async () => {
    const owner = await shop("tenant");
    const id = await review([row()]);
    await commit(id);
    const have = await holdings(owner);
    await shop("tenant_other");
    for (const call of [h.api.commit, h.api.chunk, h.api.resume, h.api.undo]) {
      expect(await call(id)).toEqual({ status: 404, body: { error: "Not Found", code: "NOT_FOUND" } });
    }
    expect(await holdings(owner)).toEqual(have);
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "COMMITTED" });
  }, 120_000);

  // ─── The Item types step: joining, find-or-create, undo ──────────────────

  /** The shop's own item types, by label. */
  const typesOf = async (owner: Shop) =>
    (await prisma.pledgeItemType.findMany({ where: { userId: owner.id }, orderBy: { label: "asc" } })).map((type) => type.label);
  const itemLabels = async (owner: Shop) =>
    (await prisma.pledgeItem.findMany({ where: { pledge: { customer: { userId: owner.id } } }, select: { itemType: true } })).map((item) => item.itemType).sort();

  it("a new name equal to a type the shop has joins it: nothing created, no record, and undo leaves it alone", async () => {
    const owner = await shop("type_join");
    await prisma.pledgeItemType.create({ data: { label: "Payal", userId: owner.id, isDefault: false } });
    // "Payel" is read as Anklet automatically; the owner makes it the shop's own "Payal" by typing "payal".
    const id = await review([row({ Item: "Payel" }), row({ No: "A-102", Name: "Lata Kushwaha", Item: "Payel" })]);
    const answered = await h.api.answers(id, { itemTypes: { anklet: { action: "CREATE", label: "payal" } } });
    expect(answered.body.blockers).toMatchObject({ blocked: false });
    const done = await commit(id);
    expect(done.body.counts).toMatchObject({ pledges: 2, itemTypesCreated: 0 });
    expect(await prisma.importedRecord.count({ where: { importId: id, entityType: "ITEM_TYPE" } })).toBe(0);
    expect(await itemLabels(owner)).toEqual(["Payal", "Payal"]);
    expect(await h.api.undo(id)).toMatchObject({ status: 200, body: { removed: { pledges: 2, itemTypes: 0 } } });
    expect(await typesOf(owner)).toEqual(["Payal"]);
  }, 120_000);

  it("a type the owner creates in the app during review is joined at the start: never a second one", async () => {
    const owner = await shop("type_app");
    const id = await review([row({ Item: "Kamarbandh" })]);
    expect((await h.api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } })).body.blockers).toMatchObject({ blocked: false });
    // The app's own route, in another case.
    const appTypes = await import("../../app/api/item-types/route");
    const created = await reply(await appTypes.POST(new NextRequest("http://test/api/item-types", { method: "POST", body: JSON.stringify({ label: "KAMARBANDH" }) })));
    expect(created.status).toBe(201);
    const done = await commit(id);
    expect(done.body.counts).toMatchObject({ pledges: 1, itemTypesCreated: 0 });
    expect(await typesOf(owner)).toEqual(["KAMARBANDH"]);
    expect(await itemLabels(owner)).toEqual(["KAMARBANDH"]);
    expect(await h.api.undo(id)).toMatchObject({ status: 200, body: { removed: { itemTypes: 0 } } });
    expect(await typesOf(owner)).toEqual(["KAMARBANDH"]);
  }, 120_000);

  it("a type created between the start and the chunk is linked by name, not created again", async () => {
    const owner = await shop("type_between");
    const id = await review([row({ Item: "Kamarbandh" })]);
    await h.api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } });
    expect((await h.api.commit(id)).status).toBe(200);
    // Another case: the same name by labelKey.
    const mine = await prisma.pledgeItemType.create({ data: { label: "kamarbandh", userId: owner.id, isDefault: false } });
    const { last } = await chunks(id);
    expect(last).toMatchObject({ status: 200, body: { done: true, counts: { itemTypesCreated: 0 } } });
    expect(await prisma.importedRecord.findFirst({ where: { importId: id, entityType: "ITEM_TYPE" } })).toMatchObject({ entityId: mine.id, action: "LINKED" });
    expect(await typesOf(owner)).toEqual(["kamarbandh"]);
  }, 120_000);

  it("the same label written by another session while the chunk inserts it: the chunk waits, then links it (no failure, no duplicate)", async () => {
    const owner = await shop("type_race");
    const id = await review([row({ Item: "Kamarbandh" })]);
    await h.api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "Kamarbandh" } } });
    expect((await h.api.commit(id)).status).toBe(200);
    let chunk: Promise<Reply> | undefined;
    await prisma.$transaction(async (tx) => {
      await tx.pledgeItemType.create({ data: { label: "Kamarbandh", userId: owner.id, isDefault: false } });
      const pid = await pidOf(tx);
      chunk = h.api.chunk(id);
      chunk.catch(() => {});
      // The chunk's insert of the same label waits on this uncommitted row.
      await waitUntilBlockedBy(pid, "the chunk's insert");
    }, { timeout: 20_000 });
    const last = await chunk;
    expect(last).toMatchObject({ status: 200, body: { done: true, counts: { itemTypesCreated: 0 } } });
    expect(await typesOf(owner)).toEqual(["Kamarbandh"]);
    expect(await prisma.importedRecord.findFirst({ where: { importId: id, entityType: "ITEM_TYPE" } })).toMatchObject({ action: "LINKED" });
  }, 120_000);

  it("new types are created once across chunks, a repeated chunk and a resume", async () => {
    const owner = await shop("type_once");
    const id = await review([
      row({ Item: "Kamarbandh" }),
      row({ No: "A-102", Name: "Lata Kushwaha", Item: "Hasli" }),
      row({ No: "A-103", Name: "Mohan Verma", Item: "Kamarbandh" }),
    ]);
    // Two lines give one new name in two spellings: one new type.
    await h.api.answers(id, {
      itemTypes: { kamarbandh: { action: "CREATE", label: "Jhumka" }, hasli: { action: "CREATE", label: "JHUMKA" } },
    });
    expect((await h.api.commit(id)).status).toBe(200);
    const one = { pledges: 1, customers: 1 };
    await service.runChunk(owner.id, id, one);
    await service.runChunk(owner.id, id, one);
    // A failure, then resume.
    await prisma.import.update({ where: { id }, data: { status: "FAILED" } });
    expect((await h.api.resume(id)).status).toBe(200);
    const { last } = await chunks(id);
    expect(last).toMatchObject({ status: 200, body: { done: true, counts: { pledges: 3, itemTypesCreated: 1 } } });
    expect(await chunks(id)).toMatchObject({ last: { status: 200, body: { done: true } } });
    expect(await typesOf(owner)).toEqual(["Jhumka"]);
    expect(await itemLabels(owner)).toEqual(["Jhumka", "Jhumka", "Jhumka"]);
    expect(await prisma.importedRecord.count({ where: { importId: id, entityType: "ITEM_TYPE" } })).toBe(1);
  }, 180_000);

  it("a pre-existing type chosen on the step and then deleted: the start re-stages and refuses; nothing is written", async () => {
    const owner = await shop("type_deleted");
    const mine = await prisma.pledgeItemType.create({ data: { label: "Bajuband", userId: owner.id, isDefault: false } });
    const id = await review([row({ Item: "Kamarbandh" })]);
    expect((await h.api.answers(id, { itemTypes: { kamarbandh: { action: "MAP", label: "Bajuband" } } })).body.blockers).toMatchObject({ blocked: false });
    await prisma.pledgeItemType.delete({ where: { id: mine.id } });
    expect(await h.api.commit(id)).toMatchObject({ status: 409, body: { code: "BLOCKED" } });
    const lines = ((await h.api.read(id, "?itemTypes=1")).body.stage as { itemTypeLines: { key: string; needsType: boolean }[] }).itemTypeLines;
    expect(lines).toMatchObject([{ key: "kamarbandh", needsType: true }]);
    expect(await holdings(owner)).toMatchObject({ customers: 0, pledges: 0, types: 0 });
  }, 120_000);

  it("the shop's list writes a name twice: the commit writes the spelling staging showed, and creates nothing", async () => {
    const owner = await shop("type_twice");
    await prisma.pledgeItemType.create({ data: { label: "Nath Set", userId: owner.id, isDefault: false, createdAt: new Date("2025-01-01") } });
    await prisma.pledgeItemType.create({ data: { label: "nath  set", userId: owner.id, isDefault: false, createdAt: new Date("2025-02-01") } });
    const id = await review([row({ Item: "Kamarbandh" })]);
    await h.api.answers(id, { itemTypes: { kamarbandh: { action: "CREATE", label: "NATH SET" } } });
    const lines = ((await h.api.read(id, "?itemTypes=1")).body.stage as { itemTypeLines: { labels: string[]; duplicateInCatalogue?: boolean }[] }).itemTypeLines;
    expect(lines[0]).toMatchObject({ labels: ["Nath Set"], duplicateInCatalogue: true });
    await commit(id);
    expect(await itemLabels(owner)).toEqual(["Nath Set"]);
    expect(await prisma.pledgeItemType.count({ where: { userId: owner.id } })).toBe(2);
  }, 120_000);

  // ─── Undo racing another request ─────────────────────────────────────────
  //
  // Undo locks the created customers before its first check and keeps them
  // until it ends. Two orders, each against the app's real routes:
  //  - the other request arrives while undo runs: it must wait for undo, and
  //    then fail without having written anything;
  //  - the other request has written but not committed when undo starts: undo
  //    must wait for it before its first check, and is then refused.
  // Nobody is "blocked" because a timer ran out: every test asks Postgres.

  /** The database session of an open transaction. */
  async function pidOf(tx: Prisma.TransactionClient): Promise<number> {
    const rows = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    if (!rows[0]) throw new Error("no pid");
    return rows[0].pid;
  }

  /** Waits until some session is blocked by `pid`. Throws when none is: the lock under test is not holding anything back. */
  async function waitUntilBlockedBy(pid: number, what: string): Promise<void> {
    const until = Date.now() + BLOCK_WAIT_MS;
    while (Date.now() < until) {
      const rows = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity a WHERE ${pid}::int = ANY(pg_blocking_pids(a.pid))`;
      if ((rows[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`${what} was not blocked`);
  }

  /**
   * Runs undo, and `other` while undo is paused right after `pauseAfter`. Undo
   * goes on only once `other` is really waiting on one of undo's locks (or
   * fails the test), so a slow network can never make the test pass.
   */
  async function undoBeside<T>(owner: Shop, id: string, pauseAfter: string, other: () => Promise<T>) {
    let started: Promise<T> | undefined;
    const undone = await store
      .undoImport(owner.id, id, new Date(), async (step, _ms, tx) => {
        if (step !== pauseAfter || started) return;
        const pid = await pidOf(tx);
        started = other();
        started.catch(() => {});
        await waitUntilBlockedBy(pid, "the other request");
      })
      .then((removed) => ({ status: 200, removed }));
    if (!started) throw new Error(`undo did not reach "${pauseAfter}"`);
    return { undone, other: await started };
  }

  const customerCtx = (customerId: string) => ({ params: Promise.resolve({ customerId }) });

  /** A new pledge through the app's own route: the pledge, its item and its cash entry in one transaction. */
  function createPledge(customerId: string): Promise<Reply> {
    const fd = new FormData();
    fd.set("loanAmount", "1000");
    fd.set("interestRate", "24");
    fd.set("compoundingDuration", "YEARLY");
    fd.set("pledgeDate", "2026-11-01");
    fd.set("items", JSON.stringify([{ itemType: "Ring", metalType: "GOLD", grossWeight: "10", netWeight: "9", purity: "91.6" }]));
    return app.pledges.POST(new NextRequest(`http://test/api/customers/${customerId}/pledges`, { method: "POST", body: fd }), customerCtx(customerId)).then(reply);
  }

  type Rival = { name: string; run: (customerId: string) => Promise<Reply>; answer: Reply };
  const SERVER_ERROR = { status: 500, body: { error: "Server Error" } };
  const RIVALS: Rival[] = [
    { name: "a new pledge", run: createPledge, answer: SERVER_ERROR },
    {
      name: "a customer edit",
      run: async (id) => reply(await app.customer.PATCH(jsonRequest("PATCH", { address: "New Colony" }), customerCtx(id))),
      answer: { status: 404, body: { error: "Customer not found" } },
    },
    { name: "a pin", run: async (id) => reply(await app.pin.PATCH(new Request("http://test/x", { method: "PATCH" }), customerCtx(id))), answer: SERVER_ERROR },
    { name: "a portal block", run: async (id) => reply(await app.portal.PATCH(new Request("http://test/x", { method: "PATCH" }), customerCtx(id))), answer: SERVER_ERROR },
  ];

  it.each(RIVALS)("undo racing $name: it waits for undo, then fails and leaves nothing behind", async ({ name, run, answer }) => {
    const owner = await shop(`race_${name.replace(/\W+/g, "_")}`);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Right after the customers were compared, and again after the very last check.
    for (const pauseAfter of ["customer values", "other pledges"]) {
      const id = await review([row()]);
      await commit(id);
      const customer = await prisma.customer.findFirstOrThrow({ where: { userId: owner.id } });

      const { undone, other } = await undoBeside(owner, id, pauseAfter, () => run(customer.id));
      expect(undone).toMatchObject({ status: 200, removed: { pledges: 1, customers: 1 } });
      expect(other).toEqual(answer);
      // Undo removed what the import created; the other request wrote nothing: no pledge, no item, no cash entry.
      expect(await holdings(owner)).toEqual({ customers: 0, pledges: 0, items: 0, audits: 0, types: 0, cash: 0, payments: 0 });
      expect(await prisma.cashDay.count({ where: { userId: owner.id } })).toBe(0);
      expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "UNDONE" });
    }
    log.mockRestore();
  }, 240_000);

  /**
   * Starts undo while `rival` has written but not committed. `rival` gets a
   * function to call, inside its open transaction, once it has written: it
   * returns when undo is really waiting for that transaction. Returns undo's
   * answer, the steps undo had finished when it began to wait, and the rival's.
   */
  async function undoDuring<T>(id: string, owner: Shop, rival: (hold: (tx: Prisma.TransactionClient) => Promise<void>) => Promise<T>) {
    const steps: string[] = [];
    let stepsWhenWaiting: string[] | undefined;
    let undoing: Promise<{ status: number; reasons: string[] }> | undefined;
    const hold = async (tx: Prisma.TransactionClient) => {
      const pid = await pidOf(tx);
      undoing = store.undoImport(owner.id, id, new Date(), (step) => void steps.push(step)).then(
        () => ({ status: 200, reasons: [] }),
        (err: { status?: number; extra?: { reasons?: { code: string }[] } }) => ({ status: err.status ?? 0, reasons: (err.extra?.reasons ?? []).map((reason) => reason.code).sort() }),
      );
      await waitUntilBlockedBy(pid, "undo");
      stepsWhenWaiting = [...steps];
    };
    const other = await rival(hold);
    if (!undoing) throw new Error("the rival never wrote");
    return { undone: await undoing, stepsWhenWaiting, other };
  }

  /** Undo's steps before it locks the customers: it has checked nothing yet. */
  const BEFORE_CUSTOMER_LOCK = ["newer imports", "lock"];

  it("undo started during an uncommitted new pledge: undo waits before its first check, then is refused; both sides are intact", async () => {
    const owner = await shop("uncommitted_pledge");
    const id = await review([row()]);
    await commit(id);
    const customer = await prisma.customer.findFirstOrThrow({ where: { userId: owner.id } });

    // The real route, held after its pledge and item were inserted and before its cash entry.
    const { undone, stepsWhenWaiting, other } = await undoDuring(id, owner, async (hold) => {
      cash.before = hold;
      try {
        return await createPledge(customer.id);
      } finally {
        cash.before = null;
      }
    });
    expect(stepsWhenWaiting).toEqual(BEFORE_CUSTOMER_LOCK);
    expect(undone).toEqual({ status: 409, reasons: ["CUSTOMER_HAS_OTHER_PLEDGES", "HAS_CASH_ENTRIES"] });
    expect(other.status).toBe(201);
    expect(await prisma.pledge.count({ where: { id: String(other.body.id), customerId: customer.id } })).toBe(1);
    expect(await prisma.cashEntry.count({ where: { userId: owner.id, pledgeId: String(other.body.id), kind: "PLEDGE_CREATED" } })).toBe(1);
    expect(await holdings(owner)).toMatchObject({ customers: 1, pledges: 2, items: 2, audits: 1, cash: 1 });
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "COMMITTED", undoneAt: null });
  }, 120_000);

  // These routes write with one statement, so there is nothing to hold open: the same write, in a transaction that stays open.
  it.each([
    ["edit", { address: "New Colony" }],
    ["pin", { isPinned: true }],
    ["portal block", { isPortalBlocked: true }],
  ])("undo started during an uncommitted customer %s: undo waits before its first check, then is refused; both sides are intact", async (name, data) => {
    const owner = await shop(`uncommitted_${name.replace(/\W+/g, "_")}`);
    const id = await review([row(), row({ No: "A-102", Name: "Lata Kushwaha" })]);
    await commit(id);
    const have = await holdings(owner);
    const customer = await prisma.customer.findFirstOrThrow({ where: { userId: owner.id, name: "Ramesh Barde" } });

    const { undone, stepsWhenWaiting } = await undoDuring(id, owner, (hold) =>
      prisma.$transaction(
        async (tx) => {
          await tx.customer.update({ where: { id: customer.id }, data });
          await hold(tx);
        },
        { timeout: 20_000 },
      ),
    );
    expect(stepsWhenWaiting).toEqual(BEFORE_CUSTOMER_LOCK);
    expect(undone).toEqual({ status: 409, reasons: ["CUSTOMER_CHANGED"] });
    expect(await prisma.customer.findUnique({ where: { id: customer.id } })).toMatchObject(data);
    expect(await holdings(owner)).toEqual(have);
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "COMMITTED", undoneAt: null });
  }, 120_000);

  // ─── Which import can be undone, and what may not run beside undo ─────────

  /** Uploads a customers-only file (one row: the harness person) and confirms its mapping. */
  async function reviewCustomersOnly(name: string): Promise<string> {
    const uploaded = await h.api.upload(h.csv([[name, "Khargone", "Bus Stand"]], ["Name", "Town", "Address"]));
    if (uploaded.status !== 201) throw new Error(`upload failed: ${uploaded.status}`);
    const id = String(uploaded.body.importId);
    const confirmed = await h.api.confirm(id, "CUSTOMERS_ONLY", { "customer.name": "Name", "customer.region": "Town", "customer.address": "Address" });
    if (confirmed.status !== 200) throw new Error(`confirm failed: ${confirmed.status}`);
    return id;
  }
  const NOT_LATEST = { status: 409, body: { error: "Only the latest import can be undone. Undo the newer import first.", code: "NOT_LATEST_IMPORT" } };
  const IN_PROGRESS = { status: 409, body: { error: "Another import of your shop is not finished. Finish or undo that import first.", code: "OTHER_IMPORT_IN_PROGRESS" } };

  it("undo is allowed only for the latest import, also when the newer one only linked its customer", async () => {
    const owner = await shop("undo_latest");
    const first = await review([row()]);
    await commit(first);
    const customer = await prisma.customer.findFirstOrThrow({ where: { userId: owner.id } });

    // A customers-only file that names the same person: the owner links the row. It creates nothing.
    const second = await reviewCustomersOnly("Ramesh Barde");
    const linked = await h.api.answers(second, { existingCustomers: { "customer:2": { action: "LINK", customerId: customer.id } } });
    expect(linked.body.blockers).toMatchObject({ blocked: false });
    expect((await commit(second)).body.counts).toMatchObject({ customersCreated: 0, customersLinked: 1, pledges: 0 });
    // And a file that is only in review: it has written nothing, so it does not count.
    await review([row({ No: "A-109", Name: "Sunil Yadav" })]);

    expect(await h.api.undo(first)).toEqual(NOT_LATEST);
    const third = await review([row({ No: "A-102", Name: "Lata Kushwaha" })]);
    await commit(third);
    const have = await holdings(owner);
    expect(await h.api.undo(first)).toEqual(NOT_LATEST);
    expect(await h.api.undo(second)).toEqual(NOT_LATEST);
    expect(await holdings(owner)).toEqual(have);

    // Newest first, one after the other: an undone import does not count any more.
    expect(await h.api.undo(third)).toMatchObject({ status: 200, body: { removed: { pledges: 1, customers: 1 } } });
    expect(await h.api.undo(first)).toEqual(NOT_LATEST);
    expect(await h.api.undo(second)).toMatchObject({ status: 200, body: { removed: { pledges: 0, customers: 0 } } });
    expect(await prisma.customer.count({ where: { id: customer.id } })).toBe(1);
    expect(await h.api.undo(first)).toMatchObject({ status: 200, body: { removed: { pledges: 1, customers: 1 } } });
    expect(await holdings(owner)).toMatchObject({ customers: 0, pledges: 0 });
  }, 240_000);

  it("another shop's newer import does not count", async () => {
    const owner = await shop("undo_latest_a");
    const mine = await review([row()]);
    await commit(mine);
    await shop("undo_latest_b");
    await commit(await review([row()]));
    session.clerkUserId = owner.clerkUserId;
    expect(await h.api.undo(mine)).toMatchObject({ status: 200 });
  }, 120_000);

  it("undo is refused while another import is COMMITTING or FAILED; a FAILED one that wrote nothing can itself be undone", async () => {
    const owner = await shop("undo_progress");
    const first = await review([row()]);
    await commit(first);
    const second = await review([row({ No: "A-102", Name: "Lata Kushwaha" })]);
    expect((await h.api.commit(second)).status).toBe(200);
    const have = await holdings(owner);
    expect(await h.api.undo(first)).toEqual(IN_PROGRESS);

    await prisma.import.update({ where: { id: second }, data: { status: "FAILED" } });
    expect(await h.api.undo(first)).toEqual(IN_PROGRESS);
    expect(await holdings(owner)).toEqual(have);

    // It never wrote a row, so it is not "the latest import that wrote anything", yet it must not stay stuck.
    expect(await prisma.importedRecord.count({ where: { importId: second } })).toBe(0);
    expect(await h.api.undo(second)).toMatchObject({ status: 200, body: { removed: { pledges: 0, customers: 0, itemTypes: 0 } } });
    expect(await prisma.importRow.count({ where: { importId: second } })).toBe(0);
    expect(await h.api.undo(first)).toMatchObject({ status: 200, body: { removed: { pledges: 1, customers: 1 } } });
  }, 180_000);

  it("a commit start waits while undo runs, then stages again: the link to a removed customer is asked anew", async () => {
    const owner = await shop("start_waits");
    const first = await review([row()]);
    await commit(first);
    const customer = await prisma.customer.findFirstOrThrow({ where: { userId: owner.id } });
    const second = await review([row({ No: "B-201" })]);
    const linked = await h.api.answers(second, { existingCustomers: { "customer:2": { action: "LINK", customerId: customer.id } } });
    expect(linked.body.blockers).toMatchObject({ blocked: false });

    const { undone, other } = await undoBeside(owner, first, "other pledges", () => h.api.commit(second));
    expect(undone).toMatchObject({ status: 200, removed: { customers: 1 } });
    expect(other).toMatchObject({ status: 409, body: { code: "CONFLICT" } });
    expect(await prisma.import.findUnique({ where: { id: second } })).toMatchObject({ status: "IN_REVIEW" });
    // Started again: staged with the shop as it is now. The customer is gone, so the link no longer holds.
    expect(await h.api.commit(second)).toMatchObject({ status: 200, body: { total: { customers: 1, pledges: 1 } } });
    expect((await chunks(second)).last).toMatchObject({ status: 200, body: { counts: { customersCreated: 1, customersLinked: 0 } } });
  }, 180_000);

  it("a resume waits while undo of the same import runs, and then finds it undone", async () => {
    const owner = await shop("resume_waits");
    const id = await review([row(), row({ No: "A-102", Name: "Lata Kushwaha" })]);
    expect((await h.api.commit(id)).status).toBe(200);
    expect(await service.runChunk(owner.id, id, { pledges: 1, customers: 1 })).toMatchObject({ done: false });
    await prisma.import.update({ where: { id }, data: { status: "FAILED" } });

    const { undone, other } = await undoBeside(owner, id, "other pledges", () => h.api.resume(id));
    expect(undone).toMatchObject({ status: 200, removed: { pledges: 1, customers: 1 } });
    expect(other).toMatchObject({ status: 409, body: { code: "NOT_FAILED" } });
    expect(await prisma.import.findUnique({ where: { id } })).toMatchObject({ status: "UNDONE" });
    expect(await holdings(owner)).toMatchObject({ customers: 0, pledges: 0, items: 0, audits: 0 });
  }, 180_000);

  it("undo that Postgres cancels because of a real deadlock is run again and succeeds", { retry: 2, timeout: 180_000 }, async () => {
    const owner = await shop(`deadlock_${Math.random().toString(36).slice(2)}`);
    const id = await review([row()]);
    await commit(id);
    const pledge = await prisma.pledge.findFirstOrThrow({ where: { customer: { userId: owner.id } } });

    // The rival holds the customer, waits until undo (which holds the pledge) is waiting for it, then asks for
    // the pledge. Undo started waiting first, so it is the one Postgres checks and cancels (40P01).
    let rivalReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => (rivalReady = resolve));
    const rival = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "customers" WHERE id = ${pledge.customerId} FOR UPDATE`;
        const pid = await pidOf(tx);
        rivalReady();
        await waitUntilBlockedBy(pid, "undo");
        await tx.$queryRaw`SELECT id FROM "pledges" WHERE id = ${pledge.id} FOR UPDATE`;
      },
      { timeout: 20_000 },
    );
    await ready;
    const steps: string[] = [];
    const [undone] = await Promise.all([store.undoImport(owner.id, id, new Date(), (step) => void steps.push(step)), rival]);
    expect(undone).toMatchObject({ pledges: 1, customers: 1 });
    // "lock" (the pledges) ran once per attempt.
    expect(steps.filter((step) => step === "lock").length).toBeGreaterThanOrEqual(2);
    expect(await holdings(owner)).toMatchObject({ customers: 0, pledges: 0 });
  });

  it("the shop lock of undo does not hold back the cash book: a manual entry is written while undo runs", async () => {
    const owner = await shop("lock_strength");
    const id = await review([row()]);
    await commit(id);
    let wrote = false;
    await store.undoImport(owner.id, id, new Date(), async (step) => {
      if (step !== "other pledges") return;
      // Its foreign key reads the shop's users row. With FOR UPDATE this would wait for undo, and a
      // release or payment (pledge first, users row after) would deadlock with it.
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
          await tx.$executeRaw`
            INSERT INTO "cash_days" ("id", "userId", "date", "createdAt", "updatedAt")
            VALUES (gen_random_uuid()::text, ${owner.id}, '2026-01-01'::date, now(), now())`;
        },
        { timeout: 10_000 },
      );
      wrote = true;
    });
    expect(wrote).toBe(true);
    expect(await prisma.cashDay.count({ where: { userId: owner.id } })).toBe(1);
  }, 120_000);

  it("2,000 pledges: every chunk finishes well inside the function limit", async () => {
    const owner = await shop("big");
    const towns = ["Khargone", "Sanawad", "Barwaha", "Kasrawad"];
    const lines = Array.from({ length: 2000 }, (_, i) =>
      row({
        No: `B-${i + 1}`,
        Name: `Person ${i % 1500} Test`,
        Town: towns[i % towns.length] ?? "",
        Address: `Lane ${i % 1500}`,
        Date: `2025-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
        Amount: String(1000 + i),
        Item: i % 3 === 0 ? "Chain" : "Ring",
      }),
    );
    const id = await review(lines);

    let t = performance.now();
    const started = await h.api.commit(id);
    const startMs = performance.now() - t;
    expect(started).toMatchObject({ status: 200, body: { total: { pledges: 2000, items: 2000 } } });

    const { last, ms } = await chunks(id);
    expect(last).toMatchObject({ status: 200, body: { done: true, counts: { pledges: 2000, items: 2000 } } });
    const have = await holdings(owner);
    expect(have).toMatchObject({ pledges: 2000, items: 2000, audits: 2000, cash: 0, payments: 0 });
    expect(have.customers).toBe((started.body.total as { customers: number }).customers);

    const round = (value: number) => `${Math.round(value)} ms`;
    const slowest = Math.max(...ms);
    console.log(
      [
        `[import commit timing] 2,000 pledges, ${have.customers} customers, ${store.PLEDGES_PER_CHUNK} pledges per chunk`,
        `  start (re-stage + save):  ${round(startMs)}`,
        `  chunks:                   ${ms.length}  (${ms.map((value) => Math.round(value)).join(", ")} ms)`,
        `  slowest chunk:            ${round(slowest)}  (transaction limit ${store.COMMIT_TX.timeout} ms, function limit 60,000 ms)`,
        `  whole commit:             ${round(startMs + ms.reduce((sum, value) => sum + value, 0))}`,
      ].join("\n"),
    );

    // Undo of all of it, with where the time goes.
    const steps: string[] = [];
    t = performance.now();
    const removed = await store
      .undoImport(owner.id, id, new Date(), (step, took) => {
        steps.push(`${step} ${Math.round(took)}`);
      })
      .finally(() => console.log(`[import undo timing] 2,000 pledges: ${round(performance.now() - t)}  (${steps.join(", ")} ms)`));
    const undoMs = performance.now() - t;
    expect(removed).toMatchObject({ pledges: 2000, customers: have.customers });
    expect(await holdings(owner)).toMatchObject({ customers: 0, pledges: 0, items: 0, audits: 0 });
    expect(slowest).toBeLessThan(store.COMMIT_TX.timeout / 2);
    expect(undoMs).toBeLessThan(store.COMMIT_TX.timeout);
  }, 600_000);
});
