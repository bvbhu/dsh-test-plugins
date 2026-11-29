/**
 * 只在「内部切换模型」时触发一次宿主压缩。
 *
 * 明确不接管宿主压缩：不注册 agent/pre-step、不注册 agent/request-error、
 * 不禁用 compaction-basic、不替换 ctx.compaction。宿主自己的压力压缩与
 * 溢出恢复照常工作，这里只补宿主看不见的那一种切换 —— 逻辑模型名不变、
 * 但网关在内部换到了另一个真实端点/档位。
 *
 * 防重入是硬要求：压缩事务发出的摘要请求会重新进入同一个 adapter，
 * 若不设 inflight，一次溢出会引发嵌套压缩。
 */

/** 宿主服务按调用时解析，缺服务时整体静默。 */
export interface CompactTriggerContext {
  sessionId?: unknown;
}

export interface CompactTriggerAgent {
  session?: CompactTriggerContext;
}

export interface CompactTriggerCompaction {
  /**
   * 宿主自动压缩总开关（宿主 BasicCompaction 的 `config.auto`）。
   *
   * 为什么需要它：宿主的 `compactIfNeeded()` 本身**不检查** `auto` ——
   * `auto=false` 只让宿主构造函数跳过 `_registerAutomaticCompaction()`
   * （不注册 pre-step / request / request-error 监听），方法仍可被外部
   * 直接调用。网关若照调就等于把用户关闭的自动压缩重新打开，所以调用方
   * 必须自己检查这个开关。
   */
  readonly autoEnabled: boolean;
  compactIfNeeded(
    agent: CompactTriggerAgent,
    trigger: "pressure" | "context-overflow",
    signal: AbortSignal,
  ): Promise<unknown>;
}

export interface CompactTriggerHost {
  compaction?: CompactTriggerCompaction;
  warn?: (message: string, error?: unknown) => void;
  /** 静默跳过类事件留痕用（宿主 logger 的 debug 档），与 warn 分开。 */
  debug?: (message: string) => void;
}

/**
 * 从宿主 compaction 服务上读 `config.auto`（宿主 BasicCompaction 的
 * ResolvedConfig 形状不在本插件类型边界内，走 unknown 收窄）。
 * 读不到（字段缺失 / 形状不符）返回 undefined，由调用方保守兜底为 true。
 */
export function readHostAutoEnabled(service: CompactTriggerCompaction): boolean | undefined {
  const config = (service as unknown as { config?: { auto?: unknown } }).config;
  const auto = config?.auto;
  return typeof auto === "boolean" ? auto : undefined;
}

export interface CompactTrigger {
  /** 网关内部换档时调用，登记「下一个请求前需要压缩」。 */
  noteInternalSwitch(sessionId: string): void;
  /** 挂到 ctx.on("agent/request", ...) 的 waterfall 监听体。 */
  onAgentRequest(
    payload: { agent: CompactTriggerAgent; signal: AbortSignal },
    next: () => Promise<unknown> | unknown,
  ): Promise<unknown>;
}

export function createCompactTrigger(
  resolve: () => CompactTriggerHost,
): CompactTrigger {
  const pending = new Set<string>();
  const inflight = new Set<string>();

  return {
    noteInternalSwitch(sessionId: string): void {
      if (sessionId) pending.add(sessionId);
    },

    async onAgentRequest(payload, next): Promise<unknown> {
      const config = await next();
      const raw = payload?.agent?.session?.sessionId;
      const sessionId = typeof raw === "string" ? raw : "";
      if (!sessionId || !pending.has(sessionId)) return config;
      pending.delete(sessionId);
      if (inflight.has(sessionId)) return config;

      inflight.add(sessionId);
      try {
        const host = resolve();
        if (host.compaction && !payload.signal?.aborted) {
          if (!host.compaction.autoEnabled) {
            // 用户定案：自带压缩开着才做。auto=false 时宿主不注册自动压缩
            // 监听，而它的 compactIfNeeded 又不检查 auto —— 网关此时照调
            // 等于绕过用户关闭自动压缩的意图，静默跳过并留痕。
            host.debug?.(
              "[as-one] host compaction disabled (auto=false), skipping internal-switch compaction",
            );
            return config;
          }
          await host.compaction.compactIfNeeded(payload.agent, "pressure", payload.signal);
        }
      } catch (error) {
        resolve().warn?.("[as-one] internal-switch compaction failed", error);
      } finally {
        inflight.delete(sessionId);
      }
      return config;
    },
  };
}

/**
 * 进程内单例:网关与插件入口共享同一份换档标记。
 *
 * ⚠️ 约束（review P3）：`activeHost` 活在本模块实例上，语义依赖「每进程
 * 恰好一份」——host bundle 的 esbuild splitting 把共用模块收进共享 chunk
 * （单实例），行之间共享没问题；**不要**复制本文件成第二份真源，否则两份
 * 各记各的 host，一份拿到 {}、换档压缩静默失效。
 */
let activeHost: CompactTriggerHost = {};

export function setCompactHost(host: CompactTriggerHost): void {
  activeHost = host;
}

export const internalSwitch: CompactTrigger = createCompactTrigger(() => activeHost);
