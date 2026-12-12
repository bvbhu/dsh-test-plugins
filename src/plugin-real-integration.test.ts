/**
 * 真实 magpie 插件可跳过集成测试（用户 m02230「都做，允许装测试插件」）。
 *
 * 前置：仓库外的 `%TEMP%\magpie-plugins\magpie-plugin-retry`（npm 安装的纯 ESM
 * provider 插件，无客户端依赖）。**插件不存在就整体 skip**，pnpm verify 不长红。
 *
 * 判据（只到 host/loader 契约，不发真实网络、不碰真实账号）：
 * 真实插件模块 → as-one createPluginHost 动态 import + options 注入 → 解析出
 * auth.loader → loader 返回带 baseURL/apiKey/signature headers/fetch 的选项。
 * 断言全部用假 key（sk-test-*）；**不调用**插件 fetch（那会打真实上游）。
 *
 * ⚠️ 该插件是 Anthropic Messages 方言（npm=@ai-sdk/anthropic）；as-one 的 plugin
 * 协议桥目前按 OpenAI chat 体转发，方言适配属未覆盖能力，见回报。
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import { createPluginHost, PLUGIN_PROVIDERS_KEY } from "./plugin-host.js";

const REAL_PLUGIN = join(tmpdir(), "magpie-plugins", "magpie-plugin-retry", "src", "index.mjs");
const HAS_REAL_PLUGIN = existsSync(REAL_PLUGIN);

let dir = "";
let db: AsOneDatabase;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "as-one-plugin-real-"));
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!HAS_REAL_PLUGIN)("真实 magpie 插件加载（仓库外，可跳过）", () => {
  it("真实插件经 createPluginHost 加载 → auth.loader 返回签名选项（假 key，不联网）", async () => {
    db.setting.set(
      PLUGIN_PROVIDERS_KEY,
      JSON.stringify({
        "real-retry": {
          spec: REAL_PLUGIN,
          options: {
            baseURL: "http://127.0.0.1:9/v1",
            apiKey: "sk-test-plugin-key",
            models: { "test-model": { responseModel: "test-model", name: "Test" } },
            maxAttempts: 1,
            authScheme: "bearer",
          },
        },
      }),
    );
    const host = await createPluginHost(db, { baseDir: dir });

    const hooks = host.hooksOf("real-retry");
    expect(hooks?.auth?.provider).toBeTruthy();
    expect(hooks?.auth?.loader).toBeTypeOf("function");
    expect(hooks?.provider).toBeTypeOf("object");
    expect(hooks?.config).toBeTypeOf("function");

    // 用假 key 调 loader 拿签名选项；不调用返回的 fetch（避免真实网络）。
    const opts = await hooks!.auth!.loader!(async () => ({ type: "api", key: "sk-test-account" }));
    expect(opts?.baseURL).toBe("http://127.0.0.1:9/v1");
    expect(typeof opts?.fetch).toBe("function");
    const headers = new Headers(opts?.headers);
    expect(headers.get("authorization")).toBe("Bearer sk-test-account");
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
    host.close();
  });
});
