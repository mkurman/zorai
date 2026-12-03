import { describe, expect, it } from "vitest";
import { popoverPlacement, providerTestSummary } from "./ProviderTestBadge";

describe("provider test results", () => {
  it("names the provider in the toast and keeps the failure reason readable", () => {
    expect(providerTestSummary("OpenBMB", { state: "success", message: "ok" })).toBe("OpenBMB: connection works");
    expect(providerTestSummary("OpenBMB", { state: "error", message: " 401 invalid api key " })).toBe("OpenBMB: test failed — 401 invalid api key");
    expect(providerTestSummary("OpenBMB", { state: "error", message: "" })).toBe("OpenBMB: test failed");
  });

  it("opens the details below the badge, or above it near the bottom of the window, and never off the left edge", () => {
    expect(popoverPlacement({ top: 100, bottom: 118, right: 900 }, 800)).toEqual({ top: 126, left: 580, above: false });
    expect(popoverPlacement({ top: 700, bottom: 718, right: 900 }, 800)).toEqual({ top: 692, left: 580, above: true });
    expect(popoverPlacement({ top: 100, bottom: 118, right: 120 }, 800).left).toBe(8);
  });
});
