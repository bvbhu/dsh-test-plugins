/**
 * 人设「完整注入一次」+ 按来源 bot 选人设单测 —— 用户 2026-12-01 定案（batch2 §三.2/§三.3）。
 * 用户 2026-12-04 m25000 删档位后只剩「聊天人设 + 注入一次」，助理档的
 * personaInject 开关与按档位人设键相关用例已随之移除。
 */
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  chatPersonaDefaultNameOf,
  chatPersonaKeyOf,
  createPersonaInjector,
  fingerprintKeyOf,
  personaFileNameOf,
  readPersonaFileFromDir,
  sha1Fingerprint,
} from "./bot-persona-inject.js";

/** 内存 settings 替身：get/set 同表。 */
function memSettings(init: Record<string, string> = {}) {
  const map = new Map(Object.entries(init));
  return {
    map,
    get: (key: string) => map.get(key),
    set: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("键映射与默认值", () => {
  it("聊天人设按来源 bot 选键 + 缺省文件名", () => {
    expect(chatPersonaKeyOf("dsh")).toBe("bot.channel.qqbot.persona");
    expect(chatPersonaKeyOf("yunzai")).toBe("bot.mhy.persona");
    expect(chatPersonaDefaultNameOf("dsh")).toBe("deepseek-qq.md");
    expect(chatPersonaDefaultNameOf("yunzai")).toBe("cyrene.md");
  });

  it("personaFileNameOf：键缺失 → 缺省名；空串=显式不注入", () => {
    expect(personaFileNameOf("dsh", () => undefined)).toBe("deepseek-qq.md");
    expect(personaFileNameOf("yunzai", () => undefined)).toBe("cyrene.md");
    expect(personaFileNameOf("yunzai", (k) => (k === "bot.mhy.persona" ? " custom.md " : undefined))).toBe("custom.md");
    expect(personaFileNameOf("yunzai", (k) => (k === "bot.mhy.persona" ? "" : undefined))).toBe("");
  });

  it("sha1Fingerprint 取前 12 位，同内容稳定、不同内容不同", () => {
    const a = sha1Fingerprint("人设A");
    expect(a).toHaveLength(12);
    expect(sha1Fingerprint("人设A")).toBe(a);
    expect(sha1Fingerprint("人设B")).not.toBe(a);
  });
});

describe("createPersonaInjector：完整注入一次", () => {
  const setup = (init: Record<string, string> = {}, files: Record<string, string> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-persona-"));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text, "utf8");
    const s = memSettings(init);
    const injector = createPersonaInjector({
      settings: s.get,
      setSetting: s.set,
      readPersonaFile: (name) => readPersonaFileFromDir(dir, name),
    });
    return { injector, s, dir };
  };

  it("第一次注入完整人设段并记录指纹；第二次不再前置", () => {
    const { injector, s } = setup({ "bot.mhy.persona": "cyrene.md" }, { "cyrene.md": "我是昔涟。" });
    const first = injector.segmentFor("s1", "yunzai");
    expect(first).toBe("【人设】\n我是昔涟。\n\n");
    expect(s.get(fingerprintKeyOf("s1"))).toBe(sha1Fingerprint("我是昔涟。"));

    const second = injector.segmentFor("s1", "yunzai");
    expect(second).toBe(""); // 已注入同指纹
  });

  it("换人设（键值变化）→ 重新注入", () => {
    const { injector, s } = setup({ "bot.mhy.persona": "a.md" }, { "a.md": "人设A", "b.md": "人设B" });
    expect(injector.segmentFor("s1", "yunzai")).toContain("人设A");
    s.set("bot.mhy.persona", "b.md");
    expect(injector.segmentFor("s1", "yunzai")).toContain("人设B");
  });

  it("文件内容变化（同名换内容）→ 指纹变化 → 重新注入", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-persona2-"));
    writeFileSync(join(dir, "p.md"), "旧内容", "utf8");
    const s = memSettings({ "bot.mhy.persona": "p.md" });
    const injector = createPersonaInjector({
      settings: s.get,
      setSetting: s.set,
      readPersonaFile: (name) => readPersonaFileFromDir(dir, name),
    });
    expect(injector.segmentFor("s1", "yunzai")).toContain("旧内容");
    expect(injector.segmentFor("s1", "yunzai")).toBe("");
    writeFileSync(join(dir, "p.md"), "新内容", "utf8");
    expect(injector.segmentFor("s1", "yunzai")).toContain("新内容");
  });

  it("不同会话各自注入一次（指纹按会话隔离）", () => {
    const { injector } = setup({ "bot.mhy.persona": "a.md" }, { "a.md": "人设A" });
    expect(injector.segmentFor("s1", "yunzai")).toContain("人设A");
    expect(injector.segmentFor("s2", "yunzai")).toContain("人设A");
    expect(injector.segmentFor("s1", "yunzai")).toBe("");
  });

  it("按来源 bot 取不同人设键（dsh / yunzai 各一份）", () => {
    const { injector } = setup(
      { "bot.channel.qqbot.persona": "dsh.md", "bot.mhy.persona": "yz.md" },
      { "dsh.md": "助理人设", "yz.md": "聊天人设" },
    );
    expect(injector.segmentFor("s1", "dsh")).toContain("助理人设");
    expect(injector.segmentFor("s2", "yunzai")).toContain("聊天人设");
  });

  it("绑定级 personaPath 定义时本模块不介入（避免双份人设）", () => {
    const { injector } = setup({ "bot.mhy.persona": "a.md" }, { "a.md": "全局人设" });
    expect(injector.segmentFor("s1", "yunzai", "")).toBe("");
    expect(injector.segmentFor("s2", "yunzai", "own.md")).toBe("");
  });

  it("人设文件不存在/空 → 不注入也不记指纹", () => {
    const { injector, s } = setup({ "bot.mhy.persona": "missing.md" });
    expect(injector.segmentFor("s1", "yunzai")).toBe("");
    expect(s.get(fingerprintKeyOf("s1"))).toBeUndefined();
  });

  it("readPersonaFileFromDir 拒绝路径穿越", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-persona3-"));
    writeFileSync(join(dir, "ok.md"), "ok", "utf8");
    expect(readPersonaFileFromDir(dir, "ok.md")).toBe("ok");
    expect(readPersonaFileFromDir(dir, "../etc/passwd")).toBe("");
    expect(readPersonaFileFromDir(dir, "a/b.md")).toBe("");
    expect(readPersonaFileFromDir(dir, "")).toBe("");
  });
});
