/**
 * 聊天档「自动会话」管理器（用户 2026-12-01 定案，docs/bot-settings-page-impl.md §三.4）。
 *
 * 背景：`bot.mhy.workspace` 非空时，聊天档收到入站消息不再依赖人工预建绑定
 * 会话，而是按「聊天对象」（private:<openid> / group:<openid>）在目标工作区
 * 自动建一个会话并缓存 sessionId；每次投递前校验会话状态，归档/删除/损坏 →
 * 重建后再投递。workspace 为空 → 返回 ""，调用方退回旧绑定行为。
 *
 * 只做纯逻辑：宿主能力（创建会话 / 会话存活校验）由调用方以 deps 注入，
 * 便于单测（不 spawn、不连宿主）。
 */

/** 创建会话参数（工作区路径 + 标题）。 */
export interface AutoSessionCreateArgs {
  workspace: string;
  title: string;
}

/** 宿主能力注入（行里由 sessionController/workspaceRegistry 包装）。 */
export interface AutoSessionDeps {
  /** 目标工作区路径（bot.mhy.workspace；空串 = 不启用自动会话）。 */
  workspace: () => string;
  /** 创建工作区会话；失败返回 ok:false + error。 */
  create: (a: AutoSessionCreateArgs) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  /**
   * 会话是否仍可用：false = 归档/删除/损坏（调用方重建）；
   * true/undefined = 可用或无法校验（乐观保留，避免每条消息都重建）。
   */
  isAlive?: (sessionId: string) => boolean | undefined;
  /** 日志（warn 级）。 */
  log?: (message: string) => void;
}

/** 自动会话管理器。 */
export interface AutoSessions {
  /** 是否配置了工作区（未配置 = 调用方走旧绑定逻辑）。 */
  enabled(): boolean;
  /** 按聊天对象取会话 id；未启用/创建失败 → ""。 */
  sessionFor(key: string): Promise<string>;
  /** 丢弃某对象的缓存（投递失败/会话损坏时调用，下次重建）。 */
  invalidate(key: string): void;
  /** 当前缓存快照（key → sessionId，测试/诊断用）。 */
  snapshot(): ReadonlyMap<string, string>;
}

/** 缓存 title 的前缀（DSH 会话列表里能看出是哪个聊天对象）。 */
function titleOf(key: string): string {
  return `QQ ${key}`;
}

export function createAutoSessions(deps: AutoSessionDeps): AutoSessions {
  const cache = new Map<string, string>();

  const enabled = (): boolean => deps.workspace().trim() !== "";

  const sessionFor = async (key: string): Promise<string> => {
    if (!enabled()) return "";
    const cached = cache.get(key);
    if (cached !== undefined) {
      const alive = deps.isAlive?.(cached);
      if (alive === false) {
        cache.delete(key);
      } else {
        return cached;
      }
    }
    const workspace = deps.workspace().trim();
    try {
      const created = await deps.create({ workspace, title: titleOf(key) });
      if (!created.ok || !created.sessionId) {
        deps.log?.(
          `[as-one] bot chat 自动建会话失败（${key}）：${created.error ?? "未知原因"}（本条消息丢弃）`,
        );
        return "";
      }
      cache.set(key, created.sessionId);
      return created.sessionId;
    } catch (err) {
      deps.log?.(
        `[as-one] bot chat 自动建会话异常（${key}）：${err instanceof Error ? err.message : String(err)}`,
      );
      return "";
    }
  };

  return {
    enabled,
    sessionFor,
    invalidate: (key: string) => {
      cache.delete(key);
    },
    snapshot: () => new Map(cache),
  };
}
