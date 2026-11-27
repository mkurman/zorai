import { describe, expect, it } from "vitest";
import { securityShieldFill } from "./managedSecurityModel";

describe("security shield fill", () => {
  it("fills the shield completely at the highest managed security level", () => {
    expect(securityShieldFill("highest")).toBe(1);
  });

  it("reduces fill as security relaxes and leaves yolo as an empty outline", () => {
    expect(securityShieldFill("moderate")).toBeGreaterThan(securityShieldFill("lowest"));
    expect(securityShieldFill("lowest")).toBeGreaterThan(securityShieldFill("yolo"));
    expect(securityShieldFill("yolo")).toBe(0);
  });
});
