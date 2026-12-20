<p align="center">
  <img src="docs/assets/hero.svg" alt="Claude Code 通过本机 Codex 运行时操作 Chrome、macOS 和 Windows 应用" width="100%">
</p>

<h1 align="center">Codex Computer Use for Claude</h1>

<p align="center">
  在 Claude Code 里打开 Chrome、运行网页自动化、操作本机应用。<br>
  使用已安装的 OpenAI 原版运行时和 Chrome 扩展。
</p>

<p align="center">
  <a href="CHANGELOG.md"><img src="https://img.shields.io/badge/version-0.3.0-62D6B4?style=flat-square" alt="版本 0.3.0"></a>
  <img src="https://img.shields.io/badge/macOS-Apple_silicon-444A57?style=flat-square" alt="macOS Apple silicon">
  <img src="https://img.shields.io/badge/Windows-x64-0078D4?style=flat-square" alt="Windows x64">
  <img src="https://img.shields.io/badge/Claude-Code-D97757?style=flat-square" alt="Claude Code">
  <img src="https://img.shields.io/badge/Node.js-22%2B-5FA04E?style=flat-square" alt="Node.js 22 或更新版本">
</p>

<p align="center">
  <a href="#macos-快速开始">macOS 安装</a> ·
  <a href="#windows-快速开始">Windows 安装</a> ·
  <a href="#使用示例">使用示例</a> ·
  <a href="#连接排查">连接排查</a> ·
  <a href="docs/verification.md">真机验证</a> ·
  <a href="CHANGELOG.md">版本记录</a>
</p>

## 支持哪些操作

| 能力 | macOS · Apple silicon | Windows · x64 |
| --- | --- | --- |
| 打开并显示 Chrome 页面 | `codex_cu` | `codex_cu` |
| 脚本自动化、表单填写、截图、跨轮续用 | `codex_cu` | `codex_cu` |
| 原生桌面应用 | `codex_cu_mac`，安装时自动注册 | `codex_cu` 内的 `desktop` |
| 用户级接入 | Node.js 命令 | PowerShell 安装器 |

**0.3.0：一次授权，不再逐步询问。** 安装时把电脑操作工具加入 Claude 放行列表；只要任务里的工具调用被放行，打开网站和普通应用就不会再弹授权。高风险应用和单独的敏感操作在本会话内只问一次。同时适配原版插件 26.1215（新的浏览器访问签名，以及移除了窗口管理能力的新运行时）。[版本记录](CHANGELOG.md) · [验证详情](docs/verification.md#030--macos-真机)

Windows x64 已复测用户级安装、跨目录连接，以及 Chrome 前台打开、表单保存、截图和取消恢复。[Windows 验证记录](docs/verification.md#020--windows-x64-真机)

## 安装前准备

- 安装 Node.js 22 或更高版本，并确认 `node`、`npm`、`claude` 可用。使用已登录的 Claude Code。
- 安装并运行 Codex 或 ChatGPT 桌面应用。Mac 上默认从 `/Applications` 查找。
- 在桌面应用启用 Computer Use 和 Chrome 插件，为你正在使用的 Chrome 安装并启用 OpenAI 官方 ChatGPT 扩展。测试时保持桌面应用和 Chrome 运行。
- 操作原生桌面时保持系统解锁。macOS 首次使用按系统提示授予相应权限。

## macOS 快速开始

克隆仓库并注册 Chrome 工具。用户级注册支持从任意项目打开 Claude。

```bash
git clone https://github.com/patrickleehua/computer-use-for-claude.git
cd computer-use-for-claude
npm ci
node src/cli.mjs install
node src/cli.mjs doctor
```

`install` 会注册 `codex_cu`（Chrome）和 `codex_cu_mac`（Mac 原生应用），并把它们的工具加入 Claude 用户级放行列表，任务中不会再逐步询问。旧版按 `CODEX_CU_MAC_APPROVALS=ask` 注册的 `codex_cu_mac` 会被自动替换；其他来源的同名配置不会改动。

重启 Claude Code，在 `/mcp` 检查 `codex_cu` 和 `codex_cu_mac` 已连接。按当前安装方式，Claude 会从这个源码目录启动桥接，请保留目录位置。更新源码后重新运行 `npm ci` 和 `node src/cli.mjs install`，再重启 Claude。

<details>
<summary><strong>Mac 原生应用工具</strong></summary>

`install` 已注册 `codex_cu_mac`。重启 Claude Code，试着读取 TextEdit（文本编辑）的窗口和截图。编辑支持设值的输入区时，可用 `set_value` 完整输入中文或 emoji，再用 `super+s` 保存。

如果你确实想让每个 App 首次访问时都弹表单确认，可以手动改用 `ask` 注册。此时同一个 App 在本会话内只问一次：

```bash
claude mcp remove --scope user codex_cu_mac
claude mcp add --scope user --transport stdio codex_cu_mac \
  -e CODEX_CU_MAC_APPROVALS=ask -- "$(command -v node)" "$PWD/src/macos/bridge.mjs"
```

</details>

卸载时在仓库目录运行 `node src/cli.mjs uninstall`，会一并移除 `codex_cu`、本桥接注册的 `codex_cu_mac`、放行规则和 hooks，其他配置保留。

## Windows 快速开始

在 PowerShell 中运行：

```powershell
git clone https://github.com/patrickleehua/computer-use-for-claude.git
cd computer-use-for-claude
.\install.ps1
```

安装器把桥接软件包复制到 npm 全局目录，然后注册用户级 MCP、hooks 和工具放行规则。可以从任意项目目录运行 `claude`。重启已有会话，在 `/mcp` 确认服务。升级时从新版源码目录重新运行安装器。

<details>
<summary><strong>项目级安装和卸载</strong></summary>

仅在指定项目启用时使用 `.\start.ps1 -Project 'D:\your-project'`，或运行 `codex-cu setup 'D:\your-project'`。移除项目接入使用 `codex-cu remove 'D:\your-project'`。

卸载用户级接入及软件包：

```powershell
codex-cu uninstall
npm uninstall --global codex-computer-use-for-claude-windows
```

</details>

## 使用示例

| 你可以对 Claude 说 | 工具 |
| --- | --- |
| 「在 Chrome 打开这个网址，把页面显示给我，完成后保留标签页。」 | `open_browser` |
| 「用 Chrome 脚本打开本地测试页，填入『验收成功 ✅』，保存后核对页面提示。」 | `js` |
| 「在现有 Chrome 会话里打开指定 GitLab Job，读取失败日志并说明报错原因。」 | `js` |
| 「用文本编辑打开指定 Mac 测试文件，写入中文，保存后核对正文。」 | `codex_cu_mac` |
| 「用记事本打开指定 Windows 测试文件，输入『你好，Windows ✅』并保存。」 | `desktop` |

`open_browser` 返回 `presented: true` 之前会核对结果：原版运行时提供窗口管理能力时（26.1120 及更早），检查标签选中、窗口聚焦且未最小化；26.1215 起原版移除了窗口管理能力，改为确认结果标签是浏览器当前选中的标签，并在 `window_check` 中注明窗口状态无法核对。工具标记结果页后返回 `retained: true`，该页可在当前回合和桥接结束后保留。后续操作可继续使用同一标签页。

### 授权与会话

用户让 Claude 操作电脑，就是授权了这项任务。桥接按以下规则处理授权，不再逐步打断：

| 请求 | 处理 |
| --- | --- |
| Claude 调用 `codex_cu` / `codex_cu_mac` 的工具 | `install` 已加入放行列表，不再弹「是否允许」 |
| 打开普通网站、访问低风险应用 | 工具调用已被放行，所有 Claude 模式下都自动允许 |
| 高风险应用、单独命名的敏感操作 | 弹一次表单；**Accept** 后本会话内同一操作不再询问，**Decline** 下次仍会询问 |
| `dontAsk` 模式下的上一类请求 | 取消，不弹框 |

原版自身的站点策略和模型层面的敏感操作确认（如提交付款、发送消息前先说明）继续生效。Chrome 和 Windows 桌面入口通过 Claude hooks 同步每次调用的身份与回合状态。Mac 原生应用客户端默认空闲 60 秒释放，下一次调用会自动重连。

桥接使用本机已安装的原版组件。推理由 Claude Code 提供，页面内容、界面文字和截图可能发送给你配置的模型提供方。

## 连接排查

| 现象 | 检查 |
| --- | --- |
| `/mcp` 没有工具 | 重启 Claude Code，检查项目是否禁用了同名服务。用 `codex-cu status` 检查用户级配置，Mac 源码安装可用 `node src/cli.mjs status`。 |
| `Browser is not available: chrome` | 确认桥接版本为 `0.2.0` 或更新，桌面应用的 Chrome 插件与当前 Chrome 的官方扩展均已启用。 |
| `Local browser access is unavailable for this chat` 或 `Capability is not available: management` | 原版插件已升级到 26.1215 或更新，请把桥接更新到 `0.3.0` 并重启 Claude。 |
| 每次操作都弹「是否允许」 | 运行 `node src/cli.mjs install`（Windows 重新运行 `install.ps1`）写入放行规则，然后重启 Claude。项目级 `.claude/settings` 或组织策略里的 `ask`/`deny` 规则优先于用户级放行。 |
| `Cannot authenticate the browser access response` | 用新版入口重启 Claude Code，并在源码目录运行下方的签名检查。 |
| Mac 找不到签名启动器 | 确认桌面应用位于 `/Applications`，或在相应 MCP 服务的环境中设置 `COMPUTER_USE_CODEX_LAUNCHER_PATH`。 |
| Mac 原生应用工具找不到客户端 | 在桌面应用启用 Computer Use；自定义客户端路径可通过 `COMPUTER_USE_CLIENT_PATH` 指定。 |

快速检查命令：

```bash
node src/cli.mjs --version
node src/cli.mjs doctor
node scripts/verify-browser-access.mjs
node scripts/verify-browser-access.mjs --wrong-key
```

`doctor` 检查运行时握手和签名服务启动。第一个签名检查要求发现真实 Chrome，第二个验证原版运行时拒绝错误签名。Windows 全局安装后可直接用 `codex-cu doctor`。

<details>
<summary><strong>配置与日志位置</strong></summary>

用户级注册由 Claude CLI 管理，hooks 写入 `~/.claude/settings.json`，也支持 `CLAUDE_CONFIG_DIR` 指定的独立配置目录。项目级接入可用 `codex-cu setup <目录>` 和 `codex-cu remove <目录>`。

Chrome 桥接日志默认位于 macOS 的 `~/Library/Logs/codex-cu` 或 Windows 的 `%LOCALAPPDATA%\codex-cu\logs`。可用 `CODEX_CU_LOG` 覆盖路径。Mac 原生工具可设置 `COMPUTER_USE_BRIDGE_DEBUG=1` 查看连接、重连和释放日志。

</details>

## 开发与验证

```bash
npm ci
npm test
node scripts/test-site.mjs
```

测试页只监听本机回环地址，启动时打印实际 URL。表单数据写入 Git 忽略的 `.local/`。真机结果、版本和已知限制见 [验证记录](docs/verification.md)。版本变更见 [CHANGELOG](CHANGELOG.md)。

---

<p align="center">
  <sub>社区非官方桥接 · 本项目从源码安装 · 原版组件遵循各自许可</sub>
</p>
