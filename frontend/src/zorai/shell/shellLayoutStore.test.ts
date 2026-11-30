import { beforeEach, describe, expect, it } from "vitest";
import { SHELL_CONTEXT_MIN_WIDTH, SHELL_RAIL_MIN_WIDTH, persistedShellLayout, useShellLayoutStore } from "./shellLayoutStore";

describe("shell layout store", () => {
  beforeEach(() => {
    useShellLayoutStore.setState({ railWidths: {}, contextWidths: {} });
  });

  it("keeps each view's sidebar and context widths independent so resizing one view never reshapes another", () => {
    const store = useShellLayoutStore.getState();
    store.setRailWidth("threads", 400);
    store.setRailWidth("database", 220);
    store.setContextWidth("threads", 500);

    const state = useShellLayoutStore.getState();
    expect(state.railWidths).toEqual({ threads: 400, database: 220 });
    expect(state.contextWidths).toEqual({ threads: 500 });
  });

  it("resets only the targeted view back to its default", () => {
    const store = useShellLayoutStore.getState();
    store.setRailWidth("threads", 400);
    store.setRailWidth("goals", 300);
    store.resetRailWidth("threads");

    expect(useShellLayoutStore.getState().railWidths).toEqual({ goals: 300 });
  });

  it("never persists widths below the usable minimum", () => {
    const store = useShellLayoutStore.getState();
    store.setRailWidth("threads", 10);
    store.setContextWidth("threads", 10);

    const state = useShellLayoutStore.getState();
    expect(state.railWidths.threads).toBe(SHELL_RAIL_MIN_WIDTH);
    expect(state.contextWidths.threads).toBe(SHELL_CONTEXT_MIN_WIDTH);
  });
});

describe("context panel across Code and other views", () => {
  beforeEach(() => useShellLayoutStore.setState({ contextOpen: false, codeContextOpen: null, otherContextOpen: null }));

  it("does not carry Code's open agent panel into Threads when Threads had it closed", () => {
    const store = useShellLayoutStore.getState();
    store.crossCodeBoundary(true);
    store.setContextOpen(true);
    store.crossCodeBoundary(false);
    expect(useShellLayoutStore.getState().contextOpen).toBe(false);
  });

  it("brings back each side's own choice when switching back and forth", () => {
    const store = useShellLayoutStore.getState();
    store.setContextOpen(true);
    store.crossCodeBoundary(true);
    store.setContextOpen(false);
    store.crossCodeBoundary(false);
    expect(useShellLayoutStore.getState().contextOpen).toBe(true);
    store.crossCodeBoundary(true);
    expect(useShellLayoutStore.getState().contextOpen).toBe(false);
  });
});

describe("layout remembered across restarts", () => {
  it("saves whether the sidebar and context panel are open, not just their widths", () => {
    useShellLayoutStore.getState().setRailOpen(false);
    useShellLayoutStore.getState().setContextOpen(true);
    const saved = persistedShellLayout(useShellLayoutStore.getState());
    expect(saved).toMatchObject({ railOpen: false, contextOpen: true });
  });
});

describe("sidebar open state per main view", () => {
  beforeEach(() => useShellLayoutStore.setState({ railOpen: true, railOpenByView: {} }));

  it("collapsing the Code explorer leaves the Threads list open and each view gets its own choice back", () => {
    const store = useShellLayoutStore.getState();
    store.switchRailView("threads", "code");
    store.setRailOpen(false);
    store.switchRailView("code", "threads");
    expect(useShellLayoutStore.getState().railOpen).toBe(true);
    store.switchRailView("threads", "code");
    expect(useShellLayoutStore.getState().railOpen).toBe(false);
    expect(persistedShellLayout(useShellLayoutStore.getState()).railOpenByView).toEqual({ threads: true, code: false });
  });
});
