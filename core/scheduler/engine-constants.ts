// engine-constants.ts
// ========================================================================

import type { Rule, StrategyName } from "./types.js";
import { DEFAULT_SCHEDULER_WINDOW_PROFILES } from "../config/types.js";
// 本节由第十刀从 engine.ts 按行段抽出;import/导出由外面接线。
// ========================================================================

// ===========================================================================
// 模块常量(逐字对齐上游)
// ===========================================================================

/** 全部策略机器键(顺序即 snapshot()["strategies"])。
 *
 * 🔒 **不暴露成设置项**(2026-12-15 策略可配置化审计定案):这是**有哪些策略**
 * 的枚举全集,不是可调阈值 —— 暴露等于允许把策略集合改成引擎不认识的形状
 * (运行期按字符串分派,写错一个键就静默走错分支)。用户能调的是「选哪个
 * 策略」(设置页调度规则卡,`DEFAULT_STRATEGY` 那一档),不是「有哪些策略」。
 */
export const STRATEGIES: readonly StrategyName[] = [
  "due-first",
  "random",
  "ordered-fallback",
  "least-busy",
  "balanced",
  // ⚠️ fast-due-first(2026-12-10 引入)已于 2026-12-12 移除:用户实测它从未
  // 真正拦截慢模型(只重排、不剔除),且真正的剔除只认 chain() 的调度规则。
];
/** 只有 ordered-fallback 把「数组顺序」当档序。 */
export const ORDER_STRATEGIES: ReadonlySet<string> = new Set([
  "ordered-fallback",
]);
/**
 * 缺省调度策略。
 *
 * ⚠️ 2026-11-08 用户定案改为 **due-first（先到期优先）**（此前是 random）：
 * 号池的用途就是「先把快到期的额度用掉」，随机打散会让快过期的号烂在池子里、
 * 反而天天用永不过期的号。五个策略仍是全量可选（设置页「调度规则」卡），
 * 改的是**没有显式配置时**的缺省值。
 *
 * 语义（见 engine.ts `_order` 的 due-first 分支，2026-12-13 用户定案「明确排序语义」）：
 * T1 免费名单序 → T2 有到期（到期升序）→ T3 无到期 → T4 降级。
 */
export const DEFAULT_STRATEGY: StrategyName = "due-first";
/**
 * 可被分钟记忆化的策略(random 不缓存)。
 *
 * ⚠️ 现无任何策略被排除在缓存外(原 fast-due-first 的「不缓存」豁免已随策略
 * 于 2026-12-12 移除)。
 */
export const CACHEABLE_STRATEGIES: ReadonlySet<string> = new Set([
  "due-first",
  "ordered-fallback",
  "least-busy",
  "balanced",
]);

/**
 * TTFT 加权(2026-12-12 用户定案「没有耗时那就按 ttft 算,统一用模型列表显示的值」)。
 *
 * balanced / least-busy 原本只看「并发空位」—— 对慢渠道池是反效率的:
 * 三台都慢但慢得不一样,均匀轮换会把请求打到最慢那台,平均耗时被它拖住。
 * 现在按历史 TTFT 加权:快端点更容易被选中;慢端点降权但**不禁选**
 * (抽奖池语义,硬禁选交给调度规则与冷却)。
 *
 * 数据源 = repo.ttftHistoryOf,与面板 modelDayStats 同源(types.ts 的 ⚠️ 注释:
 * 改口径要两边一起改,避免「面板显示」与「调度加权」两真源)。
 */
/**
 * TTFT 权重基准(ms):TTFT 等于它的端点权重 1,更快 >1,更慢 <1。
 *
 * 🔒 **不暴露成设置项**(2026-12-15 策略可配置化审计定案,lead 已核实):
 * 这三项**只被 `core/scheduler/engine-planner.ts` 引用**,而那里的 `Planner`
 * 全仓**从未被实例化**(死代码)—— 运行期调度实际走 `core/router/router.ts`。
 * 暴露成设置项就是**假配置**(用户调了没有任何反应),比不暴露更糟:
 * 用户会以为调了生效,于是按错误的假设排查问题。
 * ⇒ 若将来 `Planner` 复活,再把三项暴露成设置项(届时默认值仍取这三个常量)。
 */
/** TTFT 权重基准(ms):TTFT 等于它的端点权重 1,更快 >1,更慢 <1。 */
export const TTFT_WEIGHT_REF_MS = 5000;
/** TTFT 权重上限:再快也别独占(4× = 基准 4 倍快封顶)。 */
export const TTFT_WEIGHT_MAX = 4;
/** TTFT 权重下限:再慢也别饿死(0.25× = 至少保留 1/4 中性权重)。 */
export const TTFT_WEIGHT_MIN = 0.25;

/** 负载感知策略:真实选择在 Planner.plan,调度器只给静态档链。 */
export const LOAD_AWARE_STRATEGIES: ReadonlySet<string> = new Set([
  "least-busy",
  "balanced",
]);
export const DEFAULT_TTL_SECONDS = 300.0;
/**
 * 额度过期时「该重刷哪些 provider」的兜底名单。
 *
 * ⚠️ 2026-12-12 补入 sensenova/codearts/minimax：此前只有 trae/workbuddy，
 * 于是这几个渠道的额度一旦过期就再也不会被主动重刷 —— 调度器拿着越来越旧的
 * 快照排序。sensenova 的到期又恰好是「窗口重置点」（5h/周，几小时内就变），
 * 缺了这条兜底它会在重启后排到末位、直到有人手动刷新。
 *
 * 口径：这里是**兜底重刷**名单，不是「有额度探针」名单（后者见面板的
 * `CH_QUOTA_PROVIDERS`）。两者都需包含同一批渠道，否则会出现「探针能读、
 * 但没人负责重读」的错配。
 *
 * 🔧 2026-12-15 策略可配置化审计:这份名单是**真策略**(哪些渠道到期要主动
 * 重刷,`core/scheduler/engine.ts` 的 `_maybeRefreshQuotas` 真读它)⇒
 * **应该暴露成设置项**。但它属于**调度策略领域**(`core/scheduler/`,
 * AGENTS.md 里 strategy-removal 角色的职责范围),且与 router 的冷却链是两条
 * 独立路径 ⇒ **已转 strategy-removal** 处理,本轮不在策略可配置化这一轮里
 * 改动(避免两条路径同时动 `core/scheduler/` 造成口径漂移)。
 */
export const QUOTA_REFRESH_PROVIDERS: readonly string[] = [
  "trae",
  "workbuddy",
  "sensenova",
  "codearts",
  "minimax",
];

// 档位(1 < 2 < 3 < 4)
export const FREE_TIER = 1;
export const GRANT_TIER = 2;
export const CONSUME_TIER = 3;
export const DEGRADED_TIER = 4;
/**
 * 档位显示名(2026-12-13 用户定案「明确排序语义」后的口径):
 *
 * - T1 免费档:P1 规则命中(带时段的 P1 只在时段内生效)。
 * - **T2 到期档:有明确到期时间**(配额快照 / provider 聚合 / 静态 P2 任一来源),
 *   按到期升序 —— 「先用快到期的」。旧名「T2 赠送额度」源于 GRANT_TIERS 赠送
 *   名单注入,但生产环境从未注入过(恒 false),那个概念已随 2026-12-13 定案移除。
 * - **T3 无到期档:没有任何到期信息**(读到 null / 键不存在),排 T2 之后。
 *   旧名「T3 消耗档」—— 但实测「有到期」的也全落 T3(档位名与实际信息脱节),
 *   故掰正为按到期信息命名。
 * - T4 降级:命中 P4/时段降级规则,沉链末。
 */
export const TIER_NAMES: Record<number, string> = {
  1: "T1 免费档",
  2: "T2 到期档",
  3: "T3 无到期档",
  4: "T4 高峰期降级(排末)",
};
// (GRANT_TIERS / setGrantTiers 赠送档名单注入已随 2026-12-13 档位语义定案移除:
//  生产环境从未注入过 —— 模块级清单只有 engine.test.ts 调过,`isGrantTier()` 恒
//  false。新语义下 T2 = 有明确到期时间,「赠送名单」概念不再参与档位判定。)

/**
 * 免费档名单(仅模块级 is_free_model 用;Scheduler 用 config 的 free_models)。
 *
 * 2026-10-30 用户定案:**代码里不留任何供应商/模型缺省**。免费档由用户在
 * 设置页「调度规则 P1」卡里自己配;这里恒为空表,保留下面的导出只为形状稳定
 * (面板兼容入口 `isFreeModel` / `freeRankOf` 仍在,只是永远答"不是免费")。
 */
const FREE_TIER_ENTRIES: ReadonlyArray<{ provider: string; model: string }> = [];
export const FREE_MODEL_PREFIXES: readonly string[] = FREE_TIER_ENTRIES.map(
  (e) => `${e.provider}/${e.model}`,
);
export const FREE_TIER_ORDER: readonly string[] = FREE_MODEL_PREFIXES;

/** 数值设置缺省(与 SETTING_DEFAULTS 逐字一致)。 */
export const SETTING_DEFAULTS: Record<string, number> = {
  "abstract.timeout_s": 10.0,
  "real.wait_budget_s": 60.0,
  // ⚠️ fast-due-first 的三个数值阈值(fast.ttft_max_ms / fast.ttft_exclude_ratio /
  // fast.first_token_timeout_ms)随策略一起于 2026-12-12 移除;库里残留的键
  // 读不到缺省表条目,等价于不存在(无害)。
};

/**
 * 字符串设置缺省(数值表塞不下 HH:MM 之类形态)。当前为空表 —— fast-due-first
 * 的 fast.ttft_off_at / fast.ttft_on_at 已随策略移除(2026-12-12),机制保留
 * (stringSettingOf 仍读它,后续若有字符串设置项直接补条目)。
 */
export const STRING_SETTING_DEFAULTS: Record<string, string> = {};
/** 配置 TTL(秒)。 */
export const CONFIG_TTL_SECONDS = 5.0;
/** Planner 冷却覆盖表的 TTL(秒)。
 *
 * 🔒 **不暴露成设置项**(2026-12-15 策略可配置化审计定案):这是**缓存性能参数**
 * —— 调大只是让设置改动生效得更慢,调小只是让请求路径多读几次库;
 * 两边都不改变任何**行为语义**(读到的值永远一样)。不是策略,故不暴露。
 */
export const RULES_TTL_SECONDS = 5.0;

/** Router 侧常量。 */
export const DEFAULT_PIN_SECONDS = 900.0;
export const DEFAULT_LEASE_SECONDS = 600.0;
export const DEFAULT_MAX_RECENT = 200;
export const CONV_ORDER_LIMIT = 2048;
/**
 * 已知瞬时故障:只记账,不熔断。
 *
 * 🔒 **不暴露成设置项**(2026-12-15 策略可配置化审计定案):与
 * `core/router/types.ts` 的 {@link TRANSIENT_KINDS} 同款安全闸 —— 暴露等于
 * 允许「让 timeout 也冷一整天」(有害)。⚠️ 本副本比 router 侧**少**
 * `client_disconnected`(2026-11-17 才补进 router 侧):两边各有一份是因为
 * `core/scheduler/` 与 `core/router/` 之间不互相 import(行隔离纪律),
 * 本副本只服务调度侧判定。
 */
export const TRANSIENT_KINDS: ReadonlySet<string> = new Set([
  "timeout",
  "connection",
]);
/**
 * 偶发 5xx 一次性豁免 —— 与 `core/router/types.ts` 的 `SPORADIC_STATUS_GRACE` 同口径。
 *
 * 只对登记的 `(provider, status)` 生效,且只在连续失败的第一次(`fails === 0`)
 * 不熔断;持续失败照常冷却。目前只有 codearts 的 502(华为云侧网关偶发抖动)。
 */
export const SPORADIC_STATUS_GRACE: ReadonlyMap<string, ReadonlySet<number>> = new Map([
  ["codearts", new Set([502])],
]);

/** 该 `(provider, status)` 是否命中「偶发一次性豁免」名单。 */
export function isSporadicGraceStatus(
  provider: string | null | undefined,
  status: number,
): boolean {
  if (!provider) return false;
  const set = SPORADIC_STATUS_GRACE.get(provider.trim().toLowerCase());
  return set !== undefined && set.has(status);
}
export const PLAN_FAILURE_REASONS = ["all_blackout", "all_cooldown", "all_busy"];
/** 被直连请求抢占的逻辑租约:记入账本失败记录的 error 文本(m02240)。 */
export const PREEMPT_ERROR = "preempted by direct request";

/**
 * scheduler.rules 缺省规则 —— **恒为空**(2026-10-30 用户定案)。
 *
 * 原先这里硬编码了 8 条(workbuddy/hy4-preview、longcat 到期日、trae 降级时段 …)。
 * 那些都是**某台机器上某几个账号**的状态,不是产品的缺省:写进代码就变成了
 * "新装一台机器,调度器先按别人的账号和到期日跑"。现在全部清空,规则只来自
 * 用户在设置页五张档位卡里填的内容(库里的 `scheduler.rules_p*`)。
 */
export const CONFIG_DEFAULT_RULES: Rule[] = [];

/**
 * scheduler.cooldown_overrides 缺省(供应商级熔断覆盖,分钟)。
 *
 * 2026-10-24 用户定案:**不再有供应商级缺省** —— 缺省统一走全局冷却
 * (retry.logical_cooldown);要单独收紧某供应商就在设置页「冷却」卡里加一条。
 */
export const CONFIG_DEFAULT_COOLDOWN_OVERRIDES: Record<string, number> = {};
export const COOLDOWN_DEFAULTS_JSON = JSON.stringify(CONFIG_DEFAULT_COOLDOWN_OVERRIDES);
// (CONFIG_DEFAULTS_JSON 已随 2026-12-13 删除 `scheduler.rules` 单键回落一并移除 ——
//  它唯一的用途是「5 键全空时回落旧单键的缺省 JSON」。)

/**
 * 命名时段配置的设置键(2026-11 用户定案)。
 *
 * 星期 + 时段从规则里拆出来,单独存成一张表;规则只存 `window.profile = <id>`。
 * 引擎读配置时把 profile 展开成内联 weekdays/times,下游判定逻辑零改动。
 */
export const SETTING_WINDOW_PROFILES = "scheduler.window_profiles";
export const WINDOW_PROFILES_DEFAULTS_JSON = JSON.stringify(DEFAULT_SCHEDULER_WINDOW_PROFILES);

/**
 * 档位 → 设置键名(2026-10-22 用户定案拆 5 键:priority 1/2/3/4/0 各一个键)。
 *
 * 键名即档位,所以数组元素里**不再写 priority**(写了由校验端拒绝),读取时
 * 由键名注入。顺序固定:1, 2, 3, 4, 0(与档序一致,禁用排最后)。
 */
export const RULES_PRIORITY_KEYS: readonly number[] = [1, 2, 3, 4, 0];
