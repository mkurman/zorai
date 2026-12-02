import { describe, expect, it, vi } from "vitest";
import { workFileMenuItems, type WorkFileMenuActions } from "./workFileMenu";

function actions(): WorkFileMenuActions {
  return { open: vi.fn(), reveal: vi.fn(), openExternal: vi.fn(), copy: vi.fn() };
}

describe("workFileMenuItems", () => {
  it("hands the OS the absolute path so reveal and default-app open work outside the workspace root", () => {
    const spy = actions();
    const items = workFileMenuItems("/repo/src/main.rs", "src/main.rs", spy);
    items.find((item) => item.key === "reveal")?.onSelect?.();
    items.find((item) => item.key === "open-external")?.onSelect?.();
    expect(spy.reveal).toHaveBeenCalledWith("/repo/src/main.rs");
    expect(spy.openExternal).toHaveBeenCalledWith("/repo/src/main.rs");
  });

  it("copies the path, the workspace-relative path and the bare file name separately", () => {
    const spy = actions();
    const items = workFileMenuItems("/repo/src/main.rs", "src/main.rs", spy);
    for (const key of ["copy-path", "copy-relative", "copy-name"]) items.find((item) => item.key === key)?.onSelect?.();
    expect(spy.copy).toHaveBeenNthCalledWith(1, "/repo/src/main.rs");
    expect(spy.copy).toHaveBeenNthCalledWith(2, "src/main.rs");
    expect(spy.copy).toHaveBeenNthCalledWith(3, "main.rs");
  });

  it("omits Copy Relative Path when a file lies outside any workspace root, since it would duplicate Copy Path", () => {
    const items = workFileMenuItems("/tmp/notes.md", "/tmp/notes.md", actions());
    expect(items.map((item) => item.key)).not.toContain("copy-relative");
  });
});
