import { readFile, readdir, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ACCESS_ENV_NAMES } from './browser-access.mjs';
import { launchThroughCodex } from './macos/launcher.mjs';

// Current packages launch the server executable directly (e.g. node_repl.exe
// --require-browser-access). Older ones passed a script path. Verify only
// absolute/file: arguments, which are unambiguous filesystem paths; relative
// values may be resolved by the runtime itself and must not disqualify a
// version.
const pathArgument = arg => arg.startsWith('file:') || /^[A-Za-z]:[\\/]/.test(arg)
  || arg.startsWith('\\\\') || arg.startsWith('/');

// Read installed plugin metadata; never hard-code a package generation or native pipe.
export async function discoverRuntime({ codexHome = process.env.CODEX_HOME || join(homedir(), '.codex') } = {}) {
  const root = join(codexHome, 'plugins/cache/openai-bundled/unified-computer-use');
  let entries;
  try { entries = await readdir(root); } catch (error) {
    if (error.code === 'ENOENT') throw new Error('未找到 OpenAI Computer Use 插件。请打开 Codex 并启用 Computer Use 和 Chrome 插件。');
    throw error;
  }
  const versions = entries.filter(v => /^\d+(?:\.\d+)+$/.test(v))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const version of versions) {
    const configPath = join(root, version, '.mcp.json');
    let config;
    try { config = JSON.parse(await readFile(configPath, 'utf8')); } catch { continue; }
    const spec = config.mcpServers?.cua_repl;
    if (!spec?.command || !Array.isArray(spec.args)) continue;
    // Newer packages prepend node flags (e.g. `--import file:///…preload.mjs`)
    // and may launch a self-contained server with flags only. Verify every
    // path-like argument instead of assuming args[0] is the script.
    let paths;
    try {
      paths = [];
      for (const arg of spec.args) {
        if (typeof arg !== 'string') continue;
        const value = arg.startsWith('-') ? /^--[^=]+=(.+)$/.exec(arg)?.[1] : arg;
        if (!value || !pathArgument(value)) continue;
        paths.push(value.startsWith('file:') ? fileURLToPath(value) : value);
      }
    } catch { continue; }
    try { await access(spec.command); for (const path of paths) await access(path); } catch { continue; }
    const env = { ...getDefaultEnvironment(), ...spec.env };
    // The bridge supplies its own signing host; inherited access identities
    // from another host process would be stale and must not leak through.
    for (const name of ACCESS_ENV_NAMES) delete env[name];
    for (const name of spec.env_vars || []) if (process.env[name] !== undefined && !ACCESS_ENV_NAMES.includes(name)) env[name] = process.env[name];
    const services = JSON.parse(env.NODE_REPL_TRUSTED_SERVICES || '{}');
    if (!Object.hasOwn(services, 'sky')) services.sky = '@oai/sky/service';
    env.NODE_REPL_TRUSTED_SERVICES = JSON.stringify(services);
    env.CUA_REPL_ENABLED_SURFACES = 'browser,computer';
    // The bridge uses the original browser extension, not the app's embedded browser.
    env.BROWSER_USE_AVAILABLE_BACKENDS = 'chrome';
    const identity = `claude-codex-cu-${randomUUID()}`;
    env.NODE_REPL_REQUEST_META = JSON.stringify({ 'x-codex-turn-metadata': { session_id: identity, turn_id: `${identity}-probe` } });
    let runtimeManifest;
    try { runtimeManifest = JSON.parse(await readFile(join(dirname(dirname(spec.command)), 'manifest.json'), 'utf8')); } catch {}
    const nativeRoot = join(codexHome, 'plugins/cache/openai-bundled/computer-use', version);
    const desktopDocumentation = [join(nativeRoot, 'skills/computer-use/SKILL.md'),
      ...['guidance', 'api', 'confirmations'].map(name => join(nativeRoot, `docs/${name}.md`))];
    return { command: spec.command, args: spec.args, env, version, configPath, runtimeManifest, identity, desktopDocumentation };
  }
  throw new Error('未找到可用的 OpenAI 原版运行时。请打开 Codex，并启用 Computer Use 和 Chrome 插件。');
}

// Keep discovery reusable for inspecting the plugin's original entrypoint.
export async function resolveRuntime({ platform = process.platform, env = process.env, cwd = process.cwd() } = {}) {
  const runtime = await discoverRuntime({ codexHome: env.CODEX_HOME || undefined });
  if (platform !== 'darwin') return { ...runtime, platform };
  // Direct launch can pass MCP initialization and signing but cannot discover
  // the real Chrome extension on macOS.
  const launch = await launchThroughCodex(runtime.command, runtime.args, { env, cwd });
  return { ...runtime, ...launch, platform };
}
