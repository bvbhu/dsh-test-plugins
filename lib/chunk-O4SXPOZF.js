// src/channel-row-factory.ts
import z from "@deepseek-ai/schemastery";
var channelConfigSchema = z.object({
  enabled: z.boolean().default(true).volatile()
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
  const apply = (ctx, config) => {
    const service = {
      provider,
      label,
      get enabled() {
        return readEnabled(config);
      }
    };
    ctx.provide(serviceName, service);
    const core = ctx.get("asOneCore");
    core?.runtime?.setChannelLive?.(provider, service);
    ctx.effect(
      () => () => {
        core?.runtime?.setChannelLive?.(provider, void 0);
        core?.runtime?.purgeChannelCatalog?.(provider);
      },
      `@bvbhu/as-one/channel-${provider}: live 注销 + 目录清空`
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
//# sourceMappingURL=chunk-O4SXPOZF.js.map
