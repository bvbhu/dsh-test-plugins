/**
 * 逻辑模型子页(严格 1:1 复刻既有面板,2026-10-12 定案结构)。
 *
 * 结构对照(原模板 → 本页,DOM/class/文案逐字对齐):
 *   section.section(max-width 720px,.lm-section)→ 同构
 *   div.err(role=alert) / p.savedNotice(role=status) → 同(错误 / 保存成功通知)
 *   ul.rows > li.rowCard               → 每逻辑模型一张行卡
 *     div.rowHead > span.rowIdentity   → span.rowName(模型名)+ span.rowTag(策略中文名)
 *     span.rowRuntime                  → 见下方「契约降级说明」(视觉徽章)
 *     span.rowActions                  → rowBtn 编辑(展开时变「收起」)/ rowBtn.danger 删除
 *   编辑卡(编辑态) → components/LogicalModelEditor(creating=false)
 *   li.rowCard 新建卡 → rowName「添加逻辑模型」+ LogicalModelEditor(creating=true)
 *   button.addButton「＋ 添加逻辑模型」(creating 时隐藏)
 *
 * ⚠️ 契约降级说明(panel-types.ts 冻结;原页面的运行时数据本页无法完整照搬):
 * 1. 冷却/可用提示复用 `LogicalModelGroup.deployments[].accounts[]` 的账号冷却字段:
 *    仅当某档至少有一个账号、且所有档的全部账号都冷却时显示「冷却中」;文案取各档
 *    最长剩余时间。逻辑模型删除/保存成功后刷新一次,不做轮询(用户 2026-12-19 定案)。
 * 2. 原页面的视觉徽章(全视觉/有视觉)取自运行行 info.supports_vision / all_members_vision;
 *    As One 用 LogicalModelGroup.deployments[].supports_vision 目录字段做同一判定
 *    (some=有视觉 / every=全视觉,语义与 tooltip 完全一致),仅在组有视觉成员时显示。
 * 3. due-first 的运行档位/档内位次只读提示由 `getSchedulerPlan` 排序结果拼接;仅在
 *    due-first 策略显示,其他策略保持不显示。原因模板按 core 的 due-first 语义映射,
 *    未知原因静默跳过(2026-12-19 定案)。
 * 4. 保存/删除的 !r.ok 分支:既有 api 层在 !ok 时抛错进 catch;As One 契约直接返回
 *    {ok, message},故这里显式把 !ok 落进 error(等价语义)。
 * 5. members 契约是 "provider/model" 串数组(原页面是 {provider,model} 对象数组),
 *    回填/提交按首个斜杠拆/拼(裸模型名可能带斜杠,indexOf 取第一个,与
 *    编辑器「不做字符串拆分拿 model 字段配对」在 UI 行为上等价)。
 */
import React from "react";
import { rendererApi } from "../../api";
import { fmtDuration } from "../../format";
import type { LogicalModelGroup } from "../../api";
import {
  LogicalModelEditor,
  NAME_RE,
  STRATEGY_KEYS,
  STRATEGY_LABELS,
  type LogicalMember,
  type StrategyKey,
} from "../../components/LogicalModelEditor";

/** 策略键 → 中文名(labelOf 同款;未知键原样显示)。 */
function labelOf(key: string): string {
  return STRATEGY_LABELS[key as StrategyKey] ?? key;
}

/** "provider/model" 串 → {provider, model}(首个斜杠分隔)。 */
function splitMember(s: string): LogicalMember {
  const i = s.indexOf("/");
  return i < 0 ? { provider: s, model: "" } : { provider: s.slice(0, i), model: s.slice(i + 1) };
}

/**
 * 排序原因 → 档位；只接受 due-first 的稳定原因模板,未知原因不显示徽章。
 * 2026-12-19 定案:least-busy/balanced/random/ordered-fallback 不显示运行档位。
 *
 * 2026-12-23 用户定案「Tx x -> Px x,与设置页一致」:面板徽章用 **P1..P4**,
 * 与设置页的调度优先级徽章同字。⚠️ 只改这层展示映射 —— core 的 reason 模板
 * 仍是 `T1 免费档(名单第 N 位)` / `T2 到期档 …` / `T3 无到期档 …`,
 * 那是 plan 文案与调度测试的共同真源,不跟着改(否则两边文案都漂)。
 */
function tierOfReason(reason: string): string | null {
  if (reason.startsWith("T1 免费档(名单第 ")) return "P1";
  if (reason.startsWith("T2 到期档 ")) return "P2";
  if (reason.startsWith("T3 无到期档 ")) return "P3";
  if (reason === "命中降级规则(P4 或时段),降至最末") return "P4";
  return null;
}

/**
 * due-first 排序结果 → `provider/model` → “P<n> <档位内位次>”。
 * 档位位次按调度返回顺序计数,不是配置行号;原因模板由 core/scheduler
 * 的 due-first 分支稳定生成,未知原因静默跳过。
 */
export function buildTierPositions(
  logicalName: string,
  members: Array<{ provider: string; model: string; reason: string }>,
): Map<string, string> {
  const positions = new Map<string, string>();
  const tierCounts = new Map<string, number>();
  for (const member of members) {
    const tier = tierOfReason(member.reason);
    if (!tier) continue;
    const rank = (tierCounts.get(tier) ?? 0) + 1;
    tierCounts.set(tier, rank);
    positions.set(`${logicalName}\0${member.provider}/${member.model}`, `${tier} ${rank}`);
  }
  return positions;
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function LogicalModelsPage(): React.JSX.Element {
  const [groups, setGroups] = React.useState<LogicalModelGroup[]>([]);
  const [tierPositions, setTierPositions] = React.useState<Map<string, string>>(new Map());
  /** 编辑器档位候选(部署行:provider/model —— 原页面的 deployments 目录)。 */
  const [catalog, setCatalog] = React.useState<Array<{ provider: string; model: string }>>([]);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  /** 正在编辑的逻辑模型名("" = 未展开;新建时另用 creating)。 */
  const [editingName, setEditingName] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  /** 策略:机器键。 */
  const [formStrategy, setFormStrategy] = React.useState<StrategyKey>("due-first");
  /**
   * 显示名(用户 m44638):`""` = 未填,列表与 `/v1/models` 回退用逻辑模型名。
   * 调用串仍是 `name` —— 这一列只改显示,不改路由。
   */
  const [formDisplayName, setFormDisplayName] = React.useState("");
  /** ⭐ 有序成员数组 —— 数组下标就是 priority,提交时原样发送。 */
  const [formMembers, setFormMembers] = React.useState<LogicalMember[]>([]);
  const detailRequest = React.useRef(0);
  const [detailLoading, setDetailLoading] = React.useState(false);

  async function load(): Promise<void> {
    try {
      const [lm, dep] = await Promise.all([rendererApi.getLogicalModels(), rendererApi.getDeployments()]);
      setGroups(lm);
      setCatalog(
        (dep.deployments ?? []).map((d) => ({ provider: d.provider, model: d.model })),
      );
      setError("");
    } catch (e) {
      setError(msg(e));
    }
  }

  React.useEffect(() => {
    void load();
  }, []);

  /**
   * 视觉徽章判定(语义同源:supports_vision 的 some/every,
   * 数据源换成目录字段 —— 见文件头降级说明 2)。
   */
  function visionOf(g: LogicalModelGroup): { all: boolean } | null {
    const ds = g.deployments ?? [];
    if (!ds.length || !ds.some((d) => d.supports_vision)) return null;
    return { all: ds.every((d) => d.supports_vision) };
  }

  /** 新建:空数组 + 默认策略 + 空显示名。 */
  function startCreate(): void {
    setCreating(true);
    setEditingName("");
    setFormDisplayName("");
    setFormStrategy("due-first");
    setFormMembers([]);
    setError("");
    setNotice("");
  }

  /** 编辑:回填表单(members 优先,否则 deployments;原样保序 —— 数组下标=priority)。 */
  async function startEdit(g: LogicalModelGroup): Promise<void> {
    if (editingName === g.model && !creating) {
      closeCard();
      return;
    }
    setCreating(false);
    const requestId = ++detailRequest.current;
    setDetailLoading(true);
    setEditingName(g.model);
    setFormDisplayName(g.display_name ?? "");
    setFormStrategy((g.routing_strategy ?? "random") as StrategyKey);
    // 口径:`g.members ?? (g.deployments ?? []).map(...)` —— **空数组不回退**,
    // 只有 null/undefined 才回退到部署行(契约里 members 必填,故这里只做运行时防御)。
    const rawMembers = g.members as string[] | null | undefined;
    const members: LogicalMember[] =
      rawMembers != null
        ? rawMembers.map(splitMember)
        : (g.deployments ?? []).map((d) => ({ provider: d.provider, model: d.model }));
    setFormMembers(members);
    setTierPositions(new Map());
    setError("");
    setNotice("");
    // 仅当前展开模型读取运行时快照，避免初始化时对所有模型请求调度计划。
    const requestedName = g.model;
    const [freshGroups, plan] = await Promise.all([
      rendererApi.getLogicalModels().catch(() => null),
      rendererApi.getSchedulerPlan(g.model).catch(() => null),
    ]);
    if (detailRequest.current !== requestId) return;
    if (freshGroups) {
      const fresh = freshGroups.find((item) => item.model === requestedName);
      if (fresh) setGroups((current) => current.map((item) => item.model === requestedName ? fresh : item));
    }
    setTierPositions(plan ? buildTierPositions(requestedName, plan.members) : new Map());
    setDetailLoading(false);
  }

  function closeCard(): void {
    detailRequest.current += 1;
    setDetailLoading(false);
    setEditingName("");
    setCreating(false);
  }

  /** 写入前校验(validateForm 同规则;错误就地显示,不落盘)。 */
  function validateForm(): string | null {
    if (creating) {
      const name = editingName.trim();
      if (!NAME_RE.test(name)) return "逻辑模型名需以小写字母开头,只能含小写字母/数字/点/短横线/单下划线";
      if (groups.some((g) => g.model === name)) return "已有逻辑模型使用了这个名字。";
    }
    if (!STRATEGY_KEYS.includes(formStrategy as StrategyKey)) return "调度策略不合法";
    const picked = formMembers.filter((m) => m.provider && m.model);
    if (!picked.length) return "至少要选一个真实模型";
    if (picked.length !== formMembers.length) return "有未选完的节点:先选供应商,再选模型";
    const seen = new Set(picked.map((m) => `${m.provider}/${m.model}`));
    if (seen.size !== picked.length) return "档链里有重复的真实模型";
    return null;
  }

  async function save(): Promise<void> {
    const bad = validateForm();
    if (bad) {
      setError(bad);
      return;
    }
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const oldMembers = groups.find((g) => g.model === editingName.trim())?.members ?? [];
      const newMembers = formMembers.filter((m) => m.provider && m.model).map((m) => `${m.provider}/${m.model}`);
      const r = await rendererApi.writeLogicalModel({
        model_name: editingName.trim(),
        // 显示名:空串 = 后端清成 NULL(回退用 model_name)。这里总是带上表单值,
        // 因为表单是从 g.display_name 回填的,不会把用户没看过的列误清。
        display_name: formDisplayName.trim(),
        routing_strategy: formStrategy,
        // ⚠️ 数组顺序就是 priority:原样提交,不做任何排序
        members: newMembers,
      });
      if (!r.ok) {
        setError(r.message || "保存失败");
        return;
      }
      setNotice(r.message ?? "已保存");
      closeCard();
      // 保存后只刷新列表数据；展开时再单独读取该模型的排序与冷却快照。
      await load();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }

  async function removeModel(g: LogicalModelGroup): Promise<void> {
    const n = g.count ?? 0;
    const tail = n > 0 ? `(含 ${n} 档)` : "";
    if (!window.confirm(`确定删除逻辑模型 ${g.model}?${tail}`)) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const r = await rendererApi.removeLogicalModel(g.model);
      if (!r.ok) {
        setError(r.message || "删除失败");
        return;
      }
      setNotice(r.message ?? "已删除");
      if (editingName === g.model) closeCard();
      await load();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="section lm-section">
      {error ? <div className="err" role="alert">{error}</div> : null}
      {notice ? <p className="savedNotice" role="status">{notice}</p> : null}

      <ul className="rows">
        {groups.map((g) => {
          const vision = visionOf(g);
          return (
            <li key={g.model} className="rowCard">
              <div className="rowHead">
                <span className="rowIdentity">
                  {/* 显示名优先(用户 m44638);填了显示名时把调用串以小字标出 ——
                      调用才是用 name,藏起来会让人不知道自己在改哪一条。 */}
                  <span className="rowName" title={g.display_name ? `调用串:${g.model}` : undefined}>
                    {g.display_name || g.model}
                  </span>
                  {g.display_name ? <span className="rowTag">{g.model}</span> : null}
                  <span className="rowTag">{labelOf(g.routing_strategy ?? "random")}</span>
                </span>
                <span className="rowRuntime">
                  {vision ? (
                    <span
                      className="pill info"
                      title={
                        vision.all
                          ? "档链里每一档都是视觉模型(全部 supports_vision)"
                          : "档链里有视觉模型(任一档 supports_vision),带图请求优先投给它"
                      }
                    >
                      {vision.all ? "全视觉" : "有视觉"}
                    </span>
                  ) : null}
                </span>
                <span className="rowActions">
                  <button
                    type="button"
                    className="rowBtn"
                    disabled={busy}
                    onClick={() => startEdit(g)}
                  >
                    {editingName === g.model && !creating ? "收起" : "编辑"}
                  </button>
                  <button
                    type="button"
                    className="rowBtn danger"
                    disabled={busy}
                    onClick={() => removeModel(g)}
                  >
                    删除
                  </button>
                </span>
              </div>

              {/* 编辑块:与下面的「新建」共用一个组件,不再有两份几乎相同的模板 */}
              {editingName === g.model && !creating ? (
                <LogicalModelEditor
                  creating={false}
                  catalog={catalog}
                  busy={busy}
                  name={editingName}
                  displayName={formDisplayName}
                  strategy={formStrategy}
                  members={formMembers}
                  detailLoading={detailLoading}
                  tierPosition={
                    formStrategy === "due-first"
                      ? (m) => tierPositions.get(`${g.model}\0${m.provider}/${m.model}`)
                      : undefined
                  }
                  coolingOf={(m) => {
                    const deployment = g.deployments?.find((d) => d.provider === m.provider && d.model === m.model);
                    const accounts = deployment?.accounts ?? [];
                    const coolingAccounts = accounts.filter((a) => a.in_cooldown);
                    if (!coolingAccounts.length) return undefined;
                    const seconds = Math.max(...coolingAccounts.map((a) => a.cooldown_remaining_s ?? 0));
                    const state = coolingAccounts.length === accounts.length ? "全账号冷却" : "部分账号冷却";
                    return { text: `${state} ${fmtDuration(seconds)}`, title: coolingAccounts.map((a) => `${a.username}: ${fmtDuration(a.cooldown_remaining_s ?? 0)}`).join("；") };
                  }}
                  onChangeName={setEditingName}
                  onChangeDisplayName={setFormDisplayName}
                  onChangeStrategy={(s) => setFormStrategy(s as StrategyKey)}
                  onChangeMembers={setFormMembers}
                  onSave={() => void save()}
                  onCancel={closeCard}
                />
              ) : null}
            </li>
          );
        })}

        {creating ? (
          <li className="rowCard">
            <div className="rowHead">
              <span className="rowIdentity">
                <span className="rowName">添加逻辑模型</span>
              </span>
            </div>
            <LogicalModelEditor
              creating={true}
              catalog={catalog}
              busy={busy}
              name={editingName}
              displayName={formDisplayName}
              strategy={formStrategy}
              members={formMembers}
              tierPosition={undefined}
              onChangeName={setEditingName}
              onChangeDisplayName={setFormDisplayName}
              onChangeStrategy={(s) => setFormStrategy(s as StrategyKey)}
              onChangeMembers={setFormMembers}
              onSave={() => void save()}
              onCancel={closeCard}
            />
          </li>
        ) : null}
      </ul>

      {!creating ? (
        <button type="button" className="addButton" disabled={busy} onClick={startCreate}>
          ＋ 添加逻辑模型
        </button>
      ) : null}
    </section>
  );
}

export default LogicalModelsPage;
