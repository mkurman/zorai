import { describe, expect, it } from "vitest";
import { voiceSendTargetsPinnedThread } from "./usePinnedVoiceRuntime";

describe("voiceSendTargetsPinnedThread", () => {
  it("holds a spoken request while another split pane is focused, even though the conversation's own pane still shows its thread", () => {
    expect(voiceSendTargetsPinnedThread("conversation", "conversation", "clicked-pane")).toBe(false);
    expect(voiceSendTargetsPinnedThread("conversation", "clicked-pane", "clicked-pane")).toBe(false);
  });

  it("sends once the conversation's thread is the one the runtime will actually send to", () => {
    expect(voiceSendTargetsPinnedThread("conversation", "conversation", "conversation")).toBe(true);
  });
});
