/**
 * `retry.provider_policies` 深校验回归测试(2026-12-15,任务卡 §四)。
 *
 * 钉住三件事:
 * 1. 合法形状(引擎 ProviderRetryPolicy 的 JSON 数组)通过并按 pretty JSON 落库;
 * 2. 每条校验规则至少一个**拒绝**用例,且报错指明「第几项/第几条规则哪个字段」
 *    —— 纪律与 validateWindowProfiles 相同:不静默修正,让用户当场知道哪错了;
 * 3. 报错文案能对上引擎的行为(空 match = 匹配一切、缺 match/action = 规则被丢弃),
 *    不只是「校验失败」四个字。
 *
 * 为什么经 saveSettings 测而不是直接测私有函数:saveSettings 是组件
 * (ProviderRetryCooldown)的实际写路径,顺带钉住「键已注册进 SETTING_FIELDS」
 * —— 键没注册的话组件的 getSettings 读不到、saveSettings 会当未知键拒绝。
 */
import { describe, expect, it } from "vitest";

import { createOverviewDomain } from "./overview.js";
import type { PanelContext } from "./context.js";

interface RepoFake {
  rows: Map<string, string>;
  entriesCalls: string[];
  getCalls: string[];
  setCalls: Array<{ key: string; value: string | null }>;
  entries(prefix: string): Array<{ k: string; v: string | null }>;
  get(key: string): { k: string; v: string | null } | undefined;
  set(key: string, value: string | null): void;
}

function makeRepo(seed: Record<string, string> = {}): RepoFake {
  const rows = new Map(Object.entries(seed));
  const self: RepoFake = {
    rows,
    entriesCalls: [],
    getCalls: [],
    setCalls: [],
    entries(prefix: string) {
      self.entriesCalls.push(prefix);
      return [...rows.entries()]
        .filter(([k]) => k.slice(0, prefix.length) === prefix)
        .map(([k, v]) => ({ k, v }));
    },
    get(key: string) {
      self.getCalls.push(key);
      return rows.has(key) ? { k: key, v: rows.get(key) ?? null } : undefined;
    },
    set(key: string, value: string | null) {
      self.setCalls.push({ key, value });
      if (value === null) rows.delete(key);
      else rows.set(key, value);
    },
  };
  return self;
}

function ctxWith(setting: RepoFake, botSetting: RepoFake): PanelContext {
  return {
    db: { setting, botSetting },
    keyProvider: { getKey: () => "sk-test" },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
  } as unknown as PanelContext;
}

const deps = { realModelMap: () => new Map() };

const KEY = "retry.provider_policies";

/** 一条合法策略(workbuddy 6004 的真实形态)。 */
const VALID = JSON.stringify([
  {
    provider: "workbuddy",
    rules: [
      {
        match: { kind: "rate_limit", status: 429, code: "6004", message: "将在.*重置" },
        action: { retry: false, cooldownFromMessage: true },
      },
    ],
  },
]);

async function savePolicies(payload: unknown): Promise<{ ok: boolean; message?: string }> {
  const setting = makeRepo();
  const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
  return (await dom.methods.saveSettings({ [KEY]: payload })) as { ok: boolean; message?: string };
}

describe("retry.provider_policies 合法形状", () => {
  it("完整策略通过并按 pretty JSON 落库;空数组也通过", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const res = await dom.methods.saveSettings({ [KEY]: VALID });
    expect(res.ok).toBe(true);
    const stored = setting.rows.get(KEY)!;
    // pretty 落库(与 window_profiles 同款),内容不变。
    expect(JSON.parse(stored)).toEqual(JSON.parse(VALID));
    expect(stored).toContain("\n  ");
    // 空数组 = 清空全部策略,合法。
    const empty = await dom.methods.saveSettings({ [KEY]: "[]" });
    expect(empty.ok).toBe(true);
    expect(setting.rows.get(KEY)).toBe("[]");
  });

  it("键已注册:getSettings 的 specs/values 里都能看到它", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const read = await dom.methods.getSettings();
    expect(read.values[KEY]).toBe(""); // 默认空串 = 未配置(零行为变化)
    expect(read.specs.some((s) => s.key === KEY && s.kind === "json")).toBe(true);
  });

  it("结构化值(直接发数组对象,不经 JSON.parse)同样接受", async () => {
    const res = await savePolicies(JSON.parse(VALID));
    expect(res.ok).toBe(true);
  });
});

describe("retry.provider_policies 拒绝用例(逐条校验规则)", () => {
  it("顶层非数组 → 拒绝", async () => {
    const res = await savePolicies('{"provider":"trae"}');
    expect(res.ok).toBe(false);
    expect(res.message).toContain(`${KEY} 应为 JSON 数组`);
  });

  it("第 N 项非对象 → 拒绝并指明第几项", async () => {
    const res = await savePolicies(JSON.stringify([{ provider: "trae" }, "oops"]));
    expect(res.ok).toBe(false);
    expect(res.message).toContain("第 2 项应为对象");
  });

  it("provider 缺失/空串 → 拒绝", async () => {
    const res = await savePolicies(JSON.stringify([{ rules: [] }]));
    expect(res.ok).toBe(false);
    expect(res.message).toContain("provider 必填且为非空字符串");
  });

  it("model 空串 → 拒绝;合法 glob 通过", async () => {
    const bad = await savePolicies(JSON.stringify([{ provider: "trae", model: "" }]));
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("model 必须是非空字符串");
    const good = await savePolicies(
      JSON.stringify([{ provider: "trae", model: "glm-*", rules: [{ match: { kind: "auth" }, action: {} }] }]),
    );
    expect(good.ok).toBe(true);
  });

  it("maxRetries 负数/小数 → 拒绝;非负整数通过", async () => {
    const bad1 = await savePolicies(JSON.stringify([{ provider: "trae", maxRetries: -1 }]));
    expect(bad1.ok).toBe(false);
    expect(bad1.message).toContain("maxRetries 必须是非负整数");
    const bad2 = await savePolicies(JSON.stringify([{ provider: "trae", maxRetries: 1.5 }]));
    expect(bad2.ok).toBe(false);
    expect(bad2.message).toContain("maxRetries 必须是非负整数");
    const good = await savePolicies(JSON.stringify([{ provider: "trae", maxRetries: 0 }]));
    expect(good.ok).toBe(true);
  });

  it("retryableCodes 空数组/非字符串项 → 拒绝;合法数组通过", async () => {
    const bad1 = await savePolicies(JSON.stringify([{ provider: "trae", retryableCodes: [] }]));
    expect(bad1.ok).toBe(false);
    expect(bad1.message).toContain("retryableCodes 必须是非空字符串数组");
    const bad2 = await savePolicies(
      JSON.stringify([{ provider: "trae", retryableCodes: ["rate_limit", 429] }]),
    );
    expect(bad2.ok).toBe(false);
    expect(bad2.message).toContain("retryableCodes 必须是非空字符串数组");
    const good = await savePolicies(
      JSON.stringify([{ provider: "trae", retryableCodes: ["rate_limit", "429"] }]),
    );
    expect(good.ok).toBe(true);
  });

  it("backoff 非正数/jitterRatio 越界 → 拒绝;合法 backoff 通过", async () => {
    const bad1 = await savePolicies(
      JSON.stringify([{ provider: "trae", backoff: { initialDelayMs: 0 } }]),
    );
    expect(bad1.ok).toBe(false);
    expect(bad1.message).toContain("backoff.initialDelayMs 必须是 正数(毫秒)");
    const bad2 = await savePolicies(
      JSON.stringify([{ provider: "trae", backoff: { maxDelayMs: -5 } }]),
    );
    expect(bad2.ok).toBe(false);
    expect(bad2.message).toContain("backoff.maxDelayMs 必须是 正数(毫秒)");
    const bad3 = await savePolicies(
      JSON.stringify([{ provider: "trae", backoff: { jitterRatio: 1.5 } }]),
    );
    expect(bad3.ok).toBe(false);
    expect(bad3.message).toContain("backoff.jitterRatio 必须是 0..1 之间的数");
    const good = await savePolicies(
      JSON.stringify([
        { provider: "trae", backoff: { initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 } },
      ]),
    );
    expect(good.ok).toBe(true);
  });

  it("rules 非数组 → 拒绝", async () => {
    const res = await savePolicies(JSON.stringify([{ provider: "trae", rules: "x" }]));
    expect(res.ok).toBe(false);
    expect(res.message).toContain("rules 必须是数组");
  });

  it("match 缺失 → 拒绝(引擎会整条丢弃,静默死规则)", async () => {
    const res = await savePolicies(
      JSON.stringify([{ provider: "trae", rules: [{ action: { retry: false } }] }]),
    );
    expect(res.ok).toBe(false);
    expect(res.message).toContain("match 必填且为对象");
    expect(res.message).toContain("整条丢弃");
  });

  it("match 空对象 → **通过**(2026-12-16 定案:合法的不限条件规则,匹配一切)", async () => {
    // 四项全空 = 一条普通的不限条件规则(匹配该 provider 的一切错误);
    // 「兜底规则」机制已删,校验层只判形状合法。建议放最后(首个命中即止)。
    const res = await savePolicies(
      JSON.stringify([
        {
          provider: "mrouter",
          rules: [
            { match: { kind: "rate_limit" }, action: { retry: true } },
            { match: {}, action: { cooldown: "00:00" } }, // 不限条件规则放最后
          ],
        },
      ]),
    );
    expect(res.ok).toBe(true);
  });

  it("match.status 非整数 → 拒绝;429 通过", async () => {
    const bad = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { status: 429.5 }, action: {} }] },
      ]),
    );
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("match.status 必须是整数");
    const good = await savePolicies(
      JSON.stringify([{ provider: "trae", rules: [{ match: { status: 429 }, action: {} }] }]),
    );
    expect(good.ok).toBe(true);
  });

  it("match.kind 空串 → 拒绝(引擎会当非法字段丢规则)", async () => {
    const bad = await savePolicies(
      JSON.stringify([{ provider: "trae", rules: [{ match: { kind: " " }, action: {} }] }]),
    );
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("match.kind 必须是非空字符串");
  });

  it("match.message 非法正则 / 超长 / 嵌套量词 → 拒绝(与引擎同一防护判定)", async () => {
    const badSyntax = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { message: "(" }, action: {} }] },
      ]),
    );
    expect(badSyntax.ok).toBe(false);
    expect(badSyntax.message).toContain("match.message");
    expect(badSyntax.message).toContain("正则语法错误");

    const tooLong = "a".repeat(513);
    const badLen = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { message: tooLong }, action: {} }] },
      ]),
    );
    expect(badLen.ok).toBe(false);
    expect(badLen.message).toContain("超过 512 字符上限");

    // ReDoS 形态:引擎 compileMessageRegex 拒绝 (a+)+;面板放行 = 静默死规则。
    const badRedos = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { message: "(a+)+" }, action: {} }] },
      ]),
    );
    expect(badRedos.ok).toBe(false);
    expect(badRedos.message).toContain("嵌套量词");
  });

  it("action 缺失 → 拒绝(引擎会整条丢弃)", async () => {
    const res = await savePolicies(
      JSON.stringify([{ provider: "trae", rules: [{ match: { kind: "auth" } }] }]),
    );
    expect(res.ok).toBe(false);
    expect(res.message).toContain("action 必填且为对象");
  });

  it("action 布尔字段给非布尔 → 拒绝", async () => {
    const res = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { kind: "auth" }, action: { retry: "yes" } }] },
      ]),
    );
    expect(res.ok).toBe(false);
    expect(res.message).toContain("action.retry 必须是布尔值");
  });

  it("action.cooldown 非法字符串/负数 → 拒绝;档位与秒数通过", async () => {
    const bad1 = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { kind: "auth" }, action: { cooldown: "xx" } }] },
      ]),
    );
    expect(bad1.ok).toBe(false);
    expect(bad1.message).toContain("action.cooldown 必须是");
    const bad2 = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { kind: "auth" }, action: { cooldown: -5 } }] },
      ]),
    );
    expect(bad2.ok).toBe(false);
    expect(bad2.message).toContain("action.cooldown 必须是");
    // 裸数字串("15")不认:数字语义是秒,字符串数字分钟会造成双语义。
    const bad3 = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { kind: "auth" }, action: { cooldown: "15" } }] },
      ]),
    );
    expect(bad3.ok).toBe(false);
    const good = await savePolicies(
      JSON.stringify([
        {
          provider: "trae",
          rules: [
            { match: { kind: "quota_exhausted" }, action: { cooldown: "long", banAccount: true } },
            { match: { kind: "rate_limit", status: 429 }, action: { cooldown: 120 } },
            { match: { code: "6004" }, action: { cooldown: "none" } },
          ],
        },
      ]),
    );
    expect(good.ok).toBe(true);
  });

  it("action.cooldown 时间点形态 \"HH:MM\" / \"utc HH:MM\" 通过(2026-12-15 (A))", async () => {
    const res = await savePolicies(
      JSON.stringify([
        {
          provider: "mrouter",
          rules: [
            { match: {}, action: { cooldown: "00:00" } }, // 北京 0 点(裸写)
            { match: { code: "6004" }, action: { cooldown: "utc 05:30" } },
            { match: { kind: "auth" }, action: { cooldown: "beijing 08:00" } },
          ],
        },
      ]),
    );
    expect(res.ok).toBe(true);
  });

  it("拒用的报错都指明第几项第几条规则(可定位)", async () => {
    const res = await savePolicies(
      JSON.stringify([
        { provider: "trae", rules: [{ match: { kind: "auth" }, action: {} }] },
        {
          provider: "sensenova",
          rules: [{ match: { status: 1.5 }, action: {} }, { match: { kind: "x" }, action: {} }],
        },
      ]),
    );
    expect(res.ok).toBe(false);
    // 第 2 项 provider=sensenova,第 1 条规则,match.status。
    expect(res.message).toContain('第 2 项(provider="sensenova")');
    expect(res.message).toContain("第 1 条规则");
    expect(res.message).toContain("match.status");
  });
});
