/**
 * 渠道子组件行的工厂 —— 六个渠道行共享的装配逻辑（用户 m11109 定案：
 * Trae / WorkBuddy / SenseNova / MiniMax / CodeArts 各自注册成
 * 一个子组件，DSH 设置页出现一个 `enabled` 开关，可单独关闭该渠道）。
 *
 * 为什么要工厂而不是六份复制:六个行的**生命周期完全同构** ——
 * ① provide `asOneChannel<Provider>` live 服务(设置页写 schemastery
 *    Volatile,`.get()` 即当前值,**免重启**);
 * ② 向 `asOneCore.runtime` 登记 live 源(行 → core 单向,R1 规则允许)。
 *
 * ⚠️ 2026-12-06 用户定案（原话：「明确设计，子组件开关不是设置项，就是 DSH 的
 * 子组件」「所以就别做镜像」）：**开关的唯一真源就是这个子组件本身** ——
 * 行未装载（用户在插件列表里关掉 / 没装上）= 该渠道关闭。所以这里**不再**把
 * live 值镜像进 `setting` 表的 `channel.enabled.<provider>`（那是旧的第二真源，
 * 会与 DSH 行状态打架：行已关、镜像还是 `1`，渠道页就把已关渠道又显示出来）。
 *
 * 工厂模块不是行,不参与 arch.test.ts 的 R1(行间零互 import)约束 ——
 * 六个行文件各自 `import { defineChannelRow } from "./channel-row-factory.js"`。
 */

import type { Volatile } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";

import type { Context } from "./context-types.js";
import type { AsOneChannelService } from "./channel-service.js";

/** 渠道行的配置形状:enabled 是 Volatile live 引用(`.get()` 读当前值)。 */
export interface ChannelRowConfig {
  /** 渠道总开关(DSH 设置页可编辑;Volatile 引用,免重启)。 */
  enabled: Volatile<boolean>;
  /**
   * 可选：把该渠道绑定到某个 magpie 插件 provider（`plugin.providers` 的键）。
   *
   * 用户 2026-12-14 定案「channel 系列转 magpie 插件」的**接线位**：留空 = 仍由
   * 手写连接器驱动（原生路径，行为不变）；填了 = 渠道页/网关按插件 provider 走。
   * 为什么做成行上的开关而不是 setting 镜像：与 `enabled` 同理，行本身就是真源。
   */
  plugin?: Volatile<string>;
}

/** 六个渠道行共用的 schema(全字段 volatile;输出型 = ChannelRowConfig)。 */
const channelConfigSchema = z.object({
  enabled: z.boolean().default(true).volatile(),
  plugin: z.string().default("").volatile(),
});
type ChannelRowSchema = typeof channelConfigSchema;

/** 一个渠道行的完整定义(导出给 cordis 直接加载)。 */
export interface ChannelRowDefinition {
  name: string;
  inject: string[];
  /**
   * schemastery schema(全字段 volatile)—— 不加 `z<ChannelRowConfig>` 注解:
   * volatile 字段的 resolve 类型是 Volatile<T> 包装,注解会与纯接口不匹配
   * (schemastery 惯用法,同各 bot 行的 Config schema)。
   */
  Config: ChannelRowSchema;
  apply(ctx: Context, config: ChannelRowConfig): void;
}

/**
 * 构造一个渠道行定义。
 *
 * @param provider provider 主键(trae / workbuddy / sensenova / minimax / codearts)
 * @param label    展示名(设置页与日志)
 */
export function defineChannelRow(provider: string, label: string): ChannelRowDefinition {
  const serviceName = `asOneChannel${provider[0]!.toUpperCase()}${provider.slice(1)}`;

  /** 读 live 开关(任何异常回退启用 —— 配置 bug 不许拖垮行)。 */
  const readEnabled = (config: ChannelRowConfig): boolean => {
    try {
      return config.enabled.get();
    } catch {
      return true;
    }
  };

  /** 读 live 插件绑定(异常/空串 = 没绑定,走原生连接器)。 */
  const readPlugin = (config: ChannelRowConfig): string => {
    try {
      const v = config.plugin?.get?.();
      return typeof v === "string" ? v.trim() : "";
    } catch {
      return "";
    }
  };

  const apply = (ctx: Context, config: ChannelRowConfig): void => {
    // ① live 服务:enabled 是 getter,每次读都取当前 Volatile 值 —— 设置页
    //    拨动后下一个调度决策就生效,不需要重启 DSH。
    const service: AsOneChannelService = {
      provider,
      label,
      get enabled(): boolean {
        return readEnabled(config);
      },
      // 插件绑定：空串 = 未绑定（原生连接器驱动，默认路径）。
      get pluginProvider(): string {
        return readPlugin(config);
      },
    };
    ctx.provide(serviceName, service);

    // ② 登记 live 源给 core runtime(网关选路过滤的**唯一**依据)。
    const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
      | {
          runtime?: {
            setChannelLive?: (provider: string, live: unknown) => void;
          };
        }
      | undefined;
    core?.runtime?.setChannelLive?.(provider, service);

    // ③ 行卸载 = 该渠道关闭(2026-12-06 定案):注销 live 源,而不是留下一个
    //    悬空 getter 继续读已销毁行的 config(那样「关掉子组件」不会真关)。
    //    ⚠️ 2026-12-07 修正定案:卸载**不再**删模型目录 —— 目录按组件状态屏蔽
    //    (setup 的 maskedSnapshot,live 注销后重投影即摘掉该渠道目录;库行保留,
    //    渠道重开立刻恢复)。删库会让 DSH 正常退出也清空目录,重启后全得手动
    //    刷新,用户明确否掉了这条路。
    ctx.effect(
      () => () => {
        core?.runtime?.setChannelLive?.(provider, undefined);
      },
      `@bvbhu/as-one/channel-${provider}: live 注销`,
    );
  };

  return {
    name: `@bvbhu/as-one/channel-${provider}`,
    inject: ["asOneCore"],
    // schema 输出型 = ChannelRowConfig(enabled 是 Volatile 包装),无需桥接。
    Config: channelConfigSchema,
    apply,
  };
}
