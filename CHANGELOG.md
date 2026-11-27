# 版本记录

## 0.2.0 · 2026-11-27

### Features

- **macOS Chrome** 通过 `codex_cu` 正式提供网页前台打开、JavaScript 自动化、截图、跨轮续用和结果页保留。Mac 原生应用仍由 `codex_cu_mac` 接入。

### Bug Fixes

- **browser** macOS 的桥接、`doctor` 和签名验证统一使用 OpenAI 桌面应用内置的签名启动器，修复运行时已连接却找不到真实 Chrome 的问题。Windows 继续使用原版插件声明的入口。
- **bridge** 合并重复的关闭请求，等待运行时和签名服务释放后退出。
- **browser-access** 缩短 Unix 套接字名称，适配 macOS 默认临时目录。签名验证同时检查真实 Chrome 是否可见，并支持在 macOS 验证错误签名。

### Documentation

- 重写双平台安装、使用和排查指南，补充 Mac 真机验证记录。[README](README.md) · [验证详情](docs/verification.md)

## 0.1.5 · 2026-11-27

### Bug Fixes

- **runtime** 识别仅带启动标志的新版 Codex 运行时，兼容 `--import` 预加载参数。[启动兼容变更](https://github.com/patrickleehua/computer-use-for-claude/commit/26d314e)
- **browser-access** 为 Windows Chrome 会话签发本地 Ed25519 访问响应，支持原版插件 `26.1120.50957`。[Windows 签名适配](https://github.com/patrickleehua/computer-use-for-claude/commit/9cdcc6d)

### Features

- **macOS desktop** 添加实验性的独立 Mac 原生应用入口，支持 MCP 握手和空闲重连。[Mac 实验入口](https://github.com/patrickleehua/computer-use-for-claude/commit/9cdcc6d)
