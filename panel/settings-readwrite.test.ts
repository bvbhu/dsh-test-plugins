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
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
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

function ctxWith(
  setting: RepoFake,
  botSetting: RepoFake,
  botIdentity?: PanelContext["db"]["botIdentity"],
): PanelContext {
  return {
    db: { setting, botSetting, ...(botIdentity ? { botIdentity } : {}) },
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

  it("gateway.mode 三值枚举：非法值被拒、旧键 gateway.dsh_via_port 不再是已知键", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    for (const mode of ["off", "external", "all"]) {
      const res = await dom.methods.saveSettings({ "gateway.mode": mode });
      expect(res.ok).toBe(true);
      expect(setting.rows.get("gateway.mode")).toBe(mode);
    }
    expect((await dom.methods.saveSettings({ "gateway.mode": "banana" })).ok).toBe(false);
    expect(setting.rows.get("gateway.mode")).toBe("all");
    expect((await dom.methods.saveSettings({ "gateway.dsh_via_port": "0" })).ok).toBe(false);
  });

  it("gateway.mode 迁移：缺新键时按旧键推导（0→external，其它/缺失→all）并播种", async () => {
    for (const [legacy, expected] of [
      ["0", "external"],
      ["1", "all"],
      [undefined, "all"],
    ] as const) {
      const seed: Record<string, string> = legacy === undefined ? {} : { "gateway.dsh_via_port": legacy };
      const setting = makeRepo(seed);
      const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
      const read = await dom.methods.getSettings();
      expect(read.values["gateway.mode"]).toBe(expected);
      expect(setting.rows.get("gateway.mode")).toBe(expected);
      // specs 里是 enum 三值，旧复选框不再渲染
      const spec = read.specs.find((s) => s.key === "gateway.mode");
      expect(spec?.kind).toBe("enum");
      expect(spec?.options?.map((o) => o.value)).toEqual(["off", "external", "all"]);
      expect(read.specs.some((s) => s.key === "gateway.dsh_via_port")).toBe(false);
    }
  });
});

describe("签到设备号派生开关已移除(2026-12-20 用户定案:设备号登录时确定)", () => {
  it("trae.checkin.derived_device_id 不再是已知设置键:保存被拒且不落库", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const on = await dom.methods.saveSettings({ "trae.checkin.derived_device_id": true });
    expect(on.ok).toBe(false);
    expect(setting.rows.has("trae.checkin.derived_device_id")).toBe(false);
  });

  it("getSettings 不下发该键的值、归属段或 spec", async () => {
    const dom = createOverviewDomain(ctxWith(makeRepo(), makeRepo()), deps);
    const read = await dom.methods.getSettings();
    expect(read.values["trae.checkin.derived_device_id"]).toBeUndefined();
    expect(read.sections["trae"]?.["trae.checkin.derived_device_id"]).toBeUndefined();
    expect(read.specs.find((s) => s.key === "trae.checkin.derived_device_id")).toBeUndefined();
  });
});

describe("bot_setting 读写", () => {
  it("getBotSettings 独立播种 bot_setting,不碰 setting 表", async () => {
    const setting = makeRepo();
    const botSetting = makeRepo({ "bot.mhy.yunzai.port": "9999" });
    const dom = createOverviewDomain(ctxWith(setting, botSetting), deps);

    const read = await dom.methods.getBotSettings();

    expect(botSetting.entriesCalls).toEqual([""]);
    // 显式值优先,不被默认覆盖。
    expect(read.values["bot.mhy.yunzai.port"]).toBe("9999");
    // 其余键仍按默认播种（m07761 后 tier/wakeup 已移出设置页，不再有对应 spec）。
    // bot.persona.path 已不再投影到设置页（2026-12-01 第三批），改验仍在的键。
    expect(read.values["bot.mhy.persona"]).toBe("");
    expect(botSetting.rows.get("bot.mhy.persona")).toBe("");
    // setting 表完全没被写过 bot 键。
    expect([...setting.rows.keys()].some((k) => k.startsWith("bot."))).toBe(false);
  });

  it("getBotSettings 按两段段名分组（bot.api / bot.channel / bot.chat / bot.chime / bot.md 等）", async () => {
    // 回归：段名曾按第一个点截断，全部落进 "bot"，而设置页按 bot.mhy 读值
    // → 所有 Bot 字段显示为空（用户 m01738 截图的空表单）。
    const botSetting = makeRepo({ "bot.mhy.yunzai.port": "2537" });
    const dom = createOverviewDomain(ctxWith(makeRepo(), botSetting), deps);

    const read = await dom.methods.getBotSettings();

    expect(Object.keys(read.sections).sort()).toEqual([
      "bot.api",
      "bot.channel",
      "bot.chat",
      "bot.chime",
      "bot.commandpanel",
      "bot.md",
      "bot.media",
      "bot.mhy",
      "bot.notify",
      "bot.owner",
    ]);
    // QQ 指令面板同步开关（task-80 / 用户 m20069 定案）：落在 bot.commandpanel 段。
    expect(read.sections["bot.commandpanel"]?.["bot.commandpanel.enabled"]).toBe("1");
    // 图片留存（用户 2026-12-02 定案）：两键落在 bot.media 段，默认值回显。
    expect(read.sections["bot.media"]?.["bot.media.keep.count"]).toBe("200");
    expect(read.sections["bot.media"]?.["bot.media.keep.days"]).toBe("0");
    // 每个值都能在「它所属的两段段名」下取回——这是 UI 的实际读取路径。
    expect(read.sections["bot.mhy"]?.["bot.mhy.yunzai.port"]).toBe("2537");
    // 通知多目标替代旧单 QQ 设置（m08493）；默认 JSON 数组，不再显示 owner 语义。
    expect(read.sections["bot.notify"]?.["bot.notify.targets"]).toBe("[]");
    expect(read.specs.some((s) => s.key === "bot.owner.qq")).toBe(false);
    expect(read.specs.some((s) => s.key === "bot.mhy.signin.ownerQQ")).toBe(false);
    // 人设：旧 bot.persona.path 不再投影到设置页（用户 2026-12-01 第三批定案），
    // 后端仍读该键作历史兜底；按账号人设改由 bot.mhy.persona / bot.channel.qqbot.persona 承担。
    expect(read.specs.some((s) => s.key === "bot.persona.path")).toBe(false);
    expect(read.specs.some((s) => s.key === "bot.persona.enabled")).toBe(false);
    expect(read.sections["bot.mhy"]?.["bot.mhy.persona"]).toBe("");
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
    // Markdown 长图字体（用户 2026-12-06 m25767 定案）：两键落在 bot.md 段，
    // **默认空串 = 自动**（沿用 runtime 现有字体查找，既有语义不变）。
    expect(read.sections["bot.md"]?.["bot.md.font.regular"]).toBe("");
    expect(read.sections["bot.md"]?.["bot.md.font.bold"]).toBe("");
    expect(read.mdFont?.regular.configured).toBe(false);
    expect(read.mdFont?.bold.configured).toBe(false);
  });

  it("Markdown 长图字体：填了路径就如实回显文件在不在（用户 2026-12-06 m25767 定案）", async () => {
    // 面板只回答「填的路径能不能用」；挑哪套字体归 runtime（src/md-image.ts），
    // 面板不替它挑（抄一份规则就会漂移）。
    const dir = mkdtempSync(join(tmpdir(), "as-one-md-font-"));
    const file = join(dir, "alpha.ttf");
    writeFileSync(file, "abcd");
    try {
      const botSetting = makeRepo({ "bot.md.font.regular": file });
      const dom = createOverviewDomain(ctxWith(makeRepo(), botSetting), deps);

      const read = await dom.methods.getBotSettings();

      expect(read.sections["bot.md"]?.["bot.md.font.regular"]).toBe(file);
      expect(read.mdFont?.regular.configured).toBe(true);
      expect(read.mdFont?.regular.exists).toBe(true);
      expect(read.mdFont?.regular.size).toBe(4);
      // 没填的一路仍是「自动」。
      expect(read.mdFont?.bold.configured).toBe(false);
      // 不存在的路径要明说（面板说谎 = 用户以为配好了）。
      const missing = await createOverviewDomain(
        ctxWith(makeRepo(), makeRepo({ "bot.md.font.bold": join(dir, "missing.ttf") })),
        deps,
      ).methods.getBotSettings();
      expect(missing.mdFont?.bold.configured).toBe(true);
      expect(missing.mdFont?.bold.exists).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("通知目标只回私聊：群条目在展示层被丢弃（用户 2026-12-04 定案 / QQ 群主动消息 40034105）", async () => {
    // 后端 task-109 已把群从 bot.notify.targets 丢弃；面板侧同步收口，
    // 免得出现「配得上、永远收不到」的静默失效（历史配置里的群条目不展示）。
    const botSetting = makeRepo({
      "bot.notify.targets": JSON.stringify([
        { kind: "private", id: "openid-private-1" },
        { kind: "group", id: "openid-group-1" },
      ]),
    });
    const botIdentity = {
      get: (kind: string, openid: string) =>
        kind === "private" && openid === "openid-private-1"
          ? {
              kind: "private" as const,
              openid,
              nickname: "小明",
              avatar: null,
              allow_proactive_msg: 1,
              state: "ok" as const,
              source: "event" as const,
              updated_at: Date.now(),
            }
          : undefined,
      set: () => undefined,
      list: () => [],
    };
    const dom = createOverviewDomain(ctxWith(makeRepo(), botSetting, botIdentity), deps);

    const read = await dom.methods.getBotSettings();

    // 只剩私聊一条；群条目不出现（不是报错、也不是渲染成可编辑的群行）。
    expect(read.notifyTargets?.map((t) => t.openid)).toEqual(["openid-private-1"]);
    // 值本身原样回显（后端真源不动，写回不受影响）。
    expect(read.sections["bot.notify"]?.["bot.notify.targets"]).toContain("openid-group-1");
  });

  it("saveBotSettings 校验后写 bot_setting,与 setting 解耦", async () => {
    const setting = makeRepo();
    const botSetting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, botSetting), deps);

    const ok = await dom.methods.saveBotSettings({
      "bot.mhy.yunzai.port": "63888",
      "bot.mhy.persona": "cyrene.md",
    });
    expect(ok.ok).toBe(true);
    expect(botSetting.rows.get("bot.mhy.yunzai.port")).toBe("63888");
    expect(botSetting.rows.get("bot.mhy.persona")).toBe("cyrene.md");
    expect(setting.rows.size).toBe(0);

    // 未知键拒绝。
    const bad = await dom.methods.saveBotSettings({ "bot.made.up": "x" });
    expect(bad.ok).toBe(false);
  });

  it("字体路径写入前把 ~ 展开成绝对路径（其余键原样，m25767）", async () => {
    // runtime 侧直接拿绝对路径用，不必再处理 `~`（跨模块记着展开规则容易漏）。
    const setting = makeRepo();
    const botSetting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, botSetting), deps);

    const ok = await dom.methods.saveBotSettings({
      "bot.md.font.regular": "~/fonts/alpha.ttf",
      "bot.md.font.bold": "",
      "bot.chime.sound.done": "~/audio/a.mp3",
    });
    expect(ok.ok).toBe(true);
    expect(botSetting.rows.get("bot.md.font.regular")).toBe(
      join(homedir(), "fonts", "alpha.ttf"),
    );
    // 留空仍是空 = 自动（不改既有语义）。
    expect(botSetting.rows.get("bot.md.font.bold")).toBe("");
    // 非字体键原样写入：提示音音源的 `~` 由它自己的消费侧展开，不改它的语义。
    expect(botSetting.rows.get("bot.chime.sound.done")).toBe("~/audio/a.mp3");
  });

  it("bot 键不能经 saveSettings 写进 setting 表(未知键)", async () => {
    const setting = makeRepo();
    const dom = createOverviewDomain(ctxWith(setting, makeRepo()), deps);
    const res = await dom.methods.saveSettings({ "bot.mhy.yunzai.port": "1" });
    expect(res.ok).toBe(false);
    expect(setting.rows.size).toBe(0);
  });
});
