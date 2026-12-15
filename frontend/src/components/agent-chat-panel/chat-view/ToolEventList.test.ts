import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ToolEventList, advanceToolTitleFrame } from "./ToolEventList";
import {
  TOOL_MARK_ENTER_DELAY_MS,
  TOOL_MARK_LEAVE_MS,
  ZORAI_MARK_LETTERS,
  ZoraiToolMark,
  toolMarkPresence,
} from "./ZoraiToolMark";
import { createMarkTimeline, sampleMarkFrame } from "./zoraiMark3d";
import { createEpisode } from "./zoraiMarkGlyphs";
import { toolMarkLoopDurationMs } from "./toolMarkSprite";
import type { ToolEventGroup } from "./types";

function toolGroup(status: ToolEventGroup["status"]): ToolEventGroup {
  return {
    key: "call-1",
    toolCallId: "call-1",
    toolName: "read_file",
    toolArguments: "{}",
    status,
    resultContent: "",
    createdAt: 1,
  };
}

describe("advanceToolTitleFrame", () => {
  it("keeps the previous working tool mounted so it can leave upward while the next enters from below", () => {
    expect(advanceToolTitleFrame({ current: "Read File", previous: null }, "Python", false)).toEqual({
      current: "Python",
      previous: "Read File",
    });
  });

  it("swaps the working tool immediately when motion is reduced", () => {
    expect(advanceToolTitleFrame({ current: "Read File", previous: null }, "Python", true)).toEqual({
      current: "Python",
      previous: null,
    });
  });

  it("does not restart the rise when the working tool name stays the same", () => {
    const frame = { current: "Python", previous: null };
    expect(advanceToolTitleFrame(frame, "Python", false)).toBe(frame);
  });
});

describe("tool list mark", () => {
  it("waits out the fade after work ends, and drops the mark immediately when motion is reduced", () => {
    expect(toolMarkPresence(false, true, false)).toEqual({
      present: true,
      shown: false,
      showAfterMs: null,
      hideAfterMs: TOOL_MARK_LEAVE_MS,
    });
    expect(toolMarkPresence(true, false, false).showAfterMs).toBe(TOOL_MARK_ENTER_DELAY_MS);
    expect(toolMarkPresence(false, false, false).present).toBe(false);
    expect(toolMarkPresence(false, true, true)).toEqual({
      present: false,
      shown: false,
      showAfterMs: null,
      hideAfterMs: null,
    });
  });

  it("draws the Zorai mark beside the list only while a tool call is still being generated", () => {
    const working = renderToStaticMarkup(createElement(ToolEventList, { groups: [toolGroup("executing")] }));
    expect(working).toContain("acp-tool-mark");
    expect(working).toContain("Read File");

    const finished = renderToStaticMarkup(createElement(ToolEventList, { groups: [toolGroup("done")] }));
    expect(finished).not.toContain("acp-tool-mark");
    expect(finished).toContain("Read File");
  });

  it("cycles one anamorphic 3D letter at a time through z-o-r-a-i without repeating the same choreography", () => {
    const activeHtml = renderToStaticMarkup(createElement(ZoraiToolMark, { active: true }));
    expect(activeHtml).toContain('data-letter="z"');

    const inactiveHtml = renderToStaticMarkup(createElement(ZoraiToolMark, { active: false }));
    expect(inactiveHtml).toBe("");

    const timeline = createMarkTimeline(424242);
    const seenLetters: string[] = [];
    let cursorMs = 0;
    for (let epIdx = 0; epIdx < ZORAI_MARK_LETTERS.length; epIdx += 1) {
      const ep = createEpisode(424242, epIdx);
      const frame = sampleMarkFrame(timeline, cursorMs + ep.durationMs * 0.5);
      seenLetters.push(frame.letter);
      const colors = [
        ...frame.facets.map((f) => f.fill),
        ...frame.backLines.map((l) => l.color),
        ...frame.frontLines.map((l) => l.color),
        ...frame.backArcs.map((a) => a.color),
        ...frame.frontArcs.map((a) => a.color),
        ...frame.backDots.map((d) => d.color),
        ...frame.frontDots.map((d) => d.color),
      ];
      expect(new Set(colors).size).toBeGreaterThanOrEqual(2);
      expect(colors.every((color) => color.includes("var(--"))).toBe(true);
      const totalDots = frame.backDots.length + frame.frontDots.length;
      expect(totalDots).toBeGreaterThanOrEqual(4);
      expect(totalDots).toBeLessThanOrEqual(8);
      cursorMs += ep.durationMs;
    }
    expect(seenLetters).toEqual([...ZORAI_MARK_LETTERS]);

    // 3D companion cages appear randomly across episodes (not on every episode)
    const sampleCages = Array.from({ length: 20 }, (_, i) => createEpisode(424242, i).cageKind);
    expect(sampleCages.some((kind) => kind === "none")).toBe(true);
    expect(sampleCages.some((kind) => kind !== "none")).toBe(true);

    // Next cycle returns to "z" with fresh randomized 3D depths, rotations, and presentation
    const firstZ = createEpisode(424242, 0);
    const secondZ = createEpisode(424242, 5);
    expect(secondZ.letter).toBe("z");
    expect(secondZ.entryRot).not.toEqual(firstZ.entryRot);
    expect(secondZ.segmentDepths).not.toEqual(firstZ.segmentDepths);
  });

  it("records exactly one z-o-r-a-i cycle into the sprite so the looped playback never cuts a letter short", () => {
    const seed = 0x5a04a1;
    const expected = ZORAI_MARK_LETTERS.reduce((total, _letter, index) => total + createEpisode(seed, index).durationMs, 0);
    expect(toolMarkLoopDurationMs(seed)).toBe(expected);
  });
});
