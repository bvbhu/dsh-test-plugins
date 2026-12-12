/**
 * 连接器注册表 —— 按 vendor id 查找连接器。
 */

import type { AuthConnector } from "./types.js";
import { OpenAICompatAdapter } from "./openai-compat.js";
import { TraeAdapter } from "./trae.js";
import { WorkbuddyAdapter } from "./workbuddy.js";
import { SensenovaAdapter } from "./sensenova.js";
import { MinimaxAdapter } from "./minimax.js";
import { AnthropicAdapter } from "./anthropic.js";
import { QODER_ADAPTERS } from "./qoder.js";
import { CODEARTS_ADAPTER } from "./codearts.js";
import { AstudioAdapter } from "./astudio.js";

/** 默认连接器实例 */
const defaultConnectors: AuthConnector[] = [
  new OpenAICompatAdapter(),
  new TraeAdapter(),
  new WorkbuddyAdapter(),
  new SensenovaAdapter(),
  new MinimaxAdapter(),
  new AnthropicAdapter(),
  ...QODER_ADAPTERS,
  CODEARTS_ADAPTER as unknown as AuthConnector,
  new AstudioAdapter(),
];

/** 按 vendor id 查找连接器 */
export function getConnector(vendorId: string): AuthConnector | undefined {
  return defaultConnectors.find((c) => c.vendorId === vendorId);
}

/** 获取所有连接器 */
export function getAllConnectors(): AuthConnector[] {
  return [...defaultConnectors];
}

/** 注册自定义连接器 */
export function registerConnector(connector: AuthConnector): void {
  const existing = defaultConnectors.findIndex((c) => c.vendorId === connector.vendorId);
  if (existing >= 0) {
    defaultConnectors[existing] = connector;
  } else {
    defaultConnectors.push(connector);
  }
}

export { OpenAICompatAdapter } from "./openai-compat.js";
export { TraeAdapter } from "./trae.js";
export { WorkbuddyAdapter } from "./workbuddy.js";
export { SensenovaAdapter } from "./sensenova.js";
export { MinimaxAdapter, MINIMAX_LLM_PATH, MINIMAX_ANTHROPIC_VERSION } from "./minimax.js";
export {
  AnthropicAdapter,
  ANTHROPIC_VERSION,
  ANTHROPIC_MESSAGES_PATH,
  ANTHROPIC_QUIRKS,
  anthropicMessagesUrl,
  anthropicQuirksFrom,
} from "./anthropic.js";
export { MINIMAX_MODELS, minimaxModelOf, minimaxUpstreamModelOf, minimaxCallableOf } from "./minimax-models.js";
export {
  toAnthropicRequest,
  createAnthropicChunkTranslator,
  anthropicUsageOf,
  anthropicErrorOf,
} from "./minimax-llm.js";
export type { MinimaxModelSpec, MinimaxReasoningMode } from "./minimax-models.js";
export type { MinimaxChunkMeta } from "./minimax-llm.js";
export { QoderAdapter, QODER_ADAPTERS, QoderClient, getQoderClient, QoderUpstreamError } from "./qoder.js";
export {
  CodeartsAdapter,
  CODEARTS_ADAPTER,
  CODEARTS_BASE_CN,
  CODEARTS_CHAT_PATH,
  CODEARTS_MODELS_PATH,
  CODEARTS_DELIVERY_PATH,
  CODEARTS_CLAIM_PATH,
  CODEARTS_CONFIRM_PATH,
  CODEARTS_CREDITS_PATH,
  codeartsIdentityHeaders,
  codeartsSessionId,
  codeartsErrorOf,
  codeartsProxyRefusalOf,
  statusFromCode,
} from "./codearts.js";
export { signCodeartsRequest, buildCanonicalRequest, sdkDateOf } from "./codearts-sign.js";
export {
  AstudioAdapter as AstudioConnector,
  ASTUDIO_MODEL_BASE,
  ASTUDIO_RESPONSES_PATH,
  ASTUDIO_MODELS_PATH,
  ASTUDIO_AGENT_BASE,
  ASTUDIO_POINTS_BALANCE_PATH,
  ASTUDIO_MEMBERSHIP_PATH,
  ASTUDIO_POPUPS_PENDING_PATH,
  ASTUDIO_POPUPS_COMPLETE_PATH,
  ASTUDIO_POINTS_DETAILS_PATH,
  ASTUDIO_BEARER_TOKEN_PATH,
  ASTUDIO_CLIENT_TYPE,
  ASTUDIO_STUDIO_VERSION,
  ASTUDIO_USER_AGENT,
  ASTUDIO_QUIRKS,
  build_astudio_model_headers,
  build_astudio_agent_headers,
  build_astudio_agent_cookies,
  classify_astudio_error,
  exchange_astudio_bearer_token,
} from "./astudio.js";
export {
  parseCodeartsModels,
  isCodeartsStreamOnlyModel,
  buildCodeartsBody,
  createCodeartsTranslator,
  codeartsBusinessError,
} from "./codearts-wire.js";
export type { AuthConnector, ConnectorCredentials, RequestDecoration, TokenState, UpstreamError, UpstreamErrorKind } from "./types.js";
