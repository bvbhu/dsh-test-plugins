/**
 * 自带 astudio 插件（responses 族，task-26）。
 *
 * 事实（`core/connectors/astudio.ts` 实测）：
 * - 端点：`ASTUDIO_MODEL_BASE` + `ASTUDIO_RESPONSES_PATH`（`/model-gateway/v1/responses`）。
 * - 头：`build_astudio_model_headers(token, stream)` —— Bearer + 风控头
 *   （clientType=21 / studioVersion / X-Client-Type / lang-code / User-Agent）。
 * - 凭据：secret 槽就是 **modelBearerToken**（长期 token，无 refresh；
 *   `getToken` 直接用 `creds.secret`，L294-306）。raw 里的 ssoSessionId/cookie_token
 *   是计费站与 agent 端点用的，模型端点不需要。
 * - wire：responses 族（`@ai-sdk/openai`），body 与响应翻译由桥侧
 *   `toResponsesRequest` / `createResponsesChunkTranslator` 做。
 *
 * ⚠️ 已知缺口：桥侧 `toResponsesRequest(base, model)` 用**默认 quirks**
 * （`core/connectors/plugin-bridge.ts:572`），astudio 方言开关
 * （`ASTUDIO_QUIRKS`：systemField=instructions / sendTools / imageShape=string /
 * effortShape=reasoning_effort）未透传 —— 若上游 400，先补桥的 quirks 透传
 * 再做插件侧调整（记录在 task-26 剩余风险）。
 */
import { makeBuiltinPlugin, type BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import {
  ASTUDIO_MODEL_BASE,
  ASTUDIO_RESPONSES_PATH,
  build_astudio_model_headers,
} from "@as-one/core/src/connectors/astudio.js";

const spec: BuiltinChannelSpec = {
  providerId: "astudio",
  vendorId: "astudio",
  name: "AStudio",
  family: "responses",
  baseUrlOf: () => ASTUDIO_MODEL_BASE,
  endpointPath: ASTUDIO_RESPONSES_PATH,
  headersOf: (apiKey) => build_astudio_model_headers(apiKey, true),
};

const plugin = makeBuiltinPlugin(spec);

export default plugin;
