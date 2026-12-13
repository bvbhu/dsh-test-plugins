/**
 * 协议类型的编译期回归（docs/magpie-host-design.md §0 契约逐字落成 TS）。
 *
 * 为什么要有这个文件：types.ts 是纯类型，运行时没有值可断言；用 satisfies
 * 让 TS 在 `npx tsc -p tsconfig.json --noEmit` 时校验我们确实按 §0 的字段形状
 * 建模。测试体只放编译期检查，避免与 normalize.test.ts 的运行时用例重复。
 */

import { describe, expect, it } from "vitest";
import type {
  MagpieAuth,
  MagpieAuthSnapshot,
  MagpieCallbackResult,
  MagpieCheckinResult,
  MagpieHooks,
  MagpieProviderHook,
  MagpieUsageWindow,
} from "./types.js";

describe("协议类型编译期形状", () => {
  it("顶层 hooks / provider / auth 关键字段按 §0 建模", () => {
    const hooks = {
      config: () => {},
      provider: { id: "demo", models: { "model-a": {} } },
      auth: {
        provider: "demo",
        methods: [
          {
            type: "oauth",
            label: "扫码",
            prompts: [{ type: "text", key: "phone", message: "手机号" }],
            keyless: false,
          },
        ],
        loader: async () => ({ baseURL: "http://127.0.0.1:9/v1", apiKey: "dummy" }),
        refreshLead: 300_000,
        keepAlive: true,
        rotating: false,
      },
      chat: { headers: () => {} },
    } satisfies MagpieHooks;
    // 运行时只需保证 satisfies 通过即算编译期断言成立；不触发任何插件逻辑。
    expect(hooks.auth?.provider).toBe("demo");
  });

  it("usage windows / checkin / callback 的收窄形状可由类型约束", () => {
    const window: MagpieUsageWindow = { name: "5h", used: 42 };
    const checkin: MagpieCheckinResult = { outcome: "claimed", credit: 10 };
    const ok: MagpieCallbackResult = { type: "success", key: "dummy" };
    const failed: MagpieCallbackResult = { type: "failed", error: "bad code" };
    const auth: MagpieAuthSnapshot = { type: "api", key: "dummy" };
    const provider: MagpieProviderHook = { id: "demo", models: { "model-a": {} } };
    const authObject: MagpieAuth = { provider: "demo", methods: [] };
    expect([window.used, checkin.outcome, ok.type, failed.type, auth.type, provider.id, authObject.provider]).toEqual([
      42, "claimed", "success", "failed", "api", "demo", "demo",
    ]);
  });
});
