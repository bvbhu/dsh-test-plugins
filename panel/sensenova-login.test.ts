/**
 * SenseNova「是否登录」开关（用户 2026-12-21 渠道页定案 ②）—— 设置键 ↔ 进程内冻结态。
 *
 * 钉住：
 * - 默认（缺键 / "0" / 脏值）保持冻结（2026-12-18 定案不因新增开关默认放开）；
 * - 只有明确 "1" 才解冻；
 * - 经 saveSettings 写 `sensenova.login_enabled` 立即同步 `SENSENOVA_LOGIN_STATE.frozen`；
 * - 经 getSettings 读时按库里值同步（含刚播种的缺省值），且不破坏「一次性读表」约束。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SENSENOVA_LOGIN_STATE } from "@as-one/core/src/config/credentials.js";
import { createOverviewDomain } from "./overview.js";
import type { PanelContext } from "./context.js";
import {
  SENSENOVA_LOGIN_ENABLED_SETTING,
  applySensenovaLoginSetting,
  sensenovaLoginFrozenOf,
  syncSensenovaLoginFrozen,
} from "./sensenova-login.js";

interface RepoFake {
  rows: Map<string, string>;
  entriesCalls: string[];
  getCalls: string[];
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
      if (value === null) rows.delete(key);
      else rows.set(key, value);
    },
  };
  return self;
}

function ctxWith(setting: RepoFake): PanelContext {
  return {
    db: { setting, botSetting: makeRepo() },
    keyProvider: { getKey: () => "sk-test" },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
  } as unknown as PanelContext;
}

const deps = { realModelMap: () => new Map() };
const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;

beforeEach(() => {
  SENSENOVA_LOGIN_STATE.frozen = true;
});

afterEach(() => {
  SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
});

describe("sensenovaLoginFrozenOf：设置值 → 是否冻结", () => {
  it("只有明确 \"1\" 才解冻；缺省 / \"0\" / 脏值一律冻结", () => {
    expect(sensenovaLoginFrozenOf("1")).toBe(false);
    expect(sensenovaLoginFrozenOf(" 1 ")).toBe(false);
    expect(sensenovaLoginFrozenOf("0")).toBe(true);
    expect(sensenovaLoginFrozenOf("")).toBe(true);
    expect(sensenovaLoginFrozenOf(null)).toBe(true);
    expect(sensenovaLoginFrozenOf(undefined)).toBe(true);
    expect(sensenovaLoginFrozenOf("true")).toBe(true);
    expect(sensenovaLoginFrozenOf("yes")).toBe(true);
  });
});

describe("applySensenovaLoginSetting：createPanel 启动时按库里的值恢复冻结态", () => {
  it("缺键 → 冻结（默认）；\"1\" → 解冻；\"0\" → 冻结", () => {
    SENSENOVA_LOGIN_STATE.frozen = false;
    applySensenovaLoginSetting(ctxWith(makeRepo()));
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(true);

    applySensenovaLoginSetting(ctxWith(makeRepo({ [SENSENOVA_LOGIN_ENABLED_SETTING]: "1" })));
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(false);

    applySensenovaLoginSetting(ctxWith(makeRepo({ [SENSENOVA_LOGIN_ENABLED_SETTING]: "0" })));
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(true);
  });
});

describe("经 getSettings / saveSettings 读写开关", () => {
  it("设置键已登记进 SETTING_FIELDS（hidden），缺键播种默认 \"0\" 且保持冻结", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting), deps);
    SENSENOVA_LOGIN_STATE.frozen = false; // 先放成可变，验证 getSettings 会按库里的值纠正
    const read = await dom.methods.getSettings();
    expect(read.values[SENSENOVA_LOGIN_ENABLED_SETTING]).toBe("0");
    expect(setting.rows.get(SENSENOVA_LOGIN_ENABLED_SETTING)).toBe("0");
    expect(read.specs.find((s) => s.key === SENSENOVA_LOGIN_ENABLED_SETTING)?.hidden).toBe(true);
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(true);
    // getSettings 仍是一次性读表：没有逐键 get。
    expect(setting.getCalls).toEqual([]);
    expect(setting.entriesCalls).toEqual([""]);
  });

  it("saveSettings 打开 → 落库 \"1\" 且立即解冻；再关闭 → 落库 \"0\" 且冻结", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting), deps);

    const on = await dom.methods.saveSettings({ [SENSENOVA_LOGIN_ENABLED_SETTING]: true });
    expect(on.ok).toBe(true);
    expect(setting.rows.get(SENSENOVA_LOGIN_ENABLED_SETTING)).toBe("1");
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(false);

    const off = await dom.methods.saveSettings({ [SENSENOVA_LOGIN_ENABLED_SETTING]: "false" });
    expect(off.ok).toBe(true);
    expect(setting.rows.get(SENSENOVA_LOGIN_ENABLED_SETTING)).toBe("0");
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(true);
  });

  it("getSettings 按库里的 \"1\" 解冻（例如外部脚本直接写库后刷新面板）", async () => {
    const setting = makeRepo({ [SENSENOVA_LOGIN_ENABLED_SETTING]: "1" });
    const dom = createOverviewDomain(ctxWith(setting), deps);
    await dom.methods.getSettings();
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(false);
  });
});

describe("syncSensenovaLoginFrozen", () => {
  it("返回同步后的冻结态", () => {
    expect(syncSensenovaLoginFrozen("1")).toBe(false);
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(false);
    expect(syncSensenovaLoginFrozen("0")).toBe(true);
    expect(SENSENOVA_LOGIN_STATE.frozen).toBe(true);
  });
});
