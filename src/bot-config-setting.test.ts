/**
 * bot 组配置真源单测（用户 m02265/m02331 定案：bot 配置统一到 bot_setting 表）。
 * 直接测两行的 resolver：从 fake db.get 读键 → 缺省/钳制/布尔语义。
 * 两行 import 各自 resolver（公开导出）不违反行隔离——测试不是行。
 */
import { describe, expect, it } from "vitest";
import { resolveSnowLumaConfig } from "./bot-channel-row.js";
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

describe("bot-channel resolveSnowLumaConfig：只读 bot_setting", () => {
  it("缺省值：autoStart 开、默认端口/目录/心跳", () => {
    const db = fakeBotSetting();
    const cfg = resolveSnowLumaConfig(db);
    expect(cfg.autoStart).toBe(true);
    expect(cfg.port).toBe(63717);
    expect(cfg.dir).toBe("D:\\projects\\bot\\SnowLuma-v1.14.13-win-x64-lite");
    expect(cfg.heartbeatMs).toBe(60_000);
    expect(db.reads).toContain("bot.channel.snowLuma.autoStart");
    expect(db.reads).toContain("bot.channel.snowLuma.port");
    expect(db.reads).toContain("bot.channel.snowLuma.dir");
    expect(db.reads).toContain("bot.channel.snowLuma.heartbeatMs");
  });

  it("bot_setting 显式值生效（autoStart=0 / 端口 / 目录 / 心跳钳制）", () => {
    const cfg = resolveSnowLumaConfig(
      fakeBotSetting({
        "bot.channel.snowLuma.autoStart": "0",
        "bot.channel.snowLuma.port": "12345",
        "bot.channel.snowLuma.dir": "D:\\custom\\SnowLuma",
        "bot.channel.snowLuma.heartbeatMs": "999999999",
      }),
    );
    expect(cfg.autoStart).toBe(false);
    expect(cfg.port).toBe(12345);
    expect(cfg.dir).toBe("D:\\custom\\SnowLuma");
    expect(cfg.heartbeatMs).toBe(3_600_000);
  });

  it("非法端口回落默认；心跳低于下限钳到下限", () => {
    const cfg = resolveSnowLumaConfig(
      fakeBotSetting({
        "bot.channel.snowLuma.port": "99999",
        "bot.channel.snowLuma.heartbeatMs": "1",
      }),
    );
    expect(cfg.port).toBe(63717);
    expect(cfg.heartbeatMs).toBe(5_000);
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
        "bot.notify.targets": JSON.stringify([{ kind: "group", id: "20002" }]),
        "bot.mhy.signin.ownerQQ": "111111",
      }),
    );
    expect(cfg.notifyTargets).toEqual([{ kind: "group", id: "20002" }]);
  });
});
