import { createHash, randomBytes } from 'node:crypto';

const deadline = 10 * 60_000;
const stages = ['consent', 'offer', 'reply'];
const protocol = 'silentcompare-session-v3';
const maxBody = 25_000;
const maxSessions = 64;
const receiptLifetime = 30_000;

function isHex(value, length) {
  return typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
}

function token() {
  return randomBytes(32).toString('hex');
}

function credentialDigest(authorization) {
  return createHash('sha256').update(authorization).digest('hex');
}

function send(response, status, data) {
  response.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
  response.end(data === undefined ? undefined : JSON.stringify(data));
}

async function read(request) {
  if (request.headers['content-type'] !== 'application/json') throw new Error('Invalid media type');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBody) throw new Error('Message too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function hasKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function joinResponse(value, id, expires) {
  return hasKeys(value, ['version', 'session', 'joinKey', 'expires']) &&
    value.version === protocol && value.session === id && value.expires === expires && isHex(value.joinKey, 130);
}

function packet(value, stage) {
  return hasKeys(value, ['version', 'stage', 'iv', 'data']) && value.version === protocol && value.stage === stage &&
    isHex(value.iv, 24) && typeof value.data === 'string' && value.data.length >= 32 &&
    value.data.length <= 24_000 && value.data.length % 2 === 0 && isHex(value.data, value.data.length);
}

function mailbox(secret) {
  return { secret, messages: new Map(), replyFetched: false, done: false };
}

export function createRelay({ now = Date.now, autoSweep = true } = {}) {
  if (typeof now !== 'function') throw new TypeError('Relay clock must be a function');
  const sessions = new Map();
  const receipts = new Map();
  const sweep = () => {
    const time = now();
    for (const [id, session] of sessions) {
      if (session.expires <= time) sessions.delete(id);
    }
    for (const [id, receipt] of receipts) {
      if (receipt.expires <= time) receipts.delete(id);
    }
  };
  const interval = autoSweep ? setInterval(sweep, 1_000) : undefined;
  interval?.unref();

  async function handle(request, response) {
    const path = request.url.split('?')[0];
    const route = /^\/relay\/([a-f0-9]{32})(?:\/(join|response|consent|offer|reply|done))?$/.exec(path);
    if (!route) return send(response, 404);
    const [, id, stage] = route;
    const method = request.method;
    // Parse before reading mutable state, so admission, stage checks and writes run together.
    const body = method === 'POST' || method === 'PUT' ? await read(request) : undefined;
    sweep();
    const session = sessions.get(id);
    const receipt = receipts.get(id);
    const authorization = request.headers.authorization;

    if (method === 'POST' && !stage) {
      if (session || receipt) return send(response, 409);
      if (sessions.size >= maxSessions) return send(response, 503);
      if (!hasKeys(body, [])) return send(response, 400);
      const time = now();
      const expires = time + deadline;
      const host = mailbox(token());
      const invite = token();
      sessions.set(id, { expires, host, invite });
      return send(response, 201, { host: host.secret, invite, expires, time });
    }

    if (!session) {
      if (stage !== 'done' || !receipt || !authorization ||
          !receipt.credentials.has(credentialDigest(authorization))) return send(response, 404);
      if (method === 'GET') return send(response, 200, { confirmed: true });
      if (method === 'PUT' && hasKeys(body, [])) return send(response, 204);
      return send(response, 400);
    }
    if (method === 'POST' && stage === 'join') {
      if (!session.invite || authorization !== 'Bearer ' + session.invite) return send(response, 404);
      if (!joinResponse(body, id, session.expires)) return send(response, 400);
      const time = now();
      if (time >= session.expires) {
        sessions.delete(id);
        return send(response, 404);
      }
      session.guest = mailbox(token());
      session.response = { version: protocol, session: id, joinKey: body.joinKey };
      session.invite = undefined;
      return send(response, 201, { guest: session.guest.secret, expires: session.expires, time });
    }

    const role = [session.host, session.guest].find(
      candidate => candidate && authorization === 'Bearer ' + candidate.secret,
    );
    if (!role) return send(response, 404);
    const peer = role === session.host ? session.guest : session.host;
    if (method === 'DELETE' && !stage) {
      if (role.done) return send(response, 409);
      sessions.delete(id);
      return send(response, 204);
    }
    if (method === 'GET' && stage === 'response' && role === session.host) {
      return session.response ? send(response, 200, session.response) : send(response, 204);
    }
    if (stage === 'done' && method === 'GET') {
      return send(response, role.done ? 204 : 409);
    }
    if (stage === 'done' && method === 'PUT') {
      if (!hasKeys(body, [])) return send(response, 400);
      if (!role.replyFetched || !role.messages.has('reply')) return send(response, 409);
      role.done = true;
      if (peer.done) {
        if (receipts.size >= maxSessions) receipts.delete(receipts.keys().next().value);
        receipts.set(id, {
          expires: Math.min(session.expires, now() + receiptLifetime),
          credentials: new Set([
            credentialDigest('Bearer ' + role.secret), credentialDigest('Bearer ' + peer.secret),
          ]),
        });
        sessions.delete(id);
      }
      return send(response, 204);
    }
    if (!stages.includes(stage)) return send(response, 405);
    if (method === 'GET') {
      // Require a submission from both sides. The relay cannot verify its contents.
      if (stage === 'reply' && !role.messages.has(stage)) return send(response, 204);
      if (!peer?.messages.has(stage)) return send(response, 204);
      if (stage === 'reply') role.replyFetched = true;
      return send(response, 200, peer.messages.get(stage));
    }
    if (method === 'PUT') {
      if (!packet(body, stage)) return send(response, 400);
      const value = { version: protocol, stage, iv: body.iv, data: body.data };
      if (role.messages.has(stage)) {
        return send(response, JSON.stringify(role.messages.get(stage)) === JSON.stringify(value) ? 204 : 409);
      }
      const previous = stages[stages.indexOf(stage) - 1];
      if (!peer || (previous && (!role.messages.has(previous) || !peer.messages.has(previous)))) {
        return send(response, 409);
      }
      role.messages.set(stage, value);
      return send(response, 204);
    }
    return send(response, 405);
  }

  return {
    nextExpiry() {
      return Math.min(...[...sessions.values(), ...receipts.values()].map(state => state.expires));
    },
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const adapter = request.body ?? [];
      const headers = Object.fromEntries(request.headers);
      let result;
      const response = {
        headersSent: false,
        writeHead(status, responseHeaders) {
          this.headersSent = true;
          this.status = status;
          this.headers = responseHeaders;
        },
        end(body) {
          result = new Response(body ?? null, { status: this.status, headers: this.headers });
        },
      };
      await this.handle({
        url: pathname,
        method: request.method,
        headers,
        [Symbol.asyncIterator]: async function* () { yield* adapter; },
      }, response);
      return result;
    },
    sweep,
    handle(request, response) {
      return handle(request, response).catch(() => {
        if (!response.headersSent) send(response, 400);
      });
    },
    close() {
      clearInterval(interval);
      sessions.clear();
      receipts.clear();
    },
  };
}
