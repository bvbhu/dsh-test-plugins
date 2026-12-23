/**
 * 渠道 ↔ 插件绑定与能力换算的单元测试（channel 试点，2026-12-14）。
 *
 * 判据：四个试点渠道（minimax / trae / workbuddy / astudio）在**不切换线上**的
 * 前提下，能回答三个问题 —— 认领哪个插件 provider、插件 usage 怎么换算成调度读的
 * 额度快照、切过去会丢哪些能力。
 *
 * 纪律：纯函数测试，零网络、零 DB、零真实插件（钩子面用本地对象伪造）。
 */

import { describe, expect, it } from "vitest";

import {
  bindingConfigErrorOf,
  bindingForProviderId,
  CAPABILITY_LABELS,
  catalogEntriesOf,
  CHANNEL_PLUGIN_PROVIDERS,
  configuredPluginIdsOf,
  credentialProviderOf,
  epochSecondsOf,
  hookSurfaceOf,
  lostCapabilitiesOf,
  PLUGIN_VENDOR_ALIASES,
  quotaSnapshotOf,
  resolveChannelPluginBinding,
  vendorOfPluginProvider,
} from "./channel-binding.js";
import { familyOfNpm } from "./normalize.js";

describe("渠道认领插件 provider", () => {
  it("按已知表自动认领 CN 版 id（minimax 仍走第三方插件别名）", () => {
    expect(resolveChannelPluginBinding("minimax", ["minimax-code"])?.pluginProvider).toBe("minimax-code");
    expect(resolveChannelPluginBinding("workbuddy", ["workbuddy"])?.pluginProvider).toBe("workbuddy");
    expect(resolveChannelPluginBinding("astudio", ["astudio"])?.pluginProvider).toBe("astudio");
    expect(resolveChannelPluginBinding("minimax", ["minimax-code"])?.via).toBe("registry");
  });

  it("trae 已自带插件（provider id = 渠道名），不再走第三方 trae-cn 别名", () => {
    // 自带插件直绑：渠道名本身就是已配置的插件 id（direct），已知表里没有 trae。
    expect(resolveChannelPluginBinding("trae", ["trae"])).toBeUndefined();
    expect(bindingForProviderId("trae", ["trae"])).toMatchObject({
      pluginProvider: "trae",
      vendor: "trae",
      via: "direct",
    });
  });

  it("只装了国际版 → 不自动认领（用户定案：这些渠道只有 CN 账号）", () => {
    expect(resolveChannelPluginBinding("minimax", ["minimax-code-global"])).toBeUndefined();
    expect(resolveChannelPluginBinding("workbuddy", ["workbuddy-ai"])).toBeUndefined();
  });

  it("显式绑定优先，可指向国际版/自定义 id", () => {
    const b = resolveChannelPluginBinding("minimax", ["minimax-code", "minimax-code-global"], "minimax-code-global");
    expect(b).toMatchObject({ pluginProvider: "minimax-code-global", via: "explicit" });
    expect(bindingConfigErrorOf("minimax-code-global", ["minimax-code-global"])).toBeUndefined();
  });

  it("显式绑定但没配置 → 不认领（原生实现还能用，不许把它搞失效）", () => {
    expect(resolveChannelPluginBinding("trae", [], "trae-cn")).toBeUndefined();
    expect(bindingConfigErrorOf("trae-cn", [])).toContain("未在 plugin.providers 中配置");
  });

  it("没配插件 → undefined（默认原生连接器路径）", () => {
    expect(resolveChannelPluginBinding("astudio", [])).toBeUndefined();
    expect(resolveChannelPluginBinding("sensenova", ["sensenova-token-plan"])).toBeUndefined();
    expect(bindingConfigErrorOf(undefined, ["x"])).toBeUndefined();
  });

  it("已知表只收 CN 版（防止错连国际端点）", () => {
    expect(CHANNEL_PLUGIN_PROVIDERS).toEqual({
      minimax: ["minimax-code"],
      workbuddy: ["workbuddy"],
      astudio: ["astudio"],
    });
  });
});

describe("账号作用域（credential 表读哪个 provider 键）", () => {
  it("绑定后按插件 id 读（插件登录回填的就是那个键）", () => {
    const b = resolveChannelPluginBinding("minimax", ["minimax-code"]);
    expect(credentialProviderOf(b, "minimax")).toBe("minimax-code");
  });

  it("未绑定按渠道名读（原生路径，行为不变）", () => {
    expect(credentialProviderOf(undefined, "trae")).toBe("trae");
  });
});

describe("configuredPluginIdsOf（plugin.providers 的键）", () => {
  it("正常 JSON → 键列表", () => {
    expect(configuredPluginIdsOf('{"trae-cn":{"spec":"x"},"astudio":{"spec":"y"}}')).toEqual([
      "trae-cn",
      "astudio",
    ]);
  });

  it("空值 / 坏 JSON / 非对象 → 空数组（= 未配置 → 原生路径）", () => {
    expect(configuredPluginIdsOf(null)).toEqual([]);
    expect(configuredPluginIdsOf(undefined)).toEqual([]);
    expect(configuredPluginIdsOf("")).toEqual([]);
    expect(configuredPluginIdsOf("{not json")).toEqual([]);
    expect(configuredPluginIdsOf("[1,2]")).toEqual([]);
    expect(configuredPluginIdsOf('"str"')).toEqual([]);
  });
});

describe("bindingForProviderId（派发点按 provider id 判定）", () => {
  it("① 显式绑定优先（渠道行点名）", () => {
    const b = bindingForProviderId("minimax", ["minimax-code", "minimax-code-global"], "minimax-code-global");
    expect(b).toMatchObject({ channel: "minimax", pluginProvider: "minimax-code-global", vendor: "minimax", via: "explicit" });
  });

  it("② provider id 本身就是已配置插件 id → direct（trae 自带插件形态）", () => {
    const b = bindingForProviderId("trae", ["trae"]);
    expect(b).toMatchObject({ pluginProvider: "trae", vendor: "trae", via: "direct" });
  });

  it("③ 渠道名按已知表自动认领（只 CN 版）", () => {
    expect(bindingForProviderId("minimax", ["minimax-code"])).toMatchObject({
      pluginProvider: "minimax-code",
      via: "registry",
    });
    expect(bindingForProviderId("minimax", ["minimax-code-global"])).toBeUndefined();
  });

  it("未配置任何插件 → undefined（调用方走原生）", () => {
    expect(bindingForProviderId("trae", [])).toBeUndefined();
    expect(bindingForProviderId("unknown-channel", ["minimax-code"])).toBeUndefined();
  });

  it("显式绑定但未配置 → 回落已知表/未绑定，不硬认领", () => {
    // 显式写了 minimax-code-global，但只配了 minimax-code → 走 ③ 读到 minimax-code。
    expect(bindingForProviderId("minimax", ["minimax-code"], "minimax-code-global")).toMatchObject({
      pluginProvider: "minimax-code",
      via: "registry",
    });
  });
});

describe("插件 provider id → 连接器 vendorId（错误分类的前提）", () => {
  it("带后缀的 id 映射回渠道名", () => {
    expect(vendorOfPluginProvider("minimax-code")).toBe("minimax");
    expect(vendorOfPluginProvider("minimax-code-global")).toBe("minimax");
    expect(vendorOfPluginProvider("workbuddy-ai")).toBe("workbuddy");
  });

  it("trae-cn / trae-global 别名已删（trae 自带插件，id 即渠道名）", () => {
    expect(PLUGIN_VENDOR_ALIASES["trae-cn"]).toBeUndefined();
    expect(PLUGIN_VENDOR_ALIASES["trae-global"]).toBeUndefined();
    // 自带插件 id 与渠道同名 → 查表落空回落原 id，直接命中。
    expect(vendorOfPluginProvider("trae")).toBe("trae");
  });

  it("同名的直接命中（workbuddy / astudio 不需要别名）", () => {
    expect(vendorOfPluginProvider("workbuddy")).toBe("workbuddy");
    expect(vendorOfPluginProvider("astudio")).toBe("astudio");
    expect(PLUGIN_VENDOR_ALIASES["astudio"]).toBeUndefined();
  });
});

describe("钩子面收窄与丢失能力清单", () => {
  it("四个真插件形态的钩子面：四件套齐全 → 只丢 as-one 侧那几项", () => {
    // minimax-workbuddy-trea 的实际形态：config/provider.models/chat.headers/auth.{loader,usage,checkin,refresh,methods}
    const surface = hookSurfaceOf({
      config: () => {},
      provider: { id: "x", models: () => ({}) },
      "chat.headers": () => {},
      auth: {
        loader: () => ({}),
        usage: () => ({}),
        checkin: () => ({}),
        refresh: () => ({}),
        methods: [{ type: "oauth", label: "x" }],
      },
    });
    expect(surface).toMatchObject({
      loader: true,
      models: true,
      config: true,
      usage: true,
      checkin: true,
      refresh: true,
      methods: true,
      chatHeaders: true,
      action: false,
    });
    expect(lostCapabilitiesOf(surface)).toEqual(["action", "accountPool", "requestGate", "selfCheck", "localDiscovery"]);
  });

  it("astudio 形态（无 refresh/action）如实记两处缺失", () => {
    const surface = hookSurfaceOf({
      config: () => {},
      provider: { id: "astudio", models: () => ({}) },
      auth: {
        provider: "astudio",
        methods: [{ type: "api", label: "token" }],
        loader: () => ({}),
        usage: () => ({}),
        checkin: () => ({}),
      },
    });
    expect(surface.refresh).toBe(false);
    expect(surface.action).toBe(false);
    expect(lostCapabilitiesOf(surface)).toContain("refresh");
  });

  it("workbuddy-ai 形态（无 checkin）→ 签到确实丢", () => {
    const surface = hookSurfaceOf({
      provider: { id: "workbuddy-ai", models: {} },
      auth: { loader: () => ({}), usage: () => ({}), methods: [] },
    });
    expect(surface.checkin).toBe(false);
    expect(lostCapabilitiesOf(surface)).toContain("checkin");
  });

  it("as-one 侧若不再有别名/换算，则错误分类与额度路由也算丢失", () => {
    const surface = hookSurfaceOf({ auth: { loader: () => ({}) } });
    const lost = lostCapabilitiesOf(surface, { errorClassification: false, quotaRouting: false });
    expect(lost).toContain("errorClassification");
    expect(lost).toContain("quotaRouting");
  });

  it("每个能力项都有中文展示名（面板不许出现裸 key）", () => {
    for (const key of Object.keys(CAPABILITY_LABELS)) {
      expect(CAPABILITY_LABELS[key as keyof typeof CAPABILITY_LABELS]).toMatch(/[\u4e00-\u9fa5]/);
    }
  });
});

describe("插件 usage → QuotaSnapshot", () => {
  it("amount=已用 / limit=总量 ⇒ remaining=limit-amount 同单位累加，expires_at 取最早 resetsAt（2026-12-23 修）", () => {
    // magpie 契约原文（HOOKS.md:1038-1039）：`amount: 2131.63, // 已用` / `limit: 3400, // 总量`。
    // 用户报障：workbuddy-ai 显示「剩余积分 0.01」而官方页 399.99 —— 旧实现把已用当剩余。
    const snap = quotaSnapshotOf(
      [
        { name: "5h", used: 40, amount: 40, limit: 100, unit: "req", resetsAt: "2026-12-14T10:00:00Z" },
        { name: "7d", used: 10, amount: 100, limit: 1000, unit: "req", resetsAt: "2026-12-18T00:00:00Z" },
      ],
      { credentialKey: "minimax/user", fetchedAt: 1000 },
    );
    expect(snap).toMatchObject({
      credentialKey: "minimax/user",
      // (100 - 40) + (1000 - 100)
      remaining: 960,
      limit: 1100,
      fetched_at: 1000,
      packs: [],
    });
    // 最早那个窗口的到期时刻（秒）。
    expect(snap.expires_at).toBe(Math.floor(Date.parse("2026-12-14T10:00:00Z") / 1000));
  });

  it("workbuddy-ai 实测形态：amount=已用 0.01 / limit=400 ⇒ remaining=399.99", () => {
    const snap = quotaSnapshotOf(
      [{ name: "积分", used: 0.0025, amount: 0.01, limit: 400, unit: "credit", resetsAt: 1_800_000_000 }],
      { credentialKey: "workbuddy-ai/user", fetchedAt: 1 },
    );
    expect(snap.remaining).toBeCloseTo(399.99, 6);
    expect(snap.limit).toBe(400);
    expect(snap.expires_at).toBe(1_800_000_000);
  });

  it("只有百分比时折算成 0-100，取最紧的水位（used 是已用）", () => {
    const snap = quotaSnapshotOf(
      [
        { name: "a", used: 30 },
        { name: "b", used: 80 },
      ],
      { credentialKey: "k", fetchedAt: 1 },
    );
    expect(snap.remaining).toBe(20);
    expect(snap.limit).toBe(100);
    expect(snap.expires_at).toBeNull();
  });

  it("used=null（插件明确说不知道）不参与，且不伪造数字", () => {
    const snap = quotaSnapshotOf(
      [{ name: "wallet", used: null, amount: 7.5, limit: 20, unit: "CNY" }],
      { credentialKey: "k", fetchedAt: 1 },
    );
    expect(snap).toMatchObject({ remaining: 12.5, limit: 20 });
  });

  it("单位不一致不混算（宁可不给总额，也不显示假的）", () => {
    const snap = quotaSnapshotOf(
      [
        { name: "a", used: null, amount: 5, limit: 10, unit: "CNY" }, // 剩余 5
        { name: "b", used: null, amount: 100, limit: 200, unit: "req" }, // 剩余 100
      ],
      { credentialKey: "k", fetchedAt: 1 },
    );
    // 只累加与第一项同单位的（CNY）。
    expect(snap).toMatchObject({ remaining: 5, limit: 10 });
  });

  it("只有 amount 没有 limit → remaining 有值、limit 为 null（2026-12-15 用户报「未采集」的实测形态）", () => {
    // minimax/astudio/workbuddy 的 usage 只有余额没有总额（上游无「总额」概念），
    // used 也是 null —— 旧实现要求 amount/limit 成对才写 remaining，这几家恒 null
    // ⇒ 面板判「无密钥」⇒「刷新不完整」+「未采集」。
    const snap = quotaSnapshotOf(
      [{ name: "额度", used: null, amount: 1148, resetsAt: 1799863460 }],
      { credentialKey: "astudio/21936017021", fetchedAt: 1 },
    );
    expect(snap.remaining).toBe(1148);
    expect(snap.limit).toBeNull();
    expect(snap.expires_at).toBe(1799863460);
  });

  it("多个「只有 amount」的窗口同单位累加（聚合口径与成对分支一致）", () => {
    const snap = quotaSnapshotOf(
      [
        { name: "充值包", used: null, amount: 100, unit: "credit" },
        { name: "活动发放", used: null, amount: 50, unit: "credit" },
      ],
      { credentialKey: "k", fetchedAt: 1 },
    );
    expect(snap.remaining).toBe(150);
    expect(snap.limit).toBeNull();
  });

  it("成对窗口与「只有 amount」窗口混排：remaining 同单位累加，limit 只累加已知部分", () => {
    const snap = quotaSnapshotOf(
      [
        { name: "a", used: null, amount: 60, limit: 100, unit: "req" }, // 已用 60 ⇒ 剩余 40
        { name: "b", used: null, amount: 40, unit: "req" }, // 兼容兜底：amount 即剩余 40
      ],
      { credentialKey: "k", fetchedAt: 1 },
    );
    // remaining = (100 - 60) + 40 = 80；limit 只记已知的 100（b 的总额未知，不猜）。
    expect(snap.remaining).toBe(80);
    expect(snap.limit).toBe(100);
  });

  it("error 如实带上（面板要能显示「为什么读不全」）", () => {
    const snap = quotaSnapshotOf([], { credentialKey: "k", fetchedAt: 1, error: "登录已失效" });
    expect(snap.error).toBe("登录已失效");
    expect(snap.remaining).toBeNull();
  });

  it("resetsAt 支持毫秒时间戳与 ISO 串；坏值 → null", () => {
    expect(epochSecondsOf(1_800_000_000_000)).toBe(1_800_000_000);
    expect(epochSecondsOf(1_800_000_000)).toBe(1_800_000_000);
    expect(epochSecondsOf("2026-12-14T00:00:00Z")).toBe(Math.floor(Date.parse("2026-12-14T00:00:00Z") / 1000));
    expect(epochSecondsOf("not-a-date")).toBeNull();
    expect(epochSecondsOf(undefined)).toBeNull();
  });
});

describe("插件 models → 渠道目录", () => {
  it("对象表按 id 取条目，并带上逐模型方言（workbuddy 的 Claude 段）", () => {
    const entries = catalogEntriesOf(
      {
        "glm-5.3": { name: "GLM 5.3", api: { npm: "@ai-sdk/openai-compatible" } },
        "claude-opus-5": { name: "Claude Opus 5", provider: { npm: "@ai-sdk/anthropic" } },
      },
      familyOfNpm,
    );
    expect(entries).toEqual([
      { id: "glm-5.3", name: "GLM 5.3", family: "chat" },
      { id: "claude-opus-5", name: "Claude Opus 5", family: "anthropic" },
    ]);
  });

  it("数组形态与缺 npm 的条目：保留 id，不猜方言", () => {
    const entries = catalogEntriesOf([{ id: "spark-x2.6", name: "Spark X2.6" }], familyOfNpm);
    expect(entries).toEqual([{ id: "spark-x2.6", name: "Spark X2.6" }]);
  });

  it("坏数据 → 空数组（第三方返回值不可信）", () => {
    expect(catalogEntriesOf(null, familyOfNpm)).toEqual([]);
    expect(catalogEntriesOf("nope", familyOfNpm)).toEqual([]);
    expect(catalogEntriesOf({ "": { name: "x" } }, familyOfNpm)).toEqual([]);
  });
});
