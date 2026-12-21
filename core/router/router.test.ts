/**
 * Router 移植测试 —— 对应 `tests/test_v4_semantics.py` 的:
 *
 * | 用例 | 参考实现位置 |
 * |---|---|
 * | 并发按**凭据(端点)**计:单凭据 concurrency=1 仍会 all_busy;3 凭据 = 3 并发 | `test_concurrency_one_returns_all_busy_without_failure` / 三凭据用例 |
 * | 负载感知按**凭据**分桶,3 凭据 × 2 = 6 个并发位不误报 all_busy | 负载感知分桶用例 |
 * | 按序分配先吃满第一档;balanced 铺开用 | `test_balanced_spreads_instead_of_filling_first` |
 * | least-busy 并列时按配置序轮转 | `test_least_busy_rotates_over_equal_buckets` |
 * | 负载感知把同一真实模型的凭据并成**一个**桶 | `test_load_aware_merges_credentials_into_one_bucket` |
 * | 会话亲和跨优先级回到 pin;pin 那台忙时**不**解 pin | `test_concurrent_requests_do_not_steal_the_session_pin` |
 * | 供应商冷却覆盖只影响该 provider;rules 压过全局 | `test_provider_cooldown_rule_only_affects_that_provider` / `test_provider_cooldown_rule_beats_global_retry_key` |
 * | 上游 Retry-After → 冷却到**绝对时刻**,不取 max | `test_upstream_retry_after_pins_cooldown_to_absolute_time` / `test_note_failure_until_ignores_floor` |
 * | 已退役的冷却键不被读 | `test_retired_cooldown_keys_are_not_read` |
 * | 瞬时故障(timeout/connection)不冷却,但照样记账 | `test_timeout_failure_does_not_cool_endpoint` / `test_connection_failure_does_not_cool_endpoint` |
 * | 上游给了明确时刻时瞬时故障也照样冷 | `test_upstream_until_still_cools_transient_kind` |
 * | 5xx(upstream)**照旧**冷却(豁免名单边界) | `test_upstream_five_hundred_still_cools` |
 * | 瞬时故障不清零已有冷却 | `test_transient_failure_does_not_shorten_existing_cooldown` |
 * | 直连真实模型无视冷却;逻辑档链照旧跳过 | `test_direct_real_model_ignores_cooldown` / `test_logical_chain_still_skips_cooldown` |
 * | 带图请求优先视觉端点 / 视觉池全忙不回退 | `test_plan_prefers_vision_endpoint_when_image_requested` / `test_plan_vision_pool_all_busy_does_not_fall_to_plain` |
 * | 保留区容量跟着 ui.recent_limit | `test_router_ledger_capacity_follows_ui_recent_limit` / `test_recent_limit_reads_setting_with_defaults_and_bad_values` |
 *
 * 规格口径:**测试即规格**。源码与 inventory 矛盾时以源码为准(见 `router.ts` 的
 * 行内标注);本文件不逐行抄 Python,只锁行为。
 */

import { describe, expect, it, vi } from "vitest";

import { mutableClock, type MutableClock } from "./clock.js";
import { HealthRegistry } from "./health.js";
import {
  InMemoryRouterDeps,
  Router,
  parseCooldownOverrides,
  parseCooldownRules,
  type SettingSource,
} from "./router.js";
import {
  SETTING_COOLDOWN_OVERRIDES,
  SETTING_LOGICAL_COOLDOWN,
  SETTING_RECENT_LIMIT,
  SPORADIC_STATUS_GRACE,
  TRANSIENT_KINDS,
  UpstreamErrorKind,
  chainItemFrom,
  endpointFrom,
  inCooldown,
  type ChainItem,
  type EndpointSnapshot,
  type RequestOutcome,
} from "./types.js";

/** 缺省 `retry.logical_cooldown` = 15 分钟 → 900 秒。 */
const GLOBAL_FLOOR_S = 900;

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

interface EpDef {
  provider?: string;
  model?: string;
  user?: string;
  concurrency?: number;
  vision?: boolean;
  protocol?: string;
}

/** 构造一个端点快照(等价于 `Endpoint.from_dict` 的输入)。 */
function ep(def: EpDef): EndpointSnapshot {
  const provider = def.provider ?? "probe";
  const model = def.model ?? "m0";
  const user = def.user ?? "u0";
  return {
    provider,
    model,
    credentialKey: [provider, user],
    protocol: def.protocol ?? "openai",
    concurrency: def.concurrency ?? 1,
    supportsVision: def.vision ?? false,
  };
}

/** 构造一条链(顺序即 priority)。 */
function chain(defs: readonly EpDef[], strategy = ""): ChainItem[] {
  return defs.map((def, i) => {
    const item = chainItemFrom({ endpoint: ep(def), strategy });
    return { ...item, priority: i };
  });
}

/** 双档测试链:`probe/m0` + `probe/m1`,各 concurrency=1。 */
function twoTier(): ChainItem[] {
  return chain([{ model: "m0" }, { model: "m1" }]);
}

/** 一个「干净的」 deps:全局冷却 900s、`scheduler.cooldown_overrides` 为空。 */
function deps(extra: Readonly<Record<string, string>> = {}): InMemoryRouterDeps {
  return new InMemoryRouterDeps({
    [SETTING_LOGICAL_COOLDOWN]: "15",
    [SETTING_COOLDOWN_OVERRIDES]: "{}",
    [SETTING_RECENT_LIMIT]: "50",
    ...extra,
  });
}

/**
 * 建一个 Router,并把**同一个时钟**交回给测试。
 *
 * ⚠️ 必须成对使用:冷却截止是**墙钟**,租约 / pin 是**单调钟** ——
 * 测试断言「冷却到 now+120」时,`now` 必须取自 Router 实际使用的那个时钟,
 * 否则就是拿另一个时钟的读数去比。
 */
function makeRouter(
  d: InMemoryRouterDeps = deps(),
  over: { seed?: number; health?: HealthRegistry } = {},
): { router: Router; clock: MutableClock } {
  const clock = mutableClock(1_700_000_000);
  const router = new Router(d, {
    clock,
    ...(over.seed === undefined ? {} : { rng: seededRng(over.seed) }),
    ...(over.health === undefined ? {} : { health: over.health }),
  });
  return { router, clock };
}

/** 可复现的确定性随机源(mulberry32)。 */
function seededRng(seed: number) {
  let a = seed >>> 0;
  return {
    next(): number {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

/** 失败一次并返回该端点的健康记录(与 `_fail_span` / `_transient_item` 同形)。 */
function failOnce(
  router: Router,
  ch: readonly ChainItem[],
  sessionId: string,
  over: {
    kind?: string;
    status?: number;
    error?: string;
    cooldownUntil?: number | null;
    /** `cooldownUntil` 的出处,决定它压不压得过瞬时豁免(缺省 gateway)。 */
    cooldownUntilSource?: "upstream" | "gateway";
    logicalName?: string;
    /** 冷却处置(2026-12-15 引擎接线:action.cooldown 透传;时间点字符串 = 冷到下一个该时刻)。 */
    cooldown?: "none" | "short" | "long" | number | string;
  } = {},
) {
  const plan = router.plan({ chain: ch, sessionId });
  expect(plan.item, plan.reason).not.toBeNull();
  const item = plan.item as ChainItem;
  const leaseId = router.commit(item, {
    sessionId,
    logicalName: over.logicalName ?? "",
  });
  router.finish(item, {
    leaseId,
    sessionId,
    ok: false,
    error: over.error ?? "boom",
    kind: over.kind ?? UpstreamErrorKind.Auth,
    status: over.status ?? 401,
    cooldownUntil: over.cooldownUntil ?? null,
    cooldownUntilSource: over.cooldownUntilSource,
    ...(over.cooldown === undefined ? {} : { cooldown: over.cooldown }),
  });
  return router.health.get(item.endpoint.endpointId);
}

function outcome(over: Partial<RequestOutcome> = {}): RequestOutcome {
  return {
    ok: true,
    status: 200,
    error: "",
    latencyMs: 1000,
    ttftMs: 100,
    promptTokens: 100,
    completionTokens: 500,
    cachedTokens: 50,
    ...over,
  };
}

// ===========================================================================
// 1. 按序分配 + 每凭据并发(2026-11-08 / D19)
// ===========================================================================

describe("按序分配与并发上限", () => {
  it("第一个并发占住首选,第二个落到次选(按序分配的用途)", () => {
    const { router } = makeRouter();
    const ch = twoTier();

    const first = router.plan({ chain: ch, sessionId: "a" });
    expect(first.item?.endpoint.model).toBe("m0");
    expect(first.reason).toBe("ordered");
    router.commit(first.item, { sessionId: "a" });

    const second = router.plan({ chain: ch, sessionId: "b" });
    expect(second.item?.endpoint.model).toBe("m1");
    expect(second.reason).toBe("ordered");
  });

  it("单凭据 concurrency=1 时第 2 个请求 all_busy,且**不**产生失败/冷却", () => {
    // 「忙」和「坏」是两回事:忙只该让上层退避等待,不该记失败、不该进冷却 ——
    // 否则一次流量尖峰就会把这台机器雪藏 15 分钟。
    //
    // ⚠️ 2026-11-08 语义改口:concurrency 是**每凭据**的。所以「第二个请求 all_busy」
    // 只在**同一个凭据**上成立(下面那组三凭据用例反过来:三个都能跑)。
    const { router } = makeRouter();
    const ch = chain([
      { provider: "sensenova", model: "deepseek-v4-flash", user: "seat0", concurrency: 1 },
    ]);
    const ep = ch[0].endpoint.endpointId;

    const first = router.plan({ chain: ch, sessionId: "a" });
    expect(first.item?.endpoint.endpointId).toBe(ep);
    router.commit(first.item, { sessionId: "a" });

    const second = router.plan({ chain: ch, sessionId: "b" });
    expect(second.item).toBeNull();
    expect(second.reason).toBe("all_busy");
    // 关键:没有失败计数、没有冷却、账本也没多占
    expect(router.health.cooled()).toEqual([]);
    expect(router.health.get(ep).fails).toBe(0);
    expect(router.ledger.inFlight(ep)).toBe(1);

    // 释放之后立刻恢复可用(而不是等冷却过期)
    router.finish(first.item, { sessionId: "a", ok: true });
    const third = router.plan({ chain: ch, sessionId: "c" });
    expect(third.item).not.toBeNull();
    expect(router.health.cooled()).toEqual([]);
  });

  it("并发按凭据计:3 个凭据 × concurrency=1 = 3 并发,第 4 个才 all_busy", () => {
    // 用户 2026-11-08 原话:「修改并发设置的含义,改为按凭据记,即并发设置为1,
    // 三个凭据就可以三并发」。占用键是 endpointId(provider/model@username)。
    const { router } = makeRouter();
    const ch = chain([
      { provider: "sensenova", model: "deepseek-v4-flash", user: "seat0", concurrency: 1 },
      { provider: "sensenova", model: "deepseek-v4-flash", user: "seat1", concurrency: 1 },
      { provider: "sensenova", model: "deepseek-v4-flash", user: "seat2", concurrency: 1 },
    ]);

    const picked: string[] = [];
    for (const sid of ["a", "b", "c"]) {
      const plan = router.plan({ chain: ch, sessionId: sid });
      expect(plan.item, `${sid}: ${plan.reason}`).not.toBeNull();
      expect(plan.reason).toBe("ordered");
      router.commit(plan.item, { sessionId: sid });
      picked.push(plan.item!.endpoint.endpointId);
    }
    // 三个请求分别落在三个凭据上,谁的槽都没被别人占。
    expect(new Set(picked).size).toBe(3);
    expect(router.ledger.total()).toBe(3);
    // 展示口径:仍是同一个真实模型的 3 条在途。
    expect(router.ledger.snapshot()).toEqual({ "sensenova/deepseek-v4-flash": 3 });
    // 第四个才真的全忙。
    expect(router.plan({ chain: ch, sessionId: "d" }).reason).toBe("all_busy");
  });

  it("全忙但**不是**全冷却:有健康端点却都占满 → all_busy", () => {
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const first = router.plan({ chain: ch, sessionId: "a" });
    router.commit(first.item, { sessionId: "a" });
    const second = router.plan({ chain: ch, sessionId: "b" });
    expect(second.reason).toBe("all_busy");
  });

  it("空链 → all_blackout,且 commit/finish 都是空操作", () => {
    const { router } = makeRouter();
    const plan = router.plan({ chain: [] });
    expect(plan.item).toBeNull();
    expect(plan.reason).toBe("all_blackout");
    // 未选到端点时 commit/finish 都不占租约、不记账
    expect(router.commit(plan.item, { sessionId: "a" })).toBe("");
    router.finish(plan.item, { sessionId: "a", ok: false });
    expect(router.ledger.total()).toBe(0);
  });
});

// ===========================================================================
// 2. 会话亲和(D18)
// ===========================================================================

describe("会话亲和", () => {
  it("亲和跨优先级回到 pin,不管它现在排第几", () => {
    // 一场长会话必须固定在同一模型上,否则上游 prompt cache 全部落空。
    // ⚠️ concurrency=2:必须让 pin 那台**有空位** —— 亲和只在「在链上且有位」时生效,
    // 被占满时是 all_busy/顺延,而不是「亲和失效」。
    const { router } = makeRouter();
    const before = chain([
      { model: "m1", concurrency: 2 },
      { model: "m0", concurrency: 2 },
    ]);

    const first = router.plan({ chain: before, sessionId: "s" });
    expect(first.item?.endpoint.model).toBe("m1");
    router.commit(first.item, { sessionId: "s" });

    // 链序反过来(m1 掉到最后一档)→ 亲和必须压过链序
    const after = chain([
      { model: "m0", concurrency: 2 },
      { model: "m1", concurrency: 2 },
    ]);
    const second = router.plan({ chain: after, sessionId: "s" });
    expect(second.item?.endpoint.model).toBe("m1");
    expect(second.byAffinity).toBe(true);
    expect(second.reason).toBe("affinity");
  });

  it("pin 那台正忙时**不**解 pin(只是忙不是故障),下一轮仍回到它", () => {
    // 在这里解除 pin 会在并发高峰期正好摧毁亲和:端点一秒后就空出来。
    const { router } = makeRouter();
    const ch = twoTier();

    const first = router.plan({ chain: ch, sessionId: "s" });
    const pinnedId = first.item?.endpoint.endpointId;
    router.commit(first.item, { sessionId: "s" });

    // 同会话再来一个并发:m0 已被占 → 顺延到 m1
    const second = router.plan({ chain: ch, sessionId: "s" });
    expect(second.item?.endpoint.model).toBe("m1");
    // pin 必须还在 m0 上
    expect(router.pins.get("s")).toBe(pinnedId);

    router.finish(first.item, { sessionId: "s", ok: true });
    const third = router.plan({ chain: ch, sessionId: "s" });
    expect(third.item?.endpoint.model).toBe("m0");
    expect(third.reason).toBe("affinity");
  });

  it("pin 那台不在**本次候选链**上(换档过滤 / 额度剔除 / 视觉池)→ 本轮换档但 pin 保留", () => {
    // 2026-12-21 task-55:链里的缺项只说明「这一轮选不到它」,不说明端点失效。
    // 缺项的四种来源(网关 tried/exhausted/preempted 过滤、调度器整条剔除积分
    // 耗尽/闸门/时段规则、带图的视觉池、压缩分块的窗口约束)下一秒就可能回来;
    // 以前在这里 drop 是一次性永久裁决 —— 一次 429 换档就毁掉整场会话的亲和。
    const { router } = makeRouter();
    const ch = chain([
      { model: "m0", concurrency: 2 },
      { model: "m1", concurrency: 2 },
    ]);
    const first = router.plan({ chain: ch, sessionId: "s" });
    router.commit(first.item, { sessionId: "s" });

    // 链缩成只剩 pin 那台:仍然亲和得到
    const shorter = [ch[0]];
    expect(router.plan({ chain: shorter, sessionId: "s" }).reason).toBe("affinity");

    // 本轮换档过滤把 pin 那台剔掉(只剩 m1)→ 选 m1,但 pin 必须留着
    const other = [ch[1]];
    const next = router.plan({ chain: other, sessionId: "s" });
    expect(next.item?.endpoint.model).toBe("m1");
    expect(next.reason).toBe("ordered");
    expect(router.pins.get("s")).toBe(ch[0].endpoint.endpointId);

    // 换档出去的这次 commit **不覆盖** pin(它还是 m0)
    router.commit(next.item, { sessionId: "s" });
    expect(router.pins.get("s")).toBe(ch[0].endpoint.endpointId);

    // pin 那台回到链上 → 立刻亲和回来(而不是一直留在 m1)
    const back = router.plan({ chain: ch, sessionId: "s" });
    expect(back.item?.endpoint.model).toBe("m0");
    expect(back.byAffinity).toBe(true);
  });

  it("pin 指向的端点被彻底删除:不挡选路,pin 到 TTL 自然过期", () => {
    // 端点下线/被删时,plan 无法(也不该)在热路径上区分「临时剔除」与「永久
    // 消失」—— 留着这条 pin 只是一条永远匹配不到的记录,由 TTL 收走。
    const { router, clock } = makeRouter();
    const ch = chain([
      { model: "m0", concurrency: 2 },
      { model: "m1", concurrency: 2 },
    ]);
    const first = router.plan({ chain: ch, sessionId: "s" });
    router.commit(first.item, { sessionId: "s" });
    expect(router.pins.get("s")).toBe(ch[0].endpoint.endpointId);

    // m0 从链上彻底消失 → 选 m1,pin 仍指向 m0
    const next = router.plan({ chain: [ch[1]], sessionId: "s" });
    expect(next.item?.endpoint.model).toBe("m1");
    expect(router.pins.get("s")).toBe(ch[0].endpoint.endpointId);

    // TTL(900s)到期后 pin 自然消失 —— 不需要 plan 在热路径上做「它是不是
    // 被删了」的猜测。
    clock.advance(901);
    expect(router.pins.get("s")).toBeNull();
  });

  it("同一会话的并发请求**不抢** pin —— 首个建立,其余照用但不覆盖", () => {
    // 以前无条件覆盖:N 个并发请求把 pin 依次推到第 N 档,下一轮顺序请求会回到
    // 最后那一档,恰恰是刚被最重的并发请求占过的那台。
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }, { model: "m1" }, { model: "m2" }], "balanced");
    const picks: string[] = [];
    let firstId: string | undefined;
    for (let i = 0; i < 3; i += 1) {
      const plan = router.plan({ chain: ch, sessionId: "same-session" });
      expect(plan.item, plan.reason).not.toBeNull();
      const item = plan.item as ChainItem;
      if (firstId === undefined) {
        firstId = item.endpoint.endpointId;
      }
      router.commit(item, { sessionId: "same-session", logicalName: "probe" });
      picks.push(item.endpoint.model);
    }
    expect(new Set(picks).size).toBe(3); // 三个并发确实落在不同档
    // ⚠️ balanced 是**加权随机**,第一档是哪个不确定 —— 所以断言 pin 停在「首个被选中
    // 的那档」,而不是配置里的第一档。
    expect(router.pins.get("same-session")).toBe(firstId);
  });

  it("pin 那台进冷却 → 解除 pin 换档;成功**绝不**解除 pin", () => {
    const { router } = makeRouter();
    const ch = twoTier();
    const first = router.plan({ chain: ch, sessionId: "s" });
    router.commit(first.item, { sessionId: "s" });

    // 失败:pin 那台被熔断 → pin 解除
    router.finish(first.item, {
      sessionId: "s",
      ok: false,
      kind: UpstreamErrorKind.Auth,
      status: 401,
    });
    expect(router.pins.get("s")).toBeNull();

    // 成功:pin 必须留着(每轮都 unpin 等于根本没有会话亲和)
    const { router: r2 } = makeRouter();
    const f2 = r2.plan({ chain: ch, sessionId: "s" });
    r2.commit(f2.item, { sessionId: "s" });
    r2.finish(f2.item, { sessionId: "s", ok: true });
    expect(r2.pins.get("s")).toBe(f2.item?.endpoint.endpointId);
  });

  it("客户端断开(kind=client_disconnected)不解 pin —— 那不是端点故障", () => {
    // 2026-12-21 task-55:用户按停止 / 宿主取消流,上游没失败。
    // 旧口径把它当普通失败 → drop pin → 下一次请求换一台,长会话缓存白丢
    // (实测一天 10 次 status=0 断开)。
    const { router } = makeRouter();
    const ch = twoTier();
    const first = router.plan({ chain: ch, sessionId: "s" });
    const pinnedId = first.item?.endpoint.endpointId;
    router.commit(first.item, { sessionId: "s" });

    router.finish(first.item, {
      sessionId: "s",
      ok: false,
      status: 0,
      kind: "client_disconnected",
      error: "客户端断开",
    });
    // pin 留着,下一次请求照旧亲和到同一台
    expect(router.pins.get("s")).toBe(pinnedId);
    expect(router.plan({ chain: ch, sessionId: "s" }).reason).toBe("affinity");
  });
});

// ===========================================================================
// 3. 负载感知策略(least-busy / balanced)
// ===========================================================================

describe("负载感知策略", () => {
  it("least-busy 每次挑在途最少的桶,并列时按配置序 → 表现为轮转", () => {
    const { router } = makeRouter();
    // ⚠️ concurrency=2:每个桶要留出两轮空位才看得到「并列 → 按配置序」的轮转;
    // 上限=1 时第二轮三个桶全满,测到的是 all_busy 而不是排序规则。
    const ch = chain(
      [
        { model: "m0", concurrency: 2 },
        { model: "m1", concurrency: 2 },
        { model: "m2", concurrency: 2 },
      ],
      "least-busy",
    );
    // 每轮用**全新**会话 id:否则上一轮的 pin 会让第二轮走亲和分支,测不到 least-busy。
    let seq = 0;
    const take = (n: number) => {
      const out: Array<string | null> = [];
      for (let i = 0; i < n; i += 1) {
        const sessionId = `s${seq}`;
        seq += 1;
        const plan = router.plan({ chain: ch, sessionId });
        out.push(plan.item ? plan.item.endpoint.model : null);
        if (plan.item) {
          router.commit(plan.item, { sessionId });
        }
      }
      return out;
    };
    // 第一轮:三个桶都空 → 按配置序铺开
    expect(take(3)).toEqual(["m0", "m1", "m2"]);
    // 第二轮:三个桶在途都是 1(并列)→ 仍然回到配置序
    expect(take(3)).toEqual(["m0", "m1", "m2"]);
    // 现在三个桶都到上限 2 了 → 全忙
    expect(router.plan({ chain: ch, sessionId: "zzz" }).reason).toBe("all_busy");
  });

  it("balanced 铺开用(每档等概率),按序分配先吃满第一档", () => {
    // 用户要的是「先吃满前面的」,而 balanced 恰恰是它的反面(平均用)。
    // 两者是不同策略,不是同一行为的两种实现。
    //
    // ⚠️ 两侧的每档上限都必须是 3:ordered 要在同一档里塞下 3 个请求,
    // balanced 要能在 3 档之间正好各放 3 个(9 个请求填满 9 个位子)。
    const caps = [
      { model: "m0", concurrency: 3 },
      { model: "m1", concurrency: 3 },
      { model: "m2", concurrency: 3 },
    ];

    const { router: orderedRouter } = makeRouter();
    const orderedCh = chain(caps.map((c) => ({ ...c })), "");
    const takeOrdered: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const plan = orderedRouter.plan({ chain: orderedCh, sessionId: `o${i}` });
      takeOrdered.push(plan.item?.endpoint.model ?? "?");
      orderedRouter.commit(plan.item, { sessionId: `o${i}` });
    }
    expect(takeOrdered).toEqual(["m0", "m0", "m0"]);

    const { router: balancedRouter } = makeRouter();
    const balancedCh = chain(caps.map((c) => ({ ...c })), "balanced");
    const picks: string[] = [];
    for (let i = 0; i < 9; i += 1) {
      const plan = balancedRouter.plan({ chain: balancedCh, sessionId: `b${i}` });
      picks.push(plan.item?.endpoint.model ?? "?");
      balancedRouter.commit(plan.item, { sessionId: `b${i}` });
    }
    expect(picks.filter((m) => m === "m0")).toHaveLength(3);
    expect(picks.filter((m) => m === "m1")).toHaveLength(3);
    expect(picks.filter((m) => m === "m2")).toHaveLength(3);
    expect(balancedRouter.ledger.snapshot()).toEqual({
      "probe/m0": 3,
      "probe/m1": 3,
      "probe/m2": 3,
    });
  });

  it("balanced 的硬约束:任何真实模型都不超自己的并发上限", () => {
    const { router } = makeRouter(undefined, { seed: 7 });
    const ch = chain([{ model: "m0" }, { model: "m1" }, { model: "m2" }], "balanced");
    for (let i = 0; i < 40; i += 1) {
      const plan = router.plan({ chain: ch, sessionId: `s${i}` });
      if (plan.item) {
        router.commit(plan.item, { sessionId: `s${i}` });
      }
    }
    const snap = router.ledger.snapshot();
    expect(Object.values(snap).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(9);
    for (const [mid, used] of Object.entries(snap)) {
      expect(used, mid).toBeLessThanOrEqual(3);
    }
  });

  it("降级(P4)对负载感知策略生效:有未降级候选时不选降级桶", () => {
    // 回归 2026-11-07:least-busy / balanced 按实时在途裁决,**完全不看链序** ——
    // 只把 P4 成员排到链末对这两种策略无效。现在调度器给链项打 degraded 标记,
    // Router 见到它就跳过(全部降级时才回退使用:降级=少用,不是禁用)。
    for (const strategy of ["least-busy", "balanced"] as const) {
      const { router } = makeRouter(undefined, { seed: 3 });
      // m0 降级、m1 正常。两者都给足空位(concurrency 10),
      // 这样「选谁」只由 degraded 决定,不会被并发上限干扰。
      const ch = chain(
        [
          { model: "m0", concurrency: 10 },
          { model: "m1", concurrency: 10 },
        ],
        strategy,
      ).map((it, i) => (i === 0 ? { ...it, degraded: true } : it));
      const picks: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const plan = router.plan({ chain: ch, sessionId: `d${i}` });
        picks.push(plan.item?.endpoint.model ?? "?");
        if (plan.item) router.commit(plan.item, { sessionId: `d${i}` });
      }
      expect(picks, strategy).toEqual(Array(10).fill("m1"));
    }
  });

  it("降级桶是唯一可用候选时仍然用:降级 ≠ 禁用", () => {
    const { router } = makeRouter();
    // 唯一候选被降级 → 仍然必须能选出来,否则降级就变成了 P0 的语义
    const ch = chain([{ model: "m0" }], "least-busy").map((it) => ({ ...it, degraded: true }));
    const plan = router.plan({ chain: ch, sessionId: "only" });
    expect(plan.item?.endpoint.model).toBe("m0");
    expect(plan.reason).toBe("least_busy");
  });

  it("负载感知按**凭据**分桶:3 凭据 × concurrency 2 = 6 个并发位,不会误报 all_busy", () => {
    // ⚠️ 2026-11-08:账本按端点计,逐端点分桶是**正确**的 —— 每桶
    // room = concurrency - 该凭据在途。旧口径(D12)必须先按 realModelKey 归并,
    // 是因为那时各凭据查出来的是**同一个**在途数,逐项加权会被 hasRoom 挡下
    // (表现为「明明有空位却 all_busy」)。这条用例正是钉住「不再误报」。
    const { router } = makeRouter();
    const ch = chain(
      [
        { model: "m0", user: "u0", concurrency: 2 },
        { model: "m0", user: "u1", concurrency: 2 },
        { model: "m0", user: "u2", concurrency: 2 },
      ],
      "balanced",
    );
    const picks: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const plan = router.plan({ chain: ch, sessionId: `s${i}` });
      expect(plan.item, `第 ${i + 1} 个请求被判 ${plan.reason}`).not.toBeNull();
      picks.push(plan.item!.endpoint.endpointId);
      router.commit(plan.item, { sessionId: `s${i}` });
    }
    // 三个凭据都在用,共 6 条在途(= 3 × 2)。
    expect(new Set(picks).size).toBe(3);
    expect(router.ledger.total()).toBe(6);
    // 展示口径:仍是同一个真实模型的 6 条在途(不因内部换键变形)。
    expect(router.ledger.snapshot()).toEqual({ "probe/m0": 6 });
    // 第 7 个才全忙。
    expect(router.plan({ chain: ch, sessionId: "s-extra" }).reason).toBe("all_busy");
  });
});

// ===========================================================================
// 4. 冷却:三层优先级 + 瞬时故障豁免
// ===========================================================================

describe("冷却优先级(上游 until > 规则处置 > 全局 floor;2026-12-16 定案)", () => {
  // ⚠️ 规格变更(2026-12-15/16 用户定案):`scheduler.cooldown_overrides` 不进冷却
  // 兜底链 —— 规则没匹配时用全局 `retry.logical_cooldown`;「兜底规则(match:{})」
  // 机制也已删除(2026-12-16)。provider 想给某类错误特定冷却,就在规则里 match 它。
  it("没有规则匹配时 cooldown_overrides 不影响冷却(回落全局 floor)", () => {
    const { router } = makeRouter(
      deps({
        [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ sensenova: 1 }),
      }),
    );
    const ch = chain([{ provider: "sensenova", model: "deepseek-v4-flash" }]);

    const recA = failOnce(router, ch, "za");
    expect(recA.fails).toBe(1);
    expect(recA.cooldownUntil - recA.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);

    const chB = chain([{ provider: "otherp", model: "m-x" }]);
    const recB = failOnce(router, chB, "zb");
    expect(recB.cooldownUntil - recB.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("规则给时间点形态 cooldown(\"00:00\")⇒ 冷到下一个北京 0 点", () => {
    // 规则匹配上(例:rate_limit 429)⇒ 用规则的处置:冷到下一个北京 0 点。
    const { router } = makeRouter(
      deps({
        [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ mrouter: 1 }),
        "retry.provider_policies": JSON.stringify([
          { provider: "mrouter", rules: [{ match: { kind: "rate_limit" }, action: { cooldown: "00:00" } }] },
        ]),
      }),
    );
    const rec = failOnce(router, chain([{ provider: "mrouter" }]), "s", {
      status: 429,
      kind: "rate_limit",
      cooldown: "00:00",
    });
    // 北京 06:13(=UTC 22:13) → 下一个北京 0 点 = 1_700_064_000。
    expect(rec.cooldownUntil).toBe(1_700_064_000);
  });

  it("cooldown_overrides 不再压过 retry.logical_cooldown(改回落全局)", () => {
    // 2026-12-15 定案:provider 覆盖表退出冷却兜底链 ⇒ 覆盖值(2 分钟)不再生效,
    // 回落全局 `retry.logical_cooldown` = 4 分钟 = 240 秒。
    const { router } = makeRouter(
      deps({
        [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ sensenova: 2 }),
        [SETTING_LOGICAL_COOLDOWN]: "4",
      }),
    );
    const ch = chain([{ provider: "sensenova", model: "deepseek-v4-flash" }]);
    const rec = failOnce(router, ch, "s");
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(240, 6);
  });

  it("rules 里没有该 provider → 回落 retry.logical_cooldown", () => {
    const { router } = makeRouter(deps({ [SETTING_LOGICAL_COOLDOWN]: "4" }));
    const ch = chain([{ model: "m0" }]);
    const rec = failOnce(router, ch, "s");
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(240, 6);
  });

  it("覆盖表里的 0 / 负数 / 非数字 = 不覆盖(回落全局)", () => {
    // 0 表示「没配」而不是「不冷却」—— 把 0 解读成「关掉冷却」会造出一个
    // 用覆盖键关掉熔断的静默通道。
    const { router } = makeRouter(
      deps({
        [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({
          sensenova: 0,
          otherp: -1,
          third: "x",
        }),
      }),
    );
    const ch = chain([{ provider: "sensenova", model: "deepseek-v4-flash" }]);
    const rec = failOnce(router, ch, "s");
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("覆盖表坏了 → 跳过该层,不炸请求", () => {
    const { router } = makeRouter(deps({ [SETTING_COOLDOWN_OVERRIDES]: "{not json" }));
    const ch = chain([{ model: "m0" }]);
    const rec = failOnce(router, ch, "s");
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("已退役的冷却键设了也**不被读**", () => {
    // 退役的是:provider.cooldown_overrides / provider.cooldown.<id> /
    // provider.cooldown_min。库里残留行惰性无效。
    const { router } = makeRouter(
      deps({
        "provider.cooldown_overrides": JSON.stringify({ sensenova: 1 }),
        "provider.cooldown.sensenova": "1",
        "provider.cooldown_min": "2",
      }),
    );
    const ch = chain([{ provider: "sensenova", model: "deepseek-v4-flash" }]);
    const rec = failOnce(router, ch, "s");
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("配置里没有 retry.logical_cooldown → 用**播种的缺省值** 15 分钟(900s)", () => {
    // ⚠️ 这里不是「不熔断」:上游的 retry_setting() 在键缺失时会**播种**
    // RETRY_DEFAULTS["retry.logical_cooldown"] = 15 后回读,值非法时「写回缺省值再回读」,
    // 所以它永远返回一个数,Router 拿到的是 900s。只有「读不动」(repo 抛错)才退回
    // None = 不熔断 —— 见下一条。
    const d = new InMemoryRouterDeps({
      [SETTING_COOLDOWN_OVERRIDES]: "{}",
    });
    const { router } = makeRouter(d);
    const ch = chain([{ model: "m0" }]);
    const rec = failOnce(router, ch, "s");
    expect(rec.fails).toBe(1);
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("设置源读不动(repo 抛错)→ 不熔断(只记账)", () => {
    // 对应 `_cooldown_policy` 的 except 分支:拿不到策略时宁可只记失败,
    // 也不要用一个猜出来的时长把端点雪藏。
    const { clock } = makeRouter();
    const throwing: SettingSource = {
      getSetting(key: string): string | null {
        if (key === SETTING_LOGICAL_COOLDOWN) {
          throw new Error("db is down");
        }
        return null;
      },
    };
    const router = new Router(throwing, { clock });
    const ch = chain([{ model: "m0" }]);
    const rec = failOnce(router, ch, "s");
    expect(rec.fails).toBe(1); // 记账照旧
    // ⚠️ 落的是 `now + 0`(**不是** 0):`note_failure` 的
    // `floor = 0.0 if policy is None else policy.cooldown_floor_s` /
    // `self.cooldown_until = now + floor`。`now > now` 为假 → 实际不冷却,
    // 所以「不熔断」体现在 `cooled()` 为空,而不是字段等于 0。
    expect(rec.cooldownUntil).toBe(rec.updatedAt);
    expect(router.health.cooled()).toEqual([]);
    expect(router.plan({ chain: ch, sessionId: "s2" }).item).not.toBeNull();
  });

  it("上游 Retry-After → 冷却到**绝对时刻**,不跟 now+floor 取 max", () => {
    // 取 max 会把上游给的更短时刻悄悄拉长(Retry-After: 30 配 900s floor
    // 会变成 900s),那正是「上游说了不算」。
    const { router, clock } = makeRouter(
      deps({
        [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ sensenova: 15 }),
      }),
    );
    const ch = chain([{ provider: "sensenova", model: "deepseek-v4-flash" }]);
    const t0 = clock.wallNow();
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.RateLimit,
      status: 429,
      error: "上游限流:额度耗尽",
      cooldownUntil: t0 + 120,
    });
    expect(rec.cooldownUntil - t0).toBeCloseTo(120, 6);
    expect(rec.cooldownUntil).toBeLessThan(t0 + 600); // 远短于覆盖层的 900s
  });

  it("没有 Retry-After 的失败照旧走覆盖链", () => {
    // 这条是回归哨兵:上游时间那层是可选的,不传 cooldownUntil 时行为必须与
    // 「上游时间」加入之前逐字节一致。
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const rec = failOnce(router, ch, "s", { kind: UpstreamErrorKind.Auth, status: 401 });
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("成功一次即清零并解冻;失败留得下 kind / status / error", () => {
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const plan = router.plan({ chain: ch, sessionId: "s" });
    const endpointId = plan.item?.endpoint.endpointId ?? "";
    router.commit(plan.item, { sessionId: "s" });
    router.finish(plan.item, {
      sessionId: "s",
      ok: false,
      error: "账号失效: invalid api key",
      kind: UpstreamErrorKind.Auth,
      status: 401,
    });
    const failed = router.health.snapshot().items[endpointId];
    expect(failed.lastKind).toBe("auth");
    expect(failed.lastStatus).toBe(401);
    expect(failed.lastError).toContain("invalid api key");
    expect(failed.fails).toBe(1);

    // 成败必须记在同一个端点上才谈得上清零
    router.finish(plan.item, { sessionId: "s", ok: true });
    const cleared = router.health.snapshot().items[endpointId];
    expect(cleared.fails).toBe(0);
    expect(cleared.cooldownUntil).toBe(0);
    expect(cleared.lastKind).toBe("");
    expect(cleared.lastStatus).toBe(0);
    expect(cleared.lastError).toBe("");
  });
});

describe("瞬时故障不冷却(2026-10-18 定案)", () => {
  it("timeout 失败:记账但**不进冷却**,且端点仍选得到", () => {
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const plan = router.plan({ chain: ch, sessionId: "s" });
    const endpointId = plan.item?.endpoint.endpointId ?? "";
    router.commit(plan.item, { sessionId: "s" });
    router.finish(plan.item, {
      sessionId: "s",
      ok: false,
      error: "等待上游超过 25s 无响应",
      kind: UpstreamErrorKind.Timeout,
      status: 504,
    });
    const rec = router.health.snapshot().items[endpointId];
    expect(rec.cooldownUntil).toBe(0); // 断言打在 0 上,不是「小于 900」
    expect(rec.lastKind).toBe("timeout");
    expect(rec.lastError).toBe("等待上游超过 25s 无响应");

    // 可观测后果:同一条链再 plan 一次,拿得到同一枚端点
    const again = router.plan({ chain: ch, sessionId: "s2" });
    expect(again.item?.endpoint.endpointId).toBe(endpointId);
  });

  it("connection 失败:记账但**不进冷却**", () => {
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.Connection,
      status: 502,
      error: "[sensenova] 账号 buhhuv 连接失败",
    });
    expect(rec.cooldownUntil).toBe(0);
    expect(rec.lastKind).toBe("connection");
  });

  it("瞬时故障**照样累加** fails(只跳过冷却,不跳过记账)", () => {
    // 只跳过冷却,不跳过计数 —— 否则面板上的「最近一次失败」会停在第一次抖动之前。
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    let endpointId = "";
    for (let i = 0; i < 3; i += 1) {
      const plan = router.plan({ chain: ch, sessionId: `s${i}` });
      endpointId = plan.item?.endpoint.endpointId ?? "";
      router.commit(plan.item, { sessionId: `s${i}` });
      router.finish(plan.item, {
        sessionId: `s${i}`,
        ok: false,
        error: `连接失败 ${i}`,
        kind: UpstreamErrorKind.Connection,
        status: 502,
      });
    }
    const rec = router.health.snapshot().items[endpointId];
    expect(rec.fails).toBe(3);
    expect(rec.cooldownUntil).toBe(0);
  });

  it("上游给了**明确恢复时刻**时,瞬时故障也照样冷到那一刻", () => {
    // 优先级:上游显式 until(untilSource="upstream") > 「瞬时故障不冷却」。
    // 折中口径(2026-11-23 m03723):只有上游明确给的时刻有这权威;网关推算的不算。
    const { router, clock } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const t0 = clock.wallNow();
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.Timeout,
      status: 504,
      error: "等待上游超过 25s 无响应",
      cooldownUntil: t0 + 120,
      cooldownUntilSource: "upstream",
    });
    expect(rec.cooldownUntil - t0).toBeCloseTo(120, 6);
  });

  it("网关推算的 until 压不过瞬时豁免:timeout 照样不冷却", () => {
    // 反向边界:同样的 until,来源是 gateway 时不该熔断(2026-11-23 m03723)。
    const { router, clock } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const t0 = clock.wallNow();
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.Timeout,
      status: 504,
      error: "等待上游超过 25s 无响应",
      cooldownUntil: t0 + 120,
      cooldownUntilSource: "gateway",
    });
    expect(rec.cooldownUntil).toBe(0);
    expect(rec.fails).toBe(1);
  });

  it("对照组:upstream(5xx)**照旧**冷却 —— 豁免名单的边界", () => {
    // 把 5xx 也免掉等于关掉一半熔断。
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.Upstream,
      status: 502,
      error: "上游返回 HTTP 502",
    });
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("瞬时故障不清零已有冷却(只有成功能解冻)", () => {
    const { router, clock } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const t0 = clock.wallNow();
    const endpointId = ch[0].endpoint.endpointId;

    const plan = router.plan({ chain: ch, sessionId: "s" });
    router.commit(plan.item, { sessionId: "s" });
    router.finish(plan.item, {
      sessionId: "s",
      ok: false,
      error: "429",
      kind: UpstreamErrorKind.RateLimit,
      status: 429,
      cooldownUntil: t0 + 600,
    });
    expect(router.health.get(endpointId).cooldownUntil).toBeCloseTo(t0 + 600, 6);

    // 冷却期内用 ignoreCooldown 再打一次瞬时故障
    const plan2 = router.plan({ chain: ch, sessionId: "s2", ignoreCooldown: true });
    router.commit(plan2.item, { sessionId: "s2" });
    router.finish(plan2.item, {
      sessionId: "s2",
      ok: false,
      error: "timeout",
      kind: UpstreamErrorKind.Timeout,
      status: 504,
    });
    const rec = router.health.get(endpointId);
    expect(rec.cooldownUntil).toBeCloseTo(t0 + 600, 6); // 未被缩短
    expect(rec.fails).toBe(2);
    expect(rec.lastKind).toBe("timeout");
  });
});

// ===========================================================================
// 5. 直连真实模型无视冷却 / 逻辑档链照旧跳过
// ===========================================================================

describe("ignoreCooldown(直连真实模型语义)", () => {
  it("ignoreCooldown=true 时冷却期内仍选得到冷却端点;失败照常记冷却", () => {
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);

    const plan = router.plan({ chain: ch, sessionId: "s", ignoreCooldown: true });
    const epId = plan.item?.endpoint.endpointId ?? "";
    router.commit(plan.item, { sessionId: "s" });
    router.finish(plan.item, {
      sessionId: "s",
      ok: false,
      error: "boom",
      kind: UpstreamErrorKind.Auth,
      status: 401,
    });
    expect(router.health.get(epId).cooldownUntil).toBeGreaterThan(0);

    const again = router.plan({ chain: ch, sessionId: "s2", ignoreCooldown: true });
    expect(again.item?.endpoint.endpointId).toBe(epId);

    // 对照组:同一个冷却端点,默认(逻辑模型语义)就是 all_cooldown
    const blocked = router.plan({ chain: ch, sessionId: "s3" });
    expect(blocked.item).toBeNull();
    expect(blocked.reason).toBe("all_cooldown");
  });

  it("逻辑模型档链照旧:冷却端点被跳过(默认 ignoreCooldown=false)", () => {
    const { router } = makeRouter();
    const ch = chain([{ model: "m0" }]);
    const plan = router.plan({ chain: ch, sessionId: "s" });
    router.commit(plan.item, { sessionId: "s" });
    router.finish(plan.item, {
      sessionId: "s",
      ok: false,
      error: "boom",
      kind: UpstreamErrorKind.Auth,
      status: 401,
    });
    const again = router.plan({ chain: ch, sessionId: "s2" });
    expect(again.item).toBeNull();
    expect(again.reason).toBe("all_cooldown");
  });

  // 2026-12-20 冷却持久化修复回归:构造 chain 后**不重建**,直接往 health 账本
  // 写冷却,plan({ignoreCooldown:false}) 必须跳过该端点 —— 锁实时健康注入。
  // 旧实现用请求开始时拍的快照 initiallyCooledIdsOf 补冷却过滤,但快照来自
  // 调度器链构造时的旧健康状态,运行期新写入的冷却不在快照里;plan 又因
  // ignoreCooldown:true 跳过实时 inCooldown 检查 → 逻辑模型再次选中冷却端点。
  it("构造 chain 后直接写 health 冷却,plan({ignoreCooldown:false}) 跳过该端点(实时健康注入)", () => {
    const { router, clock } = makeRouter();
    const ch = chain([{ model: "mA" }, { model: "mB" }]);
    const cooledId = ch[0].endpoint.endpointId;

    // 直接往健康账本写冷却(不经过 plan/commit/finish 闭环)—— 模拟运行期
    // 其它请求写入的冷却。冷却截止 = now + 900s(全局 floor)。
    const now = clock.wallNow();
    router.health.put(cooledId, {
      fails: 1,
      cooldownUntil: now + 900,
      lastError: "429 rate limited",
      updatedAt: now,
      lastKind: "rate_limit",
      lastStatus: 429,
    });

    // A inCooldown = true（直接读健康账本，chain 项的 health 由 plan 注入）
    expect(router.health.get(cooledId)!.cooldownUntil).toBe(now + 900);
    expect(inCooldown(router.health.get(cooledId)!, now)).toBe(true);

    // plan({ignoreCooldown:false}) 必须跳过 A,选 B
    const plan = router.plan({ chain: ch, sessionId: "s", ignoreCooldown: false });
    expect(plan.item).not.toBeNull();
    expect(plan.item!.endpoint.endpointId).toBe(ch[1].endpoint.endpointId);
    expect(plan.reason).toBe("ordered");

    // 对照:ignoreCooldown:true(直连语义)仍可选到 A
    const direct = router.plan({ chain: ch, sessionId: "s2", ignoreCooldown: true });
    expect(direct.item?.endpoint.endpointId).toBe(cooledId);
  });
});

// ===========================================================================
// 6. 带图请求的视觉池收窄(D30)
// ===========================================================================

describe("带图请求的视觉池(D30)", () => {
  const mixed = () => chain([{ model: "plain" }, { model: "vis", vision: true }]);

  it("链上有视觉端点 → 只从视觉端点里挑(即使它排在链末尾)", () => {
    // 带图请求若按链序走,会把图发给不能看图的模型。
    const { router } = makeRouter();
    const ch = mixed();
    const plan = router.plan({ chain: ch, sessionId: "s", needsVision: true });
    expect(plan.item?.endpoint.model).toBe("vis");
  });

  it("链上**没有**视觉端点 → 允许落到普通端点(图像桥/连接器兜底)", () => {
    const { router } = makeRouter();
    const ch = chain([{ model: "p0" }, { model: "p1" }]);
    const plan = router.plan({ chain: ch, sessionId: "s", needsVision: true });
    expect(plan.item?.endpoint.model).toBe("p0");
  });

  it("视觉池全忙 → all_busy,而**不是**回退到链里的普通端点", () => {
    // 若悄悄回退,慢视觉请求会被普通模型接走,图照样白发。
    // ⚠️ 必须真的 commit(占住租约):只 plan 不 commit 等于没占位,
    // 第二个请求当然还能挑到同一台 —— 那样测的是夹具,不是收窄逻辑。
    const { router } = makeRouter();
    const ch = mixed();
    const first = router.plan({ chain: ch, sessionId: "s1", needsVision: true });
    expect(first.item?.endpoint.model).toBe("vis");
    router.commit(first.item, { sessionId: "s1" });

    const second = router.plan({ chain: ch, sessionId: "s2", needsVision: true });
    expect(second.item).toBeNull();
    expect(second.reason).toBe("all_busy");
    // 普通端点此时是空的,却**不能**被拿来兜底(容量键 = 端点)
    expect(router.ledger.inFlight("probe/plain@probe/u0")).toBe(0);

    // 释放后立刻又能挑到视觉端点
    router.finish(first.item, { sessionId: "s1", ok: true });
    const third = router.plan({ chain: ch, sessionId: "s3", needsVision: true });
    expect(third.item?.endpoint.model).toBe("vis");
  });

  it("不带图的请求**不看**视觉池 —— 照常按链序走(普通模型优先)", () => {
    const { router } = makeRouter();
    const ch = mixed();
    const plan = router.plan({ chain: ch, sessionId: "s", needsVision: false });
    expect(plan.item?.endpoint.model).toBe("plain");
  });
});

// ===========================================================================
// 7. 保留区容量跟着 ui.recent_limit
// ===========================================================================

describe("保留区容量(ui.recent_limit 是唯一条数口径)", () => {
  it("容量真的驱动账本(不是只有显示层在切),且恢复后不再截断", () => {
    const d = deps({ [SETTING_RECENT_LIMIT]: "3" });
    const { router } = makeRouter(d);
    const finishOne = () => {
      const h = router.ledger.acquire("p/m", { endpointId: "p/m@x", logicalModel: "lg" });
      router.ledger.release(h, { outcome: outcome() });
    };
    for (let i = 0; i < 5; i += 1) {
      finishOne();
    }
    expect(router.ledger.recentRows()).toHaveLength(3);

    d.setSetting(SETTING_RECENT_LIMIT, "50");
    for (let i = 0; i < 5; i += 1) {
      finishOne();
    }
    expect(router.ledger.recentRows()).toHaveLength(8);
  });

  it("默认 50、正常值照读、坏值一律回落 50", () => {
    const d = new InMemoryRouterDeps();
    const { router } = makeRouter(d);
    expect(router.recentLimit()).toBe(50);

    d.setSetting(SETTING_RECENT_LIMIT, "120");
    expect(router.recentLimit()).toBe(120);

    for (const bad of ["", "abc", "0", "-5", null, "3.9"]) {
      d.setSetting(SETTING_RECENT_LIMIT, bad);
      expect(router.recentLimit(), String(bad)).toBe(50);
    }
  });
});

// ===========================================================================
// 8. 观测面
// ===========================================================================

describe("观测面", () => {
  it("snapshot 的 inflight 键是**真实模型**,不是端点", () => {
    const { router } = makeRouter();
    const ch = chain([{ model: "m0", user: "u0" }, { model: "m0", user: "u1" }]);
    const plan = router.plan({ chain: ch, sessionId: "a" });
    router.commit(plan.item, { sessionId: "a", logicalName: "lg" });

    const snap = router.snapshot();
    expect(snap.inflightKey).toBe("real_model_id");
    expect(snap.inflight).toEqual({ "probe/m0": 1 });
    expect(snap.inflightTotal).toBe(1);
    expect(snap.pins).toBe(1);
  });

  it("on_commit 回调被调用,抛错也不拖垮请求", () => {
    const seen: string[] = [];
    const router = new Router(deps(), {
      clock: mutableClock(1_700_000_000),
      onCommit: (realModelId) => {
        seen.push(realModelId);
      },
    });
    const ch = chain([{ model: "m0" }]);
    const plan = router.plan({ chain: ch, sessionId: "a" });
    router.commit(plan.item, { sessionId: "a", logicalName: "lg" });
    expect(seen).toEqual(["probe/m0"]);

    const boom = new Router(deps(), {
      clock: mutableClock(1_700_000_000),
      onCommit: () => {
        throw new Error("observer boom");
      },
    });
    const plan2 = boom.plan({ chain: ch, sessionId: "b" });
    expect(() => boom.commit(plan2.item, { sessionId: "b" })).not.toThrow();
  });

  it("plan 会把内存健康记录注入链(链来自 Repo,自己不带最新状态)", () => {
    const registry = new HealthRegistry({ wallNow: () => 1_700_000_000 });
    registry.put("probe/m0@probe/u0", {
      fails: 1,
      cooldownUntil: 1_700_000_000 + 900,
      lastError: "boom",
      updatedAt: 1_700_000_000,
      lastKind: "auth",
      lastStatus: 401,
    });
    const { router } = makeRouter(deps(), { health: registry });
    const ch = chain([{ model: "m0" }]);
    const plan = router.plan({ chain: ch, sessionId: "a" });
    expect(plan.item).toBeNull();
    expect(plan.reason).toBe("all_cooldown");
  });

  it("cooled() 只列冷却中的记录;tracked / cooling 计数同源", () => {
    const { router } = makeRouter();
    router.health.put("b@p", {
      fails: 1,
      cooldownUntil: 1_700_000_000 + 60,
      lastError: "",
      updatedAt: 1_700_000_000,
      lastKind: "auth",
      lastStatus: 401,
    });
    router.health.put("a@p", {
      fails: 1,
      cooldownUntil: 1_700_000_000 + 60,
      lastError: "",
      updatedAt: 1_700_000_000,
      lastKind: "auth",
      lastStatus: 401,
    });
    const cooled = router.health.cooled();
    expect(cooled).toHaveLength(2);
    expect(router.health.snapshot().cooling).toBe(2);
    expect(router.health.snapshot().tracked).toBe(2);
  });
});

// ===========================================================================
// 9. 纯函数层:解析器与键
// ===========================================================================

describe("纯函数层", () => {
  it("parseCooldownOverrides:对象 {provider: 分钟},形状合法的才进表", () => {
    const rules = parseCooldownOverrides(
      JSON.stringify({
        a: 1,
        b: 7,
        c: 0,
        d: -1,
        e: "x",
        "": 3,
      }),
    );
    expect(rules).toEqual({ a: 1, b: 7 }); // 0/-1/非数字/空 provider 全部不进表

    expect(parseCooldownOverrides(null)).toEqual({});
    expect(parseCooldownOverrides("")).toEqual({});
    expect(parseCooldownOverrides("{not json")).toEqual({});
    expect(parseCooldownOverrides(JSON.stringify([1, 2]))).toEqual({});
  });

  it("parseCooldownRules:形状合法的才进表,同一 provider 最后一条赢", () => {
    const rules = parseCooldownRules(
      JSON.stringify({
        rules: [
          { provider: "a", cooldown: 1 },
          { provider: "a", cooldown: 7 },
          { provider: "b", cooldown: 0 },
          { provider: "c", cooldown: -1 },
          { provider: "d", cooldown: "x" },
          { provider: "", cooldown: 3 },
          { nope: true },
        ],
      }),
    );
    expect(rules).toEqual({ a: 7 }); // b/c/d/空 provider 全部不进表

    expect(parseCooldownRules(null)).toEqual({});
    expect(parseCooldownRules("")).toEqual({});
    expect(parseCooldownRules("{not json")).toEqual({});
    expect(parseCooldownRules(JSON.stringify({ rules: "nope" }))).toEqual({});
    expect(parseCooldownRules(JSON.stringify([1, 2]))).toEqual({});
  });

  it("现拼标识符与 v4 契约一致", () => {
    const item = chainItemFrom({ endpoint: ep({ provider: "workbuddy", model: "m" }) });
    expect(item.endpoint.realModelKey).toBe("workbuddy/m");
    expect(item.endpoint.username).toBe("u0");
    expect(item.endpoint.inCooldown(0)).toBe(false);

    // 端点身份键 = 真实模型 × 该 provider 名下的一枚凭据
    const sensenova = chainItemFrom({
      endpoint: ep({ provider: "sensenova", model: "deepseek-v4-flash", user: "seat0" }),
    });
    expect(sensenova.endpoint.endpointId).toBe("sensenova/deepseek-v4-flash@sensenova/seat0");
  });

  it("chainItemFrom 透传 direct(m02240 抢占语义的载体)", () => {
    // 丢了 direct,直连请求就走不上 ignoreCooldown / acquireDirect ——
    // 表现为「一次 503 之后同模型在冷却期内永远 502 all_cooldown」。
    const direct = chainItemFrom({
      endpoint: ep({ provider: "clawbrain", model: "clawbrain-pro" }),
      direct: true,
    });
    expect(direct.direct).toBe(true);

    const logical = chainItemFrom({
      endpoint: ep({ provider: "workbuddy", model: "hy4-preview" }),
    });
    expect(logical.direct).toBe(false);
  });

  it("endpointFrom 容忍 v3 字段名与缺省值", () => {
    const fromV3 = endpointFrom({
      providerId: "p",
      upstreamId: "m",
      accountId: "alice",
    });
    expect(fromV3.provider).toBe("p");
    expect(fromV3.model).toBe("m");
    expect(fromV3.credentialKey).toEqual(["p", "alice"]);
    expect(fromV3.concurrency).toBe(1);
    expect(fromV3.health).toBeNull();

    const badConcurrency = endpointFrom({ provider: "p", model: "m", concurrency: -5 });
    expect(badConcurrency.concurrency).toBe(1); // 夹到 ≥1
  });

  it("HealthRegistry:没有记录 = 可用;purgeExpired 只丢「冷完又没被选过」的", () => {
    const registry = new HealthRegistry();
    expect(registry.known("x")).toBe(false);
    expect(registry.get("x").cooldownUntil).toBe(0);

    const now = 1_700_000_000;
    registry.put("stale", {
      fails: 1,
      cooldownUntil: now - 1, // 早就冷完了
      lastError: "boom",
      updatedAt: now - 100,
      lastKind: "auth",
      lastStatus: 401,
    });
    registry.put("cooling", {
      fails: 1,
      cooldownUntil: now + 600,
      lastError: "boom",
      updatedAt: now,
      lastKind: "auth",
      lastStatus: 401,
    });
    expect(registry.purgeExpired(now)).toBe(1);
    expect(registry.known("stale")).toBe(false);
    expect(registry.known("cooling")).toBe(true);

    registry.clear("cooling");
    expect(registry.known("cooling")).toBe(false);
  });

  it("TRANSIENT_KINDS 是 timeout + connection + client_disconnected(哨兵)", () => {
    // 名单是代码里的常量,改它必须同步改测试 —— 这是哨兵。
    // 2026-11-17 补入 `client_disconnected`:手动打断会话不许让端点进冷却
    // （用户报「打断也会让模型进冷却」）。
    expect([...TRANSIENT_KINDS].sort()).toEqual(
      [UpstreamErrorKind.Timeout, UpstreamErrorKind.Connection, "client_disconnected"].sort(),
    );
  });

  it("SPORADIC_STATUS_GRACE 哨兵:目前只有 codearts 的 502", () => {
    // 与 TRANSIENT_KINDS 同款纪律:改名单必须同步改这里。
    // 2026-11-21 补入:codearts 偶发 502 一次不冷却(用户报「一次 502 就冷却降级」)。
    expect([...SPORADIC_STATUS_GRACE.keys()].sort()).toEqual(["codearts"]);
    expect(SPORADIC_STATUS_GRACE.get("codearts")!).toEqual(new Set([502]));
  });

  it("偶发豁免:codearts 首次 502 只记账不冷却", () => {
    const { router } = makeRouter();
    const ch = chain([{ provider: "codearts", model: "deepseek-v41-flash-1017" }]);
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.Upstream,
      status: 502,
      error: "CodeArts 上游 502",
    });
    expect(rec.fails).toBe(1);
    expect(rec.cooldownUntil).toBe(0);
  });

  it("偶发豁免只免一次:codearts 连续第二次 502 照常熔断", () => {
    const { router, clock } = makeRouter();
    const ch = chain([{ provider: "codearts", model: "m0" }]);
    // 第一次:豁免
    const rec1 = failOnce(router, ch, "s1", {
      kind: UpstreamErrorKind.Upstream,
      status: 502,
      error: "first",
    });
    expect(rec1.cooldownUntil).toBe(0);
    // 第二次连续失败:fails 已是 1 → 不再豁免
    const plan = router.plan({ chain: ch, sessionId: "s2" });
    expect(plan.item, plan.reason).not.toBeNull();
    const item = plan.item as ChainItem;
    const leaseId = router.commit(item, { sessionId: "s2" });
    router.finish(item, {
      leaseId,
      sessionId: "s2",
      ok: false,
      error: "second",
      kind: UpstreamErrorKind.Upstream,
      status: 502,
    });
    const rec2 = router.health.get(item.endpoint.endpointId);
    expect(rec2.fails).toBe(2);
    expect(rec2.cooldownUntil - clock.wallNow()).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("偶发豁免按 provider 收窄:其它供应商的 502 照旧冷却", () => {
    const { router } = makeRouter();
    const ch = chain([{ provider: "workbuddy", model: "m0" }]);
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.Upstream,
      status: 502,
      error: "上游返回 HTTP 502",
    });
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("偶发豁免按状态码收窄:codearts 的 503 照旧冷却", () => {
    const { router } = makeRouter();
    const ch = chain([{ provider: "codearts", model: "m0" }]);
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.Upstream,
      status: 503,
      error: "CodeArts 上游 503",
    });
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("上游给了 Retry-After 时,codearts 首次 502 也照样冷到那一刻(until 优先)", () => {
    const { router, clock } = makeRouter();
    const ch = chain([{ provider: "codearts", model: "m0" }]);
    const t0 = clock.wallNow();
    const rec = failOnce(router, ch, "s", {
      kind: UpstreamErrorKind.Upstream,
      status: 502,
      error: "CodeArts 上游 502",
      cooldownUntil: t0 + 60,
    });
    expect(rec.cooldownUntil - t0).toBeCloseTo(60, 6);
  });

  it("偶发豁免后一次成功即清账;下次 502 又是新的一轮「首次」", () => {
    const { router, clock } = makeRouter();
    const ch = chain([{ provider: "codearts", model: "m0" }]);
    // 502(豁免)→ 成功(清账)→ 502(又是 fails=0,再豁免)
    failOnce(router, ch, "s1", {
      kind: UpstreamErrorKind.Upstream,
      status: 502,
      error: "first",
    });
    const okPlan = router.plan({ chain: ch, sessionId: "s2" });
    const okLease = router.commit(okPlan.item as ChainItem, { sessionId: "s2" });
    router.finish(okPlan.item as ChainItem, {
      leaseId: okLease,
      sessionId: "s2",
      ok: true,
      status: 200,
    });
    const rec = failOnce(router, ch, "s3", {
      kind: UpstreamErrorKind.Upstream,
      status: 502,
      error: "second-episode",
    });
    expect(rec.fails).toBe(1);
    expect(rec.cooldownUntil).toBe(0);
    void clock;
  });
});

// ===========================================================================
// 冷却档位(2026-12-15 引擎接线,任务卡 docs/provider-retry-policy-task.md §3.4):
// finish 的 `cooldown` 参数 —— none(只记账)/ short(现链)/ long(24h 独立档)/
// 显式秒数。与 voidAttempt(完全不记账)的差别必须锁死。
// ===========================================================================

describe("冷却档位(finish.cooldown)", () => {
  it("缺省 = 现有链:全局 floor(不传该参数逐字一致)", () => {
    const { router, clock } = makeRouter();
    const rec = failOnce(router, twoTier(), "s", { status: 500, kind: "upstream" });
    expect(rec.cooldownUntil - clock.wallNow()).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("short = 规则显式短冷却:全局 floor(不看 provider 覆盖)", () => {
    // 2026-12-15 定案:规则匹配上 ⇒ 用规则自己的处置,provider 覆盖表
    // 退出冷却链 ⇒ 不看覆盖(旧断言「覆盖 > 全局」已作废)。
    const withOverride = deps({
      [SETTING_LOGICAL_COOLDOWN]: "15",
      [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ workbuddy: 3 }),
    });
    const { router } = makeRouter(withOverride);
    const rec = failOnce(router, chain([{ provider: "workbuddy" }]), "s", {
      status: 500,
      kind: "upstream",
      cooldown: "short",
    });
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("long = 下一个日界(缺省北京 0 点;2026-12-15 修订,不再是固定 24h)", () => {
    // 固定时钟 1_700_000_000 = UTC 2023-11-14T22:13:20 = 北京 11-15 06:13:20。
    // 下一个北京 0 点 = UTC 11-15T16:00:00 = 1_700_064_000(手算锚点:
    // shifted=1_700_028_800 → dayStart=1_700_006_400,secOfDay=22_400,
    // 目标 0:00 已过 → dayStart+86_400−28_800)。
    // 与固定 24h 的差别:17.8 小时(不是 24)—— 早上撞额度不再白等到次日同时。
    const withOverride = deps({
      [SETTING_LOGICAL_COOLDOWN]: "15",
      // workrally 配的是**分钟**形态:long 不吃它(积分耗尽该冷到日界,
      // 不是 60 秒)。
      [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ workrally: 1 }),
    });
    const { router, clock } = makeRouter(withOverride);
    const rec = failOnce(router, chain([{ provider: "workrally" }]), "s", {
      status: 402,
      kind: "bad_request",
      cooldown: "long",
    });
    expect(rec.cooldownUntil).toBe(1_700_064_000);
    expect(clock.wallNow()).toBe(1_700_000_000); // 锚点时钟未走
  });

  it("long 吃 provider 配的时间点日界(utc 00:00 / 北京 08:00 各按各算)", () => {
    const withUtc = deps({
      [SETTING_LOGICAL_COOLDOWN]: "15",
      // openrouter 定案:UTC 00:00(任务卡 §2.6)。
      [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ openrouter: "utc 00:00" }),
    });
    const utcRec = failOnce(makeRouter(withUtc).router, chain([{ provider: "openrouter" }]), "s", {
      status: 429,
      kind: "rate_limit",
      cooldown: "long",
    });
    // UTC 22:13 → 下一个 UTC 0 点 = 1_700_006_400(UTC 11-15T00:00)。
    expect(utcRec.cooldownUntil).toBe(1_700_006_400);

    const withBeijing = deps({
      [SETTING_LOGICAL_COOLDOWN]: "15",
      [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ probe: "08:00" }),
    });
    const bjRec = failOnce(makeRouter(withBeijing).router, chain([{ provider: "probe" }]), "s", {
      status: 429,
      kind: "rate_limit",
      cooldown: "long",
    });
    // 北京 06:13,今天 08:00 未过 → 北京今天 08:00 = UTC 11-15T00:00。
    expect(bjRec.cooldownUntil).toBe(1_700_006_400);
  });

  it("显式秒数 = 终审(不看 provider 覆盖)", () => {
    const withOverride = deps({
      [SETTING_LOGICAL_COOLDOWN]: "15",
      [SETTING_COOLDOWN_OVERRIDES]: JSON.stringify({ codearts: 30 }),
    });
    const { router } = makeRouter(withOverride);
    const rec = failOnce(router, chain([{ provider: "codearts" }]), "s", {
      status: 400,
      kind: "bad_request",
      cooldown: 120,
    });
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(120, 6);
  });

  it("none = 只记账不熔断(fails++ 但不落冷却)—— 比 voidAttempt 重", () => {
    const { router } = makeRouter();
    const rec = failOnce(router, twoTier(), "s", {
      status: 400,
      kind: "bad_request",
      cooldown: "none",
    });
    // 记账:失败确实发生了(与 voidAttempt 的「完全不记账」区分开)。
    expect(rec.fails).toBe(1);
    expect(rec.lastKind).toBe("bad_request");
    expect(rec.lastStatus).toBe(400);
    // 但不熔断。
    expect(rec.cooldownUntil).toBe(0);
  });

  it("none 不缩短上一条失败已记下的冷却(无权替别的错误赦免)", () => {
    const { router, clock } = makeRouter();
    const ch = chain([{ model: "m0" }]); // 单端点链:两次都落在同一台上
    // 第一条:普通失败 → 全局 floor 冷却。
    failOnce(router, ch, "s1", { status: 500, kind: "upstream" });
    // 第二条:报文 bug(cooldown none)→ 只记账,冷却保留第一条的。
    // (端点在冷却里,绕过 plan:直接对同一台 commit + finish。)
    const item = ch[0] as ChainItem;
    const leaseId = router.commit(item, { sessionId: "s2" });
    router.finish(item, {
      leaseId,
      sessionId: "s2",
      ok: false,
      error: "binding: expr_path=usage",
      kind: "bad_request",
      status: 400,
      cooldown: "none",
    });
    const rec = router.health.get(item.endpoint.endpointId);
    expect(rec.fails).toBe(2);
    expect(rec.cooldownUntil - clock.wallNow()).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });

  it("瞬时豁免照旧:timeout + none 也不熔断(两条独立机制同一结论)", () => {
    const { router } = makeRouter();
    const rec = failOnce(router, twoTier(), "s", {
      status: 504,
      kind: "timeout",
      cooldown: "none",
    });
    expect(rec.fails).toBe(1);
    expect(rec.cooldownUntil).toBe(0);
  });

  it("绝对时刻仍优先于档位(cooldownFromMessage 的解析结果直落)", () => {
    const { router } = makeRouter();
    const until = 1_700_000_000 + 3600;
    const rec = failOnce(router, twoTier(), "s", {
      status: 429,
      kind: "rate_limit",
      cooldownUntil: until,
      cooldownUntilSource: "upstream",
      cooldown: "short",
    });
    expect(rec.cooldownUntil).toBe(until);
  });
});

// ===========================================================================
// 冷却覆盖三形态(2026-12-15 用户定案「固定时间段 / 北京时间点 / UTC 时间点」,
// 任务卡 cooldown-persistence-task.md §3.1)。
//
// 固定时钟锚点:1_700_000_000 = UTC 2023-11-14T22:13:20 = 北京 11-15 06:13:20。
// ===========================================================================

describe("parseCooldownOverrides:三种形态", () => {
  it("数字 / 北京时间点 / UTC 时间点混排,坏值丢弃且不拖垮其它条目", () => {
    const table = parseCooldownOverrides(
      JSON.stringify({
        sensenova: 1,
        mrouter: "00:00",
        openrouter: "utc 00:00",
        amdtokenfactory: "beijing 00:00",
        // 坏值:0 / 负数 / 非法时刻 —— 丢弃(其余照常)。
        zero: 0,
        negative: -5,
        badClock: "25:00",
        badUtc: "utc 12:60",
        junk: "nonsense",
      }),
    );
    expect(table).toEqual({
      sensenova: 1,
      mrouter: { tz: "beijing", at: "00:00" },
      openrouter: { tz: "utc", at: "00:00" },
      amdtokenfactory: { tz: "beijing", at: "00:00" },
    });
  });

  it("坏 JSON / 非对象 → 空表(与旧口径一致)", () => {
    expect(parseCooldownOverrides("{not json")).toEqual({});
    expect(parseCooldownOverrides("[1,2]")).toEqual({});
    expect(parseCooldownOverrides(null)).toEqual({});
  });
});

describe("规则时间点 → finish 的绝对时刻(2026-12-15 (A) 定案)", () => {
  it("规则给时间点冷却:普通失败冷到日界,而不是回落全局 floor 反复撞", () => {
    // mrouter 定案:北京 00:00。旧值 600(分钟)是在拿固定时长硬凑固定时刻
    // —— 早上 8 点撞额度,冷却到 8:10,而真正恢复点是次日 0 点。
    // 规则自己配 match(这里 429)→ 它的 action.cooldown 是规则显式处置。
    const { router } = makeRouter(
      deps({
        "retry.provider_policies": JSON.stringify([
          { provider: "mrouter", rules: [{ match: { kind: "rate_limit" }, action: { cooldown: "00:00" } }] },
        ]),
      }),
    );
    const rec = failOnce(router, chain([{ provider: "mrouter" }]), "s", {
      status: 429,
      kind: "rate_limit",
      cooldown: "00:00",
    });
    // 北京 06:13 → 下一个北京 0 点 = 1_700_064_000(不是 900s floor)。
    expect(rec.cooldownUntil).toBe(1_700_064_000);
  });

  it("UTC 时间点按 UTC 日界算(openrouter 定案)", () => {
    const { router } = makeRouter(
      deps({
        "retry.provider_policies": JSON.stringify([
          { provider: "openrouter", rules: [{ match: { kind: "rate_limit" }, action: { cooldown: "utc 00:00" } }] },
        ]),
      }),
    );
    const rec = failOnce(router, chain([{ provider: "openrouter" }]), "s", {
      status: 429,
      kind: "rate_limit",
      cooldown: "utc 00:00",
    });
    // UTC 22:13 → 下一个 UTC 0 点 = 1_700_006_400。
    expect(rec.cooldownUntil).toBe(1_700_006_400);
  });

  it("瞬时豁免压得过时间点目标(gateway 推算没有上游权威)", () => {
    // timeout 是 TRANSIENT_KINDS:即使 provider 配了日界,网络抖动不该把端点
    // 冷一整天 —— 时间点日界对「额度耗尽」才有意义。
    const { router } = makeRouter(
      deps({
        "retry.provider_policies": JSON.stringify([
          { provider: "mrouter", rules: [{ match: { kind: "rate_limit" }, action: { cooldown: "00:00" } }] },
        ]),
      }),
    );
    const rec = failOnce(router, chain([{ provider: "mrouter" }]), "s", {
      status: 504,
      kind: "timeout",
      cooldown: "00:00",
    });
    expect(rec.fails).toBe(1);
    expect(rec.cooldownUntil).toBe(0);
  });

  it("时间点只影响**配了它的 provider**(别的照旧全局 floor)", () => {
    const { router } = makeRouter(
      deps({
        "retry.provider_policies": JSON.stringify([
          { provider: "mrouter", rules: [{ match: { kind: "rate_limit" }, action: { cooldown: "00:00" } }] },
        ]),
      }),
    );
    const rec = failOnce(router, chain([{ provider: "sensenova" }]), "s", {
      status: 500,
      kind: "upstream",
    });
    expect(rec.cooldownUntil - rec.updatedAt).toBeCloseTo(GLOBAL_FLOOR_S, 6);
  });
});

// ===========================================================================
// 冷却持久化(2026-12-15 用户定案「持久化按端点」,任务卡 §3.3)——
// 动机:DSH 行重载(HMR)重建 HealthRegistry,纯内存的冷却全部清零,
// 刚冷却的端点立刻又被选中重新撞。SQLite 适配器的实机 round-trip 在
// src/setup.test.ts,这里用内存假 store 锁 HealthRegistry 的契约。
// ===========================================================================

/** 内存假 store(记录调用供断言;save/remove 可注入抛错)。 */
class FakeCooldownStore {
  rows = new Map<string, {
    endpointId: string;
    cooldownUntil: number;
    fails: number;
    lastKind: string | null;
    lastStatus: number | null;
    lastError: string | null;
    updatedAt: number;
  }>();
  failOnSave = false;
  load() {
    if (this.failOnSave) throw new Error("load boom");
    return [...this.rows.values()];
  }
  save(entry: FakeCooldownStore["rows"] extends Map<string, infer V> ? V : never) {
    if (this.failOnSave) throw new Error("save boom");
    this.rows.set(entry.endpointId, entry);
  }
  remove(endpointId: string) {
    if (this.failOnSave) throw new Error("remove boom");
    this.rows.delete(endpointId);
  }
}

describe("冷却持久化(HealthRegistry × CooldownStore)", () => {
  const EP = "probe/m0@probe/u0";

  it("失败过但此刻不冷却的记录**照样落库**(不能被当成空行删掉)", () => {
    // ⚠️ 这条锁的是真实的数据丢失风险:瞬时故障(timeout/connection)只记账、
    // 不落冷却(cooldownUntil=0),但它**失败过** —— 若持久化层按「冷却截止为空」
    // 判空行删掉,重启后连续失败数归零、错误摘要也丢了(诊断信息永久消失)。
    const store = new FakeCooldownStore();
    const a = new HealthRegistry({ wallNow: () => 1_700_000_000, store });
    a.note(EP, {
      ok: false,
      error: "上游连接超时",
      kind: "timeout",
      status: 504,
      now: 1_700_000_000,
    });
    expect(store.rows.size).toBe(1);
    expect(store.rows.get(EP)?.fails).toBe(1);
    expect(store.rows.get(EP)?.lastError).toBe("上游连接超时");

    // 重启后读回:fails 与错误摘要仍在(虽然此刻不在冷却)。
    const b = new HealthRegistry({ wallNow: () => 1_700_000_100, store });
    expect(b.get(EP).fails).toBe(1);
    expect(b.get(EP).lastError).toBe("上游连接超时");
  });

  it("写入后重建 HealthRegistry(模拟重启)→ 冷却仍在,fails/lastError 一并读回", () => {
    const store = new FakeCooldownStore();
    const a = new HealthRegistry({ wallNow: () => 1_700_000_000, store });
    // ⚠️ 必须给 until:没有 policy 也没有 until 时 floor=0,`note` 记的冷却
    // 截止 = now —— `inCooldown` 要求 cooldownUntil > now(严格大于),
    // 于是它**不算冷却中**(那是「只记账不熔断」,不是本用例要测的)。
    a.note(EP, {
      ok: false,
      error: "积分不足",
      kind: "bad_request",
      status: 402,
      now: 1_700_000_000,
      until: 1_700_000_900,
    });
    expect(store.rows.size).toBe(1);

    // 模拟重启(HMR):同一个 store,全新的 registry。
    const b = new HealthRegistry({ wallNow: () => 1_700_000_000, store });
    const rec = b.get(EP);
    expect(rec.fails).toBe(1);
    expect(rec.lastError).toBe("积分不足");
    expect(rec.lastKind).toBe("bad_request");
    expect(rec.cooldownUntil).toBe(1_700_000_900);
    // 未到期 → 仍在冷却(cooling 判定跨实例成立)。
    expect(b.cooled(1_700_000_000).map((r) => r.lastError)).toContain("积分不足");
  });

  it("过期的冷却行 → 读回后 inCooldown 为 false(fails 保留诊断价值)", () => {
    const store = new FakeCooldownStore();
    const a = new HealthRegistry({ wallNow: () => 1_700_000_000, store });
    a.note(EP, { ok: false, error: "boom", kind: "upstream", status: 500, now: 1_700_000_000, until: 1_700_000_100 });
    const b = new HealthRegistry({ wallNow: () => 1_700_000_200, store });
    expect(b.get(EP).fails).toBe(1);
    expect(b.cooled(1_700_000_200)).toHaveLength(0);
  });

  it("成功 / 空记录 → 删行(「没有记录 = 可用」,表不无限增长)", () => {
    const store = new FakeCooldownStore();
    const a = new HealthRegistry({ wallNow: () => 1_700_000_000, store });
    a.note(EP, { ok: false, error: "boom", kind: "upstream", status: 500, now: 1_700_000_000 });
    expect(store.rows.size).toBe(1);
    a.note(EP, { ok: true, now: 1_700_000_010 });
    expect(store.rows.size).toBe(0);
    // clear / clearWhere / purgeExpired 同样删行(重启不得复活已解除的冷却)。
    a.note(EP, { ok: false, error: "boom", kind: "upstream", status: 500, now: 1_700_000_000 });
    a.clear(EP);
    expect(store.rows.size).toBe(0);
    a.note(EP, { ok: false, error: "boom", kind: "upstream", status: 500, now: 1_700_000_000, until: 1_700_000_050 });
    a.purgeExpired(1_700_000_100);
    expect(store.rows.size).toBe(0);
  });

  it("store 读写抛错 → 只 warn,内存态照常(持久化挂了 ≠ 网关挂了)", () => {
    const spy = viWarn();
    const store = new FakeCooldownStore();
    store.failOnSave = true;
    const a = new HealthRegistry({ wallNow: () => 1_700_000_000, store });
    // load 抛错(seed)→ 空表起步。
    const b = new HealthRegistry({ wallNow: () => 1_700_000_000, store });
    expect(b.snapshot().tracked).toBe(0);
    // save 抛错 → note 照常返回记录,内存可用。
    const rec = b.note(EP, {
      ok: false,
      error: "boom",
      kind: "upstream",
      status: 500,
      now: 1_700_000_000,
      until: 1_700_000_900,
    });
    expect(rec.fails).toBe(1);
    expect(b.cooled(1_700_000_000)).toHaveLength(1);
    spy.mockRestore();
  });

  it("读回坏行(非法数字 / 空 endpointId)→ 跳过,不挡整个表", () => {
    const spy = viWarn();
    const store = new FakeCooldownStore();
    (store.rows as Map<string, unknown>).set("bad-1", {
      endpointId: "",
      cooldownUntil: 123,
      fails: 1,
      lastKind: null,
      lastStatus: null,
      lastError: null,
      updatedAt: 1,
    });
    (store.rows as Map<string, unknown>).set("good", {
      endpointId: "good",
      cooldownUntil: 9_999_999_999,
      fails: 3,
      lastKind: "bad_request",
      lastStatus: 402,
      lastError: "积分不足",
      updatedAt: 1,
    });
    const b = new HealthRegistry({ wallNow: () => 1_700_000_000, store });
    expect(b.snapshot().tracked).toBe(1);
    expect(b.get("good").fails).toBe(3);
    spy.mockRestore();
  });
});

/** console.warn 间谍(持久化失败只 warn 不抛,断言要能抓到)。 */
function viWarn() {
  return vi.spyOn(console, "warn").mockImplementation(() => {});
}
