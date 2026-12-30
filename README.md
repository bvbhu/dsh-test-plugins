# dsh-bsk-and-search-with-decision-model

中文名：基于决策模型的浏览器控制与搜索。用决策模型（JEV / TypeSafe System One）+ BrowserSkill 完成多步浏览器操作，并接管官方 `web_search` / `web_fetch`，支持按图搜来源与证据包返回。

```sh
dsh plugin --profile desktop add github:bvbhu/dsh-test-plugins#dsh-bsk-and-search-with-decision-model
```

## 前置条件

本插件**不包含** bsk CLI，也**不包含** BrowserSkill 的浏览器控制 skill；这两者需要单独安装：

1. **安装 BrowserSkill CLI（`bsk`）**：参见 <https://github.com/Tencent/BrowserSkill>。安装后确保 `bsk` 在 `PATH` 中，或在插件设置里填写 `bskPath`。
2. **安装对应的 BrowserSkill skill**：按 BrowserSkill 文档执行 `bsk install-skill`（或等价的 skill 安装方式），否则 agent 侧不会加载浏览器控制技能。
3. 还需要在浏览器中连接 BrowserSkill 扩展；`manageDaemon: true` 时插件会尝试启动 bsk daemon。

插件本身只提供 `browser_task` 工具、`web_search` / `web_fetch` provider 和决策循环，不发布上述外部组件。

完整说明见 [DETAILS.md](./DETAILS.md)。
