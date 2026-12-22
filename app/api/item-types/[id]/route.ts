import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { requireSubscription, SUBSCRIPTION_SELECT } from "@/lib/requireSubscription";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const user = await prisma.user.findUnique({
      where: { clerkUserId },
      select: { id: true, ...SUBSCRIPTION_SELECT },
    });
    if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

    const block = requireSubscription(user);
    if (block) return block;

    const { id } = await context.params;

    const type = await prisma.pledgeItemType.findFirst({
      where: { id, userId: user.id },
    });

    if (!type) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (type.isDefault) return NextResponse.json({ error: "Cannot delete system default types" }, { status: 403 });

    const [pledgeUseCount, inventoryUseCount] = await Promise.all([
      prisma.pledgeItem.count({
        where: { itemType: type.label, pledge: { customer: { userId: user.id } } },
      }),
      prisma.inventoryItem.count({
        where: { itemType: type.label, ownerId: user.id },
      }),
    ]);
    if (pledgeUseCount + inventoryUseCount > 0) {
      return NextResponse.json(
        { error: "IN_USE", message: "This item type is used by existing records and cannot be deleted." },
        { status: 409 }
      );
    }

    await prisma.pledgeItemType.delete({ where: { id } });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("DELETE /api/item-types/[id] failed:", err);
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}
