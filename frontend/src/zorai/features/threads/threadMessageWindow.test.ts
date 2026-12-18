import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  adjacentThreadUserMessage,
  resolveThreadMessageWindow,
  stackedThreadMessageHeight,
  threadOverviewRows,
} from "./threadMessageWindow";

const heights = Array.from({ length: 12 }, () => 100);

describe("resolveThreadMessageWindow", () => {
  it("leaves rows above the viewport unmounted", () => {
    const window = resolveThreadMessageWindow({
      count: heights.length,
      heights,
      scrollTop: 540,
      viewport: 200,
      overscan: 0,
      gap: 0,
      estimatedHeight: 100,
    });

    expect(window.start).toBe(5);
    expect(window.end).toBe(8);
    expect(window.topSpacer).toBe(500);
    expect(stackedThreadMessageHeight(heights, 0, window.start, 0, 100)).toBe(window.topSpacer);
  });

  it("keeps a row that still intersects the viewport", () => {
    const window = resolveThreadMessageWindow({
      count: heights.length,
      heights,
      scrollTop: 150,
      viewport: 100,
      overscan: 0,
      gap: 0,
      estimatedHeight: 100,
    });

    expect(window.start).toBe(1);
    expect(window.end).toBe(3);
  });

  it("keeps the tail mounted while the thread is pinned to the bottom", () => {
    const window = resolveThreadMessageWindow({
      count: heights.length,
      heights,
      scrollTop: 0,
      viewport: 250,
      overscan: 0,
      gap: 0,
      estimatedHeight: 100,
      anchor: "bottom",
    });

    expect(window.end).toBe(heights.length);
    expect(window.start).toBe(9);
    expect(window.bottomSpacer).toBe(0);
  });

  it("puts the gap between hidden rows into the spacer so scroll height does not collapse", () => {
    const window = resolveThreadMessageWindow({
      count: 4,
      heights: [100, 100, 100, 100],
      scrollTop: 216,
      viewport: 100,
      overscan: 0,
      gap: 8,
      estimatedHeight: 100,
    });

    expect(window.start).toBe(2);
    expect(window.end).toBe(3);
    expect(window.topSpacer).toBe(208);
    expect(window.bottomSpacer).toBe(100);
  });

  it("mounts the whole thread when it fits in the viewport", () => {
    const window = resolveThreadMessageWindow({
      count: 2,
      heights: [80, 80],
      scrollTop: 0,
      viewport: 400,
      overscan: 0,
      gap: 8,
      estimatedHeight: 80,
    });

    expect(window).toEqual({ start: 0, end: 2, topSpacer: 0, bottomSpacer: 0 });
  });
});

describe("thread scroller anchoring", () => {
  it("lets the browser hold the reading position when rows above resize, since the windowed list no longer corrects scroll by hand", () => {
    const styleSource = readFileSync(new URL("../../styles/zorai.css", import.meta.url), "utf8");
    const scroller = styleSource.slice(styleSource.indexOf(".zorai-thread-chat-scroll {"), styleSource.indexOf("}", styleSource.indexOf(".zorai-thread-chat-scroll {")));
    expect(scroller).toContain("overflow: auto");
    expect(scroller).not.toContain("overflow-anchor: none");
  });
});

describe("adjacentThreadUserMessage", () => {
  const rows = [100, 300, 50, 200, 80];
  const userIndexes = [0, 2, 4];

  it("next skips the user message already at the reading position so repeated clicks advance", () => {
    expect(adjacentThreadUserMessage({ heights: rows, userIndexes, position: 0, direction: "next", gap: 10 })).toEqual({ index: 2, top: 420 });
    expect(adjacentThreadUserMessage({ heights: rows, userIndexes, position: 420, direction: "next", gap: 10 })).toEqual({ index: 4, top: 690 });
  });

  it("previous goes to the closest user message above, not the first one in the thread", () => {
    expect(adjacentThreadUserMessage({ heights: rows, userIndexes, position: 690, direction: "previous", gap: 10 })).toEqual({ index: 2, top: 420 });
    expect(adjacentThreadUserMessage({ heights: rows, userIndexes, position: 500, direction: "previous", gap: 10 })).toEqual({ index: 2, top: 420 });
  });

  it("reports no target at the ends so the chevron can be disabled", () => {
    expect(adjacentThreadUserMessage({ heights: rows, userIndexes, position: 0, direction: "previous", gap: 10 })).toBeNull();
    expect(adjacentThreadUserMessage({ heights: rows, userIndexes, position: 690, direction: "next", gap: 10 })).toBeNull();
  });

  it("uses the estimate for rows not yet measured so far jumps still land near the target", () => {
    expect(adjacentThreadUserMessage({ heights: [undefined, undefined, 40], userIndexes: [2], position: 0, direction: "next", gap: 0, estimatedHeight: 160 })).toEqual({ index: 2, top: 320 });
  });
});

describe("threadOverviewRows", () => {
  it("places rows exactly where the virtualized list stacks them so the map lines up with the thread", () => {
    const heights = [100, undefined, 50];
    const overview = threadOverviewRows(heights, 10, 160);
    expect(overview.rows).toEqual([
      { top: 0, height: 100 },
      { top: 110, height: 160 },
      { top: 280, height: 50 },
    ]);
    expect(overview.total).toBe(stackedThreadMessageHeight(heights, 0, 3, 10, 160));
  });
});
