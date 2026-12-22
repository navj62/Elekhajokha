import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { uploadImage } from "@/lib/upload";
import { Gender } from "@prisma/client";
import { parsePledgeDefaults } from "@/lib/pledgeDefaults";
import { requireSubscription, SUBSCRIPTION_SELECT } from "@/lib/requireSubscription";

/* ------------------------------------------------------------------ */
/*  GET /api/profile                                                    */
/* ------------------------------------------------------------------ */
export async function GET() {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { clerkUserId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        username: true,
        email: true,
        mobile: true,
        shopName: true,
        address: true,
        gender: true,
        profileImageUrl: true,
        subscriptionStatus: true,
        subscriptionPlan: true,  
        subscriptionEndDate: true,
        shopownerTerms: true,
        customerTerms: true,
        defaultInterestRate: true,
        defaultAllowCompounding: true,
        defaultCompoundingDuration: true,
        createdAt: true,
        _count: {
          select: {
            customers: true,
          },
        },
      },
    });

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    // Count active pledges across all customers of this user
    const activePledges = await prisma.pledge.count({
      where: {
        status: "ACTIVE",
        customer: { userId: user.id },
      },
    });

    return NextResponse.json({
      ...user,
      defaultInterestRate: user.defaultInterestRate?.toString() ?? null,
      totalCustomers: user._count.customers,
      activePledges,
    });
  } catch (err) {
    console.error("PROFILE GET ERROR:", err);
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}

/* ------------------------------------------------------------------ */
/*  PATCH /api/profile  — update profile details                       */
/* ------------------------------------------------------------------ */

export async function PATCH(req: Request) {
  try {
    const { userId: clerkUserId } = await auth();
    if (!clerkUserId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const user = await prisma.user.findUnique({
      where: { clerkUserId },
      select: { id: true, ...SUBSCRIPTION_SELECT },
    });

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const block = requireSubscription(user);
    if (block) return block;

    /* ✅ Use FormData instead of JSON */
    const formData = await req.formData();

    const firstName = formData.get("firstName")?.toString();
    const lastName  = formData.get("lastName")?.toString();
    const mobile    = formData.get("mobile")?.toString();
    const shopName  = formData.get("shopName")?.toString();
    const address   = formData.get("address")?.toString();
    const gender    = formData.get("gender")?.toString();
    const imageFile = formData.get("profileImage");
    const shopownerTerms = formData.get("shopownerTerms")?.toString();
    const customerTerms  = formData.get("customerTerms")?.toString();

    /* ✅ Gender mapping */
    const genderMap = {
      MALE: "Male",
      FEMALE: "Female",
      OTHER: "Other",
    };

    const genderEnum =
      gender && genderMap[gender as keyof typeof genderMap]
        ? (genderMap[gender as keyof typeof genderMap] as Gender)
        : (gender as Gender | null);

    /* ✅ Validation */
    if (mobile && !/^[0-9]{10}$/.test(mobile)) {
      return NextResponse.json(
        { error: "Invalid mobile number" },
        { status: 400 }
      );
    }

    /* Length caps on free-text fields (flow into PDFs / portal) */
    const lengthChecks: [string, string | undefined, number][] = [
      ["firstName", firstName, 100],
      ["lastName", lastName, 100],
      ["shopName", shopName, 200],
      ["address", address, 500],
      ["shopownerTerms", shopownerTerms, 5000],
      ["customerTerms", customerTerms, 5000],
    ];
    for (const [field, value, max] of lengthChecks) {
      if (value !== undefined && value.length > max) {
        return NextResponse.json(
          { error: "VALIDATION", message: `${field} must be at most ${max} characters` },
          { status: 400 }
        );
      }
    }

    /* Pledge defaults — only present when the Pledge Defaults card saves.
       Absent → unchanged, "" → cleared, invalid → 400 (unlike onboarding,
       settings can simply ask again). */
    const pledgeDefaults = parsePledgeDefaults(formData);
    if (pledgeDefaults.errors.length) {
      return NextResponse.json(
        { error: "VALIDATION", message: pledgeDefaults.errors.join(" ") },
        { status: 400 }
      );
    }

    /* ☁️ Upload image if present — optional side effect. User.profileImageUrl
       is nullable and display-only (never read by receipts/PDFs). A
       Cloudinary outage must not block saving the rest of this PATCH (shop
       name, address, terms). The photo CAN be re-attempted via another PATCH
       to this same route, so this is the one site with a genuine retry path
       — still surfaced via `warnings` so the owner isn't left thinking it
       saved when it didn't. */
    let profileImageUrl: string | undefined;
    const warnings: string[] = [];

    if (imageFile instanceof File && imageFile.size > 0) {
      try {
        profileImageUrl = await uploadImage(
          imageFile,
          `ELEKHAJOKHA/profile/${user.id}`
        );
      } catch (e) {
        console.error("PROFILE PHOTO UPLOAD FAILED:", e instanceof Error ? e.message : e);
        warnings.push("Profile photo could not be uploaded — please try again.");
      }
    }

    /* 💾 Update DB */
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        ...(firstName !== undefined && { firstName }),
        ...(lastName  !== undefined && { lastName }),
        ...(mobile    !== undefined && { mobile }),
        ...(shopName  !== undefined && { shopName }),
        ...(address   !== undefined && { address }),
        ...(gender    !== undefined && { gender: genderEnum }),
        ...(profileImageUrl && { profileImageUrl }), // ✅ only if uploaded
        ...(shopownerTerms !== undefined && { shopownerTerms: shopownerTerms }),
        ...(customerTerms  !== undefined && { customerTerms: customerTerms }),
        ...pledgeDefaults.data,
      },
    });

    return NextResponse.json({
      ...updated,
      ...(warnings.length ? { warnings } : {}),
    });

  } catch (err) {
    console.error("PROFILE PATCH ERROR:", err);
    return NextResponse.json({ error: "Server Error" }, { status: 500 });
  }
}