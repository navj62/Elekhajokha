import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { uploadImage } from "@/lib/upload";
import { recordCashEntries, errorTag } from "@/lib/cashBook";
import { requireSubscription, SUBSCRIPTION_SELECT } from "@/lib/requireSubscription";

// Metal filter by what the item actually holds — its net weights — not by
// metalType, which names only one metal: a mixed gold + silver item from a
// pledge sale is listed under both Gold and Silver. "other" = holds neither.
function metalFilter(metal: string): Prisma.InventoryItemWhereInput {
  switch (metal.toLowerCase()) {
    case "all":    return {};
    case "gold":   return { netWeightOfGold:   { gt: 0 } };
    case "silver": return { netWeightOfSilver: { gt: 0 } };
    case "other":  return { netWeightOfGold: 0, netWeightOfSilver: 0 };
    default:       return { metalType: { equals: metal, mode: "insensitive" } };
  }
}

export async function GET(req: NextRequest) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where:  { clerkUserId },
      select: { id: true },
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const sp         = new URL(req.url).searchParams;
    const status     = sp.get("status")     ?? "in_stock";
    const sourceType = sp.get("sourceType") ?? "all";
    const metalType  = sp.get("metalType")  ?? "all";
    const sortBy     = sp.get("sortBy")     ?? "newest";

    const whereFiltered: Prisma.InventoryItemWhereInput = {
      ownerId: user.id,
      ...(status !== "all"
        ? { status: status === "in_stock" ? "IN_STOCK" : "SOLD" }
        : {}),
      ...(sourceType !== "all"
        ? { sourceType: sourceType === "pledge" ? "PLEDGE_SALE" : "DIRECT_PURCHASE" }
        : {}),
      ...metalFilter(metalType),
    };

    const orderBy: Prisma.InventoryItemOrderByWithRelationInput =
      sortBy === "oldest"     ? { acquiredAt:  "asc"  } :
      sortBy === "value_high" ? { acquiredCost: "desc" } :
      sortBy === "value_low"  ? { acquiredCost: "asc"  } :
      { acquiredAt: "desc" };

    const [items, allStats] = await Promise.all([
      prisma.inventoryItem.findMany({
        where:   whereFiltered,
        orderBy,
        include: {
          sourcePledge: {
            select: {
              id: true,
              customerId: true,
              customer: { select: { name: true } },
            },
          },
        },
      }),
      prisma.inventoryItem.findMany({
        where:  { ownerId: user.id },
        select: { status: true, acquiredCost: true, soldPrice: true },
      }),
    ]);

    const inStock = allStats.filter((i) => i.status === "IN_STOCK");
    const sold    = allStats.filter((i) => i.status === "SOLD");

    return NextResponse.json({
      items,
      summary: {
        totalInStock:      inStock.length,
        totalSold:         sold.length,
        totalValueInStock: inStock.reduce((s, i) => s + Number(i.acquiredCost), 0),
        totalSoldRevenue:  sold.reduce((s, i) => s + Number(i.soldPrice ?? 0), 0),
      },
    });
  } catch (err) {
    console.error("GET /api/inventory failed:", err);
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where:  { clerkUserId },
      select: { id: true, ...SUBSCRIPTION_SELECT },
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const block = requireSubscription(user);
    if (block) return block;

    const fd = await req.formData();

    const description  = String(fd.get("description")  ?? "").trim();
    const itemType     = String(fd.get("itemType")      ?? "").trim();
    const metalType    = String(fd.get("metalType")     ?? "").trim();
    const purityRaw    = fd.get("purity");
    const purity       = purityRaw !== null && purityRaw !== "" ? Number(purityRaw) : null;
    const grossWeight  = Number(fd.get("grossWeight"));
    const acquiredCost = Number(fd.get("acquiredCost"));
    const acquiredAt   = String(fd.get("acquiredAt")   ?? "");
    const sellerName   = String(fd.get("sellerName")   ?? "").trim();
    const sellerIdNum  = String(fd.get("sellerIdNum")  ?? "").trim() || null;
    const notes        = String(fd.get("notes")        ?? "").trim() || null;
    const photoFile    = fd.get("photo");

    if (!description || description.length > 200)
      return NextResponse.json({ error: "description required, max 200 chars" }, { status: 400 });
    if (!itemType)
      return NextResponse.json({ error: "itemType is required" }, { status: 400 });
    if (!metalType)
      return NextResponse.json({ error: "metalType is required" }, { status: 400 });

    // Validate metalType against the accepted set, then store title case to
    // match the UI's display convention ("Gold"/"Silver"/"Other"). The GET
    // filter compares with mode: "insensitive", so casing never breaks filtering.
    const METAL_TITLE_CASE: Record<string, string> = {
      GOLD:   "Gold",
      SILVER: "Silver",
      OTHER:  "Other",
    };
    const normalizedMetal = metalType.trim().toUpperCase();
    if (!METAL_TITLE_CASE[normalizedMetal])
      return NextResponse.json({ error: "VALIDATION", message: "Invalid metal type." }, { status: 400 });
    const metalTypeNormalized = METAL_TITLE_CASE[normalizedMetal];

    if (purity !== null) {
      if (isNaN(purity) || purity <= 0 || purity > 100)
        return NextResponse.json({ error: "VALIDATION", message: "Purity must be between 0 and 100." }, { status: 400 });
    }

    if (isNaN(grossWeight) || !isFinite(grossWeight) || grossWeight <= 0 || grossWeight > 100000)
      return NextResponse.json({ error: "grossWeight must be > 0 and at most 100000 grams" }, { status: 400 });

    // A GOLD/SILVER item needs a purity to derive its pure-metal net weight.
    if ((normalizedMetal === "GOLD" || normalizedMetal === "SILVER") && (purity === null))
      return NextResponse.json(
        { error: "VALIDATION", message: "Purity is required for gold and silver items." },
        { status: 400 }
      );

    // Derive pure-metal net weight server-side — NEVER trust a client-sent net
    // weight (Invariant 3). Round to 3dp, mirroring the pledge create route.
    // A single InventoryItem has one metalType, so only one net field is ever
    // populated; the other stays 0 so aggregation can SUM each metal without
    // branching on metalType.
    const purityFraction = purity && purity > 0 ? purity / 100 : 0;
    let netWeightOfGold   = 0;
    let netWeightOfSilver = 0;
    if (normalizedMetal === "GOLD") {
      netWeightOfGold = Math.round(grossWeight * purityFraction * 1000) / 1000;
    } else if (normalizedMetal === "SILVER") {
      netWeightOfSilver = Math.round(grossWeight * purityFraction * 1000) / 1000;
    }
    // OTHER → both net weights stay 0; grossWeight is still stored for reference.

    if (isNaN(acquiredCost) || acquiredCost < 0)
      return NextResponse.json({ error: "acquiredCost must be >= 0" }, { status: 400 });

    const acquiredAtDate = new Date(acquiredAt);
    if (isNaN(acquiredAtDate.getTime()))
      return NextResponse.json({ error: "Invalid acquiredAt" }, { status: 400 });
    if (acquiredAtDate > new Date())
      return NextResponse.json({ error: "acquiredAt cannot be in the future" }, { status: 400 });

    if (!sellerName)
      return NextResponse.json({ error: "VALIDATION", message: "Seller name is required." }, { status: 400 });
    if (sellerName.length > 200)
      return NextResponse.json({ error: "VALIDATION", message: "Seller name must be at most 200 characters." }, { status: 400 });
    if (sellerIdNum !== null && sellerIdNum.length > 100)
      return NextResponse.json({ error: "VALIDATION", message: "Seller ID must be at most 100 characters." }, { status: 400 });
    if (notes !== null && notes.length > 2000)
      return NextResponse.json({ error: "VALIDATION", message: "Notes must be at most 2000 characters." }, { status: 400 });

    const validType = await prisma.pledgeItemType.findFirst({
      where: {
        label: { equals: itemType, mode: "insensitive" },
        OR:    [{ isDefault: true }, { userId: user.id }],
      },
    });
    if (!validType)
      return NextResponse.json({ error: "Invalid item type" }, { status: 400 });

    // Snapshot the current per-gram rate for this metal at acquisition time.
    // "OTHER" has no market rate concept → null.
    let acquiredMetalRate: number | null = null;
    if (normalizedMetal === "GOLD" || normalizedMetal === "SILVER") {
      const price = await prisma.metalPrice.findFirst({
        where:   { metal: normalizedMetal },
        orderBy: { createdAt: "desc" },
      });
      acquiredMetalRate = price ? parseFloat(price.inrPerGram.toString()) : null;
    }

    // Optional side effect — InventoryItem.photoUrl is nullable and
    // display-only (table thumbnail + purchase receipt). A Cloudinary outage
    // must not block recording a purchase. No PATCH exists for this item
    // ([id]/route.ts is GET-only), so this is the only chance to attach the
    // photo — `warnings` tells the caller so the owner knows to re-attempt it.
    let photoUrl: string | null = null;
    const warnings: string[] = [];
    if (photoFile instanceof File && photoFile.size > 0) {
      try {
        photoUrl = await uploadImage(photoFile, "ELEKHAJOKHA/inventory");
      } catch (e) {
        console.error("INVENTORY PHOTO UPLOAD FAILED:", e instanceof Error ? e.message : e);
        warnings.push("Item photo could not be uploaded — please attach it again later.");
      }
    }

    // The item and the cash paid to the seller commit together.
    const item = await prisma.$transaction(async (tx) => {
      const created = await tx.inventoryItem.create({
        data: {
          ownerId:          user.id,
          sourceType:       "DIRECT_PURCHASE",
          description,
          itemType:         validType.label,
          metalType:        metalTypeNormalized,
          purity:           purity != null ? new Prisma.Decimal(purity) : null,
          grossWeight:       new Prisma.Decimal(grossWeight),
          netWeightOfGold:   new Prisma.Decimal(netWeightOfGold),
          netWeightOfSilver: new Prisma.Decimal(netWeightOfSilver),
          acquiredCost:     new Prisma.Decimal(acquiredCost),
          acquiredAt:       acquiredAtDate,
          acquiredMetalRate: acquiredMetalRate !== null
            ? new Prisma.Decimal(acquiredMetalRate) : null,
          sellerName,
          sellerIdNum,
          notes,
          photoUrl,
          status:           "IN_STOCK",
        },
      });
      await recordCashEntries(tx, user.id, [{
        kind:            "INVENTORY_BOUGHT",
        direction:       "OUT",
        amount:          created.acquiredCost,
        partyName:       sellerName,
        inventoryItemId: created.id,
        eventAt:         acquiredAtDate,
      }]);
      return created;
    });

    return NextResponse.json(
      { item, ...(warnings.length ? { warnings } : {}) },
      { status: 201 }
    );
  } catch (err) {
    console.error("POST /api/inventory failed:", errorTag(err));
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}
