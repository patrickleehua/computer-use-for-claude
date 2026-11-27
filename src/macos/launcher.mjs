import { constants as fsConstants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

async function readPackagedLauncherPath(packageDir) {
  try {
    const manifest = JSON.parse(await readFile(path.join(packageDir, 'codex-package.json'), 'utf8'));
    if (typeof manifest?.entrypoint === 'string' && manifest.entrypoint) return path.resolve(packageDir, manifest.entrypoint);
  } catch { /* No readable package manifest: an older app layout. */ }
  return null;
}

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

// The installed Mac services use OpenAI's signed launcher for process ancestry.
export async function launchThroughCodex(executable, args, { env = process.env, cwd = process.cwd() } = {}) {
  const command = await resolveLauncherPath(env);
  const sandboxState = JSON.stringify({
    permissionProfile: { type: 'disabled', fileSystem: { type: 'unrestricted' } },
    sandboxCwd: pathToFileURL(cwd).href,
  });
  return { command, args: ['sandbox', '--sandbox-state-json', sandboxState, '--', executable, ...args] };
}
