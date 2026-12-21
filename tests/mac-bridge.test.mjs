import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const bridge = fileURLToPath(new URL('../src/macos/bridge.mjs', import.meta.url));
const client = fileURLToPath(new URL('./fixtures/mac-client.mjs', import.meta.url));

function start(t, approvals) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(new URL(`file://${bridge}`).href)}).then(m => m.runMacBridge())`], {
    env: { ...process.env, COMPUTER_USE_BRIDGE_DIRECT_LAUNCH: '1', COMPUTER_USE_CLIENT_PATH: client, CODEX_CU_MAC_APPROVALS: approvals, COMPUTER_USE_BRIDGE_IDLE_TIMEOUT_MS: '0' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => new Promise(resolve => { child.once('exit', resolve); child.stdin.end(); }));
  const lines = createInterface({ input: child.stdout });
  const pending = new Map(); let dialogs = 0, answer = 'accept';
  lines.on('line', line => {
    const message = JSON.parse(line);
    if (message.method === 'elicitation/create') {
      dialogs++;
      return child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { action: answer, ...(answer === 'accept' ? { content: {} } : {}) } })}\n`);
    }
    pending.get(message.id)?.(message); pending.delete(message.id);
  });
  let id = 0;
  const request = (method, params) => new Promise(resolve => { const key = ++id; pending.set(key, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: key, method, params })}\n`); });
  const open = async app => (await request('tools/call', { name: 'get_app_state', arguments: { app } })).result.content[0].text;
  return { request, open, dialogs: () => dialogs, answer: value => { answer = value; } };
}
const initialize = bridge => bridge.request('initialize', { protocolVersion: '2025-11-25', capabilities: { elicitation: { form: {} } }, clientInfo: { name: 'test', version: '1' } });

test('Mac default mode opens apps without any dialog', { timeout: 15000 }, async t => {
  const mac = start(t, '');
  await initialize(mac);
  for (const app of ['TextEdit', 'TextEdit', 'Notes']) assert.equal(await mac.open(app), 'accept');
  assert.equal(mac.dialogs(), 0);
});

test('Mac ask mode asks once per app and session, and asks again after a decline', { timeout: 15000 }, async t => {
  const mac = start(t, 'ask');
  await initialize(mac);
  assert.equal(await mac.open('TextEdit'), 'accept');
  assert.equal(await mac.open('TextEdit'), 'accept');
  assert.equal(mac.dialogs(), 1);
  mac.answer('decline');
  assert.equal(await mac.open('Notes'), 'decline');
  assert.equal(await mac.open('Notes'), 'decline');
  assert.equal(mac.dialogs(), 3);
});
