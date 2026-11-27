import { connect } from 'node:net';
import { decodeFrames, encodeFrame } from '../../src/browser-access.mjs';

// Connect to a native pipe, write framed JSON-RPC messages, and resolve the
// responses. `splitFirst` writes the first frame across two syscalls so tests
// exercise the runtime's own framing, not just whole-chunk delivery.
export function pipeExchange(path, frames, expected = 1, { splitFirst = false, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const messages = [];
    let pending = Buffer.alloc(0);
    let settled = false;
    let timer;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error); else resolve(messages);
    };
    timer = setTimeout(() => finish(Error('timed out waiting for pipe response')), timeoutMs);
    timer.unref();
    socket.on('connect', () => {
      const [first, ...rest] = frames;
      if (splitFirst && first) {
        socket.write(first.subarray(0, 2));
        setTimeout(() => { socket.write(first.subarray(2)); for (const frame of rest) socket.write(frame); }, 10);
      } else {
        for (const frame of frames) socket.write(frame);
      }
    });
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      const decoded = decodeFrames(pending);
      if (!decoded) { finish(Error('invalid frame')); return; }
      pending = decoded.remaining;
      for (const text of decoded.messages) messages.push(JSON.parse(text));
      if (messages.length >= expected) finish();
    });
    socket.on('error', finish);
  });
}

export async function pipeRequest(path, message) {
  const [reply] = await pipeExchange(path, [encodeFrame(message)], 1);
  return reply;
}
