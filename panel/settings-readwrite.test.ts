/**
 * 设置数据层回归测试(用户 m02265/m02331 定案「设置页升格」配套)。
 *
 * 钉住三件事:
 * 1. getSettings 必须**一次性**读 setting 表(entries(""))进 Map,不能再逐 spec get();
 *    缺键照旧播种默认值、values 扁平视图与 sections 同源。
 * 2. getBotSettings / saveBotSettings 走**独立 bot_setting 表**,与 setting 互不污染;
 *    校验复用 saveSettings 的规则(未知键拒绝、bool/int 规范化)。
 * 3. saveSettings / saveBotSettings 同时收嵌套 `{section:{key:v}}` 与扁平 `{"a.b":v}`
 *    两种提交形状 —— client 半的 savePanelSettings 直接发扁平 values。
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

describe("getSettings 批量读", () => {
  it("只调一次 entries(\"\")，不逐 spec get；缺键播种并回显，values 与 sections 同源", async () => {
    const setting = makeRepo({ "ui.recent_limit": "42" });
    const botSetting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, botSetting), deps);

    const read = await dom.methods.getSettings();

    // 核心性能约束:一次全表读,零逐键 get。
    expect(setting.entriesCalls).toEqual([""]);
    expect(setting.getCalls).toEqual([]);
    expect(read.sections.ui["ui.recent_limit"]).toBe("42");
    expect(read.values["ui.recent_limit"]).toBe("42");
    // 缺键播种:gateway.port 默认 4000、ui.sidebar_enabled 默认 1。
    expect(read.values["gateway.port"]).toBe("4000");
    expect(read.values["ui.sidebar_enabled"]).toBe("1");
    expect(setting.rows.get("gateway.port")).toBe("4000");
    expect(setting.rows.get("ui.sidebar_enabled")).toBe("1");
    // sections 与 values 对同一键必须一致。
    expect(read.sections.gateway["gateway.port"]).toBe(read.values["gateway.port"]);
  });

  it("已存在的非空值不被默认覆盖", async () => {
    const setting = makeRepo({ "gateway.port": "49998", "ui.sidebar_enabled": "0" });
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const read = await dom.methods.getSettings();
    expect(read.values["gateway.port"]).toBe("49998");
    expect(read.values["ui.sidebar_enabled"]).toBe("0");
  });
});

describe("saveSettings 校验(两种提交形状)", () => {
  it("嵌套 payload 按规格规范化并落库", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const res = await dom.methods.saveSettings({
      gateway: { port: "5123" },
      ui: { sidebar_enabled: "false" },
    });
    expect(res.ok).toBe(true);
    expect(setting.rows.get("gateway.port")).toBe("5123");
    expect(setting.rows.get("ui.sidebar_enabled")).toBe("0");
  });

  it("扁平 payload(client savePanelSettings 的形状)同样落库", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const res = await dom.methods.saveSettings({
      "gateway.port": "4001",
      "ui.sidebar_enabled": "1",
    });
    expect(res.ok).toBe(true);
    expect(setting.rows.get("gateway.port")).toBe("4001");
    expect(setting.rows.get("ui.sidebar_enabled")).toBe("1");
  });

  it("未知键 / 越界整数被拒绝,不落库", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    expect((await dom.methods.saveSettings({ "gateway.unknown": "x" })).ok).toBe(false);
    expect((await dom.methods.saveSettings({ "gateway.port": "70000" })).ok).toBe(false);
    expect(setting.rows.size).toBe(0);
  });
});

describe("bot_setting 读写", () => {
  it("getBotSettings 独立播种 bot_setting,不碰 setting 表", async () => {
    const setting = makeRepo();
    const botSetting = makeRepo({ "bot.channel.snowLuma.port": "9999" });
    const dom = createOverviewDomain(ctxWith(setting, botSetting), deps);

    const read = await dom.methods.getBotSettings();

    expect(botSetting.entriesCalls).toEqual([""]);
    // 显式值优先,不被默认覆盖。
    expect(read.values["bot.channel.snowLuma.port"]).toBe("9999");
    // 其余键仍按默认播种（m07761 后 tier/wakeup 已移出设置页，不再有对应 spec）。
    expect(read.values["bot.persona.path"]).toBe("");
    expect(botSetting.rows.get("bot.persona.path")).toBe("");
    // setting 表完全没被写过 bot 键。
    expect([...setting.rows.keys()].some((k) => k.startsWith("bot."))).toBe(false);
  });

  it("getBotSettings 按两段段名分组（bot.channel / bot.mhy / bot.notify / bot.persona / bot.chime / bot.qoder）", async () => {
    // 回归：段名曾按第一个点截断，全部落进 "bot"，而设置页按 bot.channel 读值
    // → 所有 Bot 字段显示为空（用户 m01738 截图的空表单）。
    const botSetting = makeRepo({ "bot.channel.snowLuma.port": "63717" });
    const dom = createOverviewDomain(ctxWith(makeRepo(), botSetting), deps);

    const read = await dom.methods.getBotSettings();

    expect(Object.keys(read.sections).sort()).toEqual([
      "bot.channel",
      "bot.chime",
      "bot.mhy",
      "bot.notify",
      "bot.persona",
      "bot.qoder",
    ]);
    // 每个值都能在「它所属的两段段名」下取回——这是 UI 的实际读取路径。
    expect(read.sections["bot.channel"]?.["bot.channel.snowLuma.port"]).toBe("63717");
    expect(read.sections["bot.mhy"]?.["bot.mhy.yunzai.port"]).toBe("2536");
    // 通知多目标替代旧单 QQ 设置（m08493）；默认 JSON 数组，不再显示 owner 语义。
    expect(read.sections["bot.notify"]?.["bot.notify.targets"]).toBe("[]");
    expect(read.specs.some((s) => s.key === "bot.owner.qq")).toBe(false);
    expect(read.specs.some((s) => s.key === "bot.mhy.signin.ownerQQ")).toBe(false);
    // 人设键（用户 m05438，m07761 简化为只留路径）：路径为空 = 不注入。
    expect(read.sections["bot.persona"]?.["bot.persona.path"]).toBe("");
    expect(read.specs.some((s) => s.key === "bot.persona.enabled")).toBe(false);
    // 提示音键（用户 m07165 定案：内置名或外部文件路径；m06946：默认取生态
    // 用得多的 opencode 三音）—— 总开关默认开、事件音源缺省 = 事件同名内置音。
    expect(read.sections["bot.chime"]?.["bot.chime.enabled"]).toBe("1");
    expect(read.sections["bot.chime"]?.["bot.chime.sound.done"]).toBe("done");
    expect(read.sections["bot.chime"]?.["bot.chime.sound.question"]).toBe("question");
    expect(read.sections["bot.chime"]?.["bot.chime.sound.error"]).toBe("error");
    // str 字段带候选提示（datalist）：既可选内置音名，也可粘贴自定义路径。
    const doneSpec = read.specs.find((s) => s.key === "bot.chime.sound.done");
    expect(doneSpec?.kind).toBe("str");
    expect(doneSpec?.suggestions?.some((o) => o.value === "ringtone")).toBe(true);
    // Qoder 手动到期（用户 m11099）：空默认、str 类型，进入 bot.qoder 段。
    expect(read.sections["bot.qoder"]?.["bot.qoder.manualExpiry"]).toBe("");
    const manualSpec = read.specs.find((s) => s.key === "bot.qoder.manualExpiry");
    expect(manualSpec?.kind).toBe("str");
  });

  it("saveBotSettings 校验后写 bot_setting,与 setting 解耦", async () => {
    const setting = makeRepo();
    const botSetting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, botSetting), deps);

    const ok = await dom.methods.saveBotSettings({
      "bot.channel.snowLuma.port": "63888",
      "bot.persona.path": "my-persona.md",
    });
    expect(ok.ok).toBe(true);
    expect(botSetting.rows.get("bot.channel.snowLuma.port")).toBe("63888");
    expect(botSetting.rows.get("bot.persona.path")).toBe("my-persona.md");
    expect(setting.rows.size).toBe(0);

    // 未知键拒绝。
    const bad = await dom.methods.saveBotSettings({ "bot.made.up": "x" });
    expect(bad.ok).toBe(false);
  });

  it("bot 键不能经 saveSettings 写进 setting 表(未知键)", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const res = await dom.methods.saveSettings({ "bot.channel.snowLuma.port": "1" });
    expect(res.ok).toBe(false);
    expect(setting.rows.size).toBe(0);
  });
});
