"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const electronDir = __dirname;
const handlers = fs.readFileSync(path.join(electronDir, "main", "prompt-queue-ipc.cjs"), "utf8");
const agentHandlers = fs.readFileSync(path.join(electronDir, "main", "agent-ipc-handlers.cjs"), "utf8");
const { createAgentDbBridgeRuntime } = require("./main/agent-db-bridge-runtime.cjs");
const { pendingHandlerMatchesResponseType, resolvePendingAgentQueryEvent } = require("./agent-query-runtime.cjs");
const { runPromptQueueQuery } = require("./main/prompt-queue-ipc.cjs");
const preload = fs.readFileSync(path.join(electronDir, "preload.cjs"), "utf8");
const queryRuntime = fs.readFileSync(path.join(electronDir, "agent-query-runtime.cjs"), "utf8");

test("Electron registers prompt queue query handlers", () => {
    for (const channel of [
        "agent-enqueue-prompt",
        "agent-list-prompt-queue",
        "agent-update-queued-prompt",
        "agent-cancel-queued-prompt",
        "agent-send-queued-prompt-now",
        "agent-set-prompt-queue-hold",
    ]) {
        assert.match(handlers, new RegExp(`ipcMain\\.handle\\('${channel}'`));
        assert.match(preload, new RegExp(`ipcRenderer\\.invoke\\('${channel}'`));
    }
    assert.match(agentHandlers, /registerPromptQueueIpcHandlers\(ipcMain, sendAgentQuery, logToFile\)/);
});

test("prompt-queue replies are recognized query response types", () => {
    assert.ok(queryRuntime.includes("'prompt-queue'"));
});

function createHarness() {
    const writes = [];
    const logs = [];
    let emit = null;
    const runtime = createAgentDbBridgeRuntime({
        fs: { existsSync: () => true },
        getDaemonPath: () => path.join("/tmp", "zorai-daemon"),
        getMainWindow: () => ({ isDestroyed: () => false, webContents: { send() {} } }),
        logToFile: () => {},
        pendingHandlerMatchesResponseType,
        resolvePendingAgentQueryEvent,
        sendRenderedWhatsAppQr: async () => {},
        setWhatsAppSubscribed: () => {},
        shouldRestoreWhatsAppSubscription: () => false,
        spawn: () => ({
            killed: false,
            stdin: { writable: true, write(chunk) { writes.push(JSON.parse(chunk)); return true; } },
            stdout: { on(event, listener) { if (event === "data") emit = listener; } },
            stderr: { on() {} },
            on() {},
        }),
    });
    const query = (op, command) => runPromptQueueQuery(
        runtime.sendAgentQuery,
        (level, message, meta) => logs.push({ level, message, meta }),
        op,
        command,
    );
    const reply = (data) => emit(Buffer.from(`${JSON.stringify({ type: "prompt-queue", data })}\n`, "utf8"));
    return { query, reply, writes, logs };
}

test("concurrent prompt-queue queries for different threads resolve to their own callers", async () => {
    const { query, reply, writes } = createHarness();
    const listA = query("list", { type: "list-prompt-queue", thread_id: "thread-a" });
    const sendNowB = query("send-now", { type: "send-queued-prompt-now", thread_id: "thread-b", prompt_id: "p-b" });
    assert.equal(writes.length, 2, "prompt-queue requests must not serialize behind each other");

    reply({ thread_id: "thread-b", prompts: [] });
    reply({ thread_id: "thread-a", prompts: [{ id: "p-a", thread_id: "thread-a", content: "x" }] });

    assert.deepEqual(await sendNowB, { thread_id: "thread-b", prompts: [] });
    assert.deepEqual((await listA).prompts.map((prompt) => prompt.id), ["p-a"],
        "thread A's list must not receive thread B's empty snapshot, or the UI wipes or resurrects rows");
});

test("send-now on a prompt the daemon already dispatched is a benign not_found refresh", async () => {
    const { query, reply, logs } = createHarness();
    const pending = query("send-now", { type: "send-queued-prompt-now", thread_id: "thread-a", prompt_id: "p-gone" });
    reply({ thread_id: "thread-a", prompts: [{ id: "p-next", thread_id: "thread-a", content: "secret follow-up" }], error: "queued prompt p-gone was not found" });

    const result = await pending;
    assert.equal(result.error, undefined, "an error here becomes a toast for a race the user cannot act on");
    assert.equal(result.not_found, true);
    assert.deepEqual(result.prompts.map((prompt) => prompt.id), ["p-next"]);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].level, "warn");
    assert.deepEqual(logs[0].meta, { op: "send-now", thread_id: "thread-a", prompt_id: "p-gone" });
    assert.ok(!JSON.stringify(logs).includes("secret follow-up"), "queue logs must never carry message content");
});

test("a real prompt-queue failure still surfaces its error and is logged", async () => {
    const { query, reply, logs } = createHarness();
    const pending = query("cancel", { type: "cancel-queued-prompt", thread_id: "thread-a", prompt_id: "p-1" });
    reply({ thread_id: "thread-a", prompts: [{ id: "p-1", thread_id: "thread-a", content: "x" }], error: "database is locked" });

    const result = await pending;
    assert.equal(result.error, "database is locked");
    assert.equal(result.not_found, undefined, "a prompt still in the queue was not removed, so the failure is real");
    assert.equal(logs[0].meta.error, "database is locked");
});
