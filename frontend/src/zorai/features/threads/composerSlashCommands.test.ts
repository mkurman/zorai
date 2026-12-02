import { describe, expect, it } from "vitest";
import { goalPromptFrom, skillInstruction, slashOptions, slashQueryAt } from "./composerSlashCommands";

describe("composer slash commands", () => {
  it("opens on a slash at the start or after a space anywhere in the message, but not inside paths or URLs", () => {
    expect(slashQueryAt("/comp", 5)).toEqual({ query: "comp", start: 0, end: 5 });
    expect(slashQueryAt("please /us", 10)).toEqual({ query: "us", start: 7, end: 10 });
    expect(slashQueryAt("see src/lib", 11)).toBeNull();
    expect(slashQueryAt("https://x.dev/a", 15)).toBeNull();
    expect(slashQueryAt("/home/user", 10)).toBeNull();
  });

  it("finds commands and skills by what the user types and hides the menu when nothing matches", () => {
    expect(slashOptions("comp", [])[0]).toMatchObject({ label: "/compact", action: { kind: "compact" } });
    expect(slashOptions("usage", [])[0]).toMatchObject({ action: { kind: "app", command: "go-usage" } });
    expect(slashOptions("pdf", ["pdf", "docx"])).toEqual([{ id: "pdf", label: "/pdf", detail: "Skill", action: { kind: "skill", name: "pdf" } }]);
    expect(slashOptions("zzz-nothing", ["pdf"])).toEqual([]);
  });

  it("never lets a skill shadow a built-in command of the same name", () => {
    const matches = slashOptions("compact", ["compact"]);
    expect(matches).toHaveLength(1);
    expect(matches[0].action.kind).toBe("compact");
  });

  it("tells the agent to read the picked skill so the request actually uses it", () => {
    expect(skillInstruction("pdf")).toContain("read_skill");
    expect(skillInstruction("pdf")).toContain('"pdf"');
  });

  it("offers command files and plugin commands as text to insert, so arguments can be typed before the daemon expands them on send", () => {
    const options = slashOptions("note", [], [{ name: "gsd:note", detail: "<text> · Capture an idea" }]);
    expect(options[0]).toEqual({ id: "gsd:note", label: "/gsd:note", detail: "<text> · Capture an idea", action: { kind: "insert", name: "gsd:note" } });
    expect(slashOptions("inbox", [], [{ name: "/gmail-calendar.inbox", detail: "Read mail" }])[0].label).toBe("/gmail-calendar.inbox");
    expect(slashQueryAt("/gmail-calendar.inbox", 21)?.query).toBe("gmail-calendar.inbox");
  });

  it("does not let a command file hide a built-in command or be shadowed by a skill", () => {
    expect(slashOptions("compact", [], [{ name: "compact", detail: "mine" }]).map((option) => option.action.kind)).toEqual(["compact"]);
    expect(slashOptions("deploy", ["deploy"], [{ name: "deploy", detail: "Command" }]).map((option) => option.action.kind)).toEqual(["insert"]);
  });

  it("offers /goal as text to complete, so the user can write the goal before it starts", () => {
    expect(slashOptions("goal", [])[0]).toMatchObject({ label: "/goal", action: { kind: "insert", name: "goal" } });
  });

  it("starts a goal only for a message that is a /goal command, never for ordinary text that mentions it", () => {
    expect(goalPromptFrom("/goal ship the release notes\nwith a changelog")).toBe("ship the release notes\nwith a changelog");
    expect(goalPromptFrom("  /goal   fix CI ")).toBe("fix CI");
    expect(goalPromptFrom("/goal")).toBe("");
    expect(goalPromptFrom("/goals")).toBeNull();
    expect(goalPromptFrom("/goal-review x")).toBeNull();
    expect(goalPromptFrom("please /goal fix CI")).toBeNull();
  });
});
