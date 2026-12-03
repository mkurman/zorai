import { describe, expect, it } from "vitest";
import { buildTrayMenuPayload } from "./trayMenuSync";

describe("buildTrayMenuPayload", () => {
  it("lists views in the user's sidebar order without hidden ones, with Settings last", () => {
    const payload = buildTrayMenuPayload((name) => name, [], { order: ["activity", "code", "threads"], hidden: ["usage"] });
    const ids = payload.views.map((view) => view.id);
    expect(ids.slice(0, 3)).toEqual(["activity", "code", "threads"]);
    expect(ids).not.toContain("usage");
    expect(ids[ids.length - 1]).toBe("settings");
    expect(payload.views.find((view) => view.id === "activity")?.label).toBe("Inbox");
  });

  it("offers built-in agents with their display names and only enabled custom agents", () => {
    const payload = buildTrayMenuPayload(
      (name) => (name === "Svarog" ? "Boss" : name),
      [{ id: "mokosh", name: "Mokosh", enabled: true }, { id: "off", name: "Off", enabled: false }],
      undefined,
    );
    expect(payload.agents[0]).toEqual({ id: "swarog", name: "Boss" });
    expect(payload.agents.some((agent) => agent.id === "mokosh")).toBe(true);
    expect(payload.agents.some((agent) => agent.id === "off")).toBe(false);
  });
});
