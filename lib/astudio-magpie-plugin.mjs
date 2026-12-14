// core/plugin-protocol/builtin-factory.ts
var NPM_OF_FAMILY = {
  chat: "@ai-sdk/openai-compatible",
  anthropic: "@ai-sdk/anthropic",
  responses: "@ai-sdk/openai"
};
var PATH_OF_FAMILY = {
  chat: "/chat/completions",
  anthropic: "/v1/messages",
  responses: "/responses"
};
function dedupeHeaders(headers) {
  const out = {};
  const seen = /* @__PURE__ */ new Map();
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const existing = seen.get(lower);
    if (existing !== void 0) delete out[existing];
    out[key] = value;
    seen.set(lower, key);
  }
  return out;
}
function extraOf(snapshot) {
  const raw = snapshot["raw"];
  return raw && typeof raw === "object" ? raw : snapshot;
}
function accessOf(snapshot) {
  const a = snapshot["access"];
  if (typeof a === "string" && a.trim() !== "") return a.trim();
  const k = snapshot["key"];
  if (typeof k === "string" && k.trim() !== "") return k.trim();
  return "";
}
function makeBuiltinPlugin(spec2) {
  const npm = NPM_OF_FAMILY[spec2.family];
  const path = spec2.endpointPath ?? PATH_OF_FAMILY[spec2.family];
  return {
    id: spec2.providerId,
    server(_input, options = {}) {
      const hostFetch = typeof options["fetch"] === "function" ? options["fetch"] : globalThis.fetch.bind(globalThis);
      const accountOf = async (getAuth) => {
        const snapshot = await getAuth();
        const access = accessOf(snapshot);
        if (access === "") {
          throw new Error(`[${spec2.providerId}-plugin] 账号快照里没有 access token`);
        }
        return { access, extra: extraOf(snapshot) };
      };
      return {
        /** 静态描述：npm 决定线族。 */
        config(cfg) {
          const providers = cfg["provider"] && typeof cfg["provider"] === "object" ? cfg["provider"] : {};
          cfg["provider"] = providers;
          providers[spec2.providerId] = {
            name: spec2.name,
            npm,
            api: spec2.baseUrlOf({})
          };
        },
        auth: {
          /** 网关取凭据快照 → 造 fetch（改写 URL + 头，body/响应由桥处理）。 */
          async loader(getAuth) {
            const { access, extra } = await accountOf(getAuth);
            const baseURL = spec2.baseUrlOf(extra);
            const headers = dedupeHeaders({
              ...spec2.headersOf(access, extra),
              "Content-Type": "application/json"
            });
            const fetchFn = async (_input2, init) => {
              const url = `${baseURL.replace(/\/+$/, "")}${path}`;
              const response = await hostFetch(url, {
                method: "POST",
                headers,
                body: typeof init?.body === "string" ? init.body : "{}",
                ...init?.signal ? { signal: init.signal } : {}
              });
              return response;
            };
            return { baseURL, fetch: fetchFn };
          },
          /** 面板额度（可选）。 */
          ...spec2.usageOf ? {
            async usage(getAuth) {
              return spec2.usageOf(getAuth, hostFetch);
            }
          } : {},
          /** 面板签到（可选）。 */
          ...spec2.checkinOf ? {
            async checkin(getAuth) {
              return spec2.checkinOf(getAuth, hostFetch);
            }
          } : {}
        },
        provider: {
          id: spec2.providerId,
          /** 面板模型目录（可选——不实现则由面板走 real_model）。 */
          async models(_provider, ctx) {
            const snapshot = await ctx.auth ?? {};
            const extra = extraOf(snapshot);
            return { models: [], extra };
          }
        }
      };
    }
  };
}

// core/gateway/types.ts
var RAW_BODY_MAX = 256 * 1024;

// core/connectors/astudio.ts
var ASTUDIO_MODEL_BASE = "https://astronstudio-api-volces-prod.xf-yun.com";
var ASTUDIO_RESPONSES_PATH = "/model-gateway/v1/responses";
var ASTUDIO_CLIENT_TYPE = "21";
var ASTUDIO_STUDIO_VERSION = "3.7.3";
var ASTUDIO_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) AStudio/3.7.3 Chrome/140.0.0.0 Safari/537.36";
var ASTUDIO_QUIRKS = Object.freeze({
  systemField: "instructions",
  sendTools: true,
  imageShape: "string",
  effortShape: "reasoning_effort"
});
function build_astudio_model_headers(token, stream) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "clientType": ASTUDIO_CLIENT_TYPE,
    "studioVersion": ASTUDIO_STUDIO_VERSION,
    "clientVersion": ASTUDIO_STUDIO_VERSION,
    "X-Client-Type": "8",
    "X-Requested-With": "XMLHttpRequest",
    "lang-code": "zh",
    "User-Agent": ASTUDIO_USER_AGENT,
    ...stream ? { Accept: "text/event-stream" } : {}
  };
}
var exchangeTail = Promise.resolve("");

// src/plugin-builtin-astudio.ts
var spec = {
  providerId: "astudio",
  vendorId: "astudio",
  name: "AStudio",
  family: "responses",
  baseUrlOf: () => ASTUDIO_MODEL_BASE,
  endpointPath: ASTUDIO_RESPONSES_PATH,
  headersOf: (apiKey) => build_astudio_model_headers(apiKey, true)
};
var plugin = makeBuiltinPlugin(spec);
var plugin_builtin_astudio_default = plugin;
export {
  plugin_builtin_astudio_default as default
};
//# sourceMappingURL=astudio-magpie-plugin.mjs.map
