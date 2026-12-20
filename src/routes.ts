/**
 * ctx.webServer 路由 —— OpenAI 兼容网关面(与 core gateway/server.ts 的
 * handleRequest 同语义,但输出接宿主 webServer 而非自建 http.Server)。
 *
 * 挂载点(全部 exact,宿主匹配顺序:exact → prefix → fallback):
 *   GET  /v1/models           → { object: "list", data: ModelEntry[] }
 *   POST /v1/chat/completions → 非流式 JSON / 流式 SSE(forwardStream)
 *
 * ⚠️ webServer handler 抛错会被宿主 catch 成 400,因此**所有错误路径在
 * handler 内自写 status/body**(401 鉴权、404 未知模型、503 无可用上游…)。
 * 复用 core 导出:requireKey(auth.js)、clientDisconnectSignal(sse.js)、
 * forwardStream / upstreamErrorToHttp / GatewayHttpError(server.js)。
 *
 * ⚠️ 自洽要求:**派生会话号**、**透传缓存路由键**、**请求结束落一次
 * stats_daily + 明细日志**(`rt.onRequestDone`)——否则插件版的
 * 面板统计页永远是空的、会话粘性也拿不到 sessionId。
 * (历史:这些行为最初是为与 electron gateway 面 parity 而记;electron 版
 * 已废弃,现在是插件自身统计/粘性能工作的必要条件。)
 */

import type { IncomingMessage, ServerResponse } from "node:http";

import { requireKey } from "@as-one/core/src/gateway/auth.js";
import { clientDisconnectSignal } from "@as-one/core/src/gateway/sse.js";
import {
  forwardStream,
  GatewayHttpError,
  upstreamErrorToHttp,
} from "@as-one/core/src/gateway/server.js";
import { UpstreamError } from "@as-one/core/src/gateway/types.js";
import type { RequestDoneInfo } from "@as-one/core/src/gateway/types.js";
import { sessionIdOf } from "@as-one/core/src/gateway/session.js";
import {
  cacheRoutingKeyOf,
  classifyRequestFields,
} from "@as-one/core/src/gateway/request-fields.js";
import type { AsOneWebRoute } from "./context-types.js";
import {
  RedactRejectedError,
  readJsonBody,
  redactRequestForLog,
  toUpstreamRequest,
  wrapRedactedUpstream,
  writeJson,
} from "./wire.js";
import { applyApiInterface } from "./components/api-interface/index.js";
import { internalForwardHeaderOf, sessionIdHeaderOf } from "./components/api-interface/chat.js";
import type { AsOneRuntime } from "./setup.js";
import {
  isWorkbuddyBanMessage,
  isWorkbuddyBreakerTripped,
  readWorkbuddyBreaker,
  tripWorkbuddyBreaker,
} from "@as-one/core/src/connectors/workbuddy-breaker.js";

export interface GatewayRouteOptions {
  /** 供 onStreamResult 打日志用。 */
  logger?: Pick<Console, "warn" | "error">;
  /**
   * 启动后首次调度前的额度预热门（用户 2026-11-16 定案：先更新到期时间再调度）。
   *
   * `due-first` 按到期时间升序排，而到期时间来自运行期额度快照 —— 进程刚起来
   * 时它是空的，所有成员排序键并列、退化成链序。以前靠请求路径 fire-and-forget
   * 补刷，但那一次排序**已经用空快照算完了**。这个门在 `resolveUpstream` 之前
   * 等一次全渠道强制刷新，代价是首个请求变慢（用户明确接受）。
   *
   * 不注入 = 不做预热（保持旧行为，测试与 Electron 侧不受影响）。
   */
  warmup?: { wait(): Promise<unknown> };
}

/** 上游 usage → 统计三键(prompt / cached / completion)。 */
function usageOf(usage: Record<string, unknown> | undefined): RequestDoneInfo["usage"] {
  if (!usage) return null;
  const details = (usage.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const num = (v: unknown): number => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    prompt_tokens: num(usage.prompt_tokens),
    cached_tokens: num(details.cached_tokens),
    completion_tokens: num(usage.completion_tokens),
  };
}

export function buildGatewayRoutes(
  rt: AsOneRuntime,
  opts: GatewayRouteOptions = {},
): AsOneWebRoute[] {
  const logger = opts.logger ?? console;

  /**
   * 等一次额度预热（只在**第一次**真正等，之后立即返回）。
   *
   * 位置很关键：必须在 `resolveUpstream`（内部就是 `scheduler.chain()`）之前，
   * 因为 due-first 的到期排序发生在那一刻 —— 晚一步就等于「用空快照排完再刷」。
   *
   * 刷新真正抛错 → 放行但记明确降级日志；刷新未完成/超时 → **挡住请求**，
   * 绝不让 chain() 拿到半份/旧快照（用户 2026-11-16 二次定案）。
   */
  const awaitWarmup = async (): Promise<void> => {
    if (!opts.warmup) return;
    try {
      const outcome = await opts.warmup.wait() as {
        ok?: boolean;
        timedOut?: boolean;
        error?: string | null;
      } | null;
      if (outcome && outcome.ok === false && !outcome.timedOut) {
        // 刷新真正抛错（不是超时）：门放行，但必须留下明确的降级记录 —— 这一轮
        // due-first 到期排序不可用，不是「正常按新快照选路」。
        logger.warn?.(
          `[as-one] 额度刷新失败，本轮按降级快照选路（到期排序不可用）：${outcome.error ?? "未知原因"}`,
        );
      }
    } catch (err) {
      // 超时 / 刷新未完成 → 门抛错，**必须挡住请求**，绝不能拿旧快照 chain()。
      logger.error?.("[as-one] 额度预热未完成，拒绝按未刷新快照选路", err);
      throw err;
    }
  };

  const authGuard = (req: IncomingMessage, res: ServerResponse): boolean => {
    const denied = requireKey(req, rt.keyProvider);
    if (denied) {
      writeJson(res, denied.status, denied.body);
      return true;
    }
    return false;
  };

  /** 请求完成 → 统计/明细(electron 由 core handleRequest 触发,这里手写同口径)。 */
  const done = (info: RequestDoneInfo): void => {
    try {
      // 请求日志落盘前把 API key 换成占位符（用户 2026-12-17 定案：绝不打印原值）。
      // 失败时 redactRequestForLog 返回 undefined —— 宁可丢字段，不写明文。
      rt.onRequestDone({ ...info, request: redactRequestForLog(info.request, rt.getSetting) });
    } catch (err) {
      logger.error?.("[as-one] onRequestDone failed", err);
    }
  };

  /**
   * 该模型(可能是逻辑模型)的档链里是否含 workbuddy 成员。
   *
   * 熔断必须拦住「逻辑模型 → workbuddy 成员」这条路径,否则用户选的是 `auto`
   * 这类逻辑模型,请求照样会落到 workbuddy 上。
   */
  const modelIncludesWorkbuddyMember = (modelId: string): boolean => {
    try {
      const chain = rt.scheduler.chain(modelId);
      return chain.some((item) => item.endpoint.provider === "workbuddy");
    } catch {
      // 未知模型/调度器异常:交给后面的 404 处理,这里不拦。
      return false;
    }
  };

  /**
   * 触发 WorkBuddy 彻底熔断(物理删除全部凭据 + 持久化标记)。
   *
   * 绝不抛错:熔断是**错误路径上的补救**,它自己失败不能把原本要返回给客户端的
   * 上游错误盖成 500。失败只记日志(用户至少还能看到上游原文)。
   */
  const tripBreakerQuietly = async (reason: string): Promise<void> => {
    try {
      const r = await tripWorkbuddyBreaker(rt.db, rt.vault, "workbuddy", reason);
      logger.warn?.(
        `[as-one] WorkBuddy 11140 → 已彻底熔断:删除 ${r.removedAccounts} 个凭据` +
          (r.failedAccounts.length > 0 ? `,${r.failedAccounts.length} 个删除失败(见凭据列表)` : "") +
          "。恢复需人工清除熔断标记并重新导入账号。",
      );
      // 删完凭据后注册表/调度链要立刻反映(否则本轮仍可能选到刚删的账号)。
      try {
        rt.syncRegistry();
      } catch {
        /* 投影失败不阻断 */
      }
    } catch (err) {
      logger.error?.("[as-one] WorkBuddy 熔断失败(凭据可能未删除)", err);
    }
  };

  /**
   * 渠道熔断时直接拒绝请求(在选路/打上游**之前**)。
   *
   * @returns true = 已写响应并拦下,调用方应立即 return
   */
  const rejectIfBreakerTripped = (res: ServerResponse): boolean => {
    if (!isWorkbuddyBreakerTripped(rt.db)) return false;
    const state = readWorkbuddyBreaker(rt.db);
    writeJson(res, 503, {
      error: {
        type: "service_unavailable",
        code: "workbuddy_channel_broken",
        message:
          "WorkBuddy 渠道因上游 11140(账号异常行为)已彻底熔断,凭据已删除。" +
          "需人工恢复:清除熔断标记后重新从 WorkBuddy 客户端导入账号。",
        tripped_at_ms: state?.trippedAtMs ?? null,
        reason: state?.reason ?? null,
      },
    });
    return true;
  };

  /**
   * 对外 API 接口（chat / messages 两个 handler 的装配）。
   *
   * ⚠️ 这里只用 `messages` 那一条：`/v1/chat/completions` 的宿主路由保留了
   * DSH 专有行为（预热顺序、熔断位置、请求明细口径都是 desktop 侧 parity 的
   * 产物），**不**随核心网关的 chat handler 一起换实现。组件把两个 handler
   * 装在一起，是为了让「对外 API」只有一份契约；chat 的宿主实现是后续独立迁移。
   */
  const api = applyApiInterface({
    // ⚠️ 不在这里包脱敏：两个 handler（chat.ts / message.ts）各自在拿到 upstream
    // 后包一次。若这里再包，/v1/messages 会被包两层 —— 观测/日志重复计数。
    resolveUpstream: (model) => rt.resolveUpstream(model),
    // 会话派生沿用宿主口径：Anthropic 的 messages 里 `content[].text` 与 chat 的
    // 文本块对 `sessionIdOf` 同形，所以两种入站共享同一个派生结果。
    deriveSessionId: (body) => sessionIdOf(body, String(body.model ?? "")) ?? undefined,
    // 额度预热：必须在 resolveUpstream（内部就是 scheduler.chain()）之前完成。
    beforeResolve: awaitWarmup,
    // 渠道级熔断：与 chat 路由同一判据（模型前缀 + 逻辑模型成员）。
    guard: (model, _req, res) =>
      (model.startsWith("workbuddy/") || modelIncludesWorkbuddyMember(model)) &&
      rejectIfBreakerTripped(res),
    // 上游报「账号异常行为」时与 chat 路由一样彻底熔断该渠道。
    onFailure: async (exc) => {
      if (exc instanceof UpstreamError && isWorkbuddyBanMessage(exc.message)) {
        await tripBreakerQuietly(exc.message);
      }
    },
    logger,
    getSetting: (key: string) => rt.getSetting(key),
    onRequestDone: done,
  });
  const messagesRoute = api.routeOf("/v1/messages");
  if (messagesRoute === undefined) {
    // 装配错误必须在启动时炸出来，而不是让某个请求 404。
    throw new Error("[as-one] api-interface 未装配 /v1/messages 路由");
  }

  return [
    {
      kind: "exact",
      path: "/v1/models",
      handler: async (req, res) => {
        const nreq = req as unknown as IncomingMessage;
        const nres = res as unknown as ServerResponse;
        if ((nreq.method ?? "GET").toUpperCase() !== "GET") {
          writeJson(nres, 405, { detail: `Method Not Allowed: ${nreq.method} GET` });
          return;
        }
        if (authGuard(nreq, nres)) return;
        // ⚠️ `listModels()` 是 async(8ac0676 起要查凭据库)。这里漏 await 会把
        // Promise 直接喂给 JSON.stringify —— 序列化成 `{}`,于是 /v1/models
        // 返回 `{"object":"list","data":{}}`,客户端看到的就是「一个模型都没有」。
        writeJson(nres, 200, { object: "list", data: await rt.listModels() });
      },
    },
    {
      kind: "exact",
      path: "/v1/chat/completions",
      handler: async (req, res) => {
        const nreq = req as unknown as IncomingMessage;
        const nres = res as unknown as ServerResponse;
        let model = "";
        let stream = false;
        let sessionId: string | null = null;
        let cacheKey: string | null = null;
        let discarded: string[] | null = null;
        let body: Record<string, unknown> = {};
        const internalForward = internalForwardHeaderOf(nreq.headers);
        const recordDone = internalForward ? () => {} : done;
        const t0 = Date.now();
        try {
          if ((nreq.method ?? "POST").toUpperCase() !== "POST") {
            writeJson(nres, 405, { detail: `Method Not Allowed: ${nreq.method} POST` });
            return;
          }
          if (authGuard(nreq, nres)) return;

          // ⚠️ 熔断拦截放在**解析模型之后、选路之前**(2026-11-07):
          // 熔断是渠道级的,但只有该渠道的模型才该被拦 —— 其它渠道照常服务。
          // 这里先判一次,避免把请求送进调度器后被选到已删凭据的端点。
          body = await readJsonBody(req as never);
          model = String(body.model ?? "").trim();
          if (!model) throw new GatewayHttpError(400, { detail: "缺少 model" });
          stream = Boolean(body.stream);

          // 会话号:本地 4000 端口这一跳由 port-upstream 的 `headersOf` 显式带
          // `x-as-one-session-id`(出站 body 走 bodyFor 白名单会摘掉 session_id),
          // 必须优先采用 —— 否则只能按内容哈希派生 `lnx-*`,而 DSH 的会话标题
          // 文件按真实会话号命名,派生串查不到标题(用户 2026-12-19 报
          // 「会话标题没识别」)。读不到再回落 sessionIdOf(body, model)
          // (HTTP 直连入口行为不变)。判据与 chat.ts/message.ts 共用同一个
          // helper(sessionIdHeaderOf),不在这里另写一份。
          sessionId = sessionIdHeaderOf(nreq.headers) ?? sessionIdOf(body, model) ?? null;
          cacheKey = cacheRoutingKeyOf(body) ?? null;
          const fields = classifyRequestFields(body);
          discarded = fields.discarded.length > 0 ? fields.discarded : null;

          // ⚠️ **先更新到期时间,再调度**(用户 2026-11-16 定案)。
          // 必须在 resolveUpstream 之前:那一步内部就是 scheduler.chain(),
          // due-first 的到期排序就在里面算 —— 放它后面等于白刷一轮。
          // 只有进程启动后的第一个请求会真等,之后门已开、零开销。
          await awaitWarmup();

          {
            // ⚠️ 熔断判定必须**在预热之后**:`modelIncludesWorkbuddyMember()` 内部就
            // 调 `scheduler.chain()`。放在 awaitWarmup() 之前的旧顺序会在预热门尚未
            // settle 时先算一次排序 —— 即使门本身等到了新额度，那一次 chain() 也已经
            // 用旧快照把结果写进 `_cache`，后续 resolveUpstream 命中缓存仍是错序。
            // 熔断是 workbuddy 渠道级的:用模型 id 的 provider 前缀判断
            // (Upstream 接口不暴露 provider,而 model 形如 `workbuddy/xxx`
            // 或逻辑模型名 —— 逻辑模型的成员可能含 workbuddy,故两者都看)。
            const touchesWorkbuddy =
              model.startsWith("workbuddy/") || modelIncludesWorkbuddyMember(model);
            if (touchesWorkbuddy && rejectIfBreakerTripped(nres)) return;
          }

          const upstream = rt.resolveUpstream(model);
          if (!upstream) throw new GatewayHttpError(404, { detail: `未知模型: ${model}` });
          // ⚠️ 脱敏必须在**真正发上游之前**：这里包一层 Upstream，请求侧替换
          // key、回复侧换回真值（流式跨 chunk 也在包装里处理）。
          const redactedUpstream = wrapRedactedUpstream(upstream, rt.getSetting, { logger });

          const signal = clientDisconnectSignal(nreq, nres);
          const upstreamReq = toUpstreamRequest(body, stream);
          // 亲和键与丢弃清单随请求走(上游不发,只给路由/统计用)。
          upstreamReq.prompt_cache_key = cacheKey ?? undefined;
          upstreamReq.discarded_fields = discarded ?? undefined;
          upstreamReq.extra = { ...(upstreamReq.extra ?? {}), session_id: sessionId ?? undefined };

          if (stream) {
            await forwardStream(
              nres,
              redactedUpstream,
              upstreamReq,
              signal,
              (outcome, usage, firstChunkMs, totalMs, streamTiming) => {
                if (outcome !== "ok") {
                  logger.warn?.(
                    `[as-one] stream ${outcome} model=${model} ttft=${firstChunkMs ?? "-"}ms total=${totalMs}ms`,
                  );
                }
                recordDone({
                  model,
                  stream: true,
                  // 已发字节后失败:状态码仍是 200(客户端拿到的是断流);
                  // 客户端断开(未发响应)= 0,与 core 口径一致。
                  ok: outcome === "ok",
                  status: outcome === "client_disconnected" ? 0 : 200,
                  error:
                    outcome === "ok"
                      ? null
                      : outcome === "client_disconnected"
                        ? "客户端断开"
                        : "流式传输中断",
                  error_kind: outcome === "ok" ? null : outcome === "client_disconnected" ? "connection" : "timeout",
                  latency_ms: Math.round(totalMs),
                  ttft_ms: firstChunkMs === undefined ? null : Math.round(firstChunkMs),
                  // 三段计时（用户 2026-12-09 定案，任务卡 O）：缺失回落 null，
                  // ttft_ms 语义保持不变（仍是现有首块口径）。
                  first_byte_ms: streamTiming?.firstByteMs ?? null,
                  first_content_ms: streamTiming?.firstContentMs ?? null,
                  first_reasoning_ms: streamTiming?.firstReasoningMs ?? null,
                  usage: usageOf(usage),
                  session_id: sessionId,
                  prompt_cache_key: cacheKey,
                  discarded_fields: discarded,
                  request: body,
                });
              },
            );
            return;
          }

          const payload = await redactedUpstream.complete(upstreamReq);
          const totalMs = Date.now() - t0;
          writeJson(nres, 200, payload);
          recordDone({
            model,
            stream: false,
            ok: true,
            status: 200,
            error: null,
            error_kind: null,
            latency_ms: totalMs,
            ttft_ms: null,
            usage: usageOf(payload.usage as unknown as Record<string, unknown> | undefined),
            session_id: sessionId,
            prompt_cache_key: cacheKey,
            discarded_fields: discarded,
            request: body,
          });
        } catch (exc) {
          // 脱敏 fail-closed：绝不把可能含明文 key 的请求发出去。
          if (exc instanceof RedactRejectedError) {
            writeJson(nres, exc.status, { detail: exc.message });
            recordDone({
              model,
              stream,
              ok: false,
              status: exc.status,
              error: exc.message,
              error_kind: null,
              latency_ms: Date.now() - t0,
              ttft_ms: null,
              usage: null,
              session_id: sessionId,
              prompt_cache_key: cacheKey,
              discarded_fields: discarded,
              // request 原文不进日志（可能含 key）。
              request: null,
            });
            return;
          }
          // ⚠️ WorkBuddy 11140(账号异常/被限)→ **彻底熔断**(2026-11-07 用户定案):
          // 物理删除该渠道全部凭据 + 写持久化标记,之后请求在选路前就被拦。
          // 为什么不等「冷却窗口」:调研结论是换号重试会导致设备指纹连坐
          // (见 workbuddy-breaker.ts 顶部)。删除是**结构性**保证不漏发。
          if (exc instanceof UpstreamError && isWorkbuddyBanMessage(exc.message)) {
            await tripBreakerQuietly(exc.message);
          }
          const mapped =
            exc instanceof GatewayHttpError
              ? exc
              : exc instanceof UpstreamError
                ? upstreamErrorToHttp(exc)
                : null;
          if (mapped) {
            writeJson(nres, mapped.status, mapped.body, mapped.headers, mapped.rawBody);
          } else {
            logger.error?.("[as-one] chat completions internal error", exc);
            writeJson(nres, 500, { detail: "Internal Server Error" });
          }
          recordDone({
            model,
            stream,
            ok: false,
            status: mapped ? mapped.status : 500,
            error: exc instanceof Error ? exc.message : String(exc),
            error_kind: exc instanceof UpstreamError ? exc.kind : null,
            latency_ms: Date.now() - t0,
            ttft_ms: null,
            usage: null,
            session_id: sessionId,
            prompt_cache_key: cacheKey,
            discarded_fields: discarded,
            request: body,
          });
        }
      },
    },
    {
      kind: "exact",
      path: "/v1/messages",
      /**
       * Anthropic Messages 入站（组件 `api-interface/message.ts`）。
       *
       * 鉴权与 chat 同一套（`authGuard` → `requireKey`）；错误体沿用仓库约定
       * `{"detail": {error: {type, message}}}`。流式事件与断开语义由组件负责，
       * 这里只管宿主面的方法判定与错误出口。
       */
      handler: async (req, res) => {
        const nreq = req as unknown as IncomingMessage;
        const nres = res as unknown as ServerResponse;
        if ((nreq.method ?? "POST").toUpperCase() !== "POST") {
          writeJson(nres, 405, { detail: `Method Not Allowed: ${nreq.method} POST` });
          return;
        }
        if (authGuard(nreq, nres)) return;
        try {
          await messagesRoute.handle(nreq, nres);
        } catch (exc) {
          const mapped =
            exc instanceof GatewayHttpError
              ? exc
              : exc instanceof UpstreamError
                ? upstreamErrorToHttp(exc)
                : null;
          if (mapped) {
            writeJson(nres, mapped.status, mapped.body, mapped.headers, mapped.rawBody);
          } else {
            logger.error?.("[as-one] messages internal error", exc);
            writeJson(nres, 500, { detail: "Internal Server Error" });
          }
        }
      },
    },
  ];
}
