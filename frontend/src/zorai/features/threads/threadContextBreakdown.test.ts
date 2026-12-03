import { describe, expect, it } from "vitest";
import {
  cacheHitRate,
  contextBreakdownRows,
  contextBreakdownUsedTokens,
  formatCacheHitRate,
  formatLimitReset,
  handleContextWindowUpdateEvent,
  getThreadContextBreakdown,
  type ThreadContextBreakdown,
} from "./threadContextBreakdown";

function breakdown(overrides: Partial<ThreadContextBreakdown> = {}): ThreadContextBreakdown {
  return {
    context_window_tokens: 250_000,
    compaction_threshold_tokens: 200_000,
    messages_tokens: 120_000,
    compaction_summary_tokens: 30_000,
    system_prompt_tokens: 500,
    memory_tokens: 600,
    skills_tokens: 0,
    session_state_tokens: 5_000,
    tools_tokens: 7_700,
    tools_count: 39,
    deferred_tools_count: 12,
    input_tokens: 1_000_000,
    output_tokens: 20_000,
    cached_input_tokens: 900_000,
    ...overrides,
  };
}

describe("context breakdown rows", () => {
  it("measures a CLI-backed thread by the CLI session, not by Zorai's full transcript", () => {
    const cli = breakdown({ messages_tokens: 4_100_000, context_window_tokens: 1_000_000, compaction_threshold_tokens: 1_000_000, upstream_source: "Claude Code", upstream_context_tokens: 180_000 });
    expect(contextBreakdownUsedTokens(cli)).toBe(180_000);
    expect(contextBreakdownRows(cli).map((row) => [row.label, row.tokens])).toEqual([["Claude Code session", 180_000], ["Free space", 820_000]]);
    expect(contextBreakdownUsedTokens({ ...cli, upstream_context_tokens: null })).toBe(0);
  });

  it("describes subscription resets relative to now and by day once they are far away", () => {
    const now = Date.parse("2026-11-27T12:00:00Z");
    expect(formatLimitReset(null, now)).toBeNull();
    expect(formatLimitReset(now + 30 * 60_000, now)).toBe("resets in 30m");
    expect(formatLimitReset(now + 150 * 60_000, now)).toBe("resets in 2h 30m");
    expect(formatLimitReset(now + 3 * 86_400_000, now)).toMatch(/^resets /);
    expect(formatLimitReset(now - 1, now)).toBe("resets now");
  });

  it("counts the system prompt and tools as used context, not only the messages", () => {
    expect(contextBreakdownUsedTokens(breakdown())).toBe(163_800);
  });

  it("splits the unused window into free space before compaction and the buffer compaction keeps back", () => {
    const rows = contextBreakdownRows(breakdown());
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row.tokens]));

    expect(byKey.free).toBe(200_000 - 163_800);
    expect(byKey.buffer).toBe(50_000);
    expect(rows.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1);
    expect(rows.find((row) => row.key === "tools")?.label).toBe("Tools · 39");
  });

  it("hides empty categories and the buffer when auto-compaction is off", () => {
    const keys = contextBreakdownRows(breakdown({ compaction_threshold_tokens: 250_000 })).map((row) => row.key);

    expect(keys).not.toContain("skills");
    expect(keys).not.toContain("buffer");
  });

  it("shrinks the buffer once the context has grown past the compaction threshold", () => {
    const rows = contextBreakdownRows(breakdown({ messages_tokens: 190_000 }));
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row.tokens]));

    expect(byKey.free).toBe(0);
    expect(byKey.buffer).toBe(250_000 - 233_800);
  });
});

describe("context window update events", () => {
  it("keeps each thread's breakdown separate and drops it when an update arrives without one", () => {
    handleContextWindowUpdateEvent({ thread_id: "thread_a", context_breakdown: breakdown() });
    handleContextWindowUpdateEvent({ thread_id: "thread_b", context_breakdown: breakdown({ tools_count: 1 }) });
    expect(getThreadContextBreakdown("thread_a")?.tools_count).toBe(39);

    handleContextWindowUpdateEvent({ thread_id: "thread_a" });
    expect(getThreadContextBreakdown("thread_a")).toBeNull();
    expect(getThreadContextBreakdown("thread_b")?.tools_count).toBe(1);
  });
});

describe("cacheHitRate", () => {
  it("divides cached tokens by the full prompt the daemon normalised per provider", () => {
    expect(cacheHitRate({ input_tokens: 1_000, cached_input_tokens: 8_000, prompt_tokens: 10_000 })).toBeCloseTo(0.8);
    expect(formatCacheHitRate(0.9471)).toBe("94.7%");
  });

  it("falls back to input when an older daemon sends no prompt total, and stays silent when it cannot be right", () => {
    expect(cacheHitRate({ input_tokens: 1_883_200, cached_input_tokens: 1_783_600 })).toBeCloseTo(0.947, 3);
    expect(cacheHitRate({ input_tokens: 500, cached_input_tokens: 4_000 })).toBeNull();
    expect(cacheHitRate({ input_tokens: 500, cached_input_tokens: 0 })).toBeNull();
  });
});
