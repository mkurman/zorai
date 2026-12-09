"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("electron logs land in ~/.zorai/logs and old root logs are moved there, never overwritten", { skip: process.platform === "win32" }, function () {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "zorai-electron-logs-"));
    const dataDir = path.join(home, ".zorai");
    const logDir = path.join(dataDir, "logs");
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "zorai-electron-2026-01-01.log"), "old\n");
    fs.writeFileSync(path.join(dataDir, "zorai-electron-2026-01-02.log"), "stale root copy\n");
    fs.writeFileSync(path.join(logDir, "zorai-electron-2026-01-02.log"), "kept\n");
    fs.writeFileSync(path.join(dataDir, "zorai-daemon-2026-01-01.log"), "daemon\n");

    const result = spawnSync(process.execPath, ["-e", `require(${JSON.stringify(path.join(__dirname, "main", "app-data.cjs"))}).logToFile("info", "hello")`], {
        env: { ...process.env, HOME: home },
        encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);

    assert.equal(fs.readFileSync(path.join(logDir, "zorai-electron-2026-01-01.log"), "utf8"), "old\n");
    assert.equal(fs.readFileSync(path.join(logDir, "zorai-electron-2026-01-02.log"), "utf8"), "kept\n");
    assert.ok(fs.existsSync(path.join(dataDir, "zorai-daemon-2026-01-01.log")), "electron must only move its own logs");
    const today = fs.readdirSync(logDir).filter((name) => name !== "zorai-electron-2026-01-01.log" && name !== "zorai-electron-2026-01-02.log");
    assert.equal(today.length, 1);
    assert.match(fs.readFileSync(path.join(logDir, today[0]), "utf8"), /INFO hello/);
    assert.deepEqual(fs.readdirSync(dataDir).filter((name) => name.startsWith("zorai-electron-")), ["zorai-electron-2026-01-02.log"]);
});
