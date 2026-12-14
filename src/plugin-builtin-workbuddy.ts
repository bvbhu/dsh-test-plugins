/**
 * 自带 workbuddy 插件（task-26 渠道插件化，OpenAI 兼容 chat 族）。
 *
 * 为什么不用通用工厂：workbuddy 有一条**出站前提示词改写**的硬要求
 * （2026-11-15 用户定案）——上游对 system/assistant 提示做内容指纹扫描
 * （HTTP 400 / code 11128），宿主身份句必须整段重写成中性形态再发出去。
 * 工厂 loader 把 body 原样透传，改写得在 fetch 里做，所以这里手写 server。
 *
 * 事实（`core/connectors/workbuddy.ts` 实测）：
 * - 端点：`REGION_BASES[region] + /v2/chat/completions`（cn: copilot.tencent.com）。
 * - 头：`build_chat_headers(token, region, uid, domain)`（desktop 身份，
 *   带 Origin/Referer/X-Requested-With/X-CodeBuddy-Request/Accept-Language）。
 * - 凭据：沿用 `provider='workbuddy'` 的现有行（两账号，secret 即 access token），
 *   不改 credential、不让用户重登。
 */
import {
  build_chat_headers,
  normalize_region,
  REGION_BASES,
} from "@as-one/core/src/connectors/workbuddy.js";
import { rewriteHostIdentity } from "@as-one/core/src/connectors/workbuddy-gate.js";

const PLUGIN_ID = "workbuddy";

/** 插件钩子形状（builtin-factory 未导出该类型，这里按契约局部声明）。 */
type BuiltinPlugin = {
  id: string;
  server: (
    _input: unknown,
    options?: Record<string, unknown>,
  ) => Record<string, unknown>;
};

/** 头去重：同名字段大小写不同只留一份（防 content-type 并存合并，trae 踩过的坑）。 */
function dedupeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const existing = seen.get(lower);
    if (existing !== undefined) delete out[existing];
    out[key] = value;
    seen.set(lower, key);
  }
  return out;
}

const plugin: BuiltinPlugin = {
  id: PLUGIN_ID,
  server(_input: unknown, options: Record<string, unknown> = {}) {
    const hostFetch =
      typeof options["fetch"] === "function"
        ? (options["fetch"] as typeof fetch)
        : globalThis.fetch.bind(globalThis);

    const accountOf = async (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ): Promise<{ access: string; extra: Record<string, unknown> }> => {
      const snapshot = await getAuth();
      const access = typeof snapshot["access"] === "string" ? snapshot["access"] : typeof snapshot["key"] === "string" ? snapshot["key"] : "";
      if (access.trim() === "") throw new Error(`[${PLUGIN_ID}-plugin] 账号快照里没有 access token`);
      const raw = (snapshot["raw"] && typeof snapshot["raw"] === "object" ? snapshot["raw"] : snapshot) as Record<string, unknown>;
      return { access: access.trim(), extra: raw };
    };

    return {
      config(cfg: Record<string, unknown>): void {
        const providers =
          (cfg["provider"] && typeof cfg["provider"] === "object" ? cfg["provider"] : {}) as Record<string, unknown>;
        cfg["provider"] = providers;
        providers[PLUGIN_ID] = {
          name: "WorkBuddy",
          npm: "@ai-sdk/openai-compatible",
          api: REGION_BASES["cn"],
        };
      },

      auth: {
        async loader(
          getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
        ): Promise<{ baseURL: string; fetch: typeof fetch }> {
          const { access, extra } = await accountOf(getAuth);
          const region = normalize_region(String(extra["region"] ?? "cn"));
          const baseURL = REGION_BASES[region];
          const headers = dedupeHeaders({
            ...build_chat_headers(access, region, String(extra["uid"] ?? ""), String(extra["domain"] ?? "")),
            "Content-Type": "application/json",
          });
          const fetchFn = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            // ⚠️ 出站前两件硬要求（原生 buildWorkbuddyBody 的口径，插件化后必须
            // 在这里复刻，否则上游 400「请求内容不合法」）：
            // ① 宿主身份句整段重写成中性形态（11128 内容指纹扫描）；
            // ② workbuddy 的 chat 端点**恒走 SSE** —— `stream: true` +
            //    `stream_options: { include_usage: true }` 是它认的形态，
            //    非流式请求透传 stream:false 会被拒。
            let bodyText = typeof init?.body === "string" ? init.body : "{}";
            try {
              const body = JSON.parse(bodyText) as {
                messages?: unknown[];
                stream?: boolean;
                stream_options?: unknown;
              };
              if (Array.isArray(body.messages)) {
                const rewritten = rewriteHostIdentity(body.messages);
                if (Array.isArray(rewritten)) body.messages = rewritten;
              }
              body.stream = true;
              body.stream_options = { include_usage: true };
              bodyText = JSON.stringify(body);
            } catch {
              /* body 不是 JSON 就原样发（桥侧已保证是 JSON，这里只是兜底） */
            }
            return hostFetch(`${baseURL.replace(/\/+$/, "")}/v2/chat/completions`, {
              method: "POST",
              headers,
              body: bodyText,
              ...(init?.signal ? { signal: init.signal } : {}),
            });
          };
          return { baseURL, fetch: fetchFn as typeof fetch };
        },
      },

      provider: {
        id: PLUGIN_ID,
        async models(
          _provider: unknown,
          ctx: { auth?: Promise<Record<string, unknown>> | Record<string, unknown> },
        ): Promise<Record<string, unknown>> {
          const snapshot = (await ctx.auth) ?? {};
          const extra = (snapshot["raw"] && typeof snapshot["raw"] === "object" ? snapshot["raw"] : snapshot) as Record<string, unknown>;
          return { models: [], extra };
        },
      },
    };
  },
};

export default plugin;
