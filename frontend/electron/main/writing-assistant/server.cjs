const crypto = require('crypto');
const http = require('http');

const MAX_BODY_BYTES = 64 * 1024;

function tokensMatch(expected, header) {
    const match = /^Bearer\s+([0-9a-f]{64})$/i.exec(String(header ?? '').trim());
    if (!match || typeof expected !== 'string' || expected.length !== 64) return false;
    return crypto.timingSafeEqual(Buffer.from(match[1].toLowerCase()), Buffer.from(expected));
}

function hostAllowed(host, port) {
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function originAllowed(origin) {
    return !origin || /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
}

function readJson(request) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        request.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(Object.assign(new Error('request body too large'), { status: 413 }));
                request.destroy();
                return;
            }
            chunks.push(chunk);
        });
        request.on('end', () => {
            if (chunks.length === 0) return resolve({});
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch {
                reject(Object.assign(new Error('invalid JSON'), { status: 400 }));
            }
        });
        request.on('error', reject);
    });
}

function createRequestHandler({ port, getToken, routes, log = () => {} }) {
    return async (request, response) => {
        const origin = request.headers.origin;
        const send = (status, body) => {
            const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
            if (origin && originAllowed(origin)) {
                headers['access-control-allow-origin'] = origin;
                headers.vary = 'Origin';
            }
            response.writeHead(status, headers);
            response.end(JSON.stringify(body));
        };
        if (!hostAllowed(request.headers.host, port) || !originAllowed(origin)) return send(403, { error: 'forbidden' });
        if (request.method === 'OPTIONS') {
            response.writeHead(204, {
                'access-control-allow-origin': origin ?? '',
                'access-control-allow-methods': 'GET, POST, OPTIONS',
                'access-control-allow-headers': 'authorization, content-type',
                'access-control-max-age': '600',
                vary: 'Origin',
            });
            return response.end();
        }
        if (!tokensMatch(getToken(), request.headers.authorization)) return send(401, { error: 'unauthorized' });
        const key = `${request.method} ${new URL(request.url ?? '/', 'http://127.0.0.1').pathname}`;
        const route = routes[key];
        if (!route) return send(404, { error: 'not found' });
        try {
            const body = request.method === 'POST' ? await readJson(request) : {};
            return send(200, await route(body));
        } catch (error) {
            log('warn', 'writing-assistant: request failed', { route: key, error: error?.message });
            return send(error?.status ?? 500, { error: error?.message || 'request failed' });
        }
    };
}

function createWritingAssistantServer({ getToken, routes, log = () => {}, httpModule = http }) {
    let server = null;
    let boundPort = null;

    function stop() {
        if (server) server.close();
        server = null;
        boundPort = null;
    }

    function start(port) {
        if (server && boundPort === port) return Promise.resolve(port);
        stop();
        const next = httpModule.createServer(createRequestHandler({ port, getToken, routes, log }));
        return new Promise((resolve, reject) => {
            next.once('error', (error) => {
                log('warn', 'writing-assistant: local API could not listen', { port, error: error.message });
                reject(error);
            });
            next.listen(port, '127.0.0.1', () => {
                server = next;
                boundPort = port;
                log('info', 'writing-assistant: local API listening', { port });
                resolve(port);
            });
        });
    }

    return { start, stop, port: () => boundPort };
}

module.exports = { createRequestHandler, createWritingAssistantServer, hostAllowed, originAllowed, tokensMatch };
