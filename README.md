# @bvbhu/as-one

自用多合一插件：把多账号、多网关的模型路由整合进 DSH 原生模型选择器，顺带提供用量统计、辅助请求重路由与网关管理面板。不面向通用分发，按作者自己的使用习惯配置。

## 安装

```sh
dsh plugin --profile <name> add github:bvbhu/dsh-test-plugins#dsh-as-one
```

安装与更新**只走上述远程源**，不链接开发目录（硬约束见仓库根 `AGENTS.md`，开发文档不随包分发）。
安装后在模型选择器选择 **As One · 合一**；对外网关面默认独立监听 `127.0.0.1:4000`，可在面板「设置」里改 `gateway.port` / `gateway.host`（改后重载插件生效）。

详细说明见 [DETAILS.md](DETAILS.md)；项目结构与架构等开发文档在仓库内 `docs/`（不随包分发）。
