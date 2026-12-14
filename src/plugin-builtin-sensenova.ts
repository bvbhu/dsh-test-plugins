/**
 * 自带 SenseNova 插件（task-26，2026-12-14）：把 as-one 已验证可用的原生
 * SenseNova wire（`token.sensenova.cn/v1/chat/completions` + Bearer api_key）
 * 包成 magpie 插件。
 *
 * 为什么自研（用户 m79283 定案）：复刻原生请求形态，上游看到的就是它认识的客户端。
 *
 * 凭据：沿用 credential.provider='sensenova' 的行 —— **secret 槽就是 api_key**
 * （panel/sensenova.ts:245「密码 → refreshSecret 槽，key → secret 槽，
 * JWT → raw.console_jwt」），**不改 credential 表、不新增登录**。
 *
 * 方言：chat 族（`@ai-sdk/openai-compatible`）—— 推理端点是 OpenAI 兼容的
 * `/v1/chat/completions`，body 由桥原样透传，插件只改写 URL + 换 Bearer 头。
 */

import { makeBuiltinPlugin, type BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";

export const PLUGIN_ID = "sensenova";

const spec: BuiltinChannelSpec = {
  providerId: PLUGIN_ID,
  vendorId: "sensenova",
  name: "SenseNova",
  family: "chat",
  baseUrlOf: () => "https://token.sensenova.cn/v1",
  headersOf: (apiKey) => ({
    Authorization: `Bearer ${apiKey}`,
  }),
};

const plugin = makeBuiltinPlugin(spec);
export default plugin;
