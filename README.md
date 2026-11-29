# @bvbhu/as-one

自用多合一插件：把多账号、多网关的模型路由整合进 DSH 原生模型选择器，顺带提供用量统计、辅助请求重路由与网关管理面板。不面向通用分发，按作者自己的使用习惯配置。

```sh
dsh plugin --profile <name> add github:bvbhu/dsh-test-plugins#dsh-as-one
```

安装后在模型选择器选择 **As One · 合一**，无需独立服务或额外端口。

> **硬约束（用户 2026-11-29 定案）**：as-one **只从远程（GitHub）安装和更新**，
> 不链接到开发目录。DSH 的 enable 会把符号链接物化成真实目录，连带复制开发目录
> `node_modules/.pnpm` 里的坏符号链接，DSH 启动扫描依赖闭包时 `realpath` 崩溃；
> 远程源拉到的是不含开发依赖的干净包。任何本地开发目录路径都不应成为 DSH profile
> 中 as-one 的加载源，避免在 DSH 界面里触发会「物化本地开发目录」的 enable/重装。

详细说明见 [DETAILS.md](DETAILS.md)。
