# PG-02 独立插件页面验证

这是仅在测试中启用的方案 B 原型。安装版扩展没有第三方页面入口。上游版本、源码位置和缺失的授权契约见[插件 Web 客户端与路由归属](../../../docs/dsh-contract.md#插件-web-客户端与路由归属)。

## 复现

使用已备好仓库依赖的工作区、兼容目标 DSH 的 Node、契约中指定的 rc305 官方 CLI、受信的 `@langdex/dsh-keep-fit` 1.2.2 包目录和本机 VS Code。下列路径为占位符。样本的 Node 入口会在临时 DSH 中执行，只应提供已核对的包。临时 home 隔离测试数据，不限制 Node 插件的系统权限。

```powershell
$env:DSH_LIVE_SMOKE = '1'
$env:DSH_LIVE_RUNTIME = '<官方 CLI 安装目录>\lib\bin.js'
$env:DSH_LIVE_RUNTIME_VERSION = node $env:DSH_LIVE_RUNTIME --version
$env:DSH_UI_SAMPLE = '<样本包目录>'
$env:DSH_VSCODE_E2E_EXECUTABLE = '<VS Code 安装目录>\Code.exe'
pnpm exec vitest run tests/live-dsh/plugin-ui tests/live-dsh/harness.spec.ts
```

- `boundary.spec.ts` 使用脱敏输入检查目录、响应字节上限、内容类型、资源释放、路径与方法、重复写入和关闭后的响应。
- `probe.spec.ts` 在一次性 home 中复制样本代码，通过临时 overlay 启动 Web profile。它核对启用状态、认证流中的模块身份和修订、单模块脚本及初始状态。没有设置实测开关或样本时跳过。
- `electron.spec.ts` 还要求本机 VS Code 路径。它在临时目录生成测试扩展并启动独立窗口。先确认沙箱的 opaque origin、父 DOM 拒绝访问、无 VS Code API、直接 fetch 受 CSP 限制，再验证缺模块、缺服务、缺主页面及抛错清理。最后读取 DSH 返回的实际脚本，登记 factory，注入共享 React、最小槽位和生命周期服务，检查原组件的表单与样式。测试填写名称并点击“保存计划”，以独立请求核对记录数，关闭页面并停止测试实例。第二次使用相同临时 home 启动后，再读一次并用新 Webview 检查计划卡片，最终释放实例及临时目录。

## 边界

测试 Webview 保留 `frame-src 'none'`，使用仅允许脚本的 sandboxed `srcdoc`、一次性 MessageChannel、外层 nonce 和内层脚本内容哈希。原始组件在子文档内执行。样本 CSS 的动态 style 标签通过测试专用 nonce 加载。连接、Cookie 和模块图配置留在测试 Host。状态、插件信息和单次保存仅限夹具中的三个固定操作，测试未授权下载、同步或其他动作。

测试窗口使用独立的 WebviewPanel。它不覆盖生产侧栏、Desktop 专用通道、远程连接、全部浏览器网络出口或死循环隔离。不得将测试路径表用于产品。只有当 DSH 能按注册实例验证最终路由及可公开的数据后，才能接入扩展原生导航，并在真实侧栏复核启停更新、断线、窄宽、焦点、返回与聊天会话保持。
