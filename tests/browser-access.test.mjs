import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, connect } from 'node:net';
import { verify, createPublicKey } from 'node:crypto';
import { platform } from 'node:os';
import { pipeExchange } from './fixtures/pipe.mjs';
import {
  ACCESS_DOMAIN, ACCESS_EXECUTOR_ID, ACCESS_METHOD, createBrowserAccessHost,
  decodeFrames, encodeFrame, startBrowserAccessHost,
} from '../src/browser-access.mjs';

const request = Object.freeze({
  executorId: ACCESS_EXECUTOR_ID,
  sessionId: 'session-1',
  turnId: 'turn-1',
  nonce: 'a'.repeat(64),
});

async function tcpServer(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    port: server.address().port,
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}

function exchange(port, frame) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let pending = Buffer.alloc(0);
    socket.on('connect', () => socket.write(frame));
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      const decoded = decodeFrames(pending);
      assert.ok(decoded, 'response must be a valid frame');
      if (!decoded.messages.length) return;
      socket.destroy();
      resolve(decoded.messages.map(JSON.parse));
    });
    socket.on('error', reject);
    setTimeout(() => { socket.destroy(); reject(Error('timed out waiting for access response')); }, 5000).unref();
  });
}

test('native pipe frames round-trip with partial and oversized input', () => {
  const frame = encodeFrame({ jsonrpc: '2.0', id: 1, result: { keep: '中文' } });
  assert.deepEqual(decodeFrames(frame), { messages: [JSON.stringify({ jsonrpc: '2.0', id: 1, result: { keep: '中文' } })], remaining: Buffer.alloc(0) });
  const split = decodeFrames(frame.subarray(0, frame.length - 2));
  assert.deepEqual(split.messages, []);
  assert.equal(split.remaining.length, frame.length - 2);
  assert.equal(decodeFrames(Buffer.from([0xff, 0xff, 0xff, 0xff])), null);
});

test('signs the runtime payload exactly, without the transport-only prepareIab flag', async () => {
  const host = createBrowserAccessHost();
  const response = await host.respond({ jsonrpc: '2.0', id: 7, method: ACCESS_METHOD, params: { ...request, prepareIab: true } });
  assert.equal(response.id, 7);
  assert.equal(response.result.payload, JSON.stringify({ domain: ACCESS_DOMAIN, request, allowed: true }));
  assert.equal(verify(null, Buffer.from(response.result.payload), host.publicKey, Buffer.from(response.result.signature, 'base64')), true);
  assert.equal(host.verifyingIdentity, host.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
});

test('signs the 26.1215 payload: browserSessionId is sent but not signed', async () => {
  const host = createBrowserAccessHost();
  // Same order as the runtime's own request, which differs from the signed one.
  const sent = { browserSessionId: 'browser-session', nonce: request.nonce, turnId: request.turnId, sessionId: request.sessionId, executorId: request.executorId };
  const response = await host.respond({ jsonrpc: '2.0', id: 8, method: ACCESS_METHOD, params: { ...sent, prepareIab: true } });
  // Mirrors the runtime's check: JSON.stringify({domain, request: {executorId, sessionId, turnId, nonce}, allowed, browserSessionId: undefined, sessionPipeKey: undefined}).
  const expected = JSON.stringify({ domain: ACCESS_DOMAIN, request: { executorId: sent.executorId, sessionId: sent.sessionId, turnId: sent.turnId, nonce: sent.nonce }, allowed: true, browserSessionId: undefined, sessionPipeKey: undefined });
  assert.equal(response.result.payload, expected);
  assert.equal(verify(null, Buffer.from(response.result.payload), host.publicKey, Buffer.from(response.result.signature, 'base64')), true);
});

test('signs a refusal when the bridge policy declines', async () => {
  const host = createBrowserAccessHost({ authorize: () => false });
  const response = await host.respond({ jsonrpc: '2.0', id: 1, method: ACCESS_METHOD, params: request });
  assert.equal(response.result.payload, JSON.stringify({ domain: ACCESS_DOMAIN, request, allowed: false }));
  assert.equal(verify(null, Buffer.from(response.result.payload), host.publicKey, Buffer.from(response.result.signature, 'base64')), true);
});

test('rejects unknown methods, foreign executors and malformed requests', async () => {
  const host = createBrowserAccessHost();
  assert.equal((await host.respond({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: request })).error.code, -32601);
  assert.equal((await host.respond({ jsonrpc: '2.0', id: 2, method: ACCESS_METHOD, params: { ...request, executorId: 'other' } })).error.code, -32602);
  assert.equal((await host.respond({ jsonrpc: '2.0', id: 3, method: ACCESS_METHOD, params: { ...request, nonce: '' } })).error.code, -32602);
  assert.equal((await host.respond({ jsonrpc: '2.0', id: 9, params: {} })).error.code, -32600);
  assert.equal(await host.respond({ jsonrpc: '2.0', method: ACCESS_METHOD, params: request }), null);
});

test('serves the framed JSON-RPC protocol over a duplex socket', async t => {
  const host = createBrowserAccessHost();
  const server = await tcpServer(socket => host.handleSocket(socket));
  t.after(() => server.close());
  const [response] = await exchange(server.port, encodeFrame({ jsonrpc: '2.0', id: 4, method: ACCESS_METHOD, params: { ...request, prepareIab: true } }));
  assert.equal(response.id, 4);
  assert.equal(response.result.payload, JSON.stringify({ domain: ACCESS_DOMAIN, request, allowed: true }));
  const [error] = await exchange(server.port, encodeFrame({ jsonrpc: '2.0', id: 5, method: 'unknown', params: {} }));
  assert.equal(error.error.code, -32601);
});

test('serves split and batched frames over a real Windows named pipe', async t => {
  if (platform() !== 'win32') { t.skip('Windows named pipes only'); return; }
  const host = await startBrowserAccessHost();
  const requestFor = id => ({ jsonrpc: '2.0', id, method: ACCESS_METHOD, params: { ...request } });
  const replies = await pipeExchange(host.pipePath, [encodeFrame(requestFor(1)), encodeFrame(requestFor(2))], 2, { splitFirst: true });
  assert.deepEqual(replies.map(reply => reply.id), [1, 2]);
  const key = createPublicKey({ key: Buffer.from(host.verifyingIdentity, 'base64'), type: 'spki', format: 'der' });
  for (const reply of replies) {
    assert.equal(reply.result.payload, JSON.stringify({ domain: ACCESS_DOMAIN, request, allowed: true }));
    assert.equal(verify(null, Buffer.from(reply.result.payload), key, Buffer.from(reply.result.signature, 'base64')), true);
  }
  await host.close();
  await assert.rejects(pipeExchange(host.pipePath, [encodeFrame(requestFor(3))]), /ENOENT/);
});

test('exposes the environment the runtime reads and closes cleanly', async () => {
  const host = await startBrowserAccessHost();
  assert.equal(host.env.BROWSER_USE_ACCESS_EXECUTOR_ID, ACCESS_EXECUTOR_ID);
  assert.equal(host.env.BROWSER_USE_ACCESS_PIPE_PATH, host.pipePath);
  assert.equal(host.env.BROWSER_USE_ACCESS_VERIFYING_IDENTITY, host.verifyingIdentity);
  if (platform() === 'win32') assert.match(host.pipePath, /^\\\\\.\\pipe\\codex-cu-browser-access-/);
  await host.close();
  await host.close();
});
