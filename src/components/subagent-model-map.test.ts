import { describe, it, expect, vi } from "vitest";
import { applySubagentLimit, type SubagentRouteOptions } from "./subagent-limit.js";
import {
  applyModelMapFromParent,
  type ResolvedModel,
} from "./subagent-limit.js";
import { parseModelMap, lookupModelMap, subagentRouteOfModelMap } from "./subagent-model-map.js";

// ── 用户 2026-12-05 定案：指向逻辑模型 auto，而不是链上真实模型 ──────────
// 事故背景：曾把映射目标经 `scheduler.chain(name)[0]` 解析成网关内部真实路由
// （`{provider:"mrouter", model:"deepseek-v4-1-flash"}`）写进子会话，DSH 宿主直接抛
//   no adapter registered for provider "mrouter"
// 宿主只认 `as-one` 一个 provider，逻辑模型名由网关自己解析 chain。
describe("subagentRouteOfModelMap（写进子会话的路由）", () => {
  const entries = [{ from: "deepseek-flash", to: "auto" }];

  it("命中映射 → 返回 as-one/auto（逻辑模型名），绝不返回链上真实模型", () => {
    const route = subagentRouteOfModelMap(entries, ["as-one/deepseek-flash", "deepseek-flash"], "as-one");
    expect(route).toEqual({ provider: "as-one", model: "auto" });
    // 回归钉子：绝不能是网关内部 provider（mrouter 等），否则宿主找不到 adapter。
    expect(route?.provider).not.toBe("mrouter");
    expect(route?.model).not.toBe("deepseek-v4-1-flash");
    expect(route?.model).not.toContain("/");
  });

  it("未命中 → undefined（跟随父会话，不动手）", () => {
    expect(subagentRouteOfModelMap(entries, ["as-one/other", "other"], "as-one")).toBeUndefined();
  });

  it("to 为空串（显式「跟随父会话」）→ undefined", () => {
    expect(
      subagentRouteOfModelMap([{ from: "deepseek-flash", to: "" }], ["deepseek-flash"], "as-one"),
    ).toBeUndefined();
  });

  it("用 provider/model 形态的 from 也能命中", () => {
    const r = subagentRouteOfModelMap(
      [{ from: "trae/deepseek-v4.1-flash", to: "auto" }],
      ["trae/deepseek-v4.1-flash", "deepseek-v4.1-flash"],
      "as-one",
    );
    expect(r).toEqual({ provider: "as-one", model: "auto" });
  });
});

function execWith(parent?: unknown) {
  return {
    name: "subagent",
    arguments: {} as Record<string, unknown>,
    agent: parent === undefined ? undefined : { model: { current: () => parent } },
  };
}

describe("parseModelMap", () => {
  it("非法 JSON → 空表 + warn（不抛）", () => {
    const warn = vi.fn();
    expect(parseModelMap("{not json", warn)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("subagent.model_map 非法 JSON");
  });
  it("非数组 → 空表 + warn", () => {
    const warn = vi.fn();
    expect(parseModelMap('{"from":"a","to":"b"}', warn)).toEqual([]);
    expect(warn.mock.calls[0][0]).toContain("必须是 JSON 数组");
  });
  it("元素缺 from/to → 丢弃 + warn，空白 trim", () => {
    const warn = vi.fn();
    const out = parseModelMap(
      JSON.stringify([
        { from: "  auto  ", to: "  fast  " },
        { from: "bad" },
        { to: "fast" },
      ]),
      warn,
    );
    expect(out).toEqual([{ from: "auto", to: "fast" }]);
    expect(warn).toHaveBeenCalledTimes(2);
  });
  it("裸 provider/model 的 to → 丢弃 + warn（只能逻辑模型）", () => {
    const warn = vi.fn();
    expect(parseModelMap('[{"from":"auto","to":"p/m"}]', warn)).toEqual([]);
    expect(warn.mock.calls[0][0]).toContain("不是逻辑模型名");
  });
  it("半截 from（\"openai/\"、\"/model\"）→ 丢弃 + warn；合法 provider/model 保留（lead m13018）", () => {
    const warn = vi.fn();
    const out = parseModelMap(
      JSON.stringify([
        { from: "openai/", to: "fast" },
        { from: "/model", to: "fast" },
        { from: "a/b", to: "fast" },
      ]),
      warn,
    );
    // 半截行永远匹配不上父会话键，留着就是配置静默失效；"a/b" 是合法形态必须保留。
    expect(out).toEqual([{ from: "a/b", to: "fast" }]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain("只有半截");
    expect(warn.mock.calls[1][0]).toContain("只有半截");
  });
});

describe("lookupModelMap", () => {
  it("逻辑名与 provider/model 两种写法都命中", () => {
    const entries = parseModelMap(
      JSON.stringify([
        { from: "auto", to: "fast" },
        { from: "p/auto", to: "cheap" },
      ]),
    );
    expect(lookupModelMap(entries, ["auto", "p/auto"])).toBe("fast");
    expect(lookupModelMap(entries, ["p/auto"])).toBe("cheap");
    expect(lookupModelMap(entries, ["other"])).toBeUndefined();
  });
});

describe("applyModelMapFromParent 四层优先级", () => {
  const opts = (over: Partial<SubagentRouteOptions> = {}): SubagentRouteOptions => ({
    getSetting: (k) =>
      k === "subagent.model_map"
        ? JSON.stringify([
            { from: "auto", to: "fast" },
            { from: "missing-target", to: "no-member" },
          ])
        : null,
    resolveLogical: (name) =>
      name === "fast" ? { provider: "p", model: "fast-real" } : null,
    warn: vi.fn(),
    ...over,
  });

  it("① 显式 arguments.model 最高：映射不覆盖", () => {
    const exec = execWith({ provider: "p", model: "auto" });
    (exec.arguments as Record<string, unknown>).model = "explicit";
    expect(applyModelMapFromParent(exec, opts())).toBeNull();
    expect(exec.arguments).toMatchObject({ model: "explicit" });
  });

  it("② 父会话模型命中映射 → 注入目标逻辑模型解析出的真实模型", () => {
    const exec = execWith({ provider: "p", model: "auto" });
    expect(applyModelMapFromParent(exec, opts())).toEqual({
      provider: "p",
      model: "fast-real",
      source: "parent-map",
      // 注入用真实路由，容量口径保留逻辑名 `fast`（成员之和）。
      capacityRef: { provider: "as-one", model: "fast" },
    });
    expect(exec.arguments).toMatchObject({ provider: "p", model: "fast-real" });
  });

  it("② 逻辑模型无成员 → 回落下一层 + warn 一次（不抛）", () => {
    const exec = execWith({ provider: "p", model: "missing-target" });
    const o = opts();
    expect(applyModelMapFromParent(exec, o)).toBeNull();
    expect(o.warn).toHaveBeenCalledTimes(1);
    expect((o.warn as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain("无可用成员");
  });

  it("③ 映射未命中时让位 default_model（applyDefaultModel）", () => {
    const exec = execWith({ provider: "p", model: "other" });
    expect(applyModelMapFromParent(exec, opts())).toBeNull();
    expect(exec.arguments).toEqual({});
  });

  it("④ 无父会话模型 → 不注入（映射层跳过）", () => {
    expect(applyModelMapFromParent(execWith(), opts())).toBeNull();
    expect(applyModelMapFromParent(execWith({ provider: "p" }), opts())).toBeNull();
  });

  it("空 to → 跟随父会话（命中即停，不套 default_model）", () => {
    const exec = execWith({ provider: "p", model: "auto" });
    const o: SubagentRouteOptions = {
      // build-verify 指出的假绿修复：default_model 故意配上一个非空值，
      // 若代码错把「空 to」当未命中回落到 applyDefaultModel，必须能被下面断言抓住。
      getSetting: (k) =>
        k === "subagent.model_map"
          ? '[{"from":"auto","to":""}]'
          : k === "subagent.default_model"
            ? "deepseek-flash"
            : null,
      resolveLogical: () => null,
      warn: vi.fn(),
    };
    expect(applyModelMapFromParent(exec, o)).toEqual({
      provider: "p",
      model: "auto",
      source: "parent-map",
    });
    // ① 未注入 arguments.provider/model：跟随父会话，不被 default_model 覆盖。
    expect(exec.arguments).toEqual({});
  });
});

describe("applySubagentLimit 集成四层顺序", () => {
  function collect(): {
    host: { on: (event: string, listener: (exec: unknown, next: () => unknown) => Promise<unknown>) => void };
    getHandler: () => (exec: unknown, next: () => unknown) => Promise<unknown>;
  } {
    let handler: ((exec: unknown, next: () => unknown) => Promise<unknown>) | undefined;
    const host = {
      on: (event: string, listener: (exec: unknown, next: () => unknown) => Promise<unknown>) => {
        if (event === "tools/execute") handler = listener;
      },
    };
    return { host, getHandler: () => handler! };
  }

  function routeOptions(table: Record<string, string>): SubagentRouteOptions {
    return {
      getSetting: (k) => table[k] ?? null,
      resolveLogical: (name) => (name === "fast" ? { provider: "p", model: "fast-real" } : null),
      warn: vi.fn(),
    };
  }

  it("映射命中优先于 default_model，且按最终模型查并发", async () => {
    const { host, getHandler } = collect();
    const capOf = vi.fn((provider?: string, model?: string) =>
      provider === "as-one" && model === "fast" ? 1 : null,
    );
    const capacity = {
      usage: vi.fn(() => 0),
      reserve: vi.fn(),
      unreserve: vi.fn(),
      reset: vi.fn(),
    };
    applySubagentLimit(
      host as never,
      capacity as unknown as Parameters<typeof applySubagentLimit>[1],
      capOf as Parameters<typeof applySubagentLimit>[2],
      routeOptions({
        "subagent.model_map": '[{"from":"auto","to":"fast"}]',
        "subagent.default_model": "other-default",
      }),
    );
    const exec = execWith({ provider: "p", model: "auto" });
    // 模拟宿主：中间件返回后，工具实体读的正是 `exec.arguments`（pipeline.ts:280）。
    let toolInput: unknown;
    await getHandler()(exec, () => {
      toolInput = exec.arguments;
      return "ok";
    });
    // 2026-12-05 用户 m22777 定案：创建期**只解析不回写** —— 宿主
    // `assertAllowedModelSelection()` 在无 per-session policy 时只放行父会话那条
    // 精确路由，写进去一律被拒。换模型改由 `src/subagent-model-api.ts` 在
    // `agent/created` 里写 `model/selection`。
    // 这里断言「原参数一字未动」，同时断言容量仍按**目标模型**查（拦截口径不能偏）。
    expect(exec.arguments).toEqual({});
    expect(toolInput).toBe(exec.arguments);
    // 2026-12-05 用户定案：容量按**逻辑模型名**算（成员之和），不塌缩到链上第一条。
    // 映射目标是裸逻辑名 `fast` → 容量查 `as-one/fast`，由 capOf 求和所有成员。
    expect(capOf).toHaveBeenCalledWith("as-one", "fast");
  });

  it("映射未命中时 default_model 生效（层③）", async () => {
    const { host, getHandler } = collect();
    const capacity = {
      usage: vi.fn(() => 0),
      reserve: vi.fn(),
      unreserve: vi.fn(),
      reset: vi.fn(),
    };
    applySubagentLimit(
      host as never,
      capacity as unknown as Parameters<typeof applySubagentLimit>[1],
      (() => null) as Parameters<typeof applySubagentLimit>[2],
      routeOptions({
        "subagent.model_map": '[{"from":"auto","to":"fast"}]',
        "subagent.default_model": "q/default-real",
      }),
    );
    // 参数是 `execWith` 给的 `{provider:"p",model:"other"}` 父会话模型，arguments 本来就是 {}。
    const exec = execWith({ provider: "p", model: "other" });
    await getHandler()(exec, () => "ok");
    // 同上（m22777）：只解析不回写，arguments 保持 {}。
    expect(exec.arguments).toEqual({});
  });

  it("空 to 命中时 default_model 不生效（层② 压过层③）", async () => {
    const { host, getHandler } = collect();
    const capacity = {
      usage: vi.fn(() => 0),
      reserve: vi.fn(),
      unreserve: vi.fn(),
      reset: vi.fn(),
    };
    applySubagentLimit(
      host as never,
      capacity as unknown as Parameters<typeof applySubagentLimit>[1],
      (() => null) as Parameters<typeof applySubagentLimit>[2],
      routeOptions({
        "subagent.model_map": '[{"from":"auto","to":""}]',
        // 必须是可解析的逻辑模型：若代码错回落，applyDefaultModel 会真的注入它。
        "subagent.default_model": "fast",
      }),
    );
    const exec = execWith({ provider: "p", model: "auto" });
    await getHandler()(exec, () => "ok");
    // 空 to = 显式跟随父会话：连 default_model（本例可解析）也不注入。
    expect(exec.arguments).toEqual({});
  });
});
