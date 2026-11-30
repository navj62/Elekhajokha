// The Import nav entry is shown only when the server says the feature is on
// for the shop, on the sidebar and the More sheet; never on the bottom bar.

import { describe, expect, it } from "vitest";
import { navFor } from "../../../components/layout/navConfig";

const hrefs = (items: { href: string }[]) => items.map((item) => item.href);

describe("navFor with features", () => {
  it("no Import entry without the feature, on every surface", () => {
    for (const surface of ["sidebar", "bottom", "more"] as const) expect(hrefs(navFor(surface))).not.toContain("/import");
  });

  it("with the feature: sidebar (last) and More sheet (before Settings); never the bottom bar", () => {
    expect(hrefs(navFor("sidebar", ["import"])).at(-1)).toBe("/import");
    const more = hrefs(navFor("more", ["import"]));
    expect(more.indexOf("/import")).toBe(more.indexOf("/profile") - 1);
    expect(hrefs(navFor("bottom", ["import"]))).not.toContain("/import");
  });

  it("other entries are unchanged by the feature", () => {
    const without = hrefs(navFor("sidebar"));
    expect(hrefs(navFor("sidebar", ["import"])).filter((href) => href !== "/import")).toEqual(without);
  });
});
