/**
 * 会话标题读取（`session-title.ts`）回归 —— 用户 2026-12-11 定案
 * 「会话列尝试识别会话标题」。
 *
 * 这个模块**读的是 DSH 自己的目录**（`~/.dsh/storages/session_projcache`），
 * 所以测试全部指向临时目录（`env.DSH_HOME`），绝不碰真实缓存：
 * ① 绝不因为测试而写/改用户的 DSH 数据；
 * ② 真实缓存会随时间变化，断言必须只依赖夹具。
 */
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearSessionTitleCache,
  projCacheDir,
  sessionTitleOf,
  sessionTitlesOf,
  titleOfRecord,
} from "../panel/session-title.js";

let home: string;
let dir: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "asone-title-"));
  dir = join(home, "storages", "session_projcache", "sessions");
  mkdirSync(dir, { recursive: true });
  env = { DSH_HOME: home };
  clearSessionTitleCache();
});

afterEach(() => {
  clearSessionTitleCache();
  rmSync(home, { recursive: true, force: true });
});

/** 按 DSH 真实形态写一条 projcache 记录。 */
function writeSession(id: string, title: unknown): void {
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ version: 1, record: { rows: { title } } }));
}

describe("projCacheDir", () => {
  it("DSH_HOME 优先，空串/未设回落 ~/.dsh", () => {
    expect(projCacheDir({ DSH_HOME: "C:\\x" })).toBe(join("C:\\x", "storages", "session_projcache", "sessions"));
    expect(projCacheDir({ DSH_HOME: "   " })).toContain(join(".dsh", "storages", "session_projcache", "sessions"));
    expect(projCacheDir({})).toContain(join(".dsh", "storages", "session_projcache", "sessions"));
  });
});

describe("titleOfRecord", () => {
  it("两种真实形态都认：{val} 与裸字符串", () => {
    expect(titleOfRecord({ record: { rows: { title: { ver: 1, seq: 2, val: "任务：修 X" } } } })).toBe("任务：修 X");
    expect(titleOfRecord({ record: { rows: { title: "asone10" } } })).toBe("asone10");
  });

  it("认不出的一律空串，绝不抛", () => {
    expect(titleOfRecord(undefined)).toBe("");
    expect(titleOfRecord(null)).toBe("");
    expect(titleOfRecord({})).toBe("");
    expect(titleOfRecord({ record: {} })).toBe("");
    expect(titleOfRecord({ record: { rows: {} } })).toBe("");
    expect(titleOfRecord({ record: { rows: { title: { val: 42 } } } })).toBe("");
    expect(titleOfRecord({ record: { rows: { title: { val: "   " } } } })).toBe("");
  });

  it("子代理会话 → subagent.identity.label 优先（用户 2026-12-15 截图定案）", () => {
    // 实测 67d3fc96…：title 继承/被自动生成，label 才是 DSH 子智能体列表显示的名字。
    expect(
      titleOfRecord({
        record: {
          rows: {
            title: { ver: 1, seq: 10, val: "绑定会话回执引用改造" },
            subagent: { ver: 2, seq: 10, val: { identity: { mode: "continuable", label: "收到回执改造", seq: 0 } } },
          },
        },
      }),
    ).toBe("收到回执改造");
    // 实测 b90267e4…（fork 的 subagent）：title 继承了父会话的 asone10，
    // label 才是可见标题 —— 这就是用户报的「子代理标题不对」。
    expect(
      titleOfRecord({
        record: {
          rows: {
            title: { ver: 1, seq: 19698, val: "asone10" },
            subagent: { ver: 2, seq: 19698, val: { identity: { mode: "continuable", label: "magpie B 方案插件桥接", seq: 13769 } } },
          },
        },
      }),
    ).toBe("magpie B 方案插件桥接");
    // 主会话没有 subagent row → 照旧走 title。
    expect(
      titleOfRecord({
        record: { rows: { title: { ver: 1, seq: 19698, val: "asone10" }, subagent: { ver: 2, val: {} } } },
      }),
    ).toBe("asone10");
  });

  it("没有 title 时回落到 titleSnapshot.val.title，再回落 titleInput.first 首行", () => {
    expect(
      titleOfRecord({
        record: { rows: { titleSnapshot: { val: { title: "旧快照标题", source: { kind: "user" } } } } },
      }),
    ).toBe("旧快照标题");
    expect(
      titleOfRecord({
        record: { rows: { titleInput: { val: { first: { seq: 9, text: "首行标题\n第二行内容" }, count: 3 } } } },
      }),
    ).toBe("首行标题");
    // 空白首行跳过，取第一条非空行。
    expect(
      titleOfRecord({ record: { rows: { titleInput: { val: { first: { seq: 1, text: "\n  \n真正标题" } } } } } }),
    ).toBe("真正标题");
  });
});

describe("sessionTitleOf", () => {
  it("读到标题（去掉首尾空白）", () => {
    writeSession("s1", { val: "  清理回收站  " });
    expect(sessionTitleOf("s1", env)).toBe("清理回收站");
  });

  it("文件不存在 → 空串；不因此创建目录（只读，绝不影响 DSH 数据）", () => {
    const before = mkdtempSync(join(tmpdir(), "asone-title-missing-"));
    const missingEnv = { DSH_HOME: before };
    expect(sessionTitleOf("nope", missingEnv)).toBe("");
    // 目录本身都不该被建出来 —— existsSync 为 false 才证明是「纯读」
    expect(existsSync(join(before, "storages"))).toBe(false);
    rmSync(before, { recursive: true, force: true });
  });

  it("空 session id 直接空串，不查盘", () => {
    expect(sessionTitleOf("", env)).toBe("");
  });

  it("坏 JSON / 缺 title → 空串，不抛", () => {
    writeFileSync(join(dir, "bad.json"), "{not json");
    expect(sessionTitleOf("bad", env)).toBe("");
    writeFileSync(join(dir, "empty.json"), JSON.stringify({ record: { rows: {} } }));
    expect(sessionTitleOf("empty", env)).toBe("");
  });

  it("带 mtime 缓存：同 mtime 复用，mtime 变了重读", () => {
    writeSession("c1", { val: "第一版" });
    expect(sessionTitleOf("c1", env)).toBe("第一版");

    // 改内容但把 mtime 拨回原值 → 仍走缓存（证明缓存真的按 mtime 判失效）
    const file = join(dir, "c1.json");
    const st = new Date("2026-01-01T00:00:00Z");
    utimesSync(file, st, st);
    expect(sessionTitleOf("c1", env)).toBe("第一版");
    writeFileSync(file, JSON.stringify({ record: { rows: { title: { val: "第二版" } } } }));
    utimesSync(file, st, st);
    expect(sessionTitleOf("c1", env)).toBe("第一版");

    // mtime 前移 → 重读
    const later = new Date("2026-06-01T00:00:00Z");
    utimesSync(file, later, later);
    expect(sessionTitleOf("c1", env)).toBe("第二版");
  });

  it("文件被删后不再返回旧标题", () => {
    writeSession("gone", { val: "要消失的" });
    expect(sessionTitleOf("gone", env)).toBe("要消失的");
    rmSync(join(dir, "gone.json"));
    expect(sessionTitleOf("gone", env)).toBe("");
  });
});

describe("sessionTitlesOf", () => {
  it("只返回真的有标题的 id；null/空串/重复安全", () => {
    writeSession("a", { val: "会话 A" });
    writeSession("b", { val: "" });
    const got = sessionTitlesOf(["a", "a", "b", null, "", "missing"], env);
    expect([...got.keys()]).toEqual(["a"]);
    expect(got.get("a")).toBe("会话 A");
  });

  it("空输入 → 空 Map", () => {
    expect(sessionTitlesOf([], env).size).toBe(0);
  });
});
