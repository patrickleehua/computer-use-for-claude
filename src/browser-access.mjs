import { createServer } from 'node:net';
import { createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { endianness, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { unlink } from 'node:fs/promises';

// Codex 26.1120 and later authorize every browser session through a local
// "browser access" host: the runtime asks a host on a private pipe to sign
// {domain, request, allowed} with a key whose public half it reads from the
// environment. The app normally provides that host. This module lets the
// bridge be that host itself, so a standalone runtime keeps working.
export const ACCESS_DOMAIN = 'codex.browserAccess.v1';
export const ACCESS_METHOD = 'browser/access';
export const ACCESS_EXECUTOR_ID = 'claude-code-bridge';
export const ACCESS_ENV_NAMES = Object.freeze([
  'BROWSER_USE_ACCESS_EXECUTOR_ID',
  'BROWSER_USE_ACCESS_PIPE_PATH',
  'BROWSER_USE_ACCESS_VERIFYING_IDENTITY',
]);
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const LITTLE_ENDIAN = endianness() === 'LE';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

// Darwin's Unix-socket address must fit in 104 bytes, including the terminator.
export const defaultAccessPipePath = () => platform() === 'win32'
  ? `\\\\.\\pipe\\codex-cu-browser-access-${randomUUID()}`
  : join(tmpdir(), `cu-${randomUUID()}.sock`);

// The runtime frames native-pipe messages as a 4-byte native-endian length
// followed by one UTF-8 JSON document.
export function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (body.length > MAX_FRAME_BYTES) throw Error('浏览器访问签名消息超过大小上限。');
  const frame = Buffer.alloc(4 + body.length);
  if (LITTLE_ENDIAN) frame.writeUInt32LE(body.length, 0); else frame.writeUInt32BE(body.length, 0);
  body.copy(frame, 4);
  return frame;
}

export function decodeFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (buffer.length - offset >= 4) {
    const size = LITTLE_ENDIAN ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset);
    if (size > MAX_FRAME_BYTES) return null;
    if (buffer.length - offset < 4 + size) break;
    messages.push(buffer.subarray(offset + 4, offset + 4 + size).toString('utf8'));
    offset += 4 + size;
  }
  return { messages, remaining: buffer.subarray(offset) };
}

// The runtime compares our payload string byte for byte with its own
// JSON.stringify({domain, request: {executorId, sessionId, turnId, nonce}, allowed}).
// Since 26.1215 the request also carries `browserSessionId` (and may carry the
// transport-only `prepareIab`); neither is part of the signed request, and
// browserSessionId only appears in the payload together with a session pipe
// key, which this host does not issue.
export const SIGNED_REQUEST_KEYS = Object.freeze(['executorId', 'sessionId', 'turnId', 'nonce']);
function signedRequest(params) {
  return Object.fromEntries(SIGNED_REQUEST_KEYS.map(key => [key, params[key]]));
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export function createBrowserAccessHost({ authorize } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const verifyingIdentity = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const canonicalKey = createPublicKey({ key: Buffer.from(verifyingIdentity, 'base64'), type: 'spki', format: 'der' });

  const respond = async message => {
    if (!isObject(message)) return null;
    const hasId = Object.hasOwn(message, 'id');
    if (typeof message.method !== 'string') return hasId ? rpcError(message.id ?? null, -32600, 'Invalid Request') : null;
    if (!hasId) return null;
    const { id } = message;
    if (message.method !== ACCESS_METHOD) return rpcError(id, -32601, `Unsupported method: ${message.method}`);
    const params = message.params;
    if (!isObject(params) || params.executorId !== ACCESS_EXECUTOR_ID
      || !nonempty(params.sessionId) || !nonempty(params.turnId) || !nonempty(params.nonce)) {
      return rpcError(id, -32602, 'Invalid browser access request');
    }
    const request = signedRequest(params);
    let allowed = true;
    if (authorize) {
      try { allowed = await authorize({ ...request }) === true; }
      catch { allowed = false; }
    }
    const payload = JSON.stringify({ domain: ACCESS_DOMAIN, request, allowed });
    return {
      jsonrpc: '2.0',
      id,
      result: { payload, signature: sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64') },
    };
  };

  // Accepts any duplex-like socket so the protocol can be exercised without a
  // Windows named pipe in tests.
  const handleSocket = socket => {
    let pending = Buffer.alloc(0);
    let queue = Promise.resolve();
    const send = message => {
      if (!socket.destroyed) socket.write(encodeFrame(message));
    };
    socket.on('error', () => {});
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      const decoded = decodeFrames(pending);
      if (!decoded) { socket.destroy(); return; }
      pending = decoded.remaining;
      for (const text of decoded.messages) {
        queue = queue.then(async () => {
          let message;
          try { message = JSON.parse(text); } catch { return; }
          const response = await respond(message);
          if (response) send(response);
        }).catch(() => {});
      }
    });
  };

  return { verifyingIdentity, publicKey: canonicalKey, respond, handleSocket };
}

export async function startBrowserAccessHost({ pipePath = defaultAccessPipePath(), authorize, onError } = {}) {
  const host = createBrowserAccessHost({ authorize });
  const sockets = new Set();
  let closed = false;
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    host.handleSocket(socket);
  });
  const report = error => {
    if (typeof onError === 'function') onError(error);
    else process.stderr.write(`Codex CU: 浏览器访问签名服务出错（${error.code ?? 'unknown'}）：${error.message}\n`);
  };
  try {
    await new Promise((resolve, reject) => {
      const failed = error => reject(error);
      server.once('error', failed);
      server.listen(pipePath, () => {
        server.off('error', failed);
        server.on('error', report);
        resolve();
      });
    });
  } catch (error) {
    try { server.close(); } catch {}
    throw Error(`无法启动浏览器访问签名服务（${error.code ?? 'unknown'}）：${error.message}`);
  }
  // A failed bridge setup must not be kept alive by this server alone.
  server.unref();
  const env = Object.freeze({
    BROWSER_USE_ACCESS_EXECUTOR_ID: ACCESS_EXECUTOR_ID,
    BROWSER_USE_ACCESS_PIPE_PATH: pipePath,
    BROWSER_USE_ACCESS_VERIFYING_IDENTITY: host.verifyingIdentity,
  });
  return {
    pipePath,
    verifyingIdentity: host.verifyingIdentity,
    executorId: ACCESS_EXECUTOR_ID,
    env,
    respond: host.respond,
    close: async () => {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise(resolve => server.close(() => resolve()));
      if (platform() !== 'win32') await unlink(pipePath).catch(() => {});
    },
  };
}
