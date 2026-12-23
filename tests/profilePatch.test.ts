// PATCH /api/profile is open to unsubscribed users — the profile page is
// accessible without a subscription and saving it must work too.
import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: "clerk_1" }),
}));

vi.mock("@/lib/upload", () => ({ uploadImage: async () => "https://example.invalid/img.jpg" }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: async ({ where }: { where: { clerkUserId: string } }) =>
        where.clerkUserId === "clerk_1" ? { id: "user_1" } : null,
      update: async ({ data }: { data: Record<string, unknown> }) => ({
        id: "user_1",
        firstName: data.firstName ?? "A",
        lastName: data.lastName ?? "B",
        shopName: data.shopName ?? null,
        mobile: data.mobile ?? null,
        address: data.address ?? null,
        gender: data.gender ?? null,
        profileImageUrl: null,
      }),
    },
  },
}));

import { PATCH } from "@/app/api/profile/route";

function patchReq(fields: Record<string, string> = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new NextRequest("http://localhost/api/profile", { method: "PATCH", body: fd });
}

describe("PATCH /api/profile — open to unsubscribed users", () => {
  it("saves profile for a user regardless of subscription state", async () => {
    const res = await PATCH(patchReq({ firstName: "Ravi", shopName: "Ravi Jewellers" }));
    // Must NOT be 402 (subscription required) or 403 (account suspended).
    expect(res.status).toBe(200);
  });

  it("still validates: bad mobile → 400 (domain logic runs)", async () => {
    const res = await PATCH(patchReq({ mobile: "123" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "Invalid mobile number" });
  });

  it("valid 10-digit mobile passes", async () => {
    const res = await PATCH(patchReq({ mobile: "9876543210" }));
    expect(res.status).toBe(200);
  });
});
