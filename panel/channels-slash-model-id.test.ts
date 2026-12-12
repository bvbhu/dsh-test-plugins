/**
 * 渠道模型 id 含斜杠的拆分口径回归(2026-12-13)。
 *
 * 缺陷:AStudio(2026-12-12 接入)的上游 slug 自带斜杠(`zhipu/glm-5.3` /
 * `zhipu/glm-5.3-flash`),目录层拼出的完整 id 是 `${pid}/${model}` →
 * `astudio/zhipu/glm-5.3`(**两个**斜杠)。而后端 setChannelModels /
 * setChannelModel / checkModel 与前端 bare() 原先用 `lastIndexOf("/")` 拆 id,
 * 把模型名里的斜杠当成了 provider 分隔符:
 *   - owner 被拆成 `astudio/zhipu` ≠ `astudio` → 整行 continue **静默丢弃**,
 *     用户勾选保存后模型根本进不了库,且无任何报错;
 *   - `checkModel` 拿裸名 `glm-5.3` 去查 → 误报「未登记的模型」;
 *   - 前端表格「模型」列显示 `glm-5.3`,丢掉 `zhipu/` 前缀。
 *
 * 正确口径:按**第一个** `/` 切 —— 与 `core/config/providers.ts` 的
 * `splitModelId`(「按**第一个** `/` 切(模型名可含斜杠)」)一致:provider 名
 * 本身不含斜杠,第一个斜杠唯一确定 provider 边界;裸模型名允许含斜杠。
 *
 * 测试纪律:临时目录建真实库(mkdtempSync + node:sqlite)、dummy secret、
 * 零真实网络(上游目录/额度/账号全部 mock,`accountsWithKey` 只回内存假行)。
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProviderRegistry } from "@as-one/core/src/config/providers.js";
import { openDatabase } from "@as-one/core/src/db/database.js";
import type { AsOneDatabase } from "@as-one/core/src/db/database.js";
import { realModelMapOf } from "./modelview.js";
import { createChannelsMethods } from "./channels-methods.js";
import type { ChannelsMethodsDeps } from "./channels-methods.js";
import type { PanelContext } from "./context.js";
// 前端两页的 bare() 是纯函数,导出仅为单测(组件本身不在这里渲染)。
import { bare as channelPageBare } from "../panel-ui/pages/models/ChannelPage.js";
import { bare as senseNovaPageBare } from "../panel-ui/pages/models/SenseNovaPage.js";

const temps: string[] = [];

/** 造齐全部闭包依赖;被测三方法只用 modelViewOf / accountsWithKey /
 * stripMemberFromLogicalModels / catalogRows,其余是占位 mock(不会被调到)。 */
function makeDeps(db: AsOneDatabase, registry: ProviderRegistry): ChannelsMethodsDeps {
  const deps: Record<string, unknown> = {
    chQuotaCache: new Map(),
    // checkModel 的「已登记」判定:走真实库投影(注册表为空,db 行即真值),
    // 键就是 `${provider}/${model}`,与生产同一条 realModelMapOf 路径。
    realModelMap: () => new Map(),
    modelViewOf: (provider: string, model: string) =>
      realModelMapOf(registry, db).get(`${provider}/${model}`),
    stripMemberFromLogicalModels: vi.fn(() => 0),
    // dummy secret:有密钥的假账号,checkModel 只读这份内存视图,零真实网络。
    accountsWithKey: vi.fn(async () => [
      { credentialRef: "astudio/dummy-user", username: "dummy-user", hasKey: true, keyFp: "fp-dummy" },
    ]),
    autoAdoptTrae: vi.fn(async () => ""),
    catalogCooldownStateOf: vi.fn(() => ({})),
    catalogFetchedAt: new Map(),
    catalogRows: new Map(),
    chAwaitCatalog: vi.fn(async () => ({ entries: [], source: "api", warnings: [] })),
    chAwaitQuota: vi.fn(async () => null),
    chCreditsOf: vi.fn(() => ({})),
    chMaybeFetchQuota: vi.fn(() => undefined),
    channelAccountsOf: vi.fn(async () => []),
    checkinAccountsOf: vi.fn(async () => []),
    checkinBaseOf: vi.fn(() => null),
    checkinClaimOne: vi.fn(async () => ({})),
    doRefreshRun: vi.fn(async () => ({})),
    getClientPathsImpl: vi.fn(async () => ({})),
    mergeCatalog: vi.fn(() => 0),
    mergedChannelModels: vi.fn(() => []),
    modelsSourceOf: vi.fn(() => ""),
    probeClientPath: vi.fn(async () => ({})),
    probeProviderModels: vi.fn(async () => ({})),
    rawStrOf: vi.fn(() => null),
    refreshAccountsOf: vi.fn(async () => []),
    refreshInFlight: new Map(),
    refreshLedger: new Map(),
    refreshRowBase: vi.fn(() => ({})),
    safeExists: vi.fn(() => false),
    serializeReasoningEfforts: vi.fn(() => null),
  };
  return deps as unknown as ChannelsMethodsDeps;
}

/** 临时目录 + 真实 node:sqlite 库(真实 upsert/删除语义,不碰用户数据)。 */
async function makeSetup(): Promise<{
  methods: ReturnType<typeof createChannelsMethods>;
  db: AsOneDatabase;
}> {
  const dir = mkdtempSync(join(tmpdir(), "as-one-slash-model-id-"));
  temps.push(dir);
  const db = openDatabase(join(dir, "as-one.db"));
  // real_model.provider 有外键(REFERENCES provider(id)),先播种本文件用到的
  // 渠道行 —— 只给 id,其余列走库默认(protocol 默认 'openai'),本测试不读它们。
  db.provider.insert({ id: "astudio" });
  db.provider.insert({ id: "sensenova" });
  // providers.json 不存在 → 空注册表(既有行为:首次安装不算错误)。
  const registry = await ProviderRegistry.load(join(dir, "providers.json"));
  const ctx = {
    db,
    registry,
    scheduler: { invalidate: vi.fn() },
    syncRegistry: vi.fn(),
  } as unknown as PanelContext;
  return { methods: createChannelsMethods(ctx, makeDeps(db, registry)), db };
}

afterEach(() => {
  // 临时目录由 OS 回收;只清空句柄列表,避免测试间互相污染(与仓库既有测试同款)。
  temps.length = 0;
});

describe("渠道模型 id 含斜杠(按第一个 / 切,对齐 core 的 splitModelId)", () => {
  it("setChannelModels:astudio/zhipu/glm-5.3(两个斜杠)不再被静默丢弃,整批落库", async () => {
    const { methods, db } = await makeSetup();
    const res = await methods.setChannelModels("astudio", [
      { id: "astudio/zhipu/glm-5.3", name: "GLM 5.3", vision: true },
      { id: "astudio/zhipu/glm-5.3-flash", name: "GLM 5.3 Flash", vision: false },
    ]);
    // 原缺陷:owner 被拆成 `astudio/zhipu` ≠ `astudio` → 整行 continue,
    // count 0、库里没有、无任何报错。
    expect(res.ok).toBe(true);
    expect(res.count).toBe(2);
    expect(res.changed).toEqual(["astudio/zhipu/glm-5.3", "astudio/zhipu/glm-5.3-flash"]);
    // 裸名必须带着 zhipu/ 前缀登记,不能落成丢前缀的 glm-5.3。
    expect(db.realModel.get("astudio", "zhipu/glm-5.3")?.name).toBe("GLM 5.3");
    expect(db.realModel.get("astudio", "zhipu/glm-5.3-flash")?.name).toBe("GLM 5.3 Flash");
    expect(db.realModel.get("astudio", "glm-5.3")).toBeUndefined();
    expect(db.realModel.get("astudio", "zhipu")?.model).toBeUndefined();
  });

  it("setChannelModels:整批替换(清单外 = 删行)对带斜杠裸名成立", async () => {
    const { methods, db } = await makeSetup();
    await methods.setChannelModels("astudio", [
      { id: "astudio/zhipu/glm-5.3" },
      { id: "astudio/zhipu/glm-5.3-flash" },
    ]);
    // 只保留 glm-5.3 → flash 行要被删;且按完整裸名对账,不因前缀共享误伤。
    const res = await methods.setChannelModels("astudio", [{ id: "astudio/zhipu/glm-5.3" }]);
    expect(res.ok).toBe(true);
    expect(res.count).toBe(1);
    expect(res.message).toContain("删除 1 个");
    expect(db.realModel.get("astudio", "zhipu/glm-5.3")).toBeDefined();
    expect(db.realModel.get("astudio", "zhipu/glm-5.3-flash")).toBeUndefined();
  });

  it("setChannelModel:单行登记 / 取消登记带斜杠 id", async () => {
    const { methods, db } = await makeSetup();
    const res = await methods.setChannelModel("astudio", {
      id: "astudio/zhipu/glm-5.3",
      name: "GLM 5.3",
      exposed: true,
    });
    expect(res.ok).toBe(true);
    expect(res.message).toContain("已登记 astudio/zhipu/glm-5.3");
    expect(db.realModel.get("astudio", "zhipu/glm-5.3")?.model).toBe("zhipu/glm-5.3");

    const del = await methods.setChannelModel("astudio", {
      id: "astudio/zhipu/glm-5.3",
      exposed: false,
    });
    expect(del.ok).toBe(true);
    expect(del.message).toContain("已取消登记 astudio/zhipu/glm-5.3");
    expect(db.realModel.get("astudio", "zhipu/glm-5.3")).toBeUndefined();
  });

  it("checkModel:带斜杠 id 不再误报「未登记」;真没登记的才报", async () => {
    const { methods } = await makeSetup();
    await methods.setChannelModel("astudio", { id: "astudio/zhipu/glm-5.3", exposed: true });
    const ok = await methods.checkModel("astudio", "astudio/zhipu/glm-5.3");
    expect(ok.ok).toBe(true);
    expect(ok.message).toContain("astudio/zhipu/glm-5.3");
    expect(ok.message).not.toContain("未登记");
    // 真没登记的:报错文案里的裸名保留 zhipu/ 前缀 —— 拆对了才会这么拼;
    // 旧实现(lastIndexOf)会拼成 `未登记的模型:astudio/glm-9-absent`。
    const miss = await methods.checkModel("astudio", "astudio/zhipu/glm-9-absent");
    expect(miss.ok).toBe(false);
    expect(miss.message).toBe("未登记的模型:astudio/zhipu/glm-9-absent");
  });

  it("回归:普通 id(sensenova/deepseek-v4-flash)行为不变;无斜杠裸名仍归目标渠道", async () => {
    const { methods, db } = await makeSetup();
    const res = await methods.setChannelModels("sensenova", [
      { id: "sensenova/deepseek-v4-flash", name: "DeepSeek V4 Flash" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.count).toBe(1);
    expect(res.changed).toEqual(["sensenova/deepseek-v4-flash"]);
    expect(db.realModel.get("sensenova", "deepseek-v4-flash")?.name).toBe("DeepSeek V4 Flash");

    // 提交体只给裸名(无斜杠)→ 落到目标渠道,既有 fallback 行为不变。
    const bareRes = await methods.setChannelModels("sensenova", [
      { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
    ]);
    expect(bareRes.ok).toBe(true);
    expect(bareRes.count).toBe(1);
    expect(db.realModel.get("sensenova", "deepseek-v4-flash")).toBeDefined();
  });

  it("回归:别家的行仍静默忽略(不报错、不落库)", async () => {
    const { methods, db } = await makeSetup();
    const res = await methods.setChannelModels("sensenova", [
      { id: "workbuddy/glm-5.3-flash", name: "别人家的" },
    ]);
    expect(res.ok).toBe(true);
    expect(res.count).toBe(0);
    expect(db.realModel.get("workbuddy", "glm-5.3-flash")).toBeUndefined();
    expect(db.realModel.get("sensenova", "glm-5.3-flash")).toBeUndefined();
  });
});

describe("前端 bare():完整 id → 裸名(表格行键 + 「模型」列显示)", () => {
  it("ChannelPage:按第一个 / 切,保留 zhipu/ 前缀", () => {
    expect(channelPageBare("astudio/zhipu/glm-5.3")).toBe("zhipu/glm-5.3");
    expect(channelPageBare("astudio/zhipu/glm-5.3-flash")).toBe("zhipu/glm-5.3-flash");
    // 普通 id 与无斜杠 id 行为不变。
    expect(channelPageBare("workbuddy/glm-5.3-flash")).toBe("glm-5.3-flash");
    expect(channelPageBare("sensenova/deepseek-v4-flash")).toBe("deepseek-v4-flash");
    expect(channelPageBare("glm-5.3")).toBe("glm-5.3");
  });

  it("SenseNovaPage:同口径(其模型名不含斜杠,结果与旧实现一致)", () => {
    expect(senseNovaPageBare("sensenova/deepseek-v4-flash")).toBe("deepseek-v4-flash");
    expect(senseNovaPageBare("SenseSense-Pro")).toBe("SenseSense-Pro");
  });
});
