#!/usr/bin/env node
// Reproduce the real-runtime browser access signing check.
//   node scripts/verify-browser-access.mjs
//   node scripts/verify-browser-access.mjs --wrong-key
// The positive run must observe a browser/access request and get usable browser
// state; the wrong-key run must be rejected by the runtime. This reads existing
// browser state only and performs no UI action.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer } from 'node:net';
import { generateKeyPairSync, sign } from 'node:crypto';
import { resolveRuntime } from '../src/runtime.mjs';
import {
  ACCESS_DOMAIN, ACCESS_EXECUTOR_ID, ACCESS_METHOD, decodeFrames, defaultAccessPipePath, encodeFrame, startBrowserAccessHost,
} from '../src/browser-access.mjs';
import { VERSION } from '../src/version.mjs';

const wrongKey = process.argv.includes('--wrong-key');
const runtime = await resolveRuntime();
const requests = [];
let access, wrongKeyServer, pipePath, env;

if (wrongKey) {
  const correct = generateKeyPairSync('ed25519');
  const wrong = generateKeyPairSync('ed25519');
  pipePath = defaultAccessPipePath();
  wrongKeyServer = createServer(socket => {
    let pending = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      const decoded = decodeFrames(pending);
      if (!decoded) return;
      pending = decoded.remaining;
      for (const text of decoded.messages) {
        const message = JSON.parse(text);
        if (message.method !== ACCESS_METHOD) continue;
        requests.push(message.params);
        const { prepareIab, ...request } = message.params;
        const payload = JSON.stringify({ domain: ACCESS_DOMAIN, request, allowed: true });
        socket.write(encodeFrame({ jsonrpc: '2.0', id: message.id, result: {
          payload, signature: sign(null, Buffer.from(payload), wrong.privateKey).toString('base64'),
        } }));
      }
    });
  });
  await new Promise((resolve, reject) => { wrongKeyServer.once('error', reject); wrongKeyServer.listen(pipePath, resolve); });
  env = {
    BROWSER_USE_ACCESS_EXECUTOR_ID: ACCESS_EXECUTOR_ID,
    BROWSER_USE_ACCESS_PIPE_PATH: pipePath,
    BROWSER_USE_ACCESS_VERIFYING_IDENTITY: correct.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
} else {
  access = await startBrowserAccessHost({ authorize: request => { requests.push(request); return true; } });
  pipePath = access.pipePath;
  env = access.env;
}

const transport = new StdioClientTransport({ command: runtime.command, args: runtime.args, env: { ...runtime.env, ...env }, stderr: 'pipe' });
const client = new Client({ name: 'codex-cu-verify-browser-access', version: VERSION }, { capabilities: { elicitation: { form: {}, url: {} } } });
let result = { mode: wrongKey ? 'wrong-key' : 'signed', plugin: runtime.version, signedRequests: 0, requestKeys: [], isError: null, chromeCount: null, containsAuthFailure: null, browserErrors: null };
try {
  await client.connect(transport, { timeout: 60000 });
  const code = 'var check = await cua.getState({ emit: false }); nodeRepl.write("CODEX_CU_BROWSER_CHECK " + JSON.stringify({ chromeCount: check.browsers.filter(browser => browser.type === "extension" && (browser.family ?? "chrome") === "chrome").length, errors: check.errors ?? [] }));';
  const response = await client.callTool({ name: 'js', arguments: { code } }, undefined, { timeout: 120000 });
  const text = (response.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  const marker = 'CODEX_CU_BROWSER_CHECK ';
  const summary = text.split('\n').find(line => line.startsWith(marker));
  const state = summary ? JSON.parse(summary.slice(marker.length)) : null;
  result = {
    ...result,
    signedRequests: requests.length,
    requestKeys: requests[0] ? Object.keys(requests[0]) : [],
    isError: !!response.isError,
    chromeCount: state?.chromeCount ?? null,
    containsAuthFailure: /Cannot authenticate the browser access response/i.test(text),
    browserErrors: state?.errors ?? null,
  };
} catch (error) {
  result = { ...result, error: error.message };
} finally {
  await client.callTool({ name: 'js_reset', arguments: {} }, undefined, { timeout: 5000 }).catch(() => {});
  await client.close().catch(() => {});
  await access?.close();
  if (wrongKeyServer) await new Promise(resolve => wrongKeyServer.close(resolve));
}

console.log(JSON.stringify(result, null, 2));
const expected = wrongKey
  ? result.signedRequests >= 1 && result.containsAuthFailure === true
  : result.signedRequests >= 1 && result.isError === false && result.chromeCount > 0 && result.containsAuthFailure === false;
if (!expected) {
  console.error(wrongKey
    ? '预期运行时拒绝错误签名，但没有观察到拒绝。请确认 Chrome 扩展可用后重试。'
    : '预期运行时接受桥接签名并读取浏览器状态；请确认 Chrome 与扩展可用后重试。');
  process.exitCode = 1;
}
