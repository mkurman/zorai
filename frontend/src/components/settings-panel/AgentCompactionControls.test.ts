import { describe, expect, it } from "vitest";
import { normalizeAgentCompactionOverride } from "./AgentCompactionControls";

describe("normalizeAgentCompactionOverride", () => {
    it("drops the override once every field is back to inherit so the agent follows the system settings", () => {
        expect(normalizeAgentCompactionOverride({ strategy: undefined, provider: "", model: undefined })).toBeUndefined();
    });

    it("keeps an agent's own compaction model even when the strategy is inherited", () => {
        expect(normalizeAgentCompactionOverride({ provider: "anthropic", model: "claude-haiku-4-5", reasoning_effort: "" }))
            .toEqual({ provider: "anthropic", model: "claude-haiku-4-5" });
    });
});
