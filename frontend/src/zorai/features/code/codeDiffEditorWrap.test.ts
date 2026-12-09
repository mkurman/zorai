import { describe, expect, it } from "vitest";
import { diffEditorWrapOptions } from "./codeEditorSettingsStore";

describe("diffEditorWrapOptions", () => {
  it("wraps diff lines the same way the normal editor does, so long lines can be compared side by side", () => {
    expect(diffEditorWrapOptions({ wordWrap: "bounded", wordWrapColumn: 120 })).toEqual({ wordWrap: "bounded", wordWrapColumn: 120, diffWordWrap: "inherit" });
    expect(diffEditorWrapOptions({ wordWrap: "viewport", wordWrapColumn: 80 }).wordWrap).toBe("on");
  });

  it("keeps diffs unwrapped when wrapping is turned off in settings", () => {
    expect(diffEditorWrapOptions({ wordWrap: "off", wordWrapColumn: 120 }).wordWrap).toBe("off");
  });
});
