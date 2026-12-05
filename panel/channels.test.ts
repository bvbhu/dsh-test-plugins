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

function setup(entries: CatalogEntry[], views: ModelView[]) {
  const ctx = {
    db: {
      setting: { get: () => null, set: () => undefined },
      provider: { get: () => undefined, update: () => undefined },
      credential: { list: () => [] },
      realModel: { list: () => [], get: () => undefined, update: () => undefined },
    },
    registry: {
      getProvider: () => ({ provider: "trae", protocol: "trae", baseUrl: BASE_URL }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    },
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
});
