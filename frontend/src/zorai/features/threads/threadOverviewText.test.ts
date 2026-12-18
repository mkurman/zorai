import { describe, expect, it } from "vitest";
import { threadOverviewTextLines } from "./threadOverviewText";

describe("threadOverviewTextLines", () => {
  it("wraps prose at the column width so paragraph shapes match what the reader sees", () => {
    const lines = threadOverviewTextLines("aaa bbb ccc ddd", 8);
    expect(lines.map((line) => line.words)).toEqual([
      [[0, 3], [4, 3]],
      [[0, 3], [4, 3]],
    ]);
  });

  it("keeps blank lines so paragraph breaks stay visible as gaps", () => {
    const lines = threadOverviewTextLines("one\n\ntwo", 20);
    expect(lines.map((line) => line.words.length)).toEqual([1, 0, 1]);
  });

  it("marks headings, bold lines and code differently so structure is recognisable at a glance", () => {
    const lines = threadOverviewTextLines("# Title\n**Bold line**\n```\n  let x = 1;\n```", 40);
    expect(lines.map((line) => line.style)).toEqual(["heading", "strong", "code", "code", "code"]);
    expect(lines[0].words).toEqual([[0, 5]]);
    expect(lines[3]).toEqual({ style: "code", indent: 2, words: [[0, 3], [4, 1], [6, 1], [8, 2]] });
  });

  it("does not wrap code, because editors and the thread scroll code horizontally", () => {
    const lines = threadOverviewTextLines("```\nabcdefghijklmnopqrstuvwxyz\n```", 10);
    expect(lines).toHaveLength(3);
    expect(lines[1].words).toEqual([[0, 10]]);
  });

  it("indents list items and drops markdown markers from word lengths", () => {
    const [line] = threadOverviewTextLines("- **foo** [bar](http://x)", 40);
    expect(line.indent).toBe(2);
    expect(line.words).toEqual([[0, 1], [2, 3], [6, 3]]);
  });
});
