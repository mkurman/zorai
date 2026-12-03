import { describe, expect, it } from "vitest";
import { colorInputValue, linesToList, shortcutStatusText, underlinePreviewStyle, writingAssistantStatusText } from "./WritingAssistantPanel";

const APPEARANCE: ZoraiWritingAssistantAppearance = { spellingColor: "#e5484d", grammarColor: "#f5a524", underline: "wavy", thickness: 1 };

function snapshot(settings: Partial<ZoraiWritingAssistantSettings> = {}, status: Partial<ZoraiWritingAssistantSnapshot["status"]> = {}): ZoraiWritingAssistantSnapshot {
  return {
    settings: { enabled: true, paused: false, languageToolUrl: "http://127.0.0.1:8081", serverJar: "", port: 39217, aiRewrites: true, inZorai: true, siteMode: "blocklist", sites: [], dictionary: [], shortcut: "CommandOrControl+Alt+G", rewrite: { provider: "", model: "", effort: "" }, appearance: APPEARANCE, dataset: { enabled: false }, ...settings },
    token: "t",
    scriptPath: "/s",
    status: { enabled: true, paused: false, languageTool: { url: "http://127.0.0.1:8081", reachable: true }, ai: true, appearance: APPEARANCE, serverPort: 39217, serverError: null, shortcut: { mode: "gnome", binding: "<Control><Alt>g", error: null }, languageToolInstall: { phase: "idle", received: 0, total: 0, message: "" }, ...status },
  };
}

describe("writing assistant settings", () => {
  it("accepts sites pasted one per line or comma-separated, ignoring blanks", () => {
    expect(linesToList("github.com\n\n mail.google.com , docs.google.com\n")).toEqual(["github.com", "mail.google.com", "docs.google.com"]);
  });

  it("tells the user why nothing is underlined: off, port clash, paused or LanguageTool missing", () => {
    expect(writingAssistantStatusText(snapshot({ enabled: false }))).toBe("Off");
    expect(writingAssistantStatusText(snapshot({}, { serverError: "EADDRINUSE" }))).toContain("port 39217");
    expect(writingAssistantStatusText(snapshot({ paused: true }))).toBe("Paused");
    expect(writingAssistantStatusText(snapshot({}, { languageTool: { url: "http://127.0.0.1:8081", reachable: false } }))).toContain("Install it in one click");
  });

  it("missing LanguageTool reads as a setup step, not an error, because rewrites still work", () => {
    const text = writingAssistantStatusText(snapshot({}, { languageTool: { url: "http://127.0.0.1:8081", reachable: false } }));
    expect(text).toMatch(/^Running\./);
    expect(text).not.toMatch(/error|fail/i);
  });

  it("explains whether the shortcut works everywhere, only inside Zorai, or why it cannot be used", () => {
    expect(shortcutStatusText(snapshot())).toContain("every app");
    expect(shortcutStatusText(snapshot({ enabled: false }))).toContain("Turn the Writing Assistant on");
    expect(shortcutStatusText(snapshot({}, { shortcut: { mode: "none", binding: "", error: "Add Ctrl, Alt or Super" } }))).toContain("Add Ctrl, Alt or Super");
    expect(shortcutStatusText(snapshot({}, { shortcut: { mode: "electron", binding: "Ctrl+Alt+G", error: "GNOME shortcut not added (denied); the shortcut only works while Zorai is focused" } }))).toContain("only works while Zorai is focused");
  });

  it("colour pickers accept the short #rgb colours stored in settings", () => {
    expect(colorInputValue("#F00")).toBe("#ff0000");
    expect(colorInputValue("#e5484d")).toBe("#e5484d");
  });

  it("the preview uses the same style, colour per issue kind and thickness as the overlay", () => {
    const style = underlinePreviewStyle({ ...APPEARANCE, underline: "dotted", thickness: 3 }, "grammar");
    expect(style).toMatchObject({ textDecorationStyle: "dotted", textDecorationColor: "#f5a524", textDecorationThickness: "3px" });
  });
});
