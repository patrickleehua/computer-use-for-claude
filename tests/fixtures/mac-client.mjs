// Fake SkyComputerUseClient: asks for app access on every tools/call and
// returns the host's answer as the tool result.
import { createInterface } from 'node:readline';
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
const waiting = new Map();
let next = 0;
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') return send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
  if (message.method === 'tools/call') {
    const id = `elicit-${next++}`;
    waiting.set(id, message.id);
    return send({ jsonrpc: '2.0', id, method: 'elicitation/create', params: { mode: 'form', message: `Allow ${message.params.arguments.app}?`, requestedSchema: { type: 'object', properties: {} } } });
  }
  if (waiting.has(message.id)) {
    send({ jsonrpc: '2.0', id: waiting.get(message.id), result: { content: [{ type: 'text', text: message.result?.action ?? 'error' }] } });
    waiting.delete(message.id);
  }
});
