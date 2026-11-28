import { describe, expect, it } from "vitest";
import { activityPreview, formatActivityElapsed, toolIntentLabel } from "./activityPreview";

describe("activityPreview", () => {
  it("keeps short text whole so a model's intent reads exactly as written", () => {
    expect(activityPreview("Running unit tests now")).toBe("Running unit tests now");
  });

  it("cuts long text to six words plus an ellipsis so headers stay one line", () => {
    expect(activityPreview("one two three four five six seven eight")).toBe("one two three four five six…");
  });

  it("drops markdown punctuation so reasoning previews read as plain words", () => {
    expect(activityPreview("**Planning** the `fix`\n\n# next")).toBe("Planning the fix next");
  });
});

describe("toolIntentLabel", () => {
  it("shows the model-provided intent instead of the raw tool name", () => {
    expect(toolIntentLabel('{"path":"a.rs","intent":"Reading the parser"}')).toBe("Reading the parser");
  });

  it("decodes escaped characters inside the intent", () => {
    expect(toolIntentLabel('{"intent":"Checking \\"main\\" branch"}')).toBe('Checking "main" branch');
  });

  it("ignores intent-looking text inside other string arguments", () => {
    expect(toolIntentLabel('{"content":"{\\"intent\\":\\"fake\\"}"}')).toBe("");
  });

  it("falls back to empty when the model sent no intent", () => {
    expect(toolIntentLabel('{"path":"a.rs"}')).toBe("");
    expect(toolIntentLabel("not json")).toBe("");
  });
});

describe("formatActivityElapsed", () => {
  it("formats seconds, minutes and hours compactly", () => {
    expect(formatActivityElapsed(12_400)).toBe("12s");
    expect(formatActivityElapsed(65_000)).toBe("1m 5s");
    expect(formatActivityElapsed(3_720_000)).toBe("1h 2m");
  });

  it("uses Claude Code's description when a step has no Zorai intent, since that is Claude's stated purpose", () => {
    expect(toolIntentLabel(JSON.stringify({ command: "rg -n foo", description: "Find Docker build files" }), "Bash")).toBe("Find Docker build files");
    expect(toolIntentLabel(JSON.stringify({ actions: [], action_summary: "Opens the Filters menu" }), "browser_batch")).toBe("Opens the Filters menu");
    expect(toolIntentLabel(JSON.stringify({ intent: "Reading the parser", description: "ignored" }), "read_file")).toBe("Reading the parser");
    expect(toolIntentLabel(JSON.stringify({ CommandLine: "echo hi && df -h", description: "echo hi && df -h", toolSummary: "Check disk usage" }), "run_command")).toBe("Check disk usage");
  });

  it("names the target for Claude Code tools without a description", () => {
    expect(toolIntentLabel(JSON.stringify({ file_path: "/w/src/zorai.css" }), "Read")).toBe("Read zorai.css");
    expect(toolIntentLabel(JSON.stringify({ file_path: "/w/a/loop_core.rs", old_string: "x", new_string: "y" }), "Edit")).toBe("Edit loop_core.rs");
    expect(toolIntentLabel(JSON.stringify({ query: "frontier LLM releases" }), "WebSearch")).toBe("WebSearch: frontier LLM releases");
    expect(toolIntentLabel(JSON.stringify({ task_id: "t1" }), "TaskStop")).toBe("");
  });
});
