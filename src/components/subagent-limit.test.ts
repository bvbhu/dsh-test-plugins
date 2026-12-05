/**
 * subagent-limit 单测。
 *
 * 2026-11 用户定案改了语义：「子代理并发限制的设置项整体移除，只按模型的并发
 * 限制限制子代理（逻辑模型的并发取所有成员模型的并发之和）」 —— 所以
 * `capFor` / `readConfig` / `SUBAGENT_LIMIT_DEFAULTS` 都已退役，
 * 容量由 `SubagentCapOf` 回调给出。这里覆盖模型解析与错误构造。
 */
import { describe, it, expect } from "vitest";
import {
  applyDefaultModel,
  applyModelMapFromParent,
  applySubagentLimit,
  fallbackModelOf,
  limitError,
  resolveModel,
} from "./subagent-limit.js";

function execWith(args: unknown, parent?: unknown) {
  return {
    arguments: args,
    agent: parent === undefined ? undefined : { model: { current: () => parent } },
  };
}

/** 深冻结：模拟宿主 `deepFreeze(snapshotJsonValue(args))` 的实际入参形态。 */
function deepFrozen<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value as Record<string, unknown>)) deepFrozen(child);
    Object.freeze(value);
  }
  return value;
}

describe("resolveModel", () => {
  it("参数 provider/model 优先", () => {
    const r = resolveModel(execWith({ provider: "as-one", model: "glm-flash" }, { provider: "as-one", model: "auto" }));
    expect(r).toMatchObject({ provider: "as-one", model: "glm-flash", source: "arguments" });
  });
  it("无参数时取父会话模型", () => {
    const r = resolveModel(execWith({}, { provider: "as-one", model: "auto" }));
    expect(r).toMatchObject({ provider: "as-one", model: "auto", source: "agent.model" });
  });
  it("只给 model 时 provider 为空", () => {
    const r = resolveModel(execWith({ model: "hy4free" }));
    expect(r).toMatchObject({ provider: undefined, model: "hy4free" });
  });
  it("都没有时兜底", () => {
    const r = resolveModel(execWith({}));
    expect(r.source).toBe("fallback");
  });
  it("current() 抛错不崩", () => {
    const r = resolveModel({
      arguments: {},
      agent: {
        model: {
          current: () => {
            throw new Error("x");
          },
        },
      },
    });
    expect(r.source).toBe("fallback");
  });
});

describe("applyDefaultModel", () => {
  const settings = (table: Record<string, string>) => (key: string) => table[key] ?? null;
  const resolveLogical = (name: string) =>
    name === "deepseek-flash" ? { provider: "trae", model: "deepseek-v4.1-flash" } : null;

  it("调用方显式指定模型时绝不覆盖", () => {
    const exec = execWith({ provider: "as-one", model: "auto" });
    expect(applyDefaultModel(exec, { getSetting: settings({ "subagent.default_model": "deepseek-flash" }), resolveLogical })).toBeNull();
    expect((exec.arguments as { model?: string }).model).toBe("auto");
  });

  it("没有显式模型时注入逻辑模型解析出的真实模型", () => {
    const exec = execWith({});
    const r = applyDefaultModel(exec, { getSetting: settings({ "subagent.default_model": "deepseek-flash" }), resolveLogical });
    expect(r).toEqual({
      provider: "trae",
      model: "deepseek-v4.1-flash",
      source: "default",
      // `deepseek-flash` 也是裸逻辑名 → 容量按 `as-one/deepseek-flash` 算。
      capacityRef: { provider: "as-one", model: "deepseek-flash" },
    });
    expect(exec.arguments).toMatchObject({ provider: "trae", model: "deepseek-v4.1-flash" });
  });

  it("逻辑模型没有成员时保持原样", () => {
    const exec = execWith({});
    expect(applyDefaultModel(exec, { getSetting: settings({ "subagent.default_model": "missing" }), resolveLogical })).toBeNull();
    expect(exec.arguments).toEqual({});
  });

  it("直接写 provider/model 时不再走逻辑解析", () => {
    const exec = execWith({});
    const r = applyDefaultModel(exec, { getSetting: settings({ "subagent.default_model": "opencsg/deepseek-v4.1-flash-1017" }) });
    expect(r).toEqual({ provider: "opencsg", model: "deepseek-v4.1-flash-1017", source: "default" });
  });
});

describe("冻结参数（宿主真实形态）不得抛 Cannot add property", () => {
  // 2026-12-03 事故回归：DSH 在 `packages/core/tools/src/pipeline.ts:158` 用
  // `deepFreeze(detached)` 冻结工具参数，中间件拿到的 `exec.arguments` 不可扩展。
  // 原实现 `args.provider = ...` 直接改原对象，在 ESM(strict) 下恒定抛
  // `Cannot add property provider, object is not extensible` —— 即使调用方根本没传模型。
  // 这两组用例必须用冻结对象造入参，可变对象永远抓不到该缺陷。

  const settings = (table: Record<string, string>) => (key: string) => table[key] ?? null;
  const resolveLogical = (name: string) =>
    name === "auto" ? { provider: "trae", model: "deepseek-v4.1-flash" } : null;

  it("映射命中：冻结参数不抛错，且回写成含 provider/model 的新对象", () => {
    const frozen = deepFrozen({ prompt: "x" });
    const exec = execWith(frozen, { provider: "mock", model: "deepseek-flash" });
    const r = applyModelMapFromParent(exec, {
      getSetting: settings({ "subagent.model_map": '[{"from":"deepseek-flash","to":"auto"}]' }),
      resolveLogical,
    });
    expect(r).toEqual({
      provider: "trae",
      model: "deepseek-v4.1-flash",
      source: "parent-map",
      // 逻辑名 `auto` → 真实路由用于注入，但容量口径保留逻辑名（成员之和）。
      capacityRef: { provider: "as-one", model: "auto" },
    });
    // 回写：必须是新对象，工具实体读的正是 exec.arguments（pipeline.ts:280）。
    expect(exec.arguments).not.toBe(frozen);
    expect(exec.arguments).toMatchObject({
      prompt: "x",
      provider: "trae",
      model: "deepseek-v4.1-flash",
    });
    // 原冻结对象保持不可变、未被污染。
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(frozen).not.toHaveProperty("provider");
  });

  it("default_model 命中：冻结参数不抛错，静默空参数也不抛错", () => {
    const frozen = deepFrozen({});
    const exec = execWith(frozen);
    const r = applyDefaultModel(exec, {
      getSetting: settings({ "subagent.default_model": "auto" }),
      resolveLogical,
    });
    expect(r).toEqual({
      provider: "trae",
      model: "deepseek-v4.1-flash",
      source: "default",
      // `default_model` 是裸逻辑名 → 容量按 `as-one/auto` 算（成员之和）。
      capacityRef: { provider: "as-one", model: "auto" },
    });
    expect(exec.arguments).not.toBe(frozen);
    expect(exec.arguments).toMatchObject({ provider: "trae", model: "deepseek-v4.1-flash" });
    expect(frozen).not.toHaveProperty("provider");
  });

  it("两者都不命中：完全不写，冻结对象原样保留", () => {
    const frozen = deepFrozen({ prompt: "x" });
    const exec = execWith(frozen, { provider: "mock", model: "no-such-model" });
    expect(applyModelMapFromParent(exec, {
      getSetting: settings({ "subagent.model_map": "[]" }),
      resolveLogical,
    })).toBeNull();
    expect(applyDefaultModel(exec, {
      getSetting: settings({ "subagent.default_model": "" }),
      resolveLogical,
    })).toBeNull();
    // 未命中时不得替换引用，避免无谓的对象复制。
    expect(exec.arguments).toBe(frozen);
  });
});

describe("fallbackModelOf", () => {
  it("读 subagent.fallback_model，空值不兜底", () => {
    expect(fallbackModelOf((k) => (k === "subagent.fallback_model" ? "free" : null))).toBe("free");
    expect(fallbackModelOf((k) => (k === "subagent.fallback_model" ? "  " : null))).toBeUndefined();
    expect(fallbackModelOf(undefined)).toBeUndefined();
  });
});

describe("limitError 不可重试", () => {
  it("code 是 ABORTED，message 含上限信息", () => {
    const err = limitError({ provider: "as-one", model: "auto", source: "arguments" }, 2, 2);
    expect(err.code).toBe("ABORTED");
    expect(err.name).toBe("AbortedError");
    expect(err.message).toContain("as-one/auto");
    expect(err.message).toContain("2/2");
  });
});

describe("创建期只解析不回写（用户 m22777 定案）", () => {
  // 为什么必须经 `applySubagentLimit` 断言：上面那些用例直接调导出函数（默认
  // `inject = true`），改的是 `handler` 里传 `false` 之后的行为 —— 不经 handler
  // 的用例永远抓不到回写，改动前会「恰好通过」。
  //
  // 背景：宿主 `assertAllowedModelSelection()`（`dsh-tool-subagent/src/model-selection.ts:136-150`）
  // 在没有 per-session policy 时只放行父会话那条精确路由，as-one 一旦把
  // provider/model 写进 `exec.arguments` 就会被拒：
  //   child LLM route "mrouter/deepseek-v4-1-flash" is not allowed for this Session
  // 所以创建期只解析目标（供并发容量口径用），真正换模型交给
  // `src/subagent-model-api.ts` 在 `agent/created` 里写 `model/selection`。

  const settings = (table: Record<string, string>) => (key: string) => table[key] ?? null;
  const resolveLogical = (name: string) =>
    name === "auto" ? { provider: "trae", model: "deepseek-v4.1-flash" } : null;

  /** 造一个最小 host：只收 `tools/execute` 监听器，返回按序调用它的口子。 */
  function mountLimit(routeOptions: Parameters<typeof applySubagentLimit>[3]) {
    const listeners = new Map<string, (payload: unknown, next: () => unknown) => unknown>();
    const ctx = {
      on(event: string, listener: (payload: unknown, next: () => unknown) => unknown) {
        listeners.set(event, listener);
      },
      logger: { warn() {} },
    };
    const usage = new Map<string, number>();
    const capacity = {
      usage: (provider?: string, model?: string) => usage.get(`${provider}/${model}`) ?? 0,
      reserve: (provider?: string, model?: string) => {
        const k = `${provider}/${model}`;
        usage.set(k, (usage.get(k) ?? 0) + 1);
      },
      unreserve: (provider?: string, model?: string) => {
        const k = `${provider}/${model}`;
        usage.set(k, Math.max(0, (usage.get(k) ?? 0) - 1));
      },
      reset: () => usage.clear(),
    } as unknown as Parameters<typeof applySubagentLimit>[1];
    // capOf 记录被查的是哪个模型 —— 这是「容量按目标模型算」的证据。
    const capQueries: string[] = [];
    const capOf = (provider?: string, model?: string) => {
      capQueries.push(`${provider}/${model}`);
      return null; // 不限制，避免拦截干扰断言
    };
    applySubagentLimit(ctx as never, capacity, capOf, routeOptions);
    return {
      capQueries,
      usage,
      fire: (exec: unknown) => {
        const listener = listeners.get("tools/execute");
        if (listener === undefined) throw new Error("tools/execute 监听器未注册");
        return listener(exec, () => ({ ok: true }));
      },
      fireWithNext: (exec: unknown, next: () => unknown) => {
        const listener = listeners.get("tools/execute");
        if (listener === undefined) throw new Error("tools/execute 监听器未注册");
        return listener(exec, next);
      },
    };
  }

  it("映射命中时 exec.arguments 不含 provider/model（不触发宿主 policy 校验）", async () => {
    const limit = mountLimit({
      getSetting: settings({ "subagent.model_map": '[{"from":"deepseek-flash","to":"auto"}]' }),
      resolveLogical,
    });
    const exec = { name: "subagent", arguments: { prompt: "x" }, agent: { model: { current: () => ({ provider: "as-one", model: "deepseek-flash" }) } } };
    await limit.fire(exec);
    // 红线：一个字段都不许加。加了宿主就拒建。
    expect(exec.arguments).toEqual({ prompt: "x" });
    expect(exec.arguments).not.toHaveProperty("provider");
    expect(exec.arguments).not.toHaveProperty("model");
  });

  it("映射命中时容量按**逻辑模型名**查，不塌缩到链上第一条真实路由", async () => {
    const limit = mountLimit({
      getSetting: settings({ "subagent.model_map": '[{"from":"deepseek-flash","to":"auto"}]' }),
      resolveLogical,
    });
    const exec = { name: "subagent", arguments: { prompt: "x" }, agent: { model: { current: () => ({ provider: "as-one", model: "deepseek-flash" }) } } };
    await limit.fire(exec);
    // 用户 2026-12-05 定案：「理论并发上限很高（逻辑模型并发是所有成员相加）」。
    // 所以容量必须查 `as-one/auto`（逻辑名 → capOf 求和 11 个成员），
    // **不是** `trae/deepseek-v4.1-flash`（链上第一条，容量只有 2）。
    // 旧断言锁的是错误行为，已按定案改正。
    expect(limit.capQueries).toEqual(["as-one/auto"]);
  });

  it("default_model 命中时同样不回写，容量按逻辑模型名查", async () => {
    const limit = mountLimit({
      getSetting: settings({ "subagent.default_model": "auto" }),
      resolveLogical,
    });
    const exec = { name: "subagent", arguments: { prompt: "y" } };
    await limit.fire(exec);
    expect(exec.arguments).toEqual({ prompt: "y" });
    expect(limit.capQueries).toEqual(["as-one/auto"]);
  });

  it("父会话不在映射表里：既不回写，容量按父会话模型算", async () => {
    const limit = mountLimit({
      getSetting: settings({ "subagent.model_map": "[]" }),
      resolveLogical,
    });
    const exec = { name: "subagent", arguments: { prompt: "z" }, agent: { model: { current: () => ({ provider: "as-one", model: "some-other" }) } } };
    await limit.fire(exec);
    expect(exec.arguments).toEqual({ prompt: "z" });
    expect(limit.capQueries).toEqual(["as-one/some-other"]);
  });
});

// ── 名额归还（2026-12-05 修泄漏）─────────────────────────────────────
// 原实现只在抛错时归还；成功但 `subagent/start` 没认领的名额会永久挂在
// `CapacityView.pending` 里。实测连续几次「创建后立刻失败」把槽位吃满 3/3，
// 之后连探针子代理都建不出来，只能重启 DSH。
describe("并发名额必须归还（防槽位泄漏）", () => {
  const settings = (table: Record<string, string>) => (key: string) => table[key] ?? null;
  const capOf = () => 3; // 给个有限上限，才可能被吃满

  function mount(cap: number) {
    const listeners = new Map<string, (payload: unknown, next: () => unknown) => unknown>();
    const ctx = {
      on(event: string, listener: (payload: unknown, next: () => unknown) => unknown) {
        listeners.set(event, listener);
      },
      logger: { warn() {} },
    };
    const usage = new Map<string, number>();
    const capacity = {
      usage: (provider?: string, model?: string) => usage.get(`${provider}/${model}`) ?? 0,
      reserve: (provider?: string, model?: string) => {
        const k = `${provider}/${model}`;
        usage.set(k, (usage.get(k) ?? 0) + 1);
      },
      unreserve: (provider?: string, model?: string) => {
        const k = `${provider}/${model}`;
        usage.set(k, Math.max(0, (usage.get(k) ?? 0) - 1));
      },
      reset: () => usage.clear(),
    } as unknown as Parameters<typeof applySubagentLimit>[1];
    applySubagentLimit(ctx as never, capacity, () => cap, {
      getSetting: settings({ "subagent.model_map": "[]" }),
    });
    return {
      usage,
      fire: (exec: unknown, next: () => unknown) => {
        const listener = listeners.get("tools/execute");
        if (listener === undefined) throw new Error("tools/execute 监听器未注册");
        return listener(exec, next);
      },
    };
  }

  const exec = { name: "subagent", arguments: { prompt: "x" }, agent: { model: { current: () => ({ provider: "as-one", model: "auto" }) } } };

  it("next() 抛错 → 名额归还", async () => {
    const h = mount(3);
    await expect(
      h.fire(exec, () => {
        throw new Error("创建失败（模拟 no adapter registered）");
      }),
    ).rejects.toThrow();
    expect(h.usage.get("as-one/auto") ?? 0).toBe(0);
  });

  it("next() 成功但没收到 subagent/start → 名额也要归还（这是原泄漏点）", async () => {
    const h = mount(3);
    await h.fire(exec, () => ({ ok: true }));
    expect(h.usage.get("as-one/auto") ?? 0).toBe(0);
  });

  it("连续 4 次成功但未认领，第 5 次仍能通过（不会被吃满 3/3）", async () => {
    const h = mount(3);
    for (let i = 0; i < 4; i++) {
      await h.fire(exec, () => ({ ok: true }));
    }
    // 若泄漏，第 4 次就会因 3/3 被 ABORTED 拦下。
    await expect(h.fire(exec, () => ({ ok: true }))).resolves.toBeDefined();
  });
});

// ── 容量口径：逻辑模型按成员之和，主会话不挤占子代理名额 ──────────────────
//
// 用户 2026-12-05 定案：「理论并发上限很高（逻辑模型并发是所有成员相加）」。
//
// 原实现把映射目标 `auto` 用 `scheduler.chain("auto")[0]` 解析成链上第一条真实路由
// （`mrouter/deepseek-v4-1-flash`），于是：
//   1. `capOf` 只看到**单个成员**的容量（实测 2），不是 11 个成员之和；
//   2. `usage` 用那条真实路由去匹配 ledger，主会话（`deepseek-flash` 也跑在这条链上）
//      的占用被算进来 → 主会话 1 + 子代理 2 = 报 `3/2` 拒绝创建。
//
// 现在 `capacityRef` 让两条口径各归各位：注入/调度用真实路由，容量用逻辑名。
describe("容量按逻辑模型算（主会话不挤占子代理名额）", () => {
  const settings = (table: Record<string, string>) => (key: string) => table[key] ?? null;
  const resolveLogical = (name: string) =>
    name === "auto" ? { provider: "trae", model: "deepseek-v4.1-flash" } : null;

  function mount() {
    const listeners = new Map<string, (payload: unknown, next: () => unknown) => unknown>();
    const ctx = {
      on(event: string, listener: (payload: unknown, next: () => unknown) => unknown) {
        listeners.set(event, listener);
      },
      logger: { warn() {} },
    };
    const usage = new Map<string, number>();
    const capacity = {
      usage: (provider?: string, model?: string) => usage.get(`${provider}/${model}`) ?? 0,
      reserve: (provider?: string, model?: string) => {
        const k = `${provider}/${model}`;
        usage.set(k, (usage.get(k) ?? 0) + 1);
      },
      unreserve: (provider?: string, model?: string) => {
        const k = `${provider}/${model}`;
        usage.set(k, Math.max(0, (usage.get(k) ?? 0) - 1));
      },
      reset: () => usage.clear(),
    } as unknown as Parameters<typeof applySubagentLimit>[1];
    const capQueries: string[] = [];
    // 模拟真实 capOf：逻辑名 `auto` → 11 个成员之和（给个大数）；真实路由 → 只有 2。
    const capOf = (provider?: string, model?: string) => {
      capQueries.push(`${provider}/${model}`);
      if (model === "auto") return 30;
      return 2;
    };
    applySubagentLimit(ctx as never, capacity, capOf, {
      getSetting: settings({ "subagent.model_map": '[{"from":"deepseek-flash","to":"auto"}]' }),
      resolveLogical,
    });
    return {
      capQueries,
      usage,
      fire: (exec: unknown, next: () => unknown) => {
        const listener = listeners.get("tools/execute");
        if (listener === undefined) throw new Error("tools/execute 监听器未注册");
        return listener(exec, next);
      },
    };
  }

  const exec = {
    name: "subagent",
    arguments: { prompt: "x" },
    agent: { model: { current: () => ({ provider: "as-one", model: "deepseek-flash" }) } },
  };

  it("映射到 auto → capOf 收到的是 `as-one/auto`，不是链上第一条真实路由", async () => {
    const h = mount();
    await h.fire(exec, () => ({ ok: true }));
    expect(h.capQueries).toEqual(["as-one/auto"]);
  });

  it("上限按逻辑模型算（30），连续 5 次创建都不会被 2 卡住", async () => {
    const h = mount();
    // 若按真实路由算（limit=2），第 3 次就会报 3/2 被拒。
    for (let i = 0; i < 5; i++) {
      await expect(h.fire(exec, () => ({ ok: true }))).resolves.toBeDefined();
    }
  });

  it("主会话跑在同一条真实路由上，不占用子代理的逻辑模型名额", async () => {
    const h = mount();
    // 模拟主会话在 ledger 里占着 `trae/deepseek-v4.1-flash`（ledger 记真实路由）。
    // 子代理查的是 `as-one/auto`，两者不匹配 → 主会话占用不计入。
    h.usage.set("trae/deepseek-v4.1-flash", 1);
    await expect(h.fire(exec, () => ({ ok: true }))).resolves.toBeDefined();
    expect(h.capQueries).toEqual(["as-one/auto"]);
  });
});
