/**
 * 真实模型视图的**渠道开关**口径（用户 2026-12-11 报「渠道子组件未开启，
 * 模型仍在列表中」）。
 *
 * 根因不是某一处忘了过滤，而是 `realModelMapOf` 合并两路数据时口径不一致：
 * - `registry.listRealModels()` 已被 `maskedSnapshot()` 摘掉关闭渠道的行；
 * - `db.realModel.list()` 无条件把**全部**行覆盖回来。
 *
 * 于是渠道关掉后：模型总览（`getDeployments`）仍列出该渠道的模型、逻辑模型
 * 档位仍解析得到、`/v1/models` 也还看得见 —— 而且 `live` 照算 `true`
 * （端点由 `registry.listAccounts()` 推导，账号本就不受渠道屏蔽）。
 *
 * 这份测试钉的是「两路同源」：关闭渠道的行连 overlay 都不参与。
 *
 * 放在 panel/ 是因为它测的就是面板数据层；夹具用内存库 + 真注册表投影，
 * 与 `modelcatalog.test.ts` 同一套（不发网络、不碰宿主）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import { snapshotFromDb } from "@as-one/core/src/db/registry-projection.js";
import { ProviderRegistry } from "@as-one/core/src/config/providers.js";

import { realModelMapOf } from "./modelview.js";

let db: AsOneDatabase;

beforeEach(() => {
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
});

/** 注册表 = 库的投影（与装配层同源，渠道屏蔽由 maskedSnapshot 负责）。 */
function registry(): ProviderRegistry {
  const { snapshot } = snapshotFromDb(db);
  return ProviderRegistry.fromSnapshot(snapshot, { filePath: "<test>" });
}

/** 登记一条真实模型（只写本测试关心的字段）。 */
function seedReal(provider: string, model: string): void {
  if (!db.provider.get(provider)) {
    db.provider.insert({ id: provider, protocol: "openai", base_url: "https://example.invalid/v1" });
  }
  db.realModel.set({
    provider,
    model,
    name: null,
    supports_vision: 0,
    max_input_tokens: 32768,
    max_output_tokens: 8192,
    hidden: 0,
    concurrency: 1,
    supported_reasoning_efforts: null,
    reasoning_allows_off: null,
  });
}

describe("realModelMapOf：关闭渠道的行不得出现（2026-12-11）", () => {
  it("不传 channelEnabled → 保持旧行为（db 行照常 overlay）", () => {
    seedReal("astudio", "dfmodel");
    const map = realModelMapOf(registry(), db);
    expect(map.has("astudio/dfmodel")).toBe(true);
  });

  it("channelEnabled 返回 false → 该渠道的模型从视图里消失", () => {
    seedReal("astudio", "dfmodel");
    seedReal("astudio", "gfmodel");
    seedReal("trae", "deepseek-v4.1-flash");

    // 模拟「astudio 子组件行未装载 / 开关关闭」：只有 astudio 被判为关闭。
    const map = realModelMapOf(registry(), db, undefined, (p) => p !== "astudio");

    expect(map.has("astudio/dfmodel")).toBe(false);
    expect(map.has("astudio/gfmodel")).toBe(false);
    // 其它渠道必须原样保留 —— 修法不能变成「一刀切全关」。
    expect(map.has("trae/deepseek-v4.1-flash")).toBe(true);
  });

  it("按 pid 查询时同样受渠道开关约束（渠道页/单模型视图同口径）", () => {
    seedReal("astudio", "dfmodel");
    const map = realModelMapOf(registry(), db, "astudio", () => false);
    expect(map.size).toBe(0);
  });

  it("渠道重新开启 → 模型立刻回来（不是删库，是可逆屏蔽）", () => {
    seedReal("astudio", "dfmodel");
    const closed = realModelMapOf(registry(), db, undefined, () => false);
    expect(closed.has("astudio/dfmodel")).toBe(false);
    const reopened = realModelMapOf(registry(), db, undefined, () => true);
    expect(reopened.has("astudio/dfmodel")).toBe(true);
    // 库行一直在（屏蔽不写库）。
    expect(db.realModel.get("astudio", "dfmodel")).not.toBeNull();
  });
});
