import { describe, expect, it } from "vitest";
import { layeredSubmenuOffset, submenuPlacement, withScreenshotItem } from "./CodeToolbarMenu";

const viewport = { width: 1600, height: 900 };

describe("right-click submenu placement", () => {
  it("opens to the left when the submenu would run off the right edge", () => {
    expect(submenuPlacement({ right: 1820, bottom: 400, width: 220 }, 1390, viewport)).toEqual({ flipX: true, shiftY: 0 });
  });

  it("stays on the right when there is room", () => {
    expect(submenuPlacement({ right: 900, bottom: 400, width: 220 }, 400, viewport).flipX).toBe(false);
  });

  it("moves up by the overflow when it would run off the bottom", () => {
    expect(submenuPlacement({ right: 900, bottom: 950, width: 220 }, 400, viewport).shiftY).toBe(54);
  });
});

describe("submenus drawn outside a scrolling right-click menu", () => {
  const layer = { top: 100, left: 300 };
  const size = { width: 220, height: 240 };

  it("sit beside their item, measured from the menu so the scroll box cannot clip them", () => {
    expect(layeredSubmenuOffset({ top: 150, left: 310, right: 500 }, layer, size, viewport)).toEqual({ top: 45, left: 204 });
  });

  it("flip to the left of the item near the right edge", () => {
    expect(layeredSubmenuOffset({ top: 150, left: 1300, right: 1490 }, layer, size, viewport).left).toBe(1300 - 4 - 220 - 300);
  });

  it("move up so the last colour stays on screen near the bottom", () => {
    expect(layeredSubmenuOffset({ top: 800, left: 310, right: 500 }, layer, size, viewport).top).toBe(800 - 5 - (800 - 5 + 240 + 4 - 900) - 100);
  });
});

describe("right-click menus offer a screenshot", () => {
  it("adds Take Screenshot last, after a separator, without duplicating it", () => {
    const items = withScreenshotItem([{ key: "copy", label: "Copy" }]);
    expect(items.map((item) => item.label)).toEqual(["Copy", "Take Screenshot"]);
    expect(items[1].separatorBefore).toBe(true);
    expect(withScreenshotItem(items)).toBe(items);
  });
});
