import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverRuntime } from '../src/runtime.mjs';

async function fixture(argsFor) {
  const codexHome = await mkdtemp(join(tmpdir(), 'codex-cu-runtime-'));
  const versionDir = join(codexHome, 'plugins/cache/openai-bundled/unified-computer-use/1.2.3');
  await mkdir(versionDir, { recursive: true });
  const preload = join(versionDir, 'preload.mjs'), entry = join(versionDir, 'cua-repl.mjs');
  await writeFile(preload, ''); await writeFile(entry, '');
  const args = argsFor({ preload, entry });
  await writeFile(join(versionDir, '.mcp.json'), JSON.stringify({ mcpServers: { cua_repl: { command: process.execPath, args, env: {} } } }));
  return { codexHome, args };
}

test('discovers runtime whose entry script is the first argument', async () => {
  const { codexHome, args } = await fixture(({ entry }) => [entry]);
  const runtime = await discoverRuntime({ codexHome });
  assert.equal(runtime.version, '1.2.3');
  assert.deepEqual(runtime.args, args);
});

test('discovers runtime whose args start with a --import preload flag', async () => {
  const { codexHome, args } = await fixture(({ preload, entry }) => ['--import', pathToFileURL(preload).href, entry]);
  const runtime = await discoverRuntime({ codexHome });
  assert.deepEqual(runtime.args, args);
});

test('skips runtime whose entry script is missing', async () => {
  const { codexHome } = await fixture(({ preload, entry }) => ['--import', pathToFileURL(preload).href, `${entry}.missing`]);
  await assert.rejects(discoverRuntime({ codexHome }), /未找到可用的 OpenAI 原版运行时/);
});
