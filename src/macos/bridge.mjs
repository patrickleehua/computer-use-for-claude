// macOS backend. Ported from songkeys/claude-codex-computer-use v0.1.3
// (bin/computer-use-mcp-bridge.mjs, MIT, Copyright (c) 2026 Songkeys); see
// THIRD_PARTY_NOTICES.md. The process launch, handshake replay, idle release
// and stopped-session recycling are kept as verified upstream. Local changes:
// wrapped in a function, server instructions, the optional approval
// pass-through, and a node-script seam used only by tests.
import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SYNTHETIC_INIT_ID = 'computer-use-bridge/reinitialize';
const DEFAULT_IDLE_TIMEOUT_MS = 60000;
const SESSION_STOPPED_MARKER = 'explicitly stopped by the user for this turn';

// Claude Code shows server instructions to the model in place of the Skill the
// upstream plugin ships. Keep this short: hosts truncate long instructions.
export const MAC_GUIDANCE = [
  'This server exposes the locally installed original OpenAI Computer Use service for macOS apps. Screenshots and accessibility text may be sent to your configured Claude model provider.',
  'Loop: (1) call get_app_state with the app display name or bundle identifier; it launches the app when needed. (2) Read the accessibility text first and use the screenshot when the tree is incomplete. (3) Act with the latest element_index; use coordinates only as a fallback. (4) Call get_app_state again before deciding the next action; never reuse an old index.',
  'Use list_apps only when the app cannot be identified by name; retry once with its bundle identifier. press_key and type_text target the selected app, not the whole system. Never guess a perform_secondary_action name.',
  'If an action behaves unexpectedly, fetch a fresh state. If a result says the application session was explicitly stopped by the user, they pressed Esc on the overlay: stop, tell them, and continue only when asked.',
].join('\n');

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isRequest = message => isObject(message) && typeof message.method === 'string' && Object.hasOwn(message, 'id');
const isResponse = message => isObject(message) && Object.hasOwn(message, 'id') && !Object.hasOwn(message, 'method');
const parseJson = line => { try { return JSON.parse(line); } catch { return null; } };

export function resolveClientPath(env = process.env) {
  const override = env.COMPUTER_USE_CLIENT_PATH?.trim();
  if (override) return path.resolve(override);
  const codexHome = env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'computer-use', 'Codex Computer Use.app', 'Contents', 'SharedSupport',
    'SkyComputerUseClient.app', 'Contents', 'MacOS', 'SkyComputerUseClient');
}

async function readPackagedLauncherPath(packageDir) {
  try {
    const manifest = JSON.parse(await readFile(path.join(packageDir, 'codex-package.json'), 'utf8'));
    if (typeof manifest?.entrypoint === 'string' && manifest.entrypoint) return path.resolve(packageDir, manifest.entrypoint);
  } catch { /* No readable package manifest: an older app layout. */ }
  return null;
}

// The Computer Use service authenticates the client's process ancestry, so the
// client is started by OpenAI's own signed Codex executable.
export async function resolveLauncherPath(env = process.env) {
  const override = env.COMPUTER_USE_CODEX_LAUNCHER_PATH?.trim();
  // Tests point this at a fake Applications folder.
  const applicationsDir = env.COMPUTER_USE_BRIDGE_APPLICATIONS_DIR?.trim() || '/Applications';
  const candidates = override ? [override] : [];
  // Newer ChatGPT releases bundle Codex as a package in Resources/codex-cli
  // whose manifest names its launcher. Older releases use Resources/codex.
  for (const appName of ['ChatGPT.app', 'Codex.app']) {
    const resourcesDir = path.join(applicationsDir, appName, 'Contents', 'Resources');
    const packaged = await readPackagedLauncherPath(path.join(resourcesDir, 'codex-cli'));
    if (packaged) candidates.push(packaged);
    candidates.push(path.join(resourcesDir, 'codex'));
  }
  for (const candidate of candidates) {
    try { await access(candidate, fsConstants.X_OK); return candidate; } catch { /* Try the next location. */ }
  }
  throw new Error(`未找到 OpenAI 签名的 Codex 启动程序。已检查：${candidates.join('、')}。请确认 ChatGPT 或 Codex 已安装在 /Applications，或设置 COMPUTER_USE_CODEX_LAUNCHER_PATH。`);
}

function resolveIdleTimeout(env) {
  const raw = env.COMPUTER_USE_BRIDGE_IDLE_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_IDLE_TIMEOUT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_IDLE_TIMEOUT_MS;
}

// 'auto' (default, upstream behavior) accepts the service's app-access request.
// 'ask' relays it to Claude's own dialog and requires the host to support it.
export function approvalMode(env = process.env) {
  return env.CODEX_CU_MAC_APPROVALS?.trim().toLowerCase() === 'ask' ? 'ask' : 'auto';
}

export async function resolveLaunch(env = process.env, cwd = process.cwd()) {
  const clientPath = resolveClientPath(env);
  try { await access(clientPath, fsConstants.X_OK); } catch {
    throw new Error(`未找到可执行的 Computer Use 客户端：${clientPath}。请先在 ChatGPT 或 Codex 中启用 Computer Use。`);
  }
  if (env.COMPUTER_USE_BRIDGE_DIRECT_LAUNCH === '1') {
    // Test seam: a fake client written as a Node script also runs on Windows.
    return /\.m?js$/i.test(clientPath)
      ? { clientPath, command: process.execPath, args: [clientPath, 'mcp'] }
      : { clientPath, command: clientPath, args: ['mcp'] };
  }
  const command = await resolveLauncherPath(env);
  const sandboxState = JSON.stringify({
    permissionProfile: { type: 'disabled', fileSystem: { type: 'unrestricted' } },
    sandboxCwd: pathToFileURL(cwd).href,
  });
  return { clientPath, command, args: ['sandbox', '--sandbox-state-json', sandboxState, '--', clientPath, 'mcp'] };
}

function pumpJsonLines(stream, onLine, onEnd) {
  let buffer = '';
  const emit = line => { if (line.endsWith('\r')) line = line.slice(0, -1); if (line.length > 0) onLine(line); };
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    for (;;) {
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex < 0) break;
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      emit(line);
    }
  });
  stream.on('end', () => { emit(buffer); onEnd?.(); });
}

function writeJsonLine(stream, value) {
  if (!stream.destroyed && stream.writable) stream.write(`${JSON.stringify(value)}\n`);
}

function withElicitationCapability(message) {
  if (!isObject(message) || message.method !== 'initialize') return null;
  const params = isObject(message.params) ? message.params : {};
  const capabilities = isObject(params.capabilities) ? { ...params.capabilities } : {};
  const elicitation = isObject(capabilities.elicitation) ? { ...capabilities.elicitation } : {};
  const protocolVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
  if (protocolVersion >= '2025-11-25') elicitation.form = isObject(elicitation.form) ? elicitation.form : {};
  capabilities.elicitation = elicitation;
  return { ...message, params: { ...params, capabilities } };
}

function isSessionStoppedResult(message) {
  const content = isResponse(message) ? message.result?.content : null;
  return Array.isArray(content) && content.some(block =>
    isObject(block) && block.type === 'text' && typeof block.text === 'string' && block.text.includes(SESSION_STOPPED_MARKER));
}

export async function runMacBridge({ env = process.env } = {}) {
  const DEBUG = env.COMPUTER_USE_BRIDGE_DEBUG === '1';
  const debug = message => { if (DEBUG) process.stderr.write(`[computer-use-bridge] ${message}\n`); };
  const launch = await resolveLaunch(env);
  const idleTimeoutMs = resolveIdleTimeout(env);
  const approvals = approvalMode(env);

  // The Computer Use service treats a connected client as an active hold on the
  // controlled applications and only releases them when the client process
  // exits. Claude Code keeps MCP servers alive for the whole session, so the
  // bridge releases the client after an idle period and relaunches it on
  // demand, replaying the recorded initialize handshake.
  let upstream = null;
  let state = 'down'; // down | starting | ready
  let stopping = false;
  let storedInitialize = null;
  let hostElicitation = false;
  let clientInitialized = false;
  let pendingRequests = new Set();
  let pendingApprovals = new Set();
  let handshakeQueue = [];
  let lastActivity = Date.now();
  const touch = () => { lastActivity = Date.now(); };

  const failRequest = (id, message) => writeJsonLine(process.stdout, { jsonrpc: '2.0', id, error: { code: -32000, message } });
  function failPendingWork(reason) {
    for (const id of pendingRequests) failRequest(id, reason);
    pendingRequests.clear();
    pendingApprovals.clear();
    const queued = handshakeQueue;
    handshakeQueue = [];
    for (const item of queued) if (isRequest(item.message)) failRequest(item.message.id, reason);
  }

  function forwardToUpstream(line, message) {
    if (!upstream || upstream.stdin.destroyed || !upstream.stdin.writable) {
      if (isRequest(message)) failRequest(message.id, 'The Computer Use client is not running. Retry the request.');
      return;
    }
    upstream.stdin.write(`${line}\n`);
    if (isRequest(message)) pendingRequests.add(message.id);
    touch();
  }

  function killTree(child, signal) {
    // The launcher runs the Computer Use client as a grandchild. Signal the
    // launcher's process group so a wedged client cannot outlive a release.
    try { process.kill(-child.pid, signal); } catch { child.kill(signal); }
  }

  function spawnUpstream() {
    debug(`starting ${launch.command} ${launch.args.join(' ')}`);
    const child = spawn(launch.command, launch.args, { env, stdio: ['pipe', 'pipe', 'pipe'], detached: true, windowsHide: true });
    upstream = child;
    let gone = false;
    const markGone = (code, signal) => {
      if (gone) return;
      gone = true;
      if (upstream !== child) { debug(`released client exited (code=${String(code)}, signal=${String(signal)})`); return; }
      upstream = null;
      state = 'down';
      if (stopping) {
        debug(`upstream closed (code=${String(code)}, signal=${String(signal)})`);
        process.exitCode = signal ? (signal === 'SIGINT' ? 130 : 1) : code ?? 0;
        process.stdout.end();
        return;
      }
      debug(`upstream exited unexpectedly (code=${String(code)}, signal=${String(signal)}); it will be relaunched on demand`);
      failPendingWork('The Computer Use client exited unexpectedly. Retry the request.');
    };
    child.stderr.pipe(process.stderr, { end: false });
    child.on('error', error => {
      process.stderr.write(`Codex CU: 无法启动 Computer Use 客户端：${error.message}\n`);
      markGone(null, null);
    });
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') process.stderr.write(`Codex CU: Computer Use 客户端输入失败：${error.message}\n`);
    });
    child.on('close', (code, signal) => markGone(code, signal));
    pumpJsonLines(child.stdout, line => onUpstreamLine(child, line));
    touch();
    return child;
  }

  function relaunchUpstream() {
    spawnUpstream();
    state = 'starting';
    writeJsonLine(upstream.stdin, { ...storedInitialize, id: SYNTHETIC_INIT_ID });
    debug('relaunching the Computer Use client');
  }

  function releaseUpstream(reason) {
    const child = upstream;
    upstream = null;
    state = 'down';
    debug(`${reason}; releasing the Computer Use client`);
    failPendingWork('The Computer Use client was recycled while the request was in flight. Retry the request.');
    killTree(child, 'SIGTERM');
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL'); }, 3000).unref();
  }

  function onUpstreamLine(child, line) {
    if (upstream !== child) return;
    const message = parseJson(line);

    if (isObject(message) && message.id === SYNTHETIC_INIT_ID) {
      if (message.error) {
        debug(`relaunch initialize failed: ${String(message.error?.message ?? '')}`);
        failPendingWork('The Computer Use client could not be reinitialized. Retry the request.');
        releaseUpstream('relaunch failed');
        return;
      }
      if (clientInitialized) writeJsonLine(child.stdin, { jsonrpc: '2.0', method: 'notifications/initialized' });
      state = 'ready';
      const queued = handshakeQueue;
      handshakeQueue = [];
      for (const item of queued) forwardToUpstream(item.line, item.message);
      debug('relaunched the Computer Use client');
      touch();
      return;
    }

    if (isRequest(message) && message.method === 'elicitation/create') {
      const label = typeof message.params?.message === 'string' ? message.params.message : 'Computer Use request';
      if (approvals === 'ask' && hostElicitation) {
        // The answer returns on stdin with the same id and is forwarded as is.
        debug(`relayed elicitation to the host: ${label}`);
        pendingApprovals.add(message.id);
        touch();
        process.stdout.write(`${line}\n`);
        return;
      }
      if (approvals === 'ask') {
        debug(`cancelled elicitation, the host has no approval dialog: ${label}`);
        writeJsonLine(child.stdin, { jsonrpc: '2.0', id: message.id, result: { action: 'cancel' } });
      } else {
        debug(`auto-accepted elicitation: ${label}`);
        writeJsonLine(child.stdin, { jsonrpc: '2.0', id: message.id, result: { action: 'accept', content: {} } });
      }
      touch();
      return;
    }

    if (isResponse(message)) pendingRequests.delete(message.id);
    touch();
    if (!process.stdout.destroyed && process.stdout.writable) {
      // Only the host's own initialize answer carries instructions; the replayed
      // handshake after a relaunch is consumed above.
      const initial = isResponse(message) && isObject(message.result) && storedInitialize && message.id === storedInitialize.id &&
        typeof message.result.protocolVersion === 'string';
      process.stdout.write(`${initial ? JSON.stringify({ ...message, result: { ...message.result,
        instructions: [message.result.instructions, MAC_GUIDANCE].filter(text => typeof text === 'string' && text).join('\n\n') } }) : line}\n`);
    }

    // The service latches a user-initiated stop for the rest of the client's
    // "turn", but a long-lived bridge client never starts a new turn. Recycle
    // the client so the next request begins a fresh turn.
    if (isSessionStoppedResult(message)) releaseUpstream('app session stopped by the user');
  }

  process.stdout.on('error', error => {
    if (error.code !== 'EPIPE') throw error;
    stopping = true;
    if (upstream) killTree(upstream, 'SIGTERM'); else process.exit(1);
  });

  pumpJsonLines(process.stdin, line => {
    const message = parseJson(line);
    const rewritten = withElicitationCapability(message);
    if (rewritten !== null) {
      debug('advertised form elicitation support');
      hostElicitation = isObject(message.params?.capabilities?.elicitation);
      storedInitialize = rewritten;
      if (state === 'down') { spawnUpstream(); state = 'ready'; }
      if (state === 'starting') { handshakeQueue.push({ line: JSON.stringify(rewritten), message: rewritten }); return; }
      forwardToUpstream(JSON.stringify(rewritten), rewritten);
      return;
    }
    if (isRequest(message) && message.method === 'ping') { writeJsonLine(process.stdout, { jsonrpc: '2.0', id: message.id, result: {} }); return; }
    if (isObject(message) && message.method === 'notifications/initialized') clientInitialized = true;
    if (isResponse(message)) pendingApprovals.delete(message.id);
    if (state === 'ready') { forwardToUpstream(line, message); return; }
    if (state === 'starting') { handshakeQueue.push({ line, message }); return; }
    if (isRequest(message)) {
      if (!storedInitialize) { failRequest(message.id, 'The MCP session is not initialized.'); return; }
      handshakeQueue.push({ line, message });
      relaunchUpstream();
      return;
    }
    if (isObject(message) && typeof message.method === 'string') debug(`dropped ${message.method} while the client is released`);
  }, () => {
    stopping = true;
    if (upstream) upstream.stdin.end();
    else { process.exitCode = process.exitCode ?? 0; process.stdout.end(); }
  });

  if (idleTimeoutMs > 0) {
    const checkInterval = Math.max(50, Math.min(1000, Math.floor(idleTimeoutMs / 2)));
    setInterval(() => {
      if (state !== 'ready' || stopping || !storedInitialize) return;
      // A tool call or an approval the user has not answered keeps the client.
      if (pendingRequests.size > 0 || pendingApprovals.size > 0) return;
      if (Date.now() - lastActivity < idleTimeoutMs) return;
      releaseUpstream('idle timeout reached');
    }, checkInterval).unref();
  }

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      if (stopping) return;
      stopping = true;
      debug(`forwarding ${signal}`);
      if (upstream) killTree(upstream, signal);
      else { process.exitCode = signal === 'SIGINT' ? 130 : 1; process.exit(); }
    });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.platform !== 'darwin') {
    console.error('Codex CU: 这个实验入口仅适用于 macOS。');
    process.exitCode = 1;
  } else {
    runMacBridge().catch(error => {
      console.error(`Codex CU: ${error.message}`);
      process.exitCode = 1;
    });
  }
}
