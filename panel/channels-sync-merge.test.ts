/**
 * 目录刷新合并/删除的回归（用户 2026-12-16 定案）。
 *
 * 口径：
 * 1. 成功拿到**非空**目录时，已登记但不在目录里的模型一律删除（含 hidden、被逻辑
 *    模型引用的行），删前摘除逻辑模型成员；新模型默认不勾选（不写 real_model）。
 * 2. 空 entries 绝不删（某轮目录为空就把整页勾选清光是灾难）。
 * 3. 插件目录与原生目录要合并后再 diff —— 一路无能力回落原生时不能各删各的。
 *
 * 纪律：零真实网络、临时目录建库、dummy 凭据、base_url 用 http://127.0.0.1:9。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CatalogEntry } from "@as-one/core/src/collector/catalog.js";
import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import { QuotaHub } from "@as-one/core/src/datahub/quota.js";
import { NO_CATALOG_CAPABILITY } from "@as-one/core/src/plugin-protocol/login.js";
import type { PanelContext } from "./context.js";
import { createChannelsSyncDomain } from "./channels-sync.js";

const BASE_URL = "http://127.0.0.1:9";

function entry(id: string, extra: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id,
    name: id,
    vision: false,
    context_window: null,
    max_output: null,
    rate: null,
    origin: "remote",
    callable: true,
    ...extra,
  };
}

function seedRealModel(db: AsOneDatabase, provider: string, model: string, extra: Record<string, unknown> = {}): void {
  db.realModel.set({
    provider,
    model,
    name: model,
    supports_vision: 0,
    max_input_tokens: null,
    max_output_tokens: null,
    hidden: 0,
    concurrency: 1,
    ...extra,
  });
}

let dir: string;
let db: AsOneDatabase;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "as-one-sync-merge-"));
  db = openDatabase(join(dir, "as-one.db"));
  // real_model.provider 有外键指向 provider 表，先建 provider 行再塞真实模型。
  for (const id of ["third-party", "codearts", "trae", "other", "workrally"]) {
    db.provider.insert({ id, protocol: id === "third-party" ? "plugin" : id, base_url: BASE_URL, env_prefix: null });
  }
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function makeCtx(options: { pluginProvider?: string; pluginModels?: (p: string) => Promise<unknown> } = {}): {
  ctx: PanelContext;
  stripped: string[];
  invalidated: { count: number };
  synced: { count: number };
} {
  const stripped: string[] = [];
  const invalidated = { count: 0 };
  const synced = { count: 0 };
  const ctx = {
    db,
    registry: {
      getProvider: () => ({ provider: "third-party", protocol: "plugin", baseUrl: BASE_URL }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    },
    vault: {
      get: async (pid: string, username: string) => {
        const row = db.credential.get(pid, username);
        return row === undefined
          ? null
          : {
              provider: row.provider,
              username: row.username,
              secret: row.secret ?? "",
              refresh_secret: null,
              expires_at: null,
              raw: JSON.parse(row.raw_json ?? "{}") as Record<string, unknown>,
            };
      },
      list: async () => [],
      secret: async () => null,
    },
    scheduler: { invalidate: () => { invalidated.count += 1; } },
    syncRegistry: () => { synced.count += 1; },
    secretPresence: new Map<string, boolean>(),
    ...(options.pluginProvider
      ? {
          pluginChannelOf: (pid: string) =>
            options.pluginProvider !== undefined
              ? { pluginProvider: options.pluginProvider, vendor: options.pluginProvider }
              : undefined,
        }
      : {}),
    ...(options.pluginModels
      ? {
          pluginAuth: {
            pluginModels: options.pluginModels,
          },
        }
      : {}),
  } as unknown as PanelContext;
  return { ctx, stripped, invalidated, synced };
}

function makeSync(ctx: PanelContext, stripped: string[]) {
  return createChannelsSyncDomain(ctx, {
    chQuotaCache: new QuotaHub(),
    chQuotaGate: new Map<string, number>(),
    chQuotaInflight: new Map(),
    stripMemberFromLogicalModels: (id: string) => {
      stripped.push(id);
      return 1;
    },
  });
}

describe("mergeCatalog：非空目录删除消失旧模型", () => {
  it("消失的已登记行被删（含 hidden/被引用），先摘逻辑模型成员再删行；新模型不 INSERT", () => {
    const { ctx, stripped, invalidated, synced } = makeCtx();
    const sync = makeSync(ctx, stripped);
    seedRealModel(db, "third-party", "keep");
    seedRealModel(db, "third-party", "gone", { hidden: 1 });
    seedRealModel(db, "other", "untouched");

    const written = sync.mergeCatalog(
      "third-party",
      [entry("keep", { vision: true, context_window: 1000 }), entry("fresh")],
      BASE_URL,
      "plugin",
    );

    expect(written).toBe(2);
    expect(db.realModel.get("third-party", "keep")).toBeDefined();
    expect(db.realModel.get("third-party", "gone")).toBeUndefined();
    expect(db.realModel.get("third-party", "fresh")).toBeUndefined(); // 新模型默认不勾选
    expect(db.realModel.get("other", "untouched")).toBeDefined(); // 不动别家
    expect(stripped).toEqual(["third-party/gone"]); // hidden 行也摘成员
    expect(invalidated.count).toBe(1);
    expect(synced.count).toBe(1);
    // 内存候选态：新模型进 catalogRows，消失行从候选里也删掉。
    expect([...sync.catalogRowsOf("third-party").keys()].sort()).toEqual(["fresh", "keep"]);
    // 已登记行能力补空：keep 的上游 vision/context 只补 null 字段，不改用户值。
    expect(db.realModel.get("third-party", "keep")?.supports_vision).toBe(1);
    expect(db.realModel.get("third-party", "keep")?.max_input_tokens).toBe(1000);
  });

  it("空 entries 一个都不删（保底：空结果 ≠ 清空）", () => {
    const { ctx, stripped } = makeCtx();
    const sync = makeSync(ctx, stripped);
    seedRealModel(db, "third-party", "keep");

    expect(sync.mergeCatalog("third-party", [], BASE_URL, "plugin")).toBe(0);
    expect(db.realModel.get("third-party", "keep")).toBeDefined();
    expect(stripped).toEqual([]);
  });
});

describe("插件回落原生：两路合并后再 diff", () => {
  it("插件无目录能力 ⇒ 原生结果单独入库，原生独有的已登记行不被误删", async () => {
    const { ctx, stripped } = makeCtx({
      pluginProvider: "codearts",
      pluginModels: async () => ({ ok: false, error: NO_CATALOG_CAPABILITY }),
    });
    // vault 在 makeCtx 里没有 secret → 先补一个 dummy 行让原生目录探针能跑。
    db.credential.insert({
      provider: "codearts",
      username: "u",
      secret: "sk-dummy",
      raw_json: JSON.stringify({ accessKey: "AKTEST", secretKey: "SKTEST", domainId: "bv_bhu" }),
    });
    const upstream = { builtinModels: [{ model_id: "native-1", model_name: "native-1", enable: true, display_enabled: true }] };
    const fetchFn = (async () => new Response(JSON.stringify(upstream), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchFn);

    const sync = makeSync(ctx, stripped);
    seedRealModel(db, "codearts", "native-1");
    seedRealModel(db, "codearts", "stale");
    // 插件无能力签名 → 回落原生；这里只验证原生结果被正确合并进 diff。
    const result = await sync.chCatalogFetch("codearts", "u");
    expect(result.entries.map((e) => e.id)).toEqual(["native-1"]);
    // 合并后再 diff：合并集只有 native-1，stale 应被删。
    sync.mergeCatalog("codearts", result.entries, BASE_URL, "codearts");
    expect(db.realModel.get("codearts", "native-1")).toBeDefined();
    expect(db.realModel.get("codearts", "stale")).toBeUndefined();
    expect(stripped).toEqual(["codearts/stale"]);
  });

  it("插件 + 原生两路结果合并（同 id 插件覆盖原生），diff 用合并集", () => {
    const { ctx, stripped } = makeCtx();
    const sync = makeSync(ctx, stripped);
    seedRealModel(db, "trae", "from-native");
    seedRealModel(db, "trae", "from-plugin");
    seedRealModel(db, "trae", "gone");

    // 模拟两路各自拉到的 entries（chCatalogFetch 内部合并，这里直接给 mergeCatalog 合并集）。
    const merged = [entry("from-native"), entry("from-plugin")];
    sync.mergeCatalog("trae", merged, BASE_URL, "trae");

    expect(db.realModel.get("trae", "from-native")).toBeDefined();
    expect(db.realModel.get("trae", "from-plugin")).toBeDefined();
    expect(db.realModel.get("trae", "gone")).toBeUndefined();
    expect(stripped).toEqual(["trae/gone"]);
  });
});

describe("pluginCatalogResultOf：workrally 随机串 id 过滤（用户规则 2）", () => {
  function workrallySync(models: string[]) {
    const { ctx } = makeCtx({
      pluginProvider: "workrally",
      pluginModels: async () => ({ ok: true, models }),
    });
    return makeSync(ctx, []);
  }

  it("示例中的 10 位字母数字噪音 id 被过滤", async () => {
    const sync = workrallySync([
      "rag68r2kle",
      "gg2ngp6g6e",
      "hq3qxm7a96",
      "hur68xij1s",
      "glm-4.7",
    ]);

    const result = await sync.chCatalogFetch("workrally", "");
    expect(result.entries.map((e) => e.id)).toEqual(["glm-4.7"]);
  });

  it("带 provider/ 前缀的噪音按裸名过滤；正常 id 保留", async () => {
    const sync = workrallySync(["workrally/rag68r2kle", "workrally/qwen3-next", "QWEN3ABC12"]);

    const result = await sync.chCatalogFetch("workrally", "");
    // QWEN3ABC12 是 10 位纯字母数字（大小写不敏感）⇒ 同样按随机串过滤。
    expect(result.entries.map((e) => e.id)).toEqual(["workrally/qwen3-next"]);
  });

  it("非 workrally 渠道的纯字母数字 id 不过滤（防误伤）", async () => {
    const { ctx } = makeCtx({
      pluginProvider: "third-party",
      pluginModels: async () => ({ ok: true, models: ["rag68r2kle", "qwen3"] }),
    });

    const result = await makeSync(ctx, []).chCatalogFetch("third-party", "");
    expect(result.entries.map((e) => e.id)).toEqual(["rag68r2kle", "qwen3"]);
  });

  it("过滤后 entries 为空 ⇒ source=empty，mergeCatalog 不会删已登记模型", async () => {
    const { ctx, stripped } = makeCtx({
      pluginProvider: "workrally",
      pluginModels: async () => ({
        ok: true,
        models: ["rag68r2kle", "gg2ngp6g6e"],
      }),
    });
    seedRealModel(db, "workrally", "already-registered");
    const sync = makeSync(ctx, stripped);

    const result = await sync.chCatalogFetch("workrally", "");
    expect(result.source).toBe("empty");
    expect(result.entries).toEqual([]);

    sync.mergeCatalog("workrally", result.entries, BASE_URL, "plugin");
    expect(db.realModel.get("workrally", "already-registered")).toBeDefined();
    expect(stripped).toEqual([]);
  });
});
