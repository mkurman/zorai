import { describe, expect, it } from "vitest";
import type { WorkContextEntry } from "@/lib/agentWorkContext";
import { absoluteCooperationPath, changedLineSpan, clampCooperationSplit, cooperationFileRef, cooperationPreviewable, cooperationQuote, threadEditedFiles } from "./cooperationModel";
import { cooperationMatchesThread } from "./cooperationStore";

describe("cooperation file paths", () => {
  it("reads and writes workspace files relative to the pinned workspace so the watcher reports the same path", () => {
    expect(cooperationFileRef("/repo/docs/post.md", "/repo/")).toEqual({ root: "/repo", relative: "docs/post.md", absolute: "/repo/docs/post.md" });
  });

  it("still opens files the agent wrote outside the workspace by treating their folder as the root", () => {
    expect(cooperationFileRef("/tmp/drafts/note.md", "/repo")).toEqual({ root: "/tmp/drafts", relative: "note.md", absolute: "/tmp/drafts/note.md" });
    expect(cooperationFileRef("docs/post.md", "/repo")).toBeNull();
  });

  it("resolves relative work-context paths against their repository", () => {
    expect(absoluteCooperationPath("./docs/post.md", "/repo")).toBe("/repo/docs/post.md");
    expect(absoluteCooperationPath("C:\\work\\post.md", null)).toBe("C:/work/post.md");
    expect(absoluteCooperationPath("docs/post.md", null)).toBeNull();
  });
});

describe("changedLineSpan", () => {
  it("highlights only the lines the agent rewrote, not the whole document", () => {
    expect(changedLineSpan("a\nb\nc\nd", "a\nB\nC\nd")).toEqual({ startLine: 2, endLine: 3 });
    expect(changedLineSpan("a\nb", "a\nb\nc\nd")).toEqual({ startLine: 3, endLine: 4 });
  });

  it("marks the spot where lines were deleted and ignores unchanged saves", () => {
    expect(changedLineSpan("a\nb\nc", "a\nc")).toEqual({ startLine: 2, endLine: 2 });
    expect(changedLineSpan("same", "same")).toBeNull();
  });
});

describe("cooperationQuote", () => {
  it("tells the agent exactly which file and lines the operator is pointing at", () => {
    expect(cooperationQuote("", "/repo/post.md", { startLine: 4, endLine: 6 }, "one\n\nthree\n")).toBe("`/repo/post.md:4-6`\n> one\n>\n> three\n\n");
    expect(cooperationQuote("Rewrite this:", "/repo/post.md", { startLine: 2, endLine: 2 }, "hi")).toBe("Rewrite this:\n\n`/repo/post.md:2`\n> hi\n\n");
    expect(cooperationQuote("", "/repo/post.md", null, "")).toBe("`/repo/post.md`\n\n");
  });
});

describe("threadEditedFiles", () => {
  it("lists each text file the agent touched once, skipping binaries and generated skills", () => {
    const entry = (path: string, extra: Partial<WorkContextEntry> = {}) => ({ path, source: "agent", isText: true, ...extra }) as WorkContextEntry;
    expect(threadEditedFiles([
      entry("/repo/post.md"),
      entry("post.md", { repoRoot: "/repo" }),
      entry("/repo/figure.png", { isText: false }),
      entry("/home/u/.zorai/skills/x/SKILL.md", { kind: "generated_skill" }),
      entry("notes/draft.md"),
    ], "/repo")).toEqual(["/repo/post.md", "/repo/notes/draft.md"]);
  });
});

describe("cooperation mode scope", () => {
  it("follows the thread whether it is addressed by its local or daemon id, so it survives hydration", () => {
    expect(cooperationMatchesThread(["daemon-1"], { id: "local_thread_9", daemonThreadId: "daemon-1" })).toBe(true);
    expect(cooperationMatchesThread(["local_thread_9"], { id: "local_thread_9" })).toBe(true);
    expect(cooperationMatchesThread(["daemon-1"], { id: "local_thread_2", daemonThreadId: "daemon-2" })).toBe(false);
  });

  it("offers the rendered preview only for markdown documents", () => {
    expect(cooperationPreviewable("/repo/post.MD")).toBe(true);
    expect(cooperationPreviewable("/repo/run.sh")).toBe(false);
  });
});

describe("clampCooperationSplit", () => {
  it("keeps both the thread and the document usable however far the divider is dragged", () => {
    expect(clampCooperationSplit(5)).toBe(25);
    expect(clampCooperationSplit(98)).toBe(75);
    expect(clampCooperationSplit(51.234)).toBe(51.2);
    expect(clampCooperationSplit(Number.NaN)).toBe(42);
  });
});
