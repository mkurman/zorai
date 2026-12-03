import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const toasts = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/toastStore", () => ({ pushToast: (message: string) => toasts.push(message) }));

import { useDaemonPromptQueue } from "./useDaemonPromptQueue";
import { usePromptQueueStore } from "./promptQueueStore";
import { useAgentStore } from "@/lib/agentStore";

const THREAD = "daemon-thread-1";
const record = (id: string) => ({ id, thread_id: THREAD, content: `text ${id}`, created_at: 1, position: 0 });

function mountQueue() {
  let queue: ReturnType<typeof useDaemonPromptQueue> | null = null;
  function Probe() {
    queue = useDaemonPromptQueue(THREAD);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return queue!;
}

function installBridge(bridge: Record<string, unknown>) {
  (globalThis as { window?: unknown }).window = { zorai: bridge };
}

describe("useDaemonPromptQueue send now", () => {
  beforeEach(() => {
    toasts.length = 0;
    usePromptQueueStore.setState({ byThreadId: {} });
    usePromptQueueStore.getState().applyDaemonUpdate(THREAD, [record("p1")]);
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("treats a prompt the daemon already dispatched as a silent refresh without a duplicate user bubble", async () => {
    installBridge({
      agentSendQueuedPromptNow: vi.fn(async () => ({ thread_id: THREAD, prompts: [], not_found: true })),
    });

    useAgentStore.setState({
      activeThreadId: "local-1",
      threads: [{ id: "local-1", daemonThreadId: THREAD, messageCount: 0 }] as never,
      messages: { "local-1": [] },
    });

    await mountQueue().sendNow("p1");

    expect(usePromptQueueStore.getState().byThreadId[THREAD]).toEqual([]);
    expect(toasts).toEqual([]);
    expect(useAgentStore.getState().messages["local-1"]).toEqual([]);
  });

  it("sends once when Send now is clicked twice while the first request is in flight", async () => {
    let release: (value: unknown) => void = () => undefined;
    const send = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    installBridge({ agentSendQueuedPromptNow: send });
    const queue = mountQueue();

    const first = queue.sendNow("p1");
    const second = queue.sendNow("p1");
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    release({ thread_id: THREAD, prompts: [] });
    await Promise.all([first, second]);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("refreshes from the daemon instead of keeping a stale row when a queue request fails", async () => {
    installBridge({
      agentCancelQueuedPrompt: vi.fn(async () => ({ thread_id: THREAD, prompts: [record("p1")], error: "database is locked" })),
      agentListPromptQueue: vi.fn(async () => ({ thread_id: THREAD, prompts: [] })),
    });

    await mountQueue().cancelQueued("p1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(toasts).toEqual(["database is locked"]);
    expect(usePromptQueueStore.getState().byThreadId[THREAD]).toEqual([]);
  });
});

describe("prompt queue auto-dispatch", () => {
  it("drops the row when the daemon broadcasts the queue after auto-dispatching it", () => {
    usePromptQueueStore.setState({ byThreadId: {} });
    usePromptQueueStore.getState().applyDaemonUpdate(THREAD, [record("p1"), record("p2")]);

    usePromptQueueStore.getState().applyDaemonUpdate(THREAD, [record("p2")]);

    expect(usePromptQueueStore.getState().byThreadId[THREAD]?.map((item) => item.id)).toEqual(["p2"]);
  });
});
