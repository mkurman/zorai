import { describe, expect, it } from "vitest";
import type { AgentThread, SubAgentDefinition } from "@/lib/agentStore";
import { buildThreadFilterTabs, daemonAgentFilterForThreadTab, DEFAULT_THREAD_DATE_FILTER, filterThreads, mergeLocalDraftThreads, normalizeEpochMs, overlayStoreThreadTitles, resolveThreadCreationAgent, resolveThreadListSource, threadDeletionTarget } from "./threadFilterModel";

function thread(overrides: Partial<AgentThread>): AgentThread {
  return {
    id: "thread-1",
    daemonThreadId: "thread-1",
    workspaceId: null,
    surfaceId: null,
    paneId: null,
    agent_name: "Svarog",
    title: "Thread",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messageCount: 1,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalTokens: 0,
    compactionCount: 0,
    lastMessagePreview: "",
    upstreamThreadId: null,
    upstreamProvider: null,
    upstreamModel: null,
    upstreamAssistantId: null,
    ...overrides,
  };
}

describe("thread filters", () => {
  it("resolves the selected fixed or dynamic agent as the owner of a new thread", () => {
    const subAgents = [
      { id: "reviewer", name: "Code Reviewer", builtin: false } as SubAgentDefinition,
    ];

    expect(resolveThreadCreationAgent("svarog", subAgents)).toEqual({
      id: "swarog",
      name: "Svarog",
    });
    expect(resolveThreadCreationAgent("weles", subAgents)).toEqual({
      id: "weles",
      name: "Weles",
    });
    expect(resolveThreadCreationAgent("agent:reviewer", subAgents)).toEqual({
      id: "reviewer",
      name: "Code Reviewer",
    });
    expect(resolveThreadCreationAgent("goals", subAgents)).toBeNull();
  });

  it("adds subagent thread tabs from configured subagents and loaded thread agent names", () => {
    const tabs = buildThreadFilterTabs(
      [
        thread({ id: "dazhbog-thread", agent_name: "Dazhbog" }),
        thread({ id: "mokosh-thread", agent_name: "Mokosh" }),
      ],
      [{ id: "verifier", name: "Verifier", builtin: false } as SubAgentDefinition],
      new Set(),
    );

    expect(tabs.map((tab) => tab.label)).toEqual(expect.arrayContaining(["Dazhbog", "Mokosh", "Verifier"]));
  });

  it("does not duplicate a subagent tab when registry id and thread owner name both exist", () => {
    const tabs = buildThreadFilterTabs(
      [thread({ id: "glmus-thread", agent_name: "glmus" })],
      [
        { id: "glmus", name: "glmus", builtin: false } as SubAgentDefinition,
        { id: "glmus-alias", name: "glmus", builtin: false } as SubAgentDefinition,
      ],
      new Set(),
    );

    expect(tabs.filter((tab) => tab.label.toLowerCase() === "glmus")).toHaveLength(1);
  });

  it("skips builtin subagents that already have a fixed tab", () => {
    const tabs = buildThreadFilterTabs(
      [],
      [{ id: "weles", name: "Weles", builtin: true } as SubAgentDefinition],
      new Set(),
    );

    expect(tabs.filter((tab) => tab.label === "Weles")).toHaveLength(1);
    expect(tabs.filter((tab) => tab.id === "weles")).toHaveLength(1);
  });

  it("keeps dynamic subagent threads out of Svarog and inside their own tab", () => {
    const dazhbog = thread({ id: "dazhbog-thread", agent_name: "Dazhbog" });
    const svarog = thread({ id: "svarog-thread", agent_name: "Svarog" });

    expect(filterThreads([dazhbog, svarog], {
      tab: "svarog",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
    }).map((item) => item.id)).toEqual(["svarog-thread"]);

    expect(filterThreads([dazhbog, svarog], {
      tab: "agent:dazhbog",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
    }).map((item) => item.id)).toEqual(["dazhbog-thread"]);
  });

  it("does not treat missing agent ownership as Svarog-owned", () => {
    const swarozyc = thread({ id: "swarozyc-thread", agent_name: "", title: "Swarozyc worker" });
    const svarog = thread({ id: "svarog-thread", agent_name: "Svarog" });

    expect(filterThreads([swarozyc, svarog], {
      tab: "svarog",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
    }).map((item) => item.id)).toEqual(["svarog-thread"]);
  });

  it("shows every agent's and subagent's threads under All but keeps internal agent DMs out", () => {
    const threads = [
      thread({ id: "svarog-thread", agent_name: "Svarog" }),
      thread({ id: "neon-thread", agent_name: "neon4" }),
      thread({ id: "concierge", agent_name: "Rarog", title: "Concierge" }),
      thread({ id: "dm:rarog:svarog", daemonThreadId: "dm:rarog:svarog", title: "Internal DM · Rarog ↔ Svarog" }),
    ];
    expect(filterThreads(threads, {
      tab: "all",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
    }).map((item) => item.id)).toEqual(["svarog-thread", "neon-thread", "concierge"]);
    expect(daemonAgentFilterForThreadTab("all")).toBeNull();
  });

  it("starts a new thread from All as Svarog", () => {
    expect(resolveThreadCreationAgent("all", [])).toEqual({ id: "swarog", name: "Svarog" });
  });

  it("keeps older sessions visible until the operator narrows the date filter", () => {
    expect(DEFAULT_THREAD_DATE_FILTER).toBe("7d");
    const recent = thread({ id: "recent", updatedAt: Date.now() });
    const old = thread({ id: "old", updatedAt: Date.now() - 8 * 24 * 60 * 60 * 1000 });

    expect(filterThreads([recent, old], {
      tab: "svarog",
      dateFilter: DEFAULT_THREAD_DATE_FILTER,
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
    }).map((item) => item.id)).toEqual(["recent", "old"]);
  });

  it("keeps recent threads when updatedAt is unix seconds instead of milliseconds", () => {
    const recentSeconds = Math.floor(Date.now() / 1000);
    const oldSeconds = Math.floor((Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000);
    const recent = thread({ id: "recent-seconds", updatedAt: recentSeconds });
    const old = thread({ id: "old-seconds", updatedAt: oldSeconds });
    const undated = thread({ id: "undated", updatedAt: 0 });

    expect(normalizeEpochMs(recentSeconds)).toBeGreaterThan(1_000_000_000_000);
    expect(filterThreads([recent, old, undated], {
      tab: "svarog",
      dateFilter: "7d",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
    }).map((item) => item.id)).toEqual(["recent-seconds", "undated"]);
  });

  it("does not treat daemonThreadId containing daemon as Internal", () => {
    const listed = thread({
      id: "local-1",
      daemonThreadId: "daemon-svarog-thread",
      title: "Main conversation",
    });

    expect(filterThreads([listed], {
      tab: "svarog",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
    }).map((item) => item.id)).toEqual(["local-1"]);
  });

  it("keeps a Svarog-owned goal thread on Svarog and Goals, and routes other surfaces off Svarog", () => {
    const goal = thread({ id: "goal-thread", daemonThreadId: "goal:run-1", title: "Ship the planner" });
    const workspace = thread({ id: "ws-thread", daemonThreadId: "workspace-thread:task-1", title: "Board task" });
    const playground = thread({ id: "pg-thread", daemonThreadId: "playground:domowoj:user", title: "Participant Playground · Domowoj" });
    const internal = thread({ id: "dm-thread", daemonThreadId: "dm:svarog:weles", title: "Internal DM · Swarog ↔ WELES" });
    const gateway = thread({ id: "gw-thread", daemonThreadId: "gw-1", title: "slack Alice" });
    const svarog = thread({ id: "svarog-thread", title: "Main conversation" });

    const all = [goal, workspace, playground, internal, gateway, svarog];
    expect(filterThreads(all, { tab: "goals", dateFilter: "all", fromDate: "", toDate: "", goalThreadIds: new Set() }).map((item) => item.id)).toEqual(["goal-thread"]);
    expect(filterThreads(all, { tab: "workspace", dateFilter: "all", fromDate: "", toDate: "", goalThreadIds: new Set() }).map((item) => item.id)).toEqual(["ws-thread"]);
    expect(filterThreads(all, { tab: "playgrounds", dateFilter: "all", fromDate: "", toDate: "", goalThreadIds: new Set() }).map((item) => item.id)).toEqual(["pg-thread"]);
    expect(filterThreads(all, { tab: "internal", dateFilter: "all", fromDate: "", toDate: "", goalThreadIds: new Set() }).map((item) => item.id)).toEqual(["dm-thread"]);
    expect(filterThreads(all, { tab: "gateway", dateFilter: "all", fromDate: "", toDate: "", goalThreadIds: new Set() }).map((item) => item.id)).toEqual(["gw-thread"]);
    expect(filterThreads(all, { tab: "svarog", dateFilter: "all", fromDate: "", toDate: "", goalThreadIds: new Set() }).map((item) => item.id)).toEqual(["goal-thread", "svarog-thread"]);
  });

  it("shows a thread continued on a gateway chat under Gateway without hiding it from its own agent tab", () => {
    const linked = thread({ id: "local-1", daemonThreadId: "thread_linked", title: "Refactor planner" });
    const titled = thread({ id: "gw-thread", daemonThreadId: "gw-1", title: "telegram alice" });
    const plain = thread({ id: "plain", daemonThreadId: "thread_plain", title: "Other work" });
    const options = { dateFilter: "all" as const, fromDate: "", toDate: "", goalThreadIds: new Set<string>(), gatewayThreadIds: new Set(["thread_linked"]) };

    expect(filterThreads([linked, titled, plain], { ...options, tab: "gateway" }).map((item) => item.id)).toEqual(["local-1", "gw-thread"]);
    expect(filterThreads([linked, titled, plain], { ...options, tab: "svarog" }).map((item) => item.id)).toEqual(["local-1", "plain"]);
    expect(filterThreads([linked], { ...options, gatewayThreadIds: new Set<string>(), tab: "gateway" })).toEqual([]);
  });

  it("keeps a thread with terminal panes on its agent tab instead of Workspace", () => {
    const terminalBacked = thread({ id: "snorkel", daemonThreadId: "thread_c7ba", workspaceId: "ws_1", surfaceId: "surface_1", paneId: "pane_727" });
    const options = { dateFilter: "all" as const, fromDate: "", toDate: "", goalThreadIds: new Set<string>() };

    expect(filterThreads([terminalBacked], { ...options, tab: "svarog" }).map((item) => item.id)).toEqual(["snorkel"]);
    expect(filterThreads([terminalBacked], { ...options, tab: "workspace" })).toEqual([]);
  });

  it("keeps only the matching subagent thread even when the daemon list is unfiltered", () => {
    const dazhbog = thread({ id: "dazhbog-thread", agent_name: "Dazhbog" });
    const svarog = thread({ id: "svarog-thread", agent_name: "Svarog" });
    const verifier = thread({ id: "verifier-thread", agent_name: "Verifier" });

    expect(filterThreads([dazhbog, svarog, verifier], {
      tab: "agent:dazhbog",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
    }).map((item) => item.id)).toEqual(["dazhbog-thread"]);
  });

  it("matches a subagent tab by configured agent name when the tab id differs", () => {
    const named = thread({ id: "review-thread", agent_name: "Code Reviewer" });
    const unrelated = thread({ id: "other-thread", agent_name: "Svarog" });

    expect(filterThreads([named, unrelated], {
      tab: "agent:code-reviewer",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
      subAgents: [{ id: "code-reviewer", name: "Code Reviewer", builtin: false } as SubAgentDefinition],
    }).map((item) => item.id)).toEqual(["review-thread"]);
  });

  it("keeps custom subagent threads when the picker tab is a registry id", () => {
    const named = thread({ id: "ds-thread", agent_name: "DeepSeekorrr" });
    const other = thread({ id: "glmus-thread", agent_name: "glmus" });
    const svarog = thread({ id: "svarog-thread", agent_name: "Svarog" });
    const subAgents = [
      { id: "subagent-1777065727944", name: "DeepSeekorrr", builtin: false } as SubAgentDefinition,
      { id: "subagent-1781800311670", name: "glmus", builtin: false } as SubAgentDefinition,
    ];

    expect(filterThreads([named, other, svarog], {
      tab: "agent:subagent-1777065727944",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
      subAgents,
    }).map((item) => item.id)).toEqual(["ds-thread"]);

    expect(filterThreads([named, other, svarog], {
      tab: "agent:subagent-1781800311670",
      dateFilter: "all",
      fromDate: "",
      toDate: "",
      goalThreadIds: new Set(),
      subAgents,
    }).map((item) => item.id)).toEqual(["glmus-thread"]);
  });

  it("maps agent-backed tabs to daemon agent filters", () => {
    expect(daemonAgentFilterForThreadTab("svarog")).toBe("svarog");
    expect(daemonAgentFilterForThreadTab("rarog")).toBe("rarog");
    expect(daemonAgentFilterForThreadTab("weles")).toBe("weles");
    expect(daemonAgentFilterForThreadTab("leszy")).toBe("leszy");
    expect(resolveThreadCreationAgent("leszy", [])).toEqual({ id: "leszy", name: "Leszy" });
    expect(daemonAgentFilterForThreadTab("agent:domowoj")).toBe("domowoj");
    expect(daemonAgentFilterForThreadTab("agent:subagent-1777065727944", [
      { id: "subagent-1777065727944", name: "DeepSeekorrr", builtin: false } as SubAgentDefinition,
    ])).toBe("DeepSeekorrr");
    expect(daemonAgentFilterForThreadTab("goals")).toBeNull();
    expect(daemonAgentFilterForThreadTab("workspace")).toBeNull();
    expect(daemonAgentFilterForThreadTab("internal")).toBeNull();
  });

  it("keeps extra agents out of the fixed tab row so the rail can use a selector", () => {
    const tabs = buildThreadFilterTabs(
      [thread({ id: "dazhbog-thread", agent_name: "Dazhbog" })],
      [{ id: "verifier", name: "Verifier", builtin: false } as SubAgentDefinition],
      new Set(),
    );

    expect(tabs.filter((tab) => !tab.id.startsWith("agent:")).map((tab) => tab.id)).toEqual([
      "all",
      "svarog",
      "rarog",
      "leszy",
      "weles",
      "goals",
      "workspace",
      "playgrounds",
      "internal",
      "gateway",
    ]);
    expect(tabs.filter((tab) => tab.id.startsWith("agent:")).map((tab) => tab.label).sort()).toEqual([
      "Dazhbog",
      "Verifier",
    ]);
  });

  it("keeps an empty daemon list instead of falling back to stale local threads", () => {
    const local = [thread({ id: "stale-local", title: "Stale" })];
    expect(resolveThreadListSource(null, local)).toEqual(local);
    expect(resolveThreadListSource([], local)).toEqual([]);
  });

  it("overlays generated store titles onto daemon thread list rows", () => {
    const daemon = [
      thread({ id: "daemon-1", title: "Please review the billing" }),
      thread({ id: "daemon-2", title: "Keep this" }),
    ];
    const store = [
      thread({ id: "local-1", daemonThreadId: "daemon-1", title: "Billing invoice parser" }),
    ];
    expect(overlayStoreThreadTitles(daemon, store).map((item) => item.title)).toEqual([
      "Billing invoice parser",
      "Keep this",
    ]);
  });

  it("merges unbound local draft threads ahead of daemon rows without duplicating bound threads", () => {
    const daemon = [
      thread({ id: "daemon-1", daemonThreadId: "thread_a", title: "Persisted" }),
    ];
    const store = [
      thread({ id: "local_thread_1", daemonThreadId: null, title: "Draft", updatedAt: Date.now() }),
      thread({ id: "local-2", daemonThreadId: "thread_a", title: "Persisted local copy" }),
    ];

    expect(mergeLocalDraftThreads(daemon, store).map((item) => item.id)).toEqual([
      "local_thread_1",
      "daemon-1",
    ]);
  });
});


describe("threadDeletionTarget", () => {
  it("deletes daemon-filtered rows on the daemon even though the store never saw their local id", () => {
    const listed = thread({ id: "local-from-filter-fetch", daemonThreadId: "fork-thread-1" });

    expect(threadDeletionTarget(listed, [thread({ id: "other", daemonThreadId: "other" })])).toEqual({
      storeThreadId: null,
      daemonThreadId: "fork-thread-1",
    });
  });

  it("routes through the store thread with the same daemon id so the daemon delete is sent once", () => {
    const listed = thread({ id: "local-from-filter-fetch", daemonThreadId: "fork-thread-1" });
    const stored = thread({ id: "local-in-store", daemonThreadId: "fork-thread-1" });

    expect(threadDeletionTarget(listed, [stored])).toEqual({
      storeThreadId: "local-in-store",
      daemonThreadId: null,
    });
  });

  it("still deletes on the daemon when the matching store row has no daemon id", () => {
    const listed = thread({ id: "draft", daemonThreadId: "fork-thread-1" });
    const stored = thread({ id: "draft", daemonThreadId: null });

    expect(threadDeletionTarget(listed, [stored])).toEqual({
      storeThreadId: "draft",
      daemonThreadId: "fork-thread-1",
    });
  });
});
