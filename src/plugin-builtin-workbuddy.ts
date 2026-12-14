/**
 * 自带 workbuddy 插件（task-26 渠道插件化，OpenAI 兼容 chat 族）。
 *
 * 为什么要有这一份：workbuddy 原生协议走 `resolveWorkbuddyChatUrl` 端点
 * （`baseUrl ?? REGION_BASES[region] + /v2/chat/completions`）+ `build_chat_headers`
 * 身份头；插件化后保留同一形状，桥按 family=chat 处理 body/响应。
 *
 * 凭据沿用 `provider='workbuddy'` 的现有行（两账号，secret 即 access token），
 * 不改 credential、不让用户重登。access 过期时原生刷新链（build_refresh_headers）
 * 由面板侧处理，插件 loader 只取 secret 当 access。
 */
import { makeBuiltinPlugin, type BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import {
  build_chat_headers,
  normalize_region,
  REGION_BASES,
} from "@as-one/core/src/connectors/workbuddy.js";

const PLUGIN_ID = "workbuddy";

const spec: BuiltinChannelSpec = {
  providerId: PLUGIN_ID,
  vendorId: "workbuddy",
  name: "WorkBuddy",
  family: "chat",
  /** chat 端点是 `/v2/chat/completions`（非标准 `/chat/completions`）。 */
  endpointPath: "/v2/chat/completions",
  baseUrlOf: (extra) => REGION_BASES[normalize_region(String(extra["region"] ?? "cn"))],
  headersOf: (apiKey, extra) =>
    build_chat_headers(
      apiKey,
      normalize_region(String(extra["region"] ?? "cn")),
      String(extra["uid"] ?? ""),
      String(extra["domain"] ?? ""),
    ),
};

export default makeBuiltinPlugin(spec);
