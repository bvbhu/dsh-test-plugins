# @bvbhu/as-one

自用多合一插件：把多账号、多网关的模型路由整合进 DSH 原生模型选择器，顺带提供用量统计、辅助请求重路由与网关管理面板。不面向通用分发，按作者自己的使用习惯配置。

## 安装

```sh
dsh plugin --profile <name> add github:bvbhu/dsh-test-plugins#dsh-as-one
```

安装与更新**只走上述远程源**，不链接开发目录（硬约束见仓库根 `AGENTS.md`，开发文档不随包分发）。
安装后在模型选择器选择 **As One · 合一**；对外网关面默认独立监听 `127.0.0.1:4000`，可在面板「设置」里改 `gateway.port` / `gateway.host`（改后重载插件生效）。

详细说明见 [DETAILS.md](DETAILS.md)；项目结构与架构等开发文档在仓库内 `docs/`（不随包分发）。

## QQ Bot

QQ 消息通过 `~/.as-one/bot-bindings.json` 绑定到 DSH 会话。面板可**一键创建并绑定**：每次必须选择会话位置；仅助理档（`group-assistant`）必须选真实 DSH 工作区，聊天档与超级助理档可选工作区或普通目录。

每个绑定可单独配 `personaPath`（人设）与 `modePromptPath`（模式说明）两段提示词：字段缺省=继承默认，`""`=不注入，改文件后下一条消息热切换。人设/音频/提示词统一放 `~/.as-one/{personas,audio,prompts}`，重命名会同步绑定引用，删除会保护仍被引用的文件。

仓库内提供文本人设 `assets/personas/deepseek-qq.md`（可导入 `~/.as-one/personas/`），来自社区「大肥鱼 / 小鲸鱼」同人卡，**非官方角色**，仅文本格式（来源记录见 `assets/personas/deepseek-qq.source.md`）。

SnowLuma / Yunzai 运行目录迁移只由用户手动运行 `node scripts/migrate-bot-runtimes.mjs`：默认只扫描预览，追加 `--execute` 才复制；执行前必须手动正常停止 DSH / SnowLuma / Yunzai / Redis 并释放端口，脚本本身**不会**停止或杀死任何进程。详细规则见 `DETAILS.md`。
