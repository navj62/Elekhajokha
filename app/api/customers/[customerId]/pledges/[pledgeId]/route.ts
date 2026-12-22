import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { calculateHybridInterest } from "@/lib/interest";
import {
  CALCULATION_VERSION,
  OPEN_PLEDGE_STATUSES,
  isOpenPledgeStatus,
  LTV_MAX_5_2,
} from "@/lib/pledgeConstants";
import { recordCashEntries, reversePledgeEntries, errorTag } from "@/lib/cashBook";
import { requireSubscription, SUBSCRIPTION_SELECT } from "@/lib/requireSubscription";

type RouteContext = {
  params: Promise<{
    customerId: string; // ✅ was missing
    pledgeId:   string;
  }>;
};

const VALID_COMPOUNDING = ["MONTHLY", "HALFYEARLY", "YEARLY"] as const;
type CompoundingDuration = typeof VALID_COMPOUNDING[number];

/* ------------------------------------------------------------------ */
/*  PATCH /api/customers/[customerId]/pledges/[pledgeId] — release     */
/* ------------------------------------------------------------------ */
export async function PATCH(req: Request, context: RouteContext) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where:  { clerkUserId },
      select: { id: true, ...SUBSCRIPTION_SELECT },
    });
    if (!user)
      return NextResponse.json({ error: "User not found" }, { status: 404 });

    const block = requireSubscription(user);
    if (block) return block;

    const { customerId, pledgeId } = await context.params;

    // ✅ Verify pledge belongs to this customer AND this user. The latest
    // metal prices are global (not tenant data) and needed only for the audit
    // snapshot, so they are read in the same round trip; nothing is written
    // until the ownership and status checks below have passed.
    const [pledge, goldPrice, silverPrice] = await Promise.all([
      prisma.pledge.findFirst({
        where: {
          id:         pledgeId,
          customerId,                       // ✅ scoped to customer in URL
          customer: { userId: user.id },
        },
        include: { customer: { select: { name: true } } },
      }),
      prisma.metalPrice.findFirst({ where: { metal: "GOLD"   }, orderBy: { createdAt: "desc" } }),
      prisma.metalPrice.findFirst({ where: { metal: "SILVER" }, orderBy: { createdAt: "desc" } }),
    ]);
    if (!pledge)
      return NextResponse.json({ error: "Pledge not found" }, { status: 404 });
    if (!isOpenPledgeStatus(pledge.status))
      return NextResponse.json({ error: "Only active or overdue pledges can be released" }, { status: 400 });

    const body = await req.json();
    const { releaseDate, allowCompounding, compoundingDuration } = body;

    if (!releaseDate)
      return NextResponse.json({ error: "Release date required" }, { status: 400 });

    const releaseDateObj = new Date(releaseDate);
    if (isNaN(releaseDateObj.getTime()))
      return NextResponse.json({ error: "Invalid release date" }, { status: 400 });
    if (releaseDateObj <= new Date(pledge.pledgeDate))
      return NextResponse.json({ error: "Release date must be after pledge date" }, { status: 400 });

    const safeAllowCompounding: boolean =
      typeof allowCompounding === "boolean" ? allowCompounding : false;

    const safeCompoundingDuration: CompoundingDuration =
      VALID_COMPOUNDING.includes(compoundingDuration as CompoundingDuration)
        ? compoundingDuration as CompoundingDuration
        : "MONTHLY";

    const principal = parseFloat(pledge.loanAmount.toString());
    const rate      = parseFloat(pledge.interestRate.toString());

    const calc = calculateHybridInterest(
      principal,
      rate,
      new Date(pledge.pledgeDate),
      releaseDateObj,
      safeAllowCompounding,
      safeCompoundingDuration
    );

    // ── Latest metal prices (read above, alongside the pledge) ────
    const goldPpg   = goldPrice   ? parseFloat(goldPrice.inrPerGram.toString())   : null;
    const silverPpg = silverPrice ? parseFloat(silverPrice.inrPerGram.toString()) : null;

    const netWeightOfGold   = parseFloat(pledge.netWeightOfGold.toString());
    const netWeightOfSilver = parseFloat(pledge.netWeightOfSilver.toString());

    const marketValueRaw =
      (goldPpg   !== null ? goldPpg   * netWeightOfGold   : 0) +
      (silverPpg !== null ? silverPpg * netWeightOfSilver : 0);

    // Market-value convention - must match every closure path (single release,
    // bulk release, sell) and the bulk preview. Store null unless the value is
    // POSITIVE: a computed 0 means "could not value" (no price for the metal
    // actually held), never "worth nothing" - pledge items are always GOLD or
    // SILVER with server-validated positive weight. Audit rows are immutable,
    // so a 0 written here could never be corrected. Revisit if MetalType ever
    // gains OTHER on the pledge side: "priced at zero" and "unpriceable" would
    // then be genuinely different states.
    const marketValueAtRelease = marketValueRaw > 0 ? marketValueRaw : null;
    // ltvAtRelease is a ratio, not a bounded percentage — a tiny/mispriced
    // marketValueAtRelease against a large receivableAmount can exceed the
    // column's Decimal(5,2) ceiling. Clamp before writing, or Postgres throws
    // "numeric field overflow" and rolls back the whole release transaction.
    // A value AT the ceiling means "at or above 999.99%", never a precise figure.
    const ltvAtRelease =
      marketValueAtRelease && marketValueAtRelease > 0
        ? Math.min(LTV_MAX_5_2, Math.round((calc.receivableAmount / marketValueAtRelease) * 10000) / 100)
        : null;

    // ── Transaction with race-condition guard ─────────────────────
    try {
      await prisma.$transaction(async (tx) => {
        const result = await tx.pledge.updateMany({
          where: { id: pledgeId, status: { in: [...OPEN_PLEDGE_STATUSES] } }, // ✅ guard against double-release
          data: {
            status:              "RELEASED",
            releaseDate:         releaseDateObj,
            allowCompounding:    safeAllowCompounding,
            compoundingDuration: safeCompoundingDuration,
            durationMonths:      new Prisma.Decimal(calc.T),
            calculationVersion:  CALCULATION_VERSION,
            totalInterest:       new Prisma.Decimal(calc.totalInterest),
            receivableAmount:    new Prisma.Decimal(calc.receivableAmount),
          },
        });

        if (result.count === 0) throw new Error("ALREADY_RELEASED");

        await tx.pledgeAudit.create({
          data: {
            pledgeId,
            action:              "RELEASED",
            principal:           pledge.loanAmount,
            interestRate:        pledge.interestRate,
            allowCompounding:    safeAllowCompounding,
            compoundingDuration: safeCompoundingDuration,
            calculationVersion:  CALCULATION_VERSION,
            durationMonths:      new Prisma.Decimal(calc.T),
            totalInterest:       new Prisma.Decimal(calc.totalInterest),
            receivableAmount:    new Prisma.Decimal(calc.receivableAmount),
            netWeightOfGold:     new Prisma.Decimal(netWeightOfGold),
            netWeightOfSilver:   new Prisma.Decimal(netWeightOfSilver),
            goldPricePerGram:    goldPpg   !== null ? new Prisma.Decimal(goldPpg)            : null,
            silverPricePerGram:  silverPpg !== null ? new Prisma.Decimal(silverPpg)          : null,
            marketValueAtRelease: marketValueAtRelease !== null ? new Prisma.Decimal(marketValueAtRelease) : null,
            ltvAtRelease:        ltvAtRelease !== null ? new Prisma.Decimal(ltvAtRelease)    : null,
            releaseDate:         releaseDateObj,
          },
        });

        // Cash collected = the receivable as calculated now. Part-payments are
        // not netted off; the owner can edit the entry until midnight.
        await recordCashEntries(tx, user.id, [{
          kind:       "PLEDGE_RELEASED",
          direction:  "IN",
          amount:     new Prisma.Decimal(calc.receivableAmount),
          partyName:  pledge.customer.name,
          customerId,
          pledgeId,
          eventAt:    releaseDateObj,
        }]);
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "ALREADY_RELEASED")
        return NextResponse.json({ error: "Pledge has already been released" }, { status: 409 });
      throw err;
    }

    // No re-read of the pledge: no caller uses the response body beyond
    // res.ok, and these are the values the transaction just wrote.
    return NextResponse.json({
      pledge: {
        id:               pledgeId,
        status:           "RELEASED",
        releaseDate:      releaseDateObj,
        totalInterest:    calc.totalInterest,
        receivableAmount: calc.receivableAmount,
      },
    });

  } catch (err) {
    console.error("PLEDGE RELEASE ERROR:", errorTag(err));
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ */
/*  GET /api/customers/[customerId]/pledges/[pledgeId]                 */
/* ------------------------------------------------------------------ */
export async function GET(_req: Request, context: RouteContext) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where:  { clerkUserId },
      select: { id: true, username: true },
    });
    if (!user)
      return NextResponse.json({ error: "User not found" }, { status: 404 });

    const { customerId, pledgeId } = await context.params;

    const pledge = await prisma.pledge.findFirst({
      where: {
        id:         pledgeId,
        customerId,                       // ✅ scoped to customer in URL
        customer: { userId: user.id },
      },
      include: {
        items: true,
        customer: {
          select: { id: true, name: true, address: true, mobile: true, region: true },
        },
        inventoryItem: {
          select: {
            id: true,
            acquiredCost: true,
            amountOwedAt: true,
            acquiredAt: true,
            status: true,
          },
        },
      },
    });

    if (!pledge)
      return NextResponse.json({ error: "Pledge not found" }, { status: 404 });

    // Everything below runs only after the scoped lookup above has proven
    // ownership. Nested queries still carry the relation guard.

    // The pledge's calendar day in IST (pledgeDate carries no time of day).
    // Same +05:30 wall-clock convention as istBoundary in the report routes.
    const pledgeDayIST = pledge.pledgeDate.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const pledgeDayStart = new Date(`${pledgeDayIST}T00:00:00.000+05:30`);
    const pledgeDayEnd   = new Date(`${pledgeDayIST}T23:59:59.999+05:30`);

    const [
      transactions,
      goldAtPledge,
      silverAtPledge,
      closingAudit,
      openPledgeCount,
      firstPledge,
      importedAudits,
    ] = await Promise.all([
      // This pledge's part-payment history (ownership enforced via relation).
      prisma.transaction.findMany({
        where: {
          pledgeId,
          pledge: { customer: { userId: user.id } },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id:        true,
          type:      true,
          amount:    true,
          createdAt: true,
          note:      true,
        },
      }),
      // Price recorded ON the pledge's IST calendar day — never an older day
      // (a months-old price is not "value at pledge") and never a later one.
      // Latest row within that day wins. null when none was recorded that day
      // (most imported pledges); callers must NOT fall back to today's price.
      prisma.metalPrice.findFirst({
        where:   { metal: "GOLD", createdAt: { gte: pledgeDayStart, lte: pledgeDayEnd } },
        orderBy: { createdAt: "desc" },
        select:  { inrPerGram: true, createdAt: true },
      }),
      prisma.metalPrice.findFirst({
        where:   { metal: "SILVER", createdAt: { gte: pledgeDayStart, lte: pledgeDayEnd } },
        orderBy: { createdAt: "desc" },
        select:  { inrPerGram: true, createdAt: true },
      }),
      // The closing record (release or sale). Absent for open pledges, and
      // for legacy closed pledges that predate the audit trail.
      prisma.pledgeAudit.findFirst({
        where: {
          pledgeId,
          action: { in: ["RELEASED", "SOLD"] },
          pledge: { customer: { userId: user.id } },
        },
        orderBy: { createdAt: "desc" },
        select: {
          action:               true,
          releaseDate:          true,
          createdAt:            true,
          receivableAmount:     true,
          totalInterest:        true,
          durationMonths:       true,
          goldPricePerGram:     true,
          silverPricePerGram:   true,
          marketValueAtRelease: true,
          ltvAtRelease:         true,
        },
      }),
      prisma.pledge.count({
        where: {
          customerId,
          customer: { userId: user.id },
          status: { in: [...OPEN_PLEDGE_STATUSES] },
        },
      }),
      // Earliest pledgeDate stands in for "customer since": Customer.createdAt
      // is the import timestamp for migrated customers and must not be shown.
      prisma.pledge.findFirst({
        where:   { customerId, customer: { userId: user.id } },
        orderBy: { pledgeDate: "asc" },
        select:  { pledgeDate: true },
      }),
      // An IMPORTED audit row is the marker of a pledge that came from a file import.
      prisma.pledgeAudit.count({
        where: { pledgeId, action: "IMPORTED", pledge: { customer: { userId: user.id } } },
      }),
    ]);

    // Closed by the import itself: no release or sale was ever recorded, so the
    // screens must show "no release details" instead of zero figures.
    const importedNoRelease =
      (pledge.status === "RELEASED" || pledge.status === "SOLD") &&
      importedAudits > 0 &&
      closingAudit === null;

    return NextResponse.json({
      pledge: { ...pledge, importedNoRelease },
      transactions,
      pricesAtPledge: { gold: goldAtPledge, silver: silverAtPledge },
      closingAudit,
      customerStats: {
        openPledgeCount,
        firstPledgeDate: firstPledge?.pledgeDate ?? null,
      },
      user: { id: user.id, username: user.username },
    });

  } catch (err) {
    console.error("PLEDGE DETAIL ERROR:", err);
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ */
/*  DELETE /api/customers/[customerId]/pledges/[pledgeId]              */
/* ------------------------------------------------------------------ */
export async function DELETE(req: Request, context: RouteContext) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where:  { clerkUserId },
      select: { id: true, ...SUBSCRIPTION_SELECT },
    });
    if (!user)
      return NextResponse.json({ error: "User not found" }, { status: 404 });

    const block = requireSubscription(user);
    if (block) return block;

    const { customerId, pledgeId } = await context.params;

    const pledge = await prisma.pledge.findFirst({
      where: {
        id:         pledgeId,
        customerId,                       // ✅ scoped to customer in URL
        customer: { userId: user.id },
      },
      select: { id: true, status: true },
    });
    if (!pledge)
      return NextResponse.json({ error: "Pledge not found" }, { status: 404 });
    if (pledge.status === "RELEASED")
      return NextResponse.json({ error: "Released pledges cannot be deleted" }, { status: 400 });
    if (pledge.status === "SOLD")
      return NextResponse.json({ error: "Sold pledges cannot be deleted" }, { status: 400 });

    // Audit rows are the permanent financial record of a release or sale and are
    // protected at the DB level (onDelete: Restrict). Block here for a clean error
    // instead of an opaque FK failure. Deliberately NOT behind confirmDelete —
    // this is not a user-overridable acknowledgement.
    // An IMPORTED row only says the pledge came from a file import; it is not
    // the record of a release or sale, so it does not block deletion and is
    // removed with the pledge below. Every other audit row still blocks.
    const auditCount = await prisma.pledgeAudit.count({
      where: { pledgeId, action: { not: "IMPORTED" } },
    });
    if (auditCount > 0) {
      return NextResponse.json(
        {
          error: "AUDIT_RECORDS_EXIST",
          message:
            "This pledge has a permanent financial audit record and cannot be deleted.",
          auditCount,
        },
        { status: 400 }
      );
    }

    // Guard against silently erasing part-payment history. Deleting cascades to
    // Transaction rows, so require explicit confirmation when any exist.
    const confirmDelete =
      new URL(req.url).searchParams.get("confirmDelete") === "true";

    if (!confirmDelete) {
      const transactionCount = await prisma.transaction.count({ where: { pledgeId } });
      if (transactionCount > 0) {
        return NextResponse.json(
          {
            error: "PENDING_TRANSACTIONS",
            message:
              "This pledge has recorded part-payment(s). Deleting it will permanently erase that payment history.",
            transactionCount,
          },
          { status: 409 }
        );
      }
    }

    // PledgeItems + Transactions cascade-deleted via onDelete: Cascade
    // (PledgeAudit rows are Restrict-protected and guarded above)
    //
    // Tenant guard: deleteMany, not delete, so the ownership predicate lives in
    // the WHERE clause of the destructive write itself instead of in control
    // flow. Mirrors the atomic updateMany guard on the release / sell paths.
    //
    // Cash book: the pledge's cash entries are kept (their links go NULL via
    // onDelete: SetNull, the name stays on the entry) and each is cancelled by
    // a REVERSAL on today's page, in the same transaction. The pledge row is
    // locked first so lock order (pledge → day) matches the release / sell /
    // transaction paths and the two cannot deadlock.
    let deleted: number;
    try {
      deleted = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT p.id FROM "pledges" p
          JOIN "customers" c ON c.id = p."customerId"
          WHERE p.id = ${pledgeId} AND p."customerId" = ${customerId} AND c."userId" = ${user.id}
            AND p.status IN ('ACTIVE', 'OVERDUE')
          FOR UPDATE OF p`;
        if (locked.length === 0) return 0;

        // Restrict FK: the import's own audit rows go first. Scoped like the
        // delete itself; a release/sale audit is left in place and the
        // P2003 handler below still reports it.
        await tx.pledgeAudit.deleteMany({
          where: {
            pledgeId,
            action: "IMPORTED",
            pledge: { customerId, customer: { userId: user.id } },
          },
        });

        await reversePledgeEntries(tx, user.id, pledgeId);

        const result = await tx.pledge.deleteMany({
          where: {
            id:         pledgeId,
            customerId,
            customer: { userId: user.id },
          },
        });
        return result.count;
      });
    } catch (err) {
      // A release/sale that committed after the checks above leaves an audit
      // row, and the Restrict FK refuses the delete (P2003) — report it as
      // the same clean error the audit guard gives.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003")
        return NextResponse.json({ error: "AUDIT_RECORDS_EXIST" }, { status: 400 });
      throw err;
    }
    if (deleted === 0)
      return NextResponse.json({ error: "Pledge not found" }, { status: 404 });

    return NextResponse.json({ success: true });

  } catch (err) {
    console.error("PLEDGE DELETE ERROR:", errorTag(err));
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}