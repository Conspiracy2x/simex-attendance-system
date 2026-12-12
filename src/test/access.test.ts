import { describe, expect, it } from "vitest";

import {
  SIGNED_OUT,
  canAdministerSites,
  canOpenDeveloperPanel,
  destinationFor,
  visibleModules,
  type AccessState,
} from "@/lib/access";

const account = (over: Partial<AccessState>): AccessState => ({
  ...SIGNED_OUT,
  signedIn: true,
  userId: "u1",
  email: "person@example.com",
  ...over,
});

describe("account access rules", () => {
  it("allows site management only for active Developers and Admins", () => {
    expect(canAdministerSites(account({ status: "active", role: "developer" }))).toBe(true);
    expect(canAdministerSites(account({ status: "active", role: "admin" }))).toBe(true);
    expect(canAdministerSites(account({ status: "active", role: "manager" }))).toBe(false);
    expect(canAdministerSites(account({ status: "suspended", role: "admin" }))).toBe(false);
  });
  it("sends signed-out visitors to sign-in", () => {
    expect(destinationFor(SIGNED_OUT)).toBe("/");
  });

  it("never lets registration, verification or sign-in alone reach the app", () => {
    expect(destinationFor(account({ status: "pending_verification" }))).toBe("/verify-email");
    expect(destinationFor(account({ status: "pending_approval" }))).toBe("/account-status");
    expect(destinationFor(account({ status: null }))).toBe("/account-status");
    expect(destinationFor(account({ status: "active", role: null }))).toBe("/account-status");
  });

  it("blocks rejected, suspended and deactivated accounts even if they still hold a role", () => {
    for (const status of ["rejected", "suspended", "deactivated"] as const) {
      const state = account({ status, role: "admin", modules: ["site_office"] });
      expect(destinationFor(state)).toBe("/account-status");
      expect(visibleModules(state)).toEqual([]);
    }
  });

  it("lets an approved account with a role into the app", () => {
    expect(destinationFor(account({ status: "active", role: "manager" }))).toBe("/modules");
  });

  it("shows Developers all modules and Admins only their assigned departments", () => {
    for (const role of ["developer"] as const) {
      expect(visibleModules(account({ status: "active", role, modules: [] }))).toEqual([
        "head_office",
        "site_office",
        "factory",
      ]);
    }
    expect(
      visibleModules(account({ status: "active", role: "admin", modules: ["head_office"] })),
    ).toEqual(["head_office"]);
  });

  it("shows Managers only the modules assigned to them", () => {
    expect(
      visibleModules(account({ status: "active", role: "manager", modules: ["site_office"] })),
    ).toEqual(["site_office"]);
    expect(visibleModules(account({ status: "active", role: "manager", modules: [] }))).toEqual([]);
  });

  it("opens the Developer control panel only for active Developers", () => {
    expect(canOpenDeveloperPanel(account({ status: "active", role: "developer" }))).toBe(true);
    expect(canOpenDeveloperPanel(account({ status: "active", role: "admin" }))).toBe(false);
    expect(canOpenDeveloperPanel(account({ status: "suspended", role: "developer" }))).toBe(false);
  });
});
