/**
 * 面板运行坐标落盘单测 —— 用户 2026-12-01 定案（batch3 §C1）。
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  PANEL_CHAT_PATH,
  PANEL_RUNTIME_FILENAME,
  buildPanelRuntime,
  panelRuntimePath,
  readBotApiToken,
  readPanelRuntime,
  resolvePanelBaseUrl,
  resolvePanelBaseUrlFromHost,
  shouldRewriteRuntime,
  writePanelRuntimeIfChanged,
} from "./panel-runtime.js";

const temps: string[] = [];
function tempEnv(): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), "as-one-runtime-"));
  temps.push(dir);
  return { AS_ONE_HOME: dir } as NodeJS.ProcessEnv;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("常量", () => {
  it("文件名与聊天路径与 bot-chat-row 同口径", () => {
    expect(PANEL_RUNTIME_FILENAME).toBe("panel-runtime.json");
    expect(PANEL_CHAT_PATH).toBe("/as-one/api/bot/chat");
  });
});

describe("resolvePanelBaseUrl", () => {
  it("显式 webUrl 优先；其次 DSH_WEB_URL", () => {
    expect(resolvePanelBaseUrl("http://127.0.0.1:56111", { DSH_WEB_URL: "http://127.0.0.1:1" })).toBe(
      "http://127.0.0.1:56111",
    );
    expect(resolvePanelBaseUrl(undefined, { DSH_WEB_URL: "http://127.0.0.1:56111" })).toBe(
      "http://127.0.0.1:56111",
    );
  });

  it("去掉路径与末尾斜杠，只留 origin", () => {
    expect(resolvePanelBaseUrl("http://127.0.0.1:56111/", {})).toBe("http://127.0.0.1:56111");
    expect(resolvePanelBaseUrl("http://127.0.0.1:56111/panel/x?y=1", {})).toBe("http://127.0.0.1:56111");
  });

  it("都拿不到 → null（不猜端口）", () => {
    expect(resolvePanelBaseUrl(undefined, {})).toBeNull();
    expect(resolvePanelBaseUrl(null, {})).toBeNull();
    expect(resolvePanelBaseUrl("   ", { DSH_WEB_URL: "  " })).toBeNull();
  });

  it("非 http(s) 或非法串 → 跳过继续看下一个来源", () => {
    expect(resolvePanelBaseUrl("ftp://x/y", {})).toBeNull();
    expect(resolvePanelBaseUrl("not a url", {})).toBeNull();
    expect(resolvePanelBaseUrl("not a url", { DSH_WEB_URL: "http://127.0.0.1:9" })).toBe("http://127.0.0.1:9");
  });
});

describe("resolvePanelBaseUrlFromHost（三档兜底，用户 m11906）", () => {
  it("webApp 优先，其次 webServer origin，最后 DSH_WEB_URL", () => {
    const env = { DSH_WEB_URL: "http://127.0.0.1:30003" } as NodeJS.ProcessEnv;
    expect(
      resolvePanelBaseUrlFromHost({
        webAppUrl: "http://127.0.0.1:30001",
        webServerOrigin: () => "http://127.0.0.1:30002",
        env,
      }),
    ).toBe("http://127.0.0.1:30001");
    expect(
      resolvePanelBaseUrlFromHost({
        webAppUrl: null,
        webServerOrigin: () => "http://127.0.0.1:30002",
        env,
      }),
    ).toBe("http://127.0.0.1:30002");
    expect(resolvePanelBaseUrlFromHost({ webAppUrl: null, webServerOrigin: () => null, env })).toBe(
      "http://127.0.0.1:30003",
    );
  });

  it("webServer 只暴露 address/port 时按 http origin 兜底（IPv4 / IPv6）", () => {
    const env = {} as NodeJS.ProcessEnv;
    expect(
      resolvePanelBaseUrlFromHost({
        webAppUrl: "   ",
        webServerAddress: () => ({ address: "127.0.0.1", port: 4000 }),
        env,
      }),
    ).toBe("http://127.0.0.1:4000");
    expect(
      resolvePanelBaseUrlFromHost({
        webAppUrl: null,
        webServerAddress: () => ({ address: "::1", port: "4001" }),
        env,
      }),
    ).toBe("http://[::1]:4001");
  });

  it("宿主来源全无效 → null，不猜端口", () => {
    expect(
      resolvePanelBaseUrlFromHost({
        webAppUrl: "not a url",
        webServerOrigin: () => "ftp://x/y",
        webServerAddress: () => ({ address: "", port: null }),
        env: {} as NodeJS.ProcessEnv,
      }),
    ).toBeNull();
  });
});

describe("readBotApiToken", () => {
  it("读 bot.api.token 并 trim；缺失/抛错 → 空串", () => {
    expect(readBotApiToken((k) => (k === "bot.api.token" ? "  tok-1  " : null))).toBe("tok-1");
    expect(readBotApiToken(() => null)).toBe("");
    expect(readBotApiToken(undefined)).toBe("");
    expect(
      readBotApiToken(() => {
        throw new Error("boom");
      }),
    ).toBe("");
  });
});

describe("buildPanelRuntime", () => {
  it("组装四个字段；token 空串；updatedAt 可注入", () => {
    const r = buildPanelRuntime({
      baseUrl: "http://127.0.0.1:56111",
      token: " tok ",
      now: new Date("2026-12-01T10:00:00.000Z"),
    });
    expect(r).toEqual({
      baseUrl: "http://127.0.0.1:56111",
      chatPath: PANEL_CHAT_PATH,
      token: "tok",
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    expect(buildPanelRuntime({ baseUrl: null }).token).toBe("");
  });
});

describe("shouldRewriteRuntime", () => {
  const base = buildPanelRuntime({ baseUrl: "http://x", token: "t", now: new Date(0) });

  it("没有旧文件 → 要写", () => {
    expect(shouldRewriteRuntime(null, base)).toBe(true);
    expect(shouldRewriteRuntime(undefined, base)).toBe(true);
  });

  it("三要素不变 → 不写（updatedAt 不参与比较）", () => {
    const same = { ...base, updatedAt: new Date(1).toISOString() };
    expect(shouldRewriteRuntime(base, same)).toBe(false);
  });

  it("baseUrl / chatPath / token 任一变化 → 要写", () => {
    expect(shouldRewriteRuntime(base, { ...base, baseUrl: "http://y" })).toBe(true);
    expect(shouldRewriteRuntime(base, { ...base, chatPath: "/other" })).toBe(true);
    expect(shouldRewriteRuntime(base, { ...base, token: "t2" })).toBe(true);
  });
});

describe("写盘 / 读盘", () => {
  it("写入正确内容，且是 UTF-8 无 BOM", () => {
    const env = tempEnv();
    const coords = buildPanelRuntime({
      baseUrl: "http://127.0.0.1:56111",
      token: "",
      now: new Date("2026-12-01T10:00:00.000Z"),
    });
    const result = writePanelRuntimeIfChanged(coords, { env });
    expect(result.written).toBe(true);

    const file = panelRuntimePath(env);
    const bytes = readFileSync(file);
    // ⚠️ 无 BOM：yunzai 侧直接 JSON.parse，BOM 会让它失败。
    expect(bytes[0]).not.toBe(0xef);
    const text = bytes.toString("utf8");
    expect(text.startsWith("{")).toBe(true);
    expect(JSON.parse(text)).toEqual(coords);
  });

  it("内容不变 → 第二次不写（mtime 不动）", () => {
    const env = tempEnv();
    const coords = buildPanelRuntime({ baseUrl: "http://x", now: new Date(0) });
    expect(writePanelRuntimeIfChanged(coords, { env }).written).toBe(true);
    // 同样的三要素、不同 updatedAt → 不写
    const again = { ...coords, updatedAt: new Date(99999).toISOString() };
    const r2 = writePanelRuntimeIfChanged(again, { env });
    expect(r2.written).toBe(false);
    expect(JSON.parse(readFileSync(panelRuntimePath(env), "utf8")).updatedAt).toBe(coords.updatedAt);
  });

  it("token 变化 → 重写", () => {
    const env = tempEnv();
    writePanelRuntimeIfChanged(buildPanelRuntime({ baseUrl: "http://x", token: "" }), { env });
    const r = writePanelRuntimeIfChanged(buildPanelRuntime({ baseUrl: "http://x", token: "new-tok" }), { env });
    expect(r.written).toBe(true);
    expect(readPanelRuntime(env)?.token).toBe("new-tok");
  });

  it("baseUrl=null 也照写（插件侧据 null 回落配置）", () => {
    const env = tempEnv();
    writePanelRuntimeIfChanged(buildPanelRuntime({ baseUrl: null }), { env });
    expect(readPanelRuntime(env)?.baseUrl).toBeNull();
  });

  it("readPanelRuntime：文件缺失 / 坏 JSON → null", () => {
    const env = tempEnv();
    expect(readPanelRuntime(env)).toBeNull();
    writeFileSync(panelRuntimePath(env), "{not json", "utf8");
    expect(readPanelRuntime(env)).toBeNull();
  });

  it("readPanelRuntime：脏字段被规整（缺 chatPath 用缺省）", () => {
    const env = tempEnv();
    writeFileSync(panelRuntimePath(env), JSON.stringify({ baseUrl: "http://x" }), "utf8");
    const r = readPanelRuntime(env);
    expect(r).toEqual({ baseUrl: "http://x", chatPath: PANEL_CHAT_PATH, token: "", updatedAt: "" });
  });
});
