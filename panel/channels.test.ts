/**
 * 渠道模型合并的 callable 真值回归（用户 2026-12-05 要求处理 trae 三个缺陷）。
 *
 * 背景：采集层 CatalogEntry.callable 表示「chat 端点认不认这个模型」。面板曾经
 * 硬编码 callable: true，把 trae 的 Kuka-T（远程目录里有、chat 端点不认）显示成
 * 可点，点下去打不通。这里只做纯数据装配测试，不发真实网络。
 */
import { describe, expect, it } from "vitest";
import type { CatalogEntry } from "@as-one/core/src/collector/catalog.js";
import type { ModelView } from "./modelview.js";
import type { PanelContext } from "./context.js";
import { createChannelsDomain } from "./channels.js";

const BASE_URL = "http://127.0.0.1:9";

function entry(model: string, callable: boolean): CatalogEntry {
  return {
    id: model,
    name: model,
    vision: false,
    context_window: null,
    max_output: null,
    rate: null,
    origin: "remote",
    callable,
  };
}

function modelView(model: string, callable?: boolean): ModelView {
  return {
    provider: "trae",
    model,
    name: model,
    hidden: false,
    supportsVision: false,
    maxInputTokens: null,
    maxOutputTokens: null,
    concurrency: null,
    registered: true,
    supportedReasoningEfforts: null,
    supportedReasoningEffortsRaw: null,
    reasoningAllowsOff: null,
    // 采集层/装配层可能附带；ModelView 自身不声明，用可选字段模拟。
    ...(callable === undefined ? {} : { callable }),
  } as ModelView;
}

function setup(entries: CatalogEntry[], views: ModelView[], channelEnabled: () => boolean = () => true) {
  const ctx = {
    db: {
      setting: { get: () => null, set: () => undefined },
      provider: { get: () => undefined, update: () => undefined },
      credential: { list: () => [] },
      realModel: { list: () => [], listByProvider: () => [], get: () => undefined, update: () => undefined },
    },
    registry: {
      getProvider: () => ({ provider: "trae", protocol: "trae", baseUrl: BASE_URL }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    },
    // 2026-12-07 屏蔽定案:渠道未装载/关闭 → mergedChannelModels 返回空(库行保留,
    // 重开即恢复)。ctx 上没有这个口(旧宿主/部分测试)时按启用处理,行为不变。
    isChannelEnabled: channelEnabled,
    secretPresence: new Map<string, boolean>(),
    vault: { list: async () => [] },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
  } as unknown as PanelContext;
  const domain = createChannelsDomain(ctx, {
    realModelMap: () => new Map(views.map((v) => [`trae/${v.model}`, v])),
    modelViewOf: () => undefined,
    stripMemberFromLogicalModels: () => 0,
  });
  domain.mergeCatalog("trae", entries, BASE_URL, "trae");
  return { domain, ctx };
}

describe("mergedChannelModels:callable 取采集层真值", () => {
  it("上游目录 callable=false（Kuka-T）→ 合并行 callable=false", () => {
    const { domain } = setup([entry("Kuka-T", false)], []);
    const row = domain.mergedChannelModels("trae").find((m) => m.name === "Kuka-T");
    expect(row).toBeDefined();
    expect(row!.callable).toBe(false);
  });

  it("上游目录 callable=true → 合并行 callable=true", () => {
    const { domain } = setup([entry("K2", true)], []);
    const row = domain.mergedChannelModels("trae").find((m) => m.name === "K2");
    expect(row).toBeDefined();
    expect(row!.callable).toBe(true);
  });

  it("已登记但上游未列出：ModelView.callable=false → 合并行 callable=false", () => {
    const { domain } = setup([], [modelView("Kuka-T", false)]);
    const row = domain.mergedChannelModels("trae").find((m) => m.name === "Kuka-T");
    expect(row).toBeDefined();
    expect(row!.callable).toBe(false);
  });

  it("已登记但上游未列出：callable 缺失 → 回落 true", () => {
    const { domain } = setup([], [modelView("K2")]);
    const row = domain.mergedChannelModels("trae").find((m) => m.name === "K2");
    expect(row).toBeDefined();
    expect(row!.callable).toBe(true);
  });

  // 2026-12-07 屏蔽定案:渠道未装载/关闭时 mergedChannelModels 返回空 —— 库行保留,
  // 子组件重新打开(setChannelLive 恢复)后重投影即恢复,不需要刷新页面。
  it("渠道关闭 → mergedChannelModels 返回空(按组件状态屏蔽,库行保留)", () => {
    const { domain } = setup([entry("K2", true)], [modelView("K2")], () => false);
    expect(domain.mergedChannelModels("trae")).toEqual([]);
  });

  // 2026-12-07 修正定案:ctx.isChannelEnabled=true(从未装过行的 provider 恒启用,
  // 或渠道开着)→ 面板照常显示模型 —— codearts 误屏蔽故障的面板侧回归点。
  it("ctx.isChannelEnabled=true → 模型照常显示(未受管辖/开启)", () => {
    const { domain } = setup([entry("K2", true)], [modelView("K2")], () => true);
    // 目录里的 K2 与已登记的 K2 合并去重 → 1 行,callable 取采集层真值。
    expect(domain.mergedChannelModels("trae")).toHaveLength(1);
    expect(domain.mergedChannelModels("trae")[0]!.callable).toBe(true);
  });
});
