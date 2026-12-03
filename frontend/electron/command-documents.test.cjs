const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { listCommandDocuments } = require("./main/command-documents.cjs");

test("names commands by folder so packs stay namespaced, and lets frontmatter rename them", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "zorai-commands-"));
    const write = (relative, content) => {
        fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
        fs.writeFileSync(path.join(root, relative), content);
    };
    write("gsd/note.md", "---\ndescription: Capture an idea\nargument-hint: <text>\n---\nSave $ARGUMENTS");
    write("review.md", "---\nname: code-review\ndescription: \"Review the diff\"\n---\nReview it");
    write("plain.md", "No frontmatter at all");
    write(".hidden/secret.md", "---\ndescription: hidden\n---\n");

    assert.deepEqual(listCommandDocuments(root), [
        { name: "code-review", description: "Review the diff", argumentHint: "" },
        { name: "gsd:note", description: "Capture an idea", argumentHint: "<text>" },
        { name: "plain", description: "", argumentHint: "" },
    ]);
    fs.rmSync(root, { recursive: true, force: true });
});

test("lets the daemon's plugin command list reach the waiting / menu instead of timing out empty", () => {
    const { isAgentQueryResponseType } = require("./agent-query-runtime.cjs");
    assert.equal(isAgentQueryResponseType("plugin-commands-result"), true);
});

test("AI rewrite replies are accepted, so writing-assistant rewrites resolve instead of timing out", () => {
    const { isAgentQueryResponseType } = require("./agent-query-runtime.cjs");
    assert.equal(isAgentQueryResponseType("text-rewritten"), true);
});

test("Antigravity refresh replies are accepted, so the thread refresh resolves instead of timing out", () => {
    const { isAgentQueryResponseType } = require("./agent-query-runtime.cjs");
    assert.equal(isAgentQueryResponseType("antigravity-thread-refreshed"), true);
});
