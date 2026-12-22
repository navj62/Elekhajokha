import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { uploadImage } from "@/lib/upload";
import { metalContent } from "@/lib/weights";
import { Prisma, MetalType, CompoundingDuration } from "@prisma/client";
import { checkInterestRate } from "@/lib/interestRate";
import { recordCashEntries, errorTag } from "@/lib/cashBook";
import { requireSubscription, SUBSCRIPTION_SELECT } from "@/lib/requireSubscription";

type RouteContext = {
  params: Promise<{ customerId: string }>;
};

const VALID_METAL_TYPES = Object.values(MetalType) as string[];
const VALID_COMPOUNDING = ["MONTHLY", "HALFYEARLY", "YEARLY"] as const;

function toDecimal(value: unknown): Prisma.Decimal {
  const str = String(value ?? "").trim();
  if (!str || isNaN(Number(str))) throw new Error(`Invalid decimal: "${value}"`);
  return new Prisma.Decimal(str);
}

/* ------------------------------------------------------------------ */
/*  POST /api/customers/[customerId]/pledges                           */
/* ------------------------------------------------------------------ */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where: { clerkUserId },
      select: { id: true, ...SUBSCRIPTION_SELECT },
    });
    if (!user)
      return NextResponse.json({ error: "User not found" }, { status: 404 });

    const block = requireSubscription(user);
    if (block) return block;

    // ✅ customerId from route params, not form body
    const { customerId } = await context.params;

    const formData = await req.formData();

    const loanAmount          = formData.get("loanAmount")?.toString();
    const interestRate        = formData.get("interestRate")?.toString();
    const compoundingDuration = formData.get("compoundingDuration")?.toString();
    const allowCompoundingRaw = formData.get("allowCompounding");
    const pledgeDate          = formData.get("pledgeDate")?.toString();
    const remark              = formData.get("remark")?.toString() || null;
    const imageFile           = formData.get("itemPhoto");

    if (!loanAmount || !interestRate || !compoundingDuration || !pledgeDate)
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });

    // Validate compounding against the allowlist (mirrors the release paths).
    if (!VALID_COMPOUNDING.includes(compoundingDuration as (typeof VALID_COMPOUNDING)[number]))
      return NextResponse.json(
        { error: "VALIDATION", message: "Invalid compounding duration" },
        { status: 400 }
      );

    if (remark !== null && remark.length > 2000)
      return NextResponse.json(
        { error: "VALIDATION", message: "Remark must be at most 2000 characters" },
        { status: 400 }
      );

    // Absent → true, so every caller that predates the toggle (and the DB
    // default) behaves exactly as before. FormData carries strings, so the only
    // accepted values are "true" / "false".
    let allowCompounding = true;
    if (allowCompoundingRaw !== null) {
      if (allowCompoundingRaw !== "true" && allowCompoundingRaw !== "false")
        return NextResponse.json(
          { error: "VALIDATION", message: "allowCompounding must be true or false" },
          { status: 400 }
        );
      allowCompounding = allowCompoundingRaw === "true";
    }

    // ── Bounds: keep money inputs sane before they reach interest/LTV math ──
    // Compare on Number(), but keep the original strings for Decimal storage.
    const loanAmountNum   = Number(loanAmount);

    if (isNaN(loanAmountNum) || loanAmountNum <= 0 || loanAmountNum > 10_00_00_000)
      return NextResponse.json(
        { error: "Loan amount must be greater than 0 and at most 10,00,00,000" },
        { status: 400 }
      );

    // Above 0, at most 100, at most 2 decimal places (lib/interestRate.ts).
    const rateCheck = checkInterestRate(interestRate);
    if (!rateCheck.ok)
      return NextResponse.json({ error: rateCheck.message }, { status: 400 });

    // ── Items ─────────────────────────────────────────────────────
    const itemsRaw = formData.get("items")?.toString();
    if (!itemsRaw)
      return NextResponse.json({ error: "Missing items" }, { status: 400 });

    // Untrusted parsed JSON from the client; each field is validated/coerced
    // below. Proper typing belongs to the planned Zod validation layer.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let rawItems: any[];
    try {
      rawItems = JSON.parse(itemsRaw);
    } catch {
      return NextResponse.json({ error: "Invalid items JSON" }, { status: 400 });
    }

    if (!Array.isArray(rawItems) || rawItems.length === 0)
      return NextResponse.json({ error: "At least one item required" }, { status: 400 });

    // ── Validate itemType labels exist in PledgeItemType table ───
    const uniqueLabels = [...new Set(rawItems.map((i) => String(i.itemType ?? "").trim()))];
    if (uniqueLabels.some((l) => !l)) {
      return NextResponse.json({ error: "Invalid item data", details: ["itemType is required"] }, { status: 400 });
    }
    // Ownership check and item-type check in one round trip. Both are
    // scoped to user.id, and both are settled before the photo upload and
    // before anything is written.
    const [customer, validLabelRows] = await Promise.all([
      prisma.customer.findFirst({
        where: { id: customerId, userId: user.id },
      }),
      prisma.pledgeItemType.findMany({
        where: {
          label: { in: uniqueLabels },
          OR: [{ isDefault: true }, { userId: user.id }],
        },
        select: { label: true },
      }),
    ]);
    if (!customer)
      return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    const validLabels = new Set(validLabelRows.map((r) => r.label));
    const badLabels = uniqueLabels.filter((l) => !validLabels.has(l));
    if (badLabels.length) {
      return NextResponse.json(
        { error: "Invalid item data", details: badLabels.map((l) => `Invalid itemType: "${l}"`) },
        { status: 400 }
      );
    }

    // ── Validate each item ────────────────────────────────────────
    const itemErrors: string[] = [];
    rawItems.forEach((item, i) => {
      if (!VALID_METAL_TYPES.includes(item.metalType))
        itemErrors.push(`Item[${i}]: invalid metalType "${item.metalType}"`);
      // netWeightOfMetal is no longer trusted from the payload — it's derived
      // server-side from netWeight × purity, so only the inputs are validated.
      for (const f of ["grossWeight", "netWeight", "purity"]) {
        const v = Number(item[f]);
        if (item[f] === undefined || item[f] === "" || isNaN(v))
          itemErrors.push(`Item[${i}]: missing or invalid "${f}"`);
        else if (!isFinite(v))
          itemErrors.push(`Item[${i}]: "${f}" must be a finite number`);
        else if (v <= 0)
          itemErrors.push(`Item[${i}]: "${f}" must be greater than 0`);
        else if (f === "purity" && v > 100)
          itemErrors.push(`Item[${i}]: "purity" must be at most 100`);
        else if ((f === "grossWeight" || f === "netWeight") && v > 100000)
          itemErrors.push(`Item[${i}]: "${f}" must be at most 100000 grams`);
      }
      if (Number(item.netWeight) > Number(item.grossWeight))
        itemErrors.push(`Item[${i}]: "netWeight" must not exceed "grossWeight"`);
      if (item.itemName !== undefined && item.itemName !== null && String(item.itemName).length > 200)
        itemErrors.push(`Item[${i}]: "itemName" must be at most 200 characters`);
    });

    if (itemErrors.length)
      return NextResponse.json({ error: "Invalid item data", details: itemErrors }, { status: 400 });

    // ── Upload single pledge photo (optional side effect) ──────────
    // Pledge.itemPhoto is nullable and nothing downstream — interest, LTV,
    // receipts — reads it. A Cloudinary outage must not block recording a
    // loan, so the upload is caught here, scoped to just this call, and a
    // failure degrades to itemPhoto: null rather than failing the pledge.
    // Pledges are write-once (no edit path), so this is the only chance to
    // attach the photo — `warnings` tells the caller so the owner knows to
    // re-photograph the item rather than assume it was saved.
    let itemPhoto: string | null = null;
    const warnings: string[] = [];
    if (imageFile instanceof File && imageFile.size > 0) {
      try {
        itemPhoto = await uploadImage(imageFile, `ELEKHAJOKHA/pledges/${customerId}`);
      } catch (e) {
        console.error("PLEDGE PHOTO UPLOAD FAILED:", e instanceof Error ? e.message : e);
        warnings.push("Pledge photo could not be uploaded — please attach it again later.");
      }
    }

    // Derive pure-metal content server-side instead of trusting the client
    // (Invariant 3). metalContent rounds each item to 3 dp BEFORE summing, and
    // is the same helper the create-pledge form previews with.

    // ── Compute totals from items ─────────────────────────────────
    const netWeightOfGold = rawItems
      .filter(i => i.metalType === "GOLD")
      .reduce((sum, i) => sum + metalContent(i.netWeight, i.purity), 0);

    const netWeightOfSilver = rawItems
      .filter(i => i.metalType === "SILVER")
      .reduce((sum, i) => sum + metalContent(i.netWeight, i.purity), 0);

    // ── Create pledge + items + its cash entry in one transaction ──
    // The loan paid out is the PLEDGE_CREATED cash entry; it commits or
    // rolls back with the pledge (lib/cashBook.ts).
    const loan = toDecimal(loanAmount);
    const pledgeDateObj = new Date(pledgeDate);
    const pledge = await prisma.$transaction(async (tx) => {
      const itemsCreatedAt = Date.now();
      const created = await tx.pledge.create({
        data: {
         customerId,
          pledgeDate:          pledgeDateObj,
          loanAmount:          loan,
          interestRate:        toDecimal(rateCheck.value),
          allowCompounding,
          compoundingDuration: compoundingDuration as CompoundingDuration,
          status:              "ACTIVE",
          remark,
          itemPhoto,
          netWeightOfGold:    new Prisma.Decimal(netWeightOfGold),
          netWeightOfSilver:  new Prisma.Decimal(netWeightOfSilver),
          items: {
            // createdAt 1 ms apart in entry order: rows of one nested create
            // can otherwise share a timestamp, and "first item" (which
            // supplies itemType/metalType/rate on sale to inventory) is read
            // as the earliest createdAt.
            create: rawItems.map((item, i) => ({
              createdAt:        new Date(itemsCreatedAt + i),
              itemType:         String(item.itemType).trim(),
              metalType:        item.metalType as MetalType,
              itemName:         item.itemName  || null,
              quantity:         Number(item.quantity) || 1,
              grossWeight:      toDecimal(item.grossWeight),
              netWeight:        toDecimal(item.netWeight),
              purity:           toDecimal(item.purity),
              netWeightOfMetal: new Prisma.Decimal(metalContent(item.netWeight, item.purity).toFixed(3)),
            })),
          },
        },
        include: { items: true },
      });

      await recordCashEntries(tx, user.id, [{
        kind:       "PLEDGE_CREATED",
        direction:  "OUT",
        amount:     loan,
        partyName:  customer.name,
        customerId,
        pledgeId:   created.id,
        eventAt:    pledgeDateObj,
      }]);
      return created;
    });

    return NextResponse.json(
      { ...pledge, ...(warnings.length ? { warnings } : {}) },
      { status: 201 }
    );

  } catch (err) {
    console.error("PLEDGE CREATE ERROR:", errorTag(err));
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ */
/*  GET /api/customers/[customerId]/pledges                            */
/* ------------------------------------------------------------------ */
export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where: { clerkUserId },
      select: { id: true },
    });
    if (!user)
      return NextResponse.json({ error: "User not found" }, { status: 404 });

    const { customerId } = await context.params;

    const customer = await prisma.customer.findFirst({
      where: { id: customerId, userId: user.id },
    });
    if (!customer)
      return NextResponse.json({ error: "Customer not found" }, { status: 404 });

    const pledges = await prisma.pledge.findMany({
      where: { customerId },
      include: { items: true },
      orderBy: { createdAt: "desc" },
    });

    return NextResponse.json(pledges);

  } catch (err) {
    console.error("PLEDGE LIST ERROR:", err);
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}