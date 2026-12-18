/**
 * SchedulerRepo 适配层 —— 把 AsOneDatabase(分区表)+ ProviderRegistry(配置)
 * 适配成 @as-one/core 调度器(Scheduler)需要的 SchedulerRepo 接口。
 *
 * 逐字段移植自 apps/electron/src/main/core-repo.ts(本插件包不与 electron 共享
 * 代码,只共享 @as-one/core 的冻结 API)。契约:
 * packages/core/src/scheduler/types.ts 的 SchedulerRepo / SettingsRepo。
 *
 * 本文件只 import,绝不编辑 packages/core 的任何文件。
 */

import type { AsOneDatabase } from "@as-one/core/src/db/database.js";
import type { ProviderRegistry } from "@as-one/core/src/config/providers.js";
import type {
  QuotaSnapshot,
  RawEndpointData,
  RawEndpointRow,
  SchedulerRepo,
} from "@as-one/core/src/scheduler/types.js";
import { endpointIdOf, splitModelId } from "@as-one/core/src/scheduler/engine.js";
import { defaultConcurrencyOf } from "@as-one/core/src/config/concurrency-defaults.js";
// 死号判据（task-9）：与面板额度探测共用 core 的**单一真源**（两处各写一份
// 解析必然漂移）。
import { isExpiredCredentialRaw } from "@as-one/core/src/config/credentials.js";

/** 装配层注入的环境函数(repo 不直接依赖 vault/overlay 实现)。 */
export interface RepoEnv {
  /** 该凭据(credentialRef "provider/username")是否已有密钥。 */
  hasSecret(credentialRef: string): boolean;
  /** 面板覆盖后的启用态(config enabled × overlay),未覆盖时读 config。 */
  isAccountEnabled(credentialRef: string): boolean;
  /**
   * 渠道级总开关(用户 m11109 定案:每渠道一个子组件,设置页一个开关)。
   * 渠道关闭 → 其下所有账号全部不进链(在 `#rowsFor` 里按 provider 短路)。
   */
  isChannelEnabled(credentialRef: string): boolean;
  /**
   * 运行期额度快照(按 "provider/username" 索引),来自刷新/探针缓存。
   *
   * ⚠️ **due-first 的到期时间就靠它**(用户 m17562):trae / workbuddy 的
   * 到期时间是探针**实时读出来**的,不喂这里 → 调度侧 `_expiryOf()` 两个
   * 来源全空 → `expiry=null` → 排序键并列 → 只能按 members 数组序,「到期
   * 早的先上」等于没生效。缺省(undefined)→ 空表(与旧行为一致)。
   */
  quotaSnapshot?(): Record<string, QuotaSnapshot> | null;
}

function intOr(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

/** AsOneDatabase + ProviderRegistry → SchedulerRepo。 */
export class AppSchedulerRepo implements SchedulerRepo {
  constructor(
    private readonly db: AsOneDatabase,
    private readonly registry: ProviderRegistry,
    private readonly env: RepoEnv,
  ) {}

  // ── SettingsRepo ────────────────────────────────────────────────────────

  getSetting(key: string): string | null {
    const row = this.db.setting.get(key);
    return row ? row.v : null;
  }

  setSetting(key: string, value: string | null): void {
    this.db.setting.set(key, value);
  }

  settings(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const row of this.db.raw.prepare("SELECT k, v FROM setting WHERE v IS NOT NULL").all() as {
      k: string;
      v: string;
    }[]) {
      out[row.k] = row.v;
    }
    return out;
  }

  // ── SchedulerRepo ───────────────────────────────────────────────────────

  logicalModelRow(name: string): Record<string, unknown> | null {
    const lm = this.registry.getLogicalModel(name);
    if (!lm) return null;
    return {
      name: lm.name,
      strategy: lm.strategy,
      members: lm.members,
    };
  }

  membersOf(name: string): unknown[] | null {
    const lm = this.registry.getLogicalModel(name);
    return lm ? (lm.members as unknown[]) : null;
  }

  endpointChain(name: string): RawEndpointRow[] {
    const members = this.registry.membersOf(name);
    if (!members || members.length === 0) return [];
    const rows: RawEndpointRow[] = [];
    for (const member of members) {
      rows.push(...this.#rowsFor(member.provider, member.model, member));
    }
    return rows;
  }

  directChain(name: string): RawEndpointRow[] {
    const pair = splitModelId(name);
    if (!pair) return [];
    // ⚠️ 直连路径:engine.chain() 对 direct 行做 `ChainItem.fromData({ endpoint: row })`,
    // 把整行**当作**端点 dict 喂给 Endpoint.fromData —— 所以这里的行必须是**扁平的**
    // RawEndpointData(不能是逻辑路径那种 {member, real_model_id, endpoint} 嵌套行,
    // 否则 provider/base_url 全空)。
    return this.#rowsFor(pair[0], pair[1], null);
  }

  quotas(): Record<string, QuotaSnapshot> {
    // 运行期额度快照(装配层注入的缓存投影)。必须**每次现取**:缓存自己带
    // fetched_at,这里再套一层 TTL 只会让面板刷新后仍按旧到期时间排序。
    try {
      return this.env.quotaSnapshot?.() ?? {};
    } catch {
      return {};
    }
  }

  /**
   * 历史 TTFT 统计(2026-12-10 定案口径,现供 balanced / least-busy 的 TTFT
   * 加权用;原 fast-due-first 策略已于 2026-12-12 移除,本接口保留):
   * 按**真实模型**,口径与模型总览页 `panel/models.ts:modelDayStats()`
   * **逐字同源** —— 从最近一天倒序找第一个
   * 「latency_sum_ms>0 && ttft_sum_ms>0 && ttft_requests>0」的日子,
   * 只用那天的 ttft_sum_ms / ttft_requests。
   *
   * ⚠️ 不新建表、不加 EWMA,也不按近 N 天合并 —— 「面板显示多少、调度就按
   * 多少加权」是唯一口径。改这里要同时改 modelDayStats()。无样本的
   * (provider/model) 不出现在返回 Map 里,调用方按「无历史」处理。查询失败返回
   * 空 Map(诚实降级:退化为不加权,不阻断调度)。
   */
  ttftHistoryOf(
    pairs: ReadonlyArray<readonly [string, string]>,
  ): Map<string, { avgMs: number; samples: number }> {
    const out = new Map<string, { avgMs: number; samples: number }>();
    try {
      const rows = this.db.statsDaily.range("0000-01-01", "9999-12-31") as unknown as {
        day: string;
        provider: string;
        model: string;
        latency_sum_ms: number;
        ttft_sum_ms: number;
        ttft_requests: number;
      }[];
      for (const [provider, model] of pairs) {
        const days = [...new Set(rows.filter((r) => r.provider === provider && r.model === model).map((r) => r.day))].sort().reverse();
        for (const day of days) {
          const same = rows.filter((r) => r.day === day && r.provider === provider && r.model === model);
          if (!same.some((r) => r.latency_sum_ms > 0 && r.ttft_sum_ms > 0 && r.ttft_requests > 0)) continue;
          const samples = same.reduce((a, r) => a + (Number(r.ttft_requests) || 0), 0);
          if (samples > 0) {
            const sum = same.reduce((a, r) => a + (Number(r.ttft_sum_ms) || 0), 0);
            out.set(`${provider}/${model}`, { avgMs: sum / samples, samples });
          }
          break;
        }
      }
    } catch {
      /* stats 查询失败不阻断调度:空 Map → 全部待探测 → due-first 兜底 */
    }
    return out;
  }

  // ── 私有 ────────────────────────────────────────────────────────────────

  /**
   * 成员×启用账户展开成 RawEndpointRow。
   *
   * ⚠️ **只负责展开，不负责排序**。账号层的「先到期优先」由调度器负责 ——
   * `Scheduler.chain()` 在组装完 items 后按 (priority, key 到期) 稳定排序，
   * 见 engine.ts 的 `items.sort` 段。两处都排会造成双真源。
   *
   * （历史上这里曾按凭据序展开，一度被误认为「due-first 没生效」的原因；
   * 真正的原因是 `_quotaMap` 把空表当成新鲜缓存了 300s，见那里的注释。）
   */
  #rowsFor(
    provider: string,
    model: string,
    member: { provider: string; model: string } | null,
  ): RawEndpointRow[] {
    const pdef = this.registry.getProvider(provider);
    const rdef = this.registry.getRealModel(provider, model);
    if (!pdef || !rdef) return [];

    // 能力/并发上限以 **db.real_model 为准**(面板写库,即时生效);db 没这行
    // 或行值 ≤0 时回落配置文件 —— 与 electron `core-repo.ts` 同口径。
    // 少了它:面板改了 vision / 窗口 / 上限,调度还按旧配置走(双真源)。
    //
    // ⚠️ 2026-11-08 并发语义改口:concurrency 是**每个凭据**的并发
    // (「并发=1 + 3 凭据 = 3 并发」),缺省按供应商查(workbuddy=2,其余 1)。
    const dbRow = this.db.realModel.get(provider, model);
    const concurrency = dbRow && dbRow.concurrency > 0
      ? dbRow.concurrency
      : intOr(rdef.concurrency, defaultConcurrencyOf(provider));
    const supportsVision = dbRow?.supports_vision ?? rdef.supportsVision;
    const maxInputTokens = dbRow?.max_input_tokens ?? intOr(rdef.maxInputTokens, 0);
    const maxOutputTokens = dbRow?.max_output_tokens ?? intOr(rdef.maxOutputTokens, 0);

    const rows: RawEndpointRow[] = [];
    // 渠道级总开关(用户 m11109):渠道关闭 → 整渠道短路,连账号循环都不进。
    if (!this.env.isChannelEnabled(provider)) return rows;
    for (const account of this.registry.listAccounts(provider)) {
      const credentialRef = account.credentialRef;
      if (!this.env.hasSecret(credentialRef) || !this.env.isAccountEnabled(credentialRef)) continue;
      const username = credentialRef.slice(provider.length + 1);
      if (!username) continue;
      const credRow = this.db.credential.get(provider, username);
      // 死号跳过（task-9，2026-12-18）：续期被上游确定拒绝过（raw.signIn =
      // "expired"，minimax-renew 落的结论）的行**不进候选池** —— 以前只靠
      // 15 分钟 endpoint_cooldown，到期又拉出来撞一次 401（fails 13/8）。
      // 重新授权（设备码登录就地覆盖）会写回新凭据并清掉标记，自然回池。
      if (isExpiredCredentialRaw(credRow?.raw_json)) continue;
      const endpoint: RawEndpointData = {
        endpoint_id: endpointIdOf(provider, model, username),
        provider,
        provider_id: provider,
        model,
        upstream_id: model,
        credential_key: [provider, username],
        username,
        account_id: username,
        protocol: pdef.protocol,
        base_url: pdef.baseUrl ?? "",
        region: "",
        concurrency,
        supports_vision: supportsVision ? 1 : 0,
        max_input_tokens: maxInputTokens,
        max_output_tokens: maxOutputTokens,
        cooldown_until: 0,
        // 用户 m16865:WB 号池调用按 token 到期更早优先。credential.expires_at
        // 单位是秒,0/null 都当未知(engine._expiryOf 最后回落,不覆盖额度到期)。
        credential_expires_at: credRow?.expires_at ?? 0,
      };
      if (member) {
        rows.push({ member, real_model_id: `${provider}/${model}`, endpoint });
      } else {
        // 直连:扁平端点 dict 即一行(engine 的 direct 路径误读语义见 directChain)。
        rows.push(endpoint as unknown as RawEndpointRow);
      }
    }
    /**
     * ⚠️ 这里**不做到期排序**（2026-11-16 复核后撤销）。
     *
     * 一度在这里按账号 `expires_at` 排过序，但 `Scheduler.chain()` 已经实现了
     * 同一件事且更完整（engine.ts 的 `items.sort`：先按档序 priority，同档内按
     * 「key 到期升序」，未知排末位）—— 它用的是 `endpoint.endpointId`（含 key），
     * 比这里的行序更精确（同一 member 下不同 key 的到期不同）。
     *
     * 两处都排 = 重复实现 + 双真源：任何一边改了排序口径，两边就会打架。
     * 所以此处的职责只剩「展开成员×启用账户」，顺序交回去让 engine 决定。
     */
    return rows;
  }
}
