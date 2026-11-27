import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverRuntime, resolveRuntime } from '../src/runtime.mjs';

async function pluginHome(t, versions) {
  const home = await mkdtemp(join(tmpdir(), 'codex-cu-runtime-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'plugins/cache/openai-bundled/unified-computer-use');
  for (const [version, spec] of Object.entries(versions)) {
    const directory = join(root, version);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: spec } }));
  }
  return home;
}

test('discovers a flag-only server launch and ignores broken entries', async t => {
  const home = await pluginHome(t, {
    '7.0.0': { command: process.execPath, args: [join(tmpdir(), 'definitely-missing-cua-server.mjs')] },
    '6.0.0': { command: process.execPath, args: ['--import=file:///C:/definitely/missing/preload.mjs'] },
    '5.0.0': { command: process.execPath, args: ['--import', 'file://relative/preload.mjs'] },
    '3.0.0': { command: join(tmpdir(), 'definitely-missing-node-repl.exe'), args: ['--require-browser-access'] },
    '4.0.0': { command: process.execPath, args: ['--import', 'file:///C:/definitely/missing/preload.mjs'] },
    '2.0.0': { command: process.execPath, args: ['--require-browser-access'] },
  });
  const runtime = await discoverRuntime({ codexHome: home });
  assert.equal(runtime.version, '2.0.0');
  assert.equal(runtime.command, process.execPath);
  assert.deepEqual(runtime.args, ['--require-browser-access']);
  assert.equal(runtime.identity.startsWith('claude-codex-cu-'), true);
  assert.deepEqual(JSON.parse(runtime.env.NODE_REPL_TRUSTED_SERVICES), { sky: '@oai/sky/service' });
  assert.equal(runtime.env.CUA_REPL_ENABLED_SURFACES, 'browser,computer');
  assert.equal(runtime.env.BROWSER_USE_AVAILABLE_BACKENDS, 'chrome');
});

test('still accepts a legacy script argument', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-cu-runtime-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const script = join(home, 'server.mjs');
  await writeFile(script, '');
  const directory = join(home, 'plugins/cache/openai-bundled/unified-computer-use/1.0.0');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: { command: process.execPath, args: [script] } } }));
  const runtime = await discoverRuntime({ codexHome: home });
  assert.equal(runtime.version, '1.0.0');
  assert.deepEqual(runtime.args, [script]);
});

test('does not disqualify relative arguments that the runtime resolves itself', async t => {
  const home = await pluginHome(t, {
    '1.0.0': { command: process.execPath, args: ['relative-server.mjs'] },
  });
  const runtime = await discoverRuntime({ codexHome: home });
  assert.deepEqual(runtime.args, ['relative-server.mjs']);
});

test('accepts node --import with a file URL before the script', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-cu-runtime-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const preload = join(home, 'preload.mjs');
  const script = join(home, 'server.mjs');
  await writeFile(preload, '');
  await writeFile(script, '');
  const directory = join(home, 'plugins/cache/openai-bundled/unified-computer-use/1.0.0');
  await mkdir(directory, { recursive: true });
  const args = ['--import', pathToFileURL(preload).href, script];
  await writeFile(join(directory, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: { command: process.execPath, args } } }));
  const runtime = await discoverRuntime({ codexHome: home });
  assert.deepEqual(runtime.args, args);
});

test('never inherits another host access identity', async t => {
  const home = await pluginHome(t, {
    '1.0.0': {
      command: process.execPath,
      args: [],
      env: {
        BROWSER_USE_ACCESS_PIPE_PATH: '\\\\.\\pipe\\stale',
        BROWSER_USE_ACCESS_EXECUTOR_ID: 'stale',
        BROWSER_USE_ACCESS_VERIFYING_IDENTITY: 'stale',
        KEEP_ME: 'yes',
      },
      env_vars: ['BROWSER_USE_ACCESS_VERIFYING_IDENTITY', 'KEEP_FROM_HOST'],
    },
  });
  const previous = { identity: process.env.BROWSER_USE_ACCESS_VERIFYING_IDENTITY, keep: process.env.KEEP_FROM_HOST };
  process.env.BROWSER_USE_ACCESS_VERIFYING_IDENTITY = 'inherited';
  process.env.KEEP_FROM_HOST = 'host-value';
  t.after(() => {
    if (previous.identity === undefined) delete process.env.BROWSER_USE_ACCESS_VERIFYING_IDENTITY;
    else process.env.BROWSER_USE_ACCESS_VERIFYING_IDENTITY = previous.identity;
    if (previous.keep === undefined) delete process.env.KEEP_FROM_HOST;
    else process.env.KEEP_FROM_HOST = previous.keep;
  });
  const runtime = await discoverRuntime({ codexHome: home });
  assert.equal(runtime.env.BROWSER_USE_ACCESS_PIPE_PATH, undefined);
  assert.equal(runtime.env.BROWSER_USE_ACCESS_EXECUTOR_ID, undefined);
  assert.equal(runtime.env.BROWSER_USE_ACCESS_VERIFYING_IDENTITY, undefined);
  assert.equal(runtime.env.KEEP_ME, 'yes');
  assert.equal(runtime.env.KEEP_FROM_HOST, 'host-value');
});

test('launches the Mac runtime through the installed Codex CLI without changing the Windows entrypoint', async t => {
  const originalArgs = ['--require-browser-access'];
  const home = await pluginHome(t, {
    '1.0.0': { command: process.execPath, args: originalArgs, env: { KEEP_ME: 'yes' } },
  });
  const applications = join(home, 'Test Applications');
  const bundle = join(applications, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli');
  const launcher = join(bundle, 'codex');
  await mkdir(bundle, { recursive: true });
  await writeFile(join(bundle, 'codex-package.json'), JSON.stringify({ entrypoint: 'codex' }));
  await writeFile(launcher, '', { mode: 0o755 });

  const env = { CODEX_HOME: home, COMPUTER_USE_BRIDGE_APPLICATIONS_DIR: applications };
  const cwd = join(home, '测试 项目');
  const mac = await resolveRuntime({ platform: 'darwin', env, cwd });
  assert.equal(mac.command, launcher);
  assert.deepEqual(mac.args.slice(0, 2), ['sandbox', '--sandbox-state-json']);
  assert.equal(JSON.parse(mac.args[2]).sandboxCwd, pathToFileURL(cwd).href);
  assert.deepEqual(mac.args.slice(3), ['--', process.execPath, ...originalArgs]);
  assert.equal(mac.env.KEEP_ME, 'yes');
  assert.equal(mac.env.BROWSER_USE_AVAILABLE_BACKENDS, 'chrome');

  const windows = await resolveRuntime({ platform: 'win32', env, cwd });
  assert.equal(windows.command, process.execPath);
  assert.deepEqual(windows.args, originalArgs);
});
