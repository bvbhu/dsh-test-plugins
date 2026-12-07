/**
 * 渠道子组件行的工厂 —— 六个渠道行共享的装配逻辑（用户 m11109 定案：
 * Trae / WorkBuddy / SenseNova / MiniMax / Qoder / CodeArts 各自注册成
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
}

/** 六个渠道行共用的 schema(全字段 volatile;输出型 = ChannelRowConfig)。 */
const channelConfigSchema = z.object({
  enabled: z.boolean().default(true).volatile(),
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
 * @param provider provider 主键(trae / workbuddy / sensenova / minimax / qoder / codearts)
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

  const apply = (ctx: Context, config: ChannelRowConfig): void => {
    // ① live 服务:enabled 是 getter,每次读都取当前 Volatile 值 —— 设置页
    //    拨动后下一个调度决策就生效,不需要重启 DSH。
    const service: AsOneChannelService = {
      provider,
      label,
      get enabled(): boolean {
        return readEnabled(config);
      },
    };
    ctx.provide(serviceName, service);

    // ② 登记 live 源给 core runtime(网关选路过滤的**唯一**依据)。
    const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
      | {
          runtime?: {
            setChannelLive?: (provider: string, live: unknown) => void;
            purgeChannelCatalog?: (provider: string) => number;
          };
        }
      | undefined;
    core?.runtime?.setChannelLive?.(provider, service);

    // ③ 行卸载 = 该渠道关闭(2026-12-06 定案):注销 live 源,而不是留下一个
    //    悬空 getter 继续读已销毁行的 config(那样「关掉子组件」不会真关)。
    ctx.effect(
      () => () => {
        core?.runtime?.setChannelLive?.(provider, undefined);
        // 2026-12-07 用户定案:行卸载时同时清空该渠道的模型目录(real_model 该
        // provider 行,保留 provider 行与凭据 —— 重开子组件不用重填 CK)。apply
        // (装载/开)不自动联网刷新目录,目录空时面板会提示「目录为空,点刷新」。
        // purge 幂等(没有行返回 0 不抛);多实例共享库的代价见 setup.ts 的
        // purgeChannelCatalog 边界注释。
        core?.runtime?.purgeChannelCatalog?.(provider);
      },
      `@bvbhu/as-one/channel-${provider}: live 注销 + 目录清空`,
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
