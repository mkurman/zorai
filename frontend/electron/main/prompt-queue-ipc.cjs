const PROMPT_ID_OPS = new Set(['update', 'cancel', 'send-now']);

function normalizeThreadId(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function replyThreadMatches(threadId) {
    return (event) => normalizeThreadId(event?.data?.thread_id) === threadId;
}

async function runPromptQueueQuery(sendAgentQuery, logToFile, op, command) {
    const threadId = normalizeThreadId(command.thread_id);
    const promptId = typeof command.prompt_id === 'string' ? command.prompt_id : null;
    const log = (message, extra = {}) => logToFile?.('warn', message, { op, thread_id: threadId, prompt_id: promptId, ...extra });
    let reply;
    try {
        reply = await sendAgentQuery(command, 'prompt-queue', 15000, { matchEvent: replyThreadMatches(threadId) });
    } catch (err) {
        const error = err?.message || String(err);
        log('prompt-queue request failed', { error });
        return { thread_id: threadId, prompts: [], error };
    }
    if (typeof reply?.error !== 'string') return reply;
    const prompts = Array.isArray(reply.prompts) ? reply.prompts : [];
    if (promptId && PROMPT_ID_OPS.has(op) && !prompts.some((prompt) => prompt?.id === promptId)) {
        log('prompt-queue prompt already gone');
        return { thread_id: reply.thread_id ?? threadId, prompts, not_found: true };
    }
    log('prompt-queue request rejected', { error: reply.error });
    return reply;
}

function registerPromptQueueIpcHandlers(ipcMain, sendAgentQuery, logToFile) {
    const query = (op, command) => runPromptQueueQuery(sendAgentQuery, logToFile, op, command);
    ipcMain.handle('agent-enqueue-prompt', async (_event, payload) => query('enqueue', {
        type: 'enqueue-prompt',
        thread_id: payload?.threadId ?? payload?.thread_id,
        content: payload?.content ?? '',
        content_blocks_json: typeof payload?.contentBlocksJson === 'string' ? payload.contentBlocksJson : payload?.content_blocks_json ?? null,
        prompt_id: payload?.promptId ?? payload?.prompt_id ?? null,
    }));
    ipcMain.handle('agent-list-prompt-queue', async (_event, threadId) => query('list', {
        type: 'list-prompt-queue',
        thread_id: normalizeThreadId(threadId),
    }));
    ipcMain.handle('agent-update-queued-prompt', async (_event, payload) => query('update', {
        type: 'update-queued-prompt',
        thread_id: payload?.threadId ?? payload?.thread_id,
        prompt_id: payload?.promptId ?? payload?.prompt_id,
        content: payload?.content ?? '',
        content_blocks_json: typeof payload?.contentBlocksJson === 'string' ? payload.contentBlocksJson : payload?.content_blocks_json ?? null,
    }));
    ipcMain.handle('agent-cancel-queued-prompt', async (_event, payload) => query('cancel', {
        type: 'cancel-queued-prompt',
        thread_id: payload?.threadId ?? payload?.thread_id,
        prompt_id: payload?.promptId ?? payload?.prompt_id,
    }));
    ipcMain.handle('agent-send-queued-prompt-now', async (_event, payload) => query('send-now', {
        type: 'send-queued-prompt-now',
        thread_id: payload?.threadId ?? payload?.thread_id,
        prompt_id: payload?.promptId ?? payload?.prompt_id,
    }));
    ipcMain.handle('agent-set-prompt-queue-hold', async (_event, payload) => query('set-hold', {
        type: 'set-prompt-queue-hold',
        thread_id: payload?.threadId ?? payload?.thread_id,
        held: payload?.held === true,
    }));
}

module.exports = { registerPromptQueueIpcHandlers, runPromptQueueQuery };
