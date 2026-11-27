import { describe, expect, it } from "vitest";
import { filterClaudeSessions, importedSession, personaImportSource, projectName, type ClaudeSession } from "./ClaudeSessionImport";

const now = Date.parse("2026-11-27T12:00:00Z");
const session = (fields: Partial<ClaudeSession>): ClaudeSession => ({ session_id: "s", title: "Session", project: "/home/u/code/zorai", updated_at: now, message_count: 4, status: "new", ...fields });

describe("external session import", () => {
  it("offers import only for personas on a local CLI provider that has sessions to import", () => {
    const subAgents = [{ id: "claudus-maximus", provider: "claude-code-cli" }, { id: "gemini", provider: "gemini" }, { id: "agy", provider: "antigravity-cli" }];
    expect(personaImportSource({ id: "claudus-maximus" }, subAgents, "openai", undefined)).toBe("claude-code");
    expect(personaImportSource({ id: "agy" }, subAgents, "openai", undefined)).toBe("antigravity");
    expect(personaImportSource({ id: "gemini" }, subAgents, "openai", undefined)).toBeNull();
    expect(personaImportSource({ id: "swarog" }, subAgents, "antigravity-cli", undefined)).toBe("antigravity");
    expect(personaImportSource(null, subAgents, "claude-code-cli", undefined)).toBeNull();
  });

  it("recognises imported threads by their id so the refresh pulls from the right tool", () => {
    expect(importedSession("thread_claude_abc-123")).toEqual({ source: "claude-code", sessionId: "abc-123" });
    expect(importedSession("thread_antigravity_e09")).toEqual({ source: "antigravity", sessionId: "e09" });
    expect(importedSession("thread_42")).toBeNull();
    expect(importedSession(undefined)).toBeNull();
  });

  it("filters by search, status, project and date range", () => {
    const sessions = [
      session({ session_id: "a", title: "Eval plan", status: "new" }),
      session({ session_id: "b", title: "Old chat", updated_at: now - 10 * 86_400_000 }),
      session({ session_id: "c", title: "Notebook fix", status: "updated", project: "/w/grpo" }),
    ];
    expect(filterClaudeSessions(sessions, "", "all", "7", "", now).map((item) => item.session_id)).toEqual(["a", "c"]);
    expect(filterClaudeSessions(sessions, "", "all", "all", "", now)).toHaveLength(3);
    expect(filterClaudeSessions(sessions, "note", "all", "all", "", now).map((item) => item.session_id)).toEqual(["c"]);
    expect(filterClaudeSessions(sessions, "", "updated", "all", "", now).map((item) => item.session_id)).toEqual(["c"]);
    expect(filterClaudeSessions(sessions, "", "all", "all", "/w/grpo", now).map((item) => item.session_id)).toEqual(["c"]);
    expect(projectName("/home/u/code/zorai")).toBe("zorai");
  });
});
