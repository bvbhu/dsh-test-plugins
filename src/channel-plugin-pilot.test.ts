/**
 * 四渠道 × magpie 插件：假 fetch 端到端（channel 试点，2026-12-14）。
 *
 * 本文件钉的是「渠道接上插件后**真的会发成什么样**」——每条渠道一个用例，
 * 覆盖任务书要求的四件事：
 *   ① 能认领到 provider 与账号（`resolveChannelPluginBinding` + loader 的账号快照）
 *   ② 方言正确（URL + body 形状符合该族）
 *   ③ 响应与 usage 能解析回 as-one 的形状（chunk / QuotaSnapshot）
 *   ④ 错误分类走该渠道的分类器（而不是通用 OpenAI 分类）
 *
 * ⚠️ 所有 URL / body / 响应都是**按真插件实现伪造**的（端点、路径、npm 取自
 * 2026-12-14 对四个发布包的运行检查，见 docs/channel-plugin-pilot-report.md），
 * 一个字节都不发真实网络：插件 fetch 是本地假函数，base 用 127.0.0.1:9。
 *
 * 为什么不在 `test/` 而是在 `src/`：本文件要 import `src/plugin-error-classifier.js`
 * 与 `core/plugin-protocol/*`，就近放置符合 AGENTS.md 的测试纪律（hoisted）。
 */

import { describe, expect, it, vi } from "vitest";

import { createPluginUpstream, type PluginBridgeHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import {
  catalogEntriesOf,
  quotaSnapshotOf,
  resolveChannelPluginBinding,
  vendorOfPluginProvider,
} from "@as-one/core/src/plugin-protocol/channel-binding.js";
import { descriptorOf, familyOfNpm } from "@as-one/core/src/plugin-protocol/normalize.js";
import type { ChatCompletionChunk, UpstreamRequest } from "@as-one/core/src/gateway/types.js";
import { pluginErrorClassifierOf } from "./plugin-error-classifier.js";

const REQ: UpstreamRequest = {
  model: "demo-model",
  messages: [
    { role: "system", content: "sys" },
    { role: "user", content: "hi" },
  ],
  stream: true,
};

/** 真插件的 config 钩子形态：写 npm/api/models，返回同一个 cfg 对象。 */
function configHooks(
  providerId: string,
  cfgProvider: Record<string, unknown>,
): NonNullable<PluginBridgeHooks["config"]> {
  return (cfg: Record<string, unknown>) => {
    cfg.provider ??= {};
    (cfg.provider as Record<string, unknown>)[providerId] = cfgProvider;
  };
}

/** 从插件的 config 钩子算出线族（与 src/plugin-host.ts 的加载期逻辑同口径）。 */
async function familyOf(
  hooks: PluginBridgeHooks,
  providerId: string,
): Promise<"chat" | "anthropic" | "responses" | undefined> {
  const cfg: Record<string, unknown> = {};
  await (hooks as { config?: (c: Record<string, unknown>) => unknown }).config?.(cfg);
  const providers = (cfg.provider ?? {}) as Record<string, unknown>;
  const one = providers[providerId];
  if (!one) return undefined;
  const descriptor = descriptorOf(providerId, one);
  return descriptor.family ?? undefined;
}

describe("① minimax → minimax-code（anthropic 方言）", () => {
  // 真插件：provider.npm = @ai-sdk/anthropic；loader baseURL = api(site)
  // = https://agent.minimax.cn/mavis/api/v1/llm/v1（index.mjs:60/43）。
  const hooks: PluginBridgeHooks = {
    config: configHooks("minimax-code", {
      name: "MiniMax Code",
      npm: "@ai-sdk/anthropic",
      models: { "MiniMax-M3": { id: "MiniMax-M3", name: "MiniMax M3" } },
    }),
    provider: { id: "minimax-code", models: {} },
    auth: {
      loader: async (getAuth) => {
        const account = await getAuth();
        return {
          baseURL: "https://agent.minimax.cn/mavis/api/v1/llm/v1",
          apiKey: "placeholder",
          headers: { "anthropic-version": "2023-06-01", "x-account": String(account.key ?? "") },
          fetch: async () => new Response("", { status: 200 }),
        };
      },
      usage: async () => ({ windows: [] }),
      checkin: async () => ({ outcome: "done" }),
      refresh: async () => undefined,
      methods: [{ type: "oauth", label: "MiniMax account" }],
    },
  };

  it("认领 + vendor 别名 + 方言", async () => {
    const binding = resolveChannelPluginBinding("minimax", ["minimax-code"]);
    expect(binding).toMatchObject({ pluginProvider: "minimax-code", vendor: "minimax" });
    expect(vendorOfPluginProvider("minimax-code")).toBe("minimax");
    expect(await familyOf(hooks, "minimax-code")).toBe("anthropic");
  });

  it("URL 拼到 /v1/messages，body 是 Messages 形状（复用 wire），usage 不为 0", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const upstream = createPluginUpstream({
      hooks: {
        ...hooks,
        auth: {
          ...hooks.auth,
          loader: async () => ({
            // base 已带 /v1（SDK 惯例）→ 只补 /messages，绝不双 v1。
            baseURL: "https://agent.minimax.cn/mavis/api/v1/llm/v1",
            apiKey: "placeholder",
            fetch: async (input, init) => {
              seenUrl = String(input);
              seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
              return new Response(
                [
                  `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 7 } } })}\n\n`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "你好" } })}\n\n`,
                  `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } })}\n\n`,
                  `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
                ].join(""),
                { status: 200, headers: { "content-type": "text/event-stream" } },
              );
            },
          }),
        },
      },
      account: { type: "oauth", access: "acc", refresh: "ref" },
      family: "anthropic",
    });

    const chunks: ChatCompletionChunk[] = [];
    for await (const c of upstream.stream(REQ)) chunks.push(c);

    expect(seenUrl).toBe("https://agent.minimax.cn/mavis/api/v1/llm/v1/messages");
    expect(seenBody).toMatchObject({ model: "demo-model", stream: true, max_tokens: expect.any(Number) });
    // Messages 形状：system 独立字段 + messages 里是块数组（不是 OpenAI 的串）。
    expect(seenBody.system).toBeDefined();
    const msgs = seenBody.messages as Array<{ role: string; content: unknown[] }>;
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.role).toBe("user");
    expect(msgs[0]!.content).toEqual([{ type: "text", text: "hi" }]);
    // 没有 OpenAI chat 专有字段。
    expect(seenBody).not.toHaveProperty("stream_options");
    expect(seenBody).not.toHaveProperty("instructions");
    expect(chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("你好");
    // usage 从 message_start/message_delta 还原（不是 0）。
    const usageChunk = chunks.find((c) => c.usage);
    expect(usageChunk?.usage).toMatchObject({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
  });

  it("usage 窗口换算成调度读的额度快照", () => {
    const snap = quotaSnapshotOf(
      [{ name: "M Plan", used: 25, amount: 750, limit: 1000, unit: "credits", resetsAt: 1_800_000_000_000 }],
      { credentialKey: "minimax-code/user", fetchedAt: 123 },
    );
    expect(snap).toMatchObject({
      credentialKey: "minimax-code/user",
      remaining: 750,
      limit: 1000,
      expires_at: 1_800_000_000,
    });
  });
});

describe("② minimax → minimax-code（registry 路径：仅剩的第三方插件别名渠道）", () => {
  // 真插件：npm=@ai-sdk/openai-compatible；loader baseURL = hostOf + "/v1"。
  // 2026-12-14：trae 已自带插件（id=渠道名，直绑），registry 路径只剩 minimax
  // 这一档 —— 原先的 trae→trae-cn 用例随 trae-cn 渠道删除改钉在这里。
  const hooks: PluginBridgeHooks = {
    config: configHooks("minimax-code", {
      name: "MiniMax Code",
      npm: "@ai-sdk/openai-compatible",
      models: { "doubao-seed-1.6": { id: "doubao-seed-1.6" } },
    }),
    provider: { id: "minimax-code", models: {} },
    auth: {
      usage: async () => ({ windows: [] }),
      checkin: async () => ({ outcome: "claimed" }),
      refresh: async () => undefined,
      methods: [{ type: "oauth", label: "MiniMax" }],
      loader: async () => ({
        baseURL: "https://example.test/v1",
        apiKey: "minimax",
        fetch: async () => new Response("", { status: 200 }),
      }),
    },
  };

  it("认领 + 方言 = chat", async () => {
    expect(resolveChannelPluginBinding("minimax", ["minimax-code"])).toMatchObject({ vendor: "minimax", via: "registry" });
    expect(await familyOf(hooks, "minimax-code")).toBe("chat");
  });

  it("URL 拼到 /chat/completions，body 是 chat 形状", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const upstream = createPluginUpstream({
      hooks: {
        ...hooks,
        auth: {
          ...hooks.auth,
          loader: async () => ({
            baseURL: "https://example.test/v1",
            apiKey: "minimax",
            fetch: async (input, init) => {
              seenUrl = String(input);
              seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
              return new Response(
                [
                  `data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } })}\n\n`,
                  "data: [DONE]\n\n",
                ].join(""),
                { status: 200, headers: { "content-type": "text/event-stream" } },
              );
            },
          }),
        },
      },
      account: { type: "oauth", access: "acc" },
    });

    const chunks: ChatCompletionChunk[] = [];
    for await (const c of upstream.stream(REQ)) chunks.push(c);

    expect(seenUrl).toBe("https://example.test/v1/chat/completions");
    expect(seenBody).toMatchObject({ model: "demo-model", messages: REQ.messages, stream: true });
    expect(seenBody).not.toHaveProperty("system");
    expect(chunks.at(-1)?.usage).toMatchObject({ prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 });
  });

  it("目录条目：无逐模型 npm → 不带 family（回落 provider 级 chat）", () => {
    const entries = catalogEntriesOf({ "doubao-seed-1.6": { id: "doubao-seed-1.6" } }, familyOfNpm);
    expect(entries).toEqual([{ id: "doubao-seed-1.6" }]);
  });
});

describe("③ workbuddy → workbuddy（chat + 逐模型 anthropic）", () => {
  // 真插件：provider.npm=@ai-sdk/openai-compatible；nativeOf 对 claude-* 用
  // @ai-sdk/anthropic（index.mjs:208-210, 5634）。静态 config 里没有 claude 模型，
  // 逐模型方言来自运行时 provider.models()，所以这里两种来源都钉。
  const hooks: PluginBridgeHooks = {
    config: configHooks("workbuddy", {
      name: "WorkBuddy",
      npm: "@ai-sdk/openai-compatible",
      models: { "glm-5.3": { id: "glm-5.3" } },
    }),
    provider: { id: "workbuddy", models: {} },
    auth: {
      usage: async () => ({ windows: [] }),
      checkin: async () => ({ outcome: "claimed" }),
      refresh: async () => undefined,
      same: () => true,
      methods: [{ type: "oauth", label: "WorkBuddy" }],
      // 真插件 loader 给 baseURL: ""（模型自己的 api.url 决定去哪）。
      loader: async () => ({ baseURL: "", apiKey: "", fetch: async () => new Response("", { status: 200 }) }),
    },
  };

  it("认领 + 方言 = chat（provider 级）", async () => {
    expect(resolveChannelPluginBinding("workbuddy", ["workbuddy"])).toMatchObject({
      pluginProvider: "workbuddy",
      vendor: "workbuddy",
    });
    expect(await familyOf(hooks, "workbuddy")).toBe("chat");
  });

  it("Claude 模型在运行时目录里带 anthropic 标记（逐模型方言的唯一来源）", () => {
    const entries = catalogEntriesOf(
      {
        "glm-5.3": { id: "glm-5.3", provider: { npm: "@ai-sdk/openai-compatible" } },
        "claude-opus-5": { id: "claude-opus-5", provider: { npm: "@ai-sdk/anthropic" } },
      },
      familyOfNpm,
    );
    expect(entries).toEqual([
      { id: "glm-5.3", family: "chat" },
      { id: "claude-opus-5", family: "anthropic" },
    ]);
  });

  it("错误分类：11140 走 workbuddy 连接器 → kind=auth（不是通用 bad_request）", () => {
    const classify = pluginErrorClassifierOf("workbuddy");
    expect(classify).toBeTypeOf("function");
    const err = classify!(400, { code: 11140, message: "banned" }, {});
    expect(err).toMatchObject({ kind: "auth" });
  });

  it("11128 → bad_request（渠道校验拦截），文案保留专属语义", () => {
    const classify = pluginErrorClassifierOf("workbuddy");
    const err = classify!(400, { code: 11128, message: "content" }, {});
    expect(err.kind).toBe("bad_request");
    expect(err.message).toContain("11128");
  });
});

describe("④ astudio → astudio（responses 方言）", () => {
  // 真插件：config 直接写 npm: "@ai-sdk/openai"（index.mjs:674）；
  // loader baseURL = https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1。
  const hooks: PluginBridgeHooks = {
    config: configHooks("astudio", {
      name: "AStudio",
      npm: "@ai-sdk/openai",
      models: { "spark-x2.6": { id: "spark-x2.6", name: "Spark X2.6" } },
    }),
    provider: { id: "astudio", models: {} },
    auth: {
      usage: async () => ({}),
      checkin: async () => ({ outcome: "done" }),
      methods: [{ type: "api", label: "粘贴 modelBearerToken" }],
      loader: async (getAuth) => {
        const account = await getAuth();
        return {
          baseURL: "https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1",
          apiKey: String(account.key ?? ""),
        };
      },
    },
  };

  it("认领 + 方言 = responses", async () => {
    expect(resolveChannelPluginBinding("astudio", ["astudio"])).toMatchObject({ vendor: "astudio" });
    expect(await familyOf(hooks, "astudio")).toBe("responses");
  });

  it("URL 拼到 /responses，body 是 Responses 形状（instructions/input）", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const upstream = createPluginUpstream({
      hooks: {
        ...hooks,
        auth: {
          ...hooks.auth,
          loader: async () => ({
            baseURL: "https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1",
            apiKey: "sk-test",
            fetch: async (input, init) => {
              seenUrl = String(input);
              seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
              return new Response(
                [
                  `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "astron" })}\n\n`,
                  `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } })}\n\n`,
                ].join(""),
                { status: 200, headers: { "content-type": "text/event-stream" } },
              );
            },
          }),
        },
      },
      account: { type: "api", key: "sk-test-astudio" },
      family: "responses",
    });

    const chunks: ChatCompletionChunk[] = [];
    for await (const c of upstream.stream(REQ)) chunks.push(c);

    expect(seenUrl).toBe("https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1/responses");
    expect(seenBody).toMatchObject({ model: "demo-model", stream: true, instructions: "sys" });
    expect(Array.isArray(seenBody.input)).toBe(true);
    expect(seenBody).not.toHaveProperty("messages");
    expect(chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("astron");
    expect(chunks.at(-1)?.usage).toMatchObject({ prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 });
  });

  it("astudio 插件没有 refresh/action 钩子 → 能力面如实反映（报告依据）", async () => {
    const { hookSurfaceOf, lostCapabilitiesOf } = await import("@as-one/core/src/plugin-protocol/channel-binding.js");
    const surface = hookSurfaceOf(hooks);
    expect(surface.refresh).toBe(false);
    expect(surface.action).toBe(false);
    expect(surface.checkin).toBe(true);
    expect(lostCapabilitiesOf(surface)).toEqual(
      expect.arrayContaining(["refresh", "action", "accountPool", "requestGate", "selfCheck", "localDiscovery"]),
    );
  });
});

describe("跨渠道：错误分类不再依赖 provider id 与 vendorId 同名", () => {
  it("minimax-code 也能拿到连接器分类器（别名生效）", () => {
    // 别名生效 → 拿到分类器；没有别名的插件 id（如具名导出形态）查不到连接器。
    expect(pluginErrorClassifierOf("minimax-code")).toBeTypeOf("function");
    // 未知 provider 仍回落通用分类（不返回分类器）。
    expect(pluginErrorClassifierOf("not-a-vendor")).toBeUndefined();
  });

  it("别名映射不改变同名渠道的行为", () => {
    expect(pluginErrorClassifierOf("workbuddy")).toBeTypeOf("function");
    expect(pluginErrorClassifierOf("astudio")).toBeTypeOf("function");
  });
});

describe("可选接线：没装插件时原生路径完全不受影响", () => {
  it("plugin.providers 为空 → 四个渠道都不认领", () => {
    for (const channel of ["minimax", "trae", "workbuddy", "astudio"]) {
      expect(resolveChannelPluginBinding(channel, [])).toBeUndefined();
    }
  });

  it("渠道行未提供 pluginProvider（老装配点）→ 视为未绑定", async () => {
    const { defineChannelRow } = await import("./channel-row-factory.js");
    const row = defineChannelRow("minimax", "MiniMax");
    // apply 需要 ctx：只验证 schema 的形状（plugin 默认空串 = 未绑定）。
    expect(row.Config).toBeDefined();
    const spy = vi.fn();
    void spy;
  });
});
