import { describe, expect, it } from "vitest";
import { installPhaseText, isInstallActive, showLanguageToolSetup } from "./LanguageToolSetup";

const APPEARANCE: ZoraiWritingAssistantAppearance = { spellingColor: "#e5484d", grammarColor: "#f5a524", underline: "wavy", thickness: 1 };
const MB = 1024 * 1024;

function install(patch: Partial<ZoraiLanguageToolInstallState> = {}): ZoraiLanguageToolInstallState {
  return { phase: "idle", received: 0, total: 0, message: "", ...patch };
}

function snapshot(reachable: boolean, languageToolInstall = install()): ZoraiWritingAssistantSnapshot {
  return {
    settings: { enabled: true, paused: false, languageToolUrl: "http://127.0.0.1:8081", serverJar: "", port: 39217, aiRewrites: true, inZorai: true, siteMode: "blocklist", sites: [], dictionary: [], shortcut: "", rewrite: { provider: "", model: "", effort: "" }, appearance: APPEARANCE },
    token: "t",
    scriptPath: "/s",
    status: { enabled: true, paused: false, languageTool: { url: "http://127.0.0.1:8081", reachable }, ai: true, appearance: APPEARANCE, serverPort: 39217, serverError: null, shortcut: { mode: "none", binding: "", error: null }, languageToolInstall },
  };
}

describe("LanguageTool setup card", () => {
  it("appears whenever checks cannot run, and stays hidden for a working LanguageTool the user never installed through Zorai", () => {
    expect(showLanguageToolSetup(snapshot(false))).toBe(true);
    expect(showLanguageToolSetup(snapshot(true))).toBe(false);
    expect(showLanguageToolSetup(snapshot(true, install({ phase: "done", message: "LanguageTool is installed and running." })))).toBe(true);
  });

  it("shows download progress in megabytes so a 250 MB wait does not look frozen", () => {
    expect(installPhaseText(install({ phase: "downloading", received: 50 * MB, total: 250 * MB }))).toBe("Downloading… 50 MB of 250 MB");
    expect(installPhaseText(install({ phase: "downloading", received: 12 * MB }))).toBe("Downloading… 12 MB");
  });

  it("only offers Cancel while work is in progress; finished, failed and Java-missing states let the user act again", () => {
    for (const phase of ["checking-java", "downloading", "extracting", "starting"] as const) expect(isInstallActive(install({ phase }))).toBe(true);
    for (const phase of ["idle", "needs-java", "done", "error", "cancelled"] as const) expect(isInstallActive(install({ phase }))).toBe(false);
  });

  it("passes the main process's explanation through for Java and error states, since it carries the fix", () => {
    expect(installPhaseText(install({ phase: "needs-java", message: "sudo apt install openjdk-21-jre-headless" }))).toContain("openjdk-21");
  });
});
