/**
 * bot 组配置真源单测（用户 m02265/m02331 定案：bot 配置统一到 bot_setting 表）。
 * 直接测两行的 resolver：从 fake db.get 读键 → 缺省/钳制/布尔语义。
 * 两行 import 各自 resolver（公开导出）不违反行隔离——测试不是行。
 */
import { describe, expect, it } from "vitest";
import { resolveQqbotCredential } from "./bot-channel-row.js";
import { resolveConfig as resolveMhyConfig } from "./bot-mhy-row.js";

/** 假 bot_setting 表：key → v，get 返回 {v} 与真实 repo 同形。 */
function fakeBotSetting(rows: Record<string, string> = {}) {
  const reads: string[] = [];
  return {
    reads,
    get(key: string): { v: string } | undefined {
      reads.push(key);
      return key in rows ? { v: rows[key] } : undefined;
    },
  };
}

describe("bot-channel resolveQqbotCredential：只读 bot_setting（QQ 官方机器人凭据）", () => {
  it("缺省：appId/secret 均为空串（缺凭据由行 warn 后不连）", () => {
    const db = fakeBotSetting();
    expect(resolveQqbotCredential(db)).toEqual({ appId: "", secret: "" });
    expect(db.reads).toContain("bot.channel.qqbot.appId");
    expect(db.reads).toContain("bot.channel.qqbot.secret");
  });

  it("显式值生效并 trim", () => {
    expect(
      resolveQqbotCredential(
        fakeBotSetting({
          "bot.channel.qqbot.appId": " 1906587396 ",
          "bot.channel.qqbot.secret": " abc ",
        }),
      ),
    ).toEqual({ appId: "1906587396", secret: "abc" });
  });
});

describe("bot-mhy resolveConfig：只读 bot_setting（签到直推目标走 notify 多目标契约）", () => {
  it("显式值生效（yunzai/signin 全键；直推目标读 bot.notify.targets）", async () => {
    const cfg = await resolveMhyConfig(
      fakeBotSetting({
        "bot.mhy.yunzai.dir": "D:\\custom\\yunzai",
        "bot.mhy.yunzai.port": "7777",
        "bot.mhy.yunzai.autoStart": "0",
        "bot.mhy.yunzai.heartbeatMs": "999999999",
        "bot.mhy.signin.enabled": "0",
        "bot.mhy.signin.time": "12:34",
        "bot.notify.targets": JSON.stringify([{ kind: "private", id: "123456" }]),
      }),
    );
    expect(cfg.yunzaiDir).toBe("D:\\custom\\yunzai");
    expect(cfg.yunzaiPort).toBe(7777);
    expect(cfg.yunzaiAutoStart).toBe(false);
    expect(cfg.heartbeatMs).toBe(3_600_000);
    expect(cfg.signinEnabled).toBe(false);
    expect(cfg.signinTime).toBe("12:34");
    expect(cfg.notifyTargets).toEqual([{ kind: "private", id: "123456" }]);
  });

  it("缺省/非法钳制：端口默认、心跳下限、签到时刻回落、直推目标缺省", async () => {
    const cfg = await resolveMhyConfig(
      fakeBotSetting({
        "bot.mhy.yunzai.port": "bad",
        "bot.mhy.yunzai.heartbeatMs": "1",
        "bot.mhy.signin.time": "99:99",
        "bot.mhy.signin.ownerQQ": "",
      }),
    );
    expect(cfg.yunzaiPort).toBe(2536);
    expect(cfg.heartbeatMs).toBe(5_000);
    expect(cfg.signinTime).toBe("00:02");
    expect(cfg.notifyTargets).toEqual([{ kind: "private", id: "3187192488" }]);
    expect(cfg.yunzaiAutoStart).toBe(true);
    expect(cfg.signinEnabled).toBe(true);
  });

  it("读序：bot.notify.targets 优先于历史 bot.mhy.signin.ownerQQ（兼容回退）", async () => {
    const cfg = await resolveMhyConfig(
      fakeBotSetting({
        "bot.notify.targets": JSON.stringify([{ kind: "private", id: "20002" }]),
        "bot.mhy.signin.ownerQQ": "111111",
      }),
    );
    expect(cfg.notifyTargets).toEqual([{ kind: "private", id: "20002" }]);
  });

  it("群不作为通知目标（用户 2026-12-04 定案）：全局目标只剩群 → 丢弃后回落 ownerQQ", async () => {
    // 群主动消息被 QQ 平台拒（40034105），所以读入侧就把群条目丢掉；
    // 整份列表因此「等于没配」→ 走回落链到还能用的私聊通道，而不是让通知静默消失。
    const cfg = await resolveMhyConfig(
      fakeBotSetting({
        "bot.notify.targets": JSON.stringify([{ kind: "group", id: "20002" }]),
        "bot.mhy.signin.ownerQQ": "111111",
      }),
    );
    expect(cfg.notifyTargets).toEqual([{ kind: "private", id: "111111" }]);
  });

  it("用户 2026-12-01 定案：bot.mhy.master/notify.targets/persona/workspace 生效", async () => {
    const cfg = await resolveMhyConfig(
      fakeBotSetting({
        "bot.mhy.master": " 10001 ",
        "bot.mhy.notify.targets": JSON.stringify([{ kind: "private", id: "10001" }, { kind: "group", id: "20002", remark: "测试群" }]),
        "bot.mhy.persona": "大肥鱼.md",
        "bot.mhy.workspace": "D:\\projects\\as-one",
        "bot.mhy.qqbot.token": "1905667918:S",
      }),
    );
    expect(cfg.masterQQ).toBe("10001");
    expect(cfg.notifyTargets).toEqual([
      { kind: "private", id: "10001" },
      { kind: "group", id: "20002", remark: "测试群" },
    ]);
    expect(cfg.chatPersona).toBe("大肥鱼.md");
    expect(cfg.chatWorkspace).toBe("D:\\projects\\as-one");
    expect(cfg.qqbotToken).toBe("1905667918:S");
  });

  it("bot.mhy.notify.targets 空数组=尊重删空（不回退全局）；缺键才回退", async () => {
    const empty = await resolveMhyConfig(
      fakeBotSetting({ "bot.mhy.notify.targets": "[]", "bot.notify.targets": JSON.stringify([{ kind: "private", id: "9" }]) }),
    );
    expect(empty.notifyTargets).toEqual([]); // 删空生效

    const missing = await resolveMhyConfig(
      fakeBotSetting({ "bot.notify.targets": JSON.stringify([{ kind: "private", id: "9" }]) }),
    );
    expect(missing.notifyTargets).toEqual([{ kind: "private", id: "9" }]); // 缺键回退全局
  });

  it("master 缺省回退 bot.owner.qq；非法 targets JSON 回退全局", async () => {
    const cfg = await resolveMhyConfig(
      fakeBotSetting({
        "bot.owner.qq": "3187192488",
        "bot.mhy.notify.targets": "{bad json",
      }),
    );
    expect(cfg.masterQQ).toBe("3187192488");
    expect(cfg.notifyTargets.length).toBeGreaterThan(0);
  });
});
