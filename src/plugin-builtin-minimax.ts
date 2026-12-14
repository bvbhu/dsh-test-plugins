/**
 * MiniMax 自有 magpie 插件 —— 复用 as-one 已有的原生 wire 与凭据，零手工登录。
 *
 * 为什么用 Anthropic 族（不是 chat 族）：
 * minimax 的 LLM 端点 `POST {base}/mavis/api/v1/llm/v1/messages` 是 **Anthropic Messages** 形态
 * （`core/connectors/minimax.ts:6-9` 真机实测），不是 OpenAI chat completions。
 * 桥对 anthropic 族插件会自动把 OpenAI body 转 Anthropic（`toAnthropicRequest`）、
 * 把 SSE 翻译回 OpenAI chunk —— 所以插件只需改写 URL + 头。
 *
 * 凭据复用：`credential.provider = "minimax"`（已有 `minimax/1118`、`minimax/7565`），
 * raw 里 `region` 决定 base URL（cn → `https://agent.minimaxi.com`）。
 *
 * ⚠️ 与签到接口的区别：LLM 端点**不签名、不带设备查询串**（`x-signature`/`yy`/`device_platform`
 * 只属于 `/minimax-cloud/api/v1/*`）。access token 是不透明令牌（`mmoat_…`），约 12 小时过期。
 */

import { makeBuiltinPlugin } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import type { BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";

const MINIMAX_BASE_CN = "https://agent.minimaxi.com";
const MINIMAX_BASE_GLOBAL = "https://agent.minimax.io";

/** minimax spec —— provider id = `minimax`（provider 行 id）。 */
const spec: BuiltinChannelSpec = {
  providerId: "minimax",
  vendorId: "minimax",
  name: "MiniMax",
  family: "anthropic",
  /** 从凭据 raw 的 `region` 取 base URL。 */
  baseUrlOf(extra: Record<string, unknown>): string {
    const region = typeof extra["region"] === "string" ? extra["region"] : "cn";
    return region === "global" ? MINIMAX_BASE_GLOBAL : MINIMAX_BASE_CN;
  },
  /** minimax LLM 端点只认 Bearer + anthropic-version（不签名、不带设备查询串）。 */
  headersOf(apiKey: string, _extra: Record<string, unknown>): Record<string, string> {
    return {
      Authorization: `Bearer ${apiKey}`,
      "anthropic-version": "2023-06-01",
    };
  },
  /** minimax 的 LLM 端点路径不是标准 `/v1/messages`，而是 `/mavis/api/v1/llm/v1/messages`。 */
  endpointPath: "/mavis/api/v1/llm/v1/messages",
};

export default makeBuiltinPlugin(spec);
