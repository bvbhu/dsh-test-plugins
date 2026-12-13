// src/channel-row-factory.ts
import z from "@deepseek-ai/schemastery";
var channelConfigSchema = z.object({
  enabled: z.boolean().default(true).volatile(),
  plugin: z.string().default("").volatile()
});
function defineChannelRow(provider, label) {
  const serviceName = `asOneChannel${provider[0].toUpperCase()}${provider.slice(1)}`;
  const readEnabled = (config) => {
    try {
      return config.enabled.get();
    } catch {
      return true;
    }
  };
  const readPlugin = (config) => {
    try {
      const v = config.plugin?.get?.();
      return typeof v === "string" ? v.trim() : "";
    } catch {
      return "";
    }
  };
  const apply = (ctx, config) => {
    const service = {
      provider,
      label,
      get enabled() {
        return readEnabled(config);
      },
      // 插件绑定：空串 = 未绑定（原生连接器驱动，默认路径）。
      get pluginProvider() {
        return readPlugin(config);
      }
    };
    ctx.provide(serviceName, service);
    const core = ctx.get("asOneCore");
    core?.runtime?.setChannelLive?.(provider, service);
    ctx.effect(
      () => () => {
        core?.runtime?.setChannelLive?.(provider, void 0);
      },
      `@bvbhu/as-one/channel-${provider}: live 注销`
    );
  };
  return {
    name: `@bvbhu/as-one/channel-${provider}`,
    inject: ["asOneCore"],
    // schema 输出型 = ChannelRowConfig(enabled 是 Volatile 包装),无需桥接。
    Config: channelConfigSchema,
    apply
  };
}

export {
  defineChannelRow
};
//# sourceMappingURL=chunk-2LQREFX2.js.map
