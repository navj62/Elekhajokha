import { afterEach, describe, expect, it, vi } from "vitest";
import { isImportEnabledForShop, isImportFeatureEnabled, parseShopAllowlist } from "../../lib/import/featureFlag";

const A = "user_2abcdefghijKLMNOP";
const B = "user_2qrstuvwxyzABCDEF";

describe("isImportFeatureEnabled", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is on only for the exact value \"true\"", () => {
    vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
    expect(isImportFeatureEnabled()).toBe(true);
  });

  it("is off when the variable is not set", () => {
    vi.stubEnv("IMPORT_FEATURE_ENABLED", undefined);
    expect(isImportFeatureEnabled()).toBe(false);
  });

  it.each(["", "1", "TRUE", "True", "false", "yes", " true"])("is off for %j", (value) => {
    vi.stubEnv("IMPORT_FEATURE_ENABLED", value);
    expect(isImportFeatureEnabled()).toBe(false);
  });
});

describe("parseShopAllowlist", () => {
  it("missing or empty enables nobody", () => {
    expect(parseShopAllowlist(undefined)).toEqual({ all: false, ids: new Set() });
    expect(parseShopAllowlist("")).toEqual({ all: false, ids: new Set() });
    expect(parseShopAllowlist("  ,  , ")).toEqual({ all: false, ids: new Set() });
  });

  it("exactly * enables every shop", () => {
    expect(parseShopAllowlist("*").all).toBe(true);
    expect(parseShopAllowlist("  *  ").all).toBe(true);
    expect(parseShopAllowlist(`${A}, *`).all).toBe(true);
  });

  it("ignores blanks and surrounding spaces", () => {
    expect(parseShopAllowlist(` ${A} ,, ${B} ,`).ids).toEqual(new Set([A, B]));
  });

  it.each([
    "**",
    "* ,",
    "user_*",
    "*user",
    "user_",
    "user_short",
    "usr_2abcdefghijKLMNOP",
    "USER_2abcdefghijKLMNOP",
    "user_2abc-defghijKLMNOP",
    "user_2abcdefghij KLMNOP",
    "all",
    "true",
    "dbUserId-1234-uuid",
  ])("an invalid entry %j is ignored and never means every shop", (entry) => {
    const list = parseShopAllowlist(entry);
    // "* ," has a real "*" before the comma; every other entry is invalid.
    if (entry === "* ,") {
      expect(list.all).toBe(true);
      return;
    }
    expect(list.all).toBe(false);
    expect(list.ids.size).toBe(0);
  });

  it("keeps valid ids next to invalid ones", () => {
    expect(parseShopAllowlist(`garbage, ${A}, user_*`)).toEqual({ all: false, ids: new Set([A]) });
  });
});

describe("isImportEnabledForShop", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is on for a listed shop only while the master switch is on", () => {
    vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", A);
    expect(isImportEnabledForShop(A)).toBe(true);
    expect(isImportEnabledForShop(B)).toBe(false);

    vi.stubEnv("IMPORT_FEATURE_ENABLED", "false");
    expect(isImportEnabledForShop(A)).toBe(false);
  });

  it("* enables every signed-in shop, but the master switch still wins", () => {
    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
    vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
    expect(isImportEnabledForShop(B)).toBe(true);
    vi.stubEnv("IMPORT_FEATURE_ENABLED", undefined);
    expect(isImportEnabledForShop(B)).toBe(false);
  });

  it("missing or empty list enables nobody", () => {
    vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", undefined);
    expect(isImportEnabledForShop(A)).toBe(false);
    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "");
    expect(isImportEnabledForShop(A)).toBe(false);
  });

  it("no Clerk id is never enabled, even with *", () => {
    vi.stubEnv("IMPORT_FEATURE_ENABLED", "true");
    vi.stubEnv("IMPORT_ENABLED_SHOP_IDS", "*");
    expect(isImportEnabledForShop(null)).toBe(false);
    expect(isImportEnabledForShop("")).toBe(false);
  });
});
