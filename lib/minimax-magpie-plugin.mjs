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
              return spec2.usageOf(getAuth);
            }
          } : {},
          /** 面板签到（可选）。 */
          ...spec2.checkinOf ? {
            async checkin(getAuth) {
              return spec2.checkinOf(getAuth);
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

// src/plugin-builtin-minimax.ts
var MINIMAX_BASE_CN = "https://agent.minimaxi.com";
var MINIMAX_BASE_GLOBAL = "https://agent.minimax.io";
var spec = {
  providerId: "minimax",
  vendorId: "minimax",
  name: "MiniMax",
  family: "anthropic",
  /** 从凭据 raw 的 `region` 取 base URL。 */
  baseUrlOf(extra) {
    const region = typeof extra["region"] === "string" ? extra["region"] : "cn";
    return region === "global" ? MINIMAX_BASE_GLOBAL : MINIMAX_BASE_CN;
  },
  /** minimax LLM 端点只认 Bearer + anthropic-version（不签名、不带设备查询串）。 */
  headersOf(apiKey, _extra) {
    return {
      Authorization: `Bearer ${apiKey}`,
      "anthropic-version": "2023-06-01"
    };
  },
  /** minimax 的 LLM 端点路径不是标准 `/v1/messages`，而是 `/mavis/api/v1/llm/v1/messages`。 */
  endpointPath: "/mavis/api/v1/llm/v1/messages"
};
var plugin_builtin_minimax_default = makeBuiltinPlugin(spec);
export {
  plugin_builtin_minimax_default as default
};
//# sourceMappingURL=minimax-magpie-plugin.mjs.map
