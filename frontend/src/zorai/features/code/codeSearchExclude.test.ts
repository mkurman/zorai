import { describe, expect, it } from "vitest";
import { addSearchExclude, isSearchExcluded, mergeSearchExcludes, removeSearchExclude, searchExcludeMatcher } from "./codeSearchExclude";

describe("searchExcludeMatcher", () => {
  it("hides a bare folder name at any depth so editor-history folders stop flooding Quick Open", () => {
    const excluded = searchExcludeMatcher(".history")!;
    expect(excluded(".history/generate_chat_stream_20260518120803.py")).toBe(true);
    expect(excluded("pkg/.history/a.py")).toBe(true);
    expect(excluded("generate_chat_stream.py")).toBe(false);
    expect(excluded("src/history/a.py")).toBe(false);
  });

  it("anchors patterns containing a slash to the root, matching the Search panel's exclude syntax", () => {
    const excluded = searchExcludeMatcher("data/raw, **/*.ipynb")!;
    expect(excluded("data/raw/x.csv")).toBe(true);
    expect(excluded("other/data/raw/x.csv")).toBe(false);
    expect(excluded("notebooks/clean.ipynb")).toBe(true);
  });

  it("returns null for an empty setting so nothing is filtered", () => {
    expect(searchExcludeMatcher(" , ")).toBeNull();
  });
});

describe("addSearchExclude", () => {
  it("appends a folder once and keeps existing patterns", () => {
    expect(addSearchExclude("", ".history/")).toBe(".history");
    expect(addSearchExclude(".history", ".history")).toBe(".history");
    expect(addSearchExclude(".history", "data\\raw")).toBe(".history, data/raw");
  });

  it("removing a folder re-includes it, so the folder menu can toggle Exclude/Include", () => {
    const excluded = addSearchExclude("*.log", ".history");
    expect(isSearchExcluded(excluded, ".history")).toBe(true);
    const restored = removeSearchExclude(excluded, ".history/");
    expect(restored).toBe("*.log");
    expect(isSearchExcluded(restored, ".history")).toBe(false);
  });

  it("merges the panel exclude with the saved setting without empty entries", () => {
    expect(mergeSearchExcludes("", ".history")).toBe(".history");
    expect(mergeSearchExcludes("*.ts", "")).toBe("*.ts");
    expect(mergeSearchExcludes("*.ts", ".history")).toBe("*.ts, .history");
  });
});
