/**
 * `scheduler.cooldown_overrides` 三形态深校验回归测试(2026-12-15,
 * docs/cooldown-persistence-task.md §三、§五)。
 *
 * 钉住三件事:
 * 1. 三形态(固定时长分钟 / 北京时刻 `"HH:MM"` / UTC 时刻 `"utc HH:MM"`)各有一个通过用例;
 * 2. 坏值全部拒绝并指明 provider 与原因(负数、`"25:00"`、`"12:60"`、非法前缀
 *    `"xyz 08:00"`、非字符串非数字),且**不落库** —— 用户配置坏值不能被静默存进去;
 * 3. 后端校验口径与引擎 `core/scheduler/cooldown-target.ts` 的 `parseCooldownOverride`
 *    对齐(引擎对坏值丢弃 + warn;面板放行 = 静默死配置)。
 *
 * 为什么经 saveSettings 测:saveSettings 是 `ProviderRetryCooldown` 组件的实际写路径,
 * 顺带钉住「该键已注册」与「深校验确实接在写路径上」。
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
const KEY = "scheduler.cooldown_overrides";

async function saveOverrides(payload: unknown): Promise<{ ok: boolean; message?: string }> {
  const setting = makeRepo();
  const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
  return (await dom.methods.saveSettings({ [KEY]: payload })) as { ok: boolean; message?: string };
}

describe("scheduler.cooldown_overrides 三形态通过用例", () => {
  it("固定时长:正数分钟落库", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const res = await dom.methods.saveSettings({ [KEY]: JSON.stringify({ sensenova: 1, mrouter: 600 }) });
    expect(res.ok).toBe(true);
    expect(JSON.parse(setting.rows.get(KEY)!)).toEqual({ sensenova: 1, mrouter: 600 });
  });

  it("北京时刻:裸写 \"HH:MM\" 落库(裸写 = 北京)", async () => {
    const res = await saveOverrides(JSON.stringify({ mrouter: "00:00" }));
    expect(res.ok).toBe(true);
  });

  it("UTC 时刻:\"utc HH:MM\" 落库", async () => {
    const res = await saveOverrides(JSON.stringify({ openrouter: "utc 00:00" }));
    expect(res.ok).toBe(true);
  });

  it("显式北京前缀 \"beijing 08:00\" 也通过(与裸写等价)", async () => {
    const res = await saveOverrides(JSON.stringify({ amdtokenfactory: "beijing 08:00" }));
    expect(res.ok).toBe(true);
  });

  it("单位数小时 \"8:00\" 允许(引擎同为 1-2 位小时)", async () => {
    const res = await saveOverrides(JSON.stringify({ fortytwo: "8:00" }));
    expect(res.ok).toBe(true);
  });

  it("空对象通过(清空全部覆盖)", async () => {
    const res = await saveOverrides("{}");
    expect(res.ok).toBe(true);
  });
});

describe("scheduler.cooldown_overrides 坏值拒绝用例", () => {
  it("负数分钟 → 拒绝且不落库", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const res = await dom.methods.saveSettings({ [KEY]: JSON.stringify({ trae: -1 }) });
    expect(res.ok).toBe(false);
    expect(res.message).toContain(`${KEY}.trae`);
    expect(res.message).toContain("正数(分钟)");
    expect(setting.rows.has(KEY)).toBe(false);
  });

  it("零分钟 → 拒绝", async () => {
    const res = await saveOverrides(JSON.stringify({ trae: 0 }));
    expect(res.ok).toBe(false);
  });

  it("非法时刻 \"25:00\" → 拒绝", async () => {
    const res = await saveOverrides(JSON.stringify({ mrouter: "25:00" }));
    expect(res.ok).toBe(false);
    expect(res.message).toContain("超出范围");
  });

  it("非法分钟 \"12:60\" → 拒绝", async () => {
    const res = await saveOverrides(JSON.stringify({ mrouter: "12:60" }));
    expect(res.ok).toBe(false);
    expect(res.message).toContain("超出范围");
  });

  it("非法前缀 \"xyz 08:00\" → 拒绝", async () => {
    const res = await saveOverrides(JSON.stringify({ mrouter: "xyz 08:00" }));
    expect(res.ok).toBe(false);
    expect(res.message).toContain(`${KEY}.mrouter`);
  });

  it("非字符串非数字(对象/布尔/null) → 拒绝", async () => {
    for (const bad of [{}, true, null, ["08:00"]]) {
      const res = await saveOverrides(JSON.stringify({ mrouter: bad }));
      expect(res.ok).toBe(false);
      expect(res.message).toContain(`${KEY}.mrouter`);
    }
  });

  it("空字符串 → 拒绝", async () => {
    const res = await saveOverrides(JSON.stringify({ mrouter: "  " }));
    expect(res.ok).toBe(false);
  });

  it("顶层非对象 → 拒绝", async () => {
    const res = await saveOverrides(JSON.stringify([1, 2]));
    expect(res.ok).toBe(false);
    expect(res.message).toContain("应为对象");
  });

  it("报错指明是哪个 provider", async () => {
    const res = await saveOverrides(
      JSON.stringify({ sensenova: 1, mrouter: "25:00" }),
    );
    expect(res.ok).toBe(false);
    expect(res.message).toContain(".mrouter");
  });
});
