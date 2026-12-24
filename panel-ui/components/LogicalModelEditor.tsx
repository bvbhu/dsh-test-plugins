/**
 * 逻辑模型编辑器 —— 新建与编辑**共用这一份**(模板与文案
 * 沿用既有设计)。
 *
 * ## 2026-11-15 档链交互重做(用户定案)
 * - **不显示序号**:去掉蓝色圆圈 groupIdx,优先级由自上而下的排列表达;
 * - **拖动排序**:行首 ⠿ 手柄承担排序,拖到目标缝隙松手即重排,顺序原样提交;
 * - **拖出范围即删除**:把行拖出「档链」列表范围松手就删掉该档,拖动过程中
 *   列表描红并把提示改成「松手即删除该档」,避免误操作;
 * - 不再摆 ↑↓✕ 三个按钮;按用户定案**不保留键盘调序/删除**,档链只走拖拽。
 *
 * 2026-12-24 拖拽同步为「指针版 v3」(用户:调度优先级这版可以,同步到逻辑模型档链):
 * - pointer 事件 + 按下即 setPointerCapture,移动 >4px 才起拖,不再用 HTML5 DnD
 *   (无原生拖影/无克隆卡);
 * - 拖动开始时一次性快照所有顶层项(行 + 末尾「＋ 添加档位」按钮)的几何,
 *   拖动期间不再读 DOM(避免 transition 中 rect 的反馈回路);
 * - 源行 `<li>` 本身 transform 即时跟手(transition:none),其它行与按钮按
 *   「扁平让位」160ms 滑开/合拢 —— 复用 sched-rule-dnd.ts 的已验收几何函数;
 * - Escape / pointercancel / 窗口失焦 → 取消不提交;拖出列表松手 = 删除该档。
 *
 * 受控组件:name/strategy/members 由页面持有,变更经回调回写;保存/取消由页面代理。
 * 档链 members 的**数组顺序就是优先级**(前端原样提交,后端不排序)。
 * 名字输入对齐 v-model.trim 语义:输入即时去首尾空白。
 */
import React from "react";
import { insertIndexAt, moveItemTo, outsideRect } from "./logical-model-dnd.js";
import {
  flatItemDeltas,
  pointerYInStartViewport,
  slotTopOf,
  type FlatItem,
} from "./sched-rule-dnd.js";
import {
  modelsForProvider,
  nextModelOnProviderChange,
} from "./logical-model-selection.js";

/** 逻辑模型名合法规则:小写字母开头,可含小写/数字/点/短横线/单下划线(斜杠不许)。 */
export const NAME_RE = /^[a-z][a-z0-9._-]*$/;

export const STRATEGY_KEYS = [
  "due-first",
  "random",
  "ordered-fallback",
  "least-busy",
  "balanced",
] as const;

export type StrategyKey = (typeof STRATEGY_KEYS)[number];

export const STRATEGY_LABELS: Record<StrategyKey, string> = {
  "due-first": "最先到期 Due first",
  random: "随机 Random",
  "ordered-fallback": "按序降级链 Ordered fallback",
  "least-busy": "最少在途 Least busy",
  balanced: "平均使用 Balanced",
};

/** 一条档链成员:数组顺序即优先级。 */
export interface LogicalMember {
  provider: string;
  model: string;
}

export interface LogicalModelEditorProps {
  /** true = 新建(名字可填);false = 编辑(名字只读,改名要删了重建)。 */
  creating: boolean;
  /** 可登记的档位候选(部署页那一行行,每行一个 provider/model)。 */
  catalog: Array<{ provider: string; model: string }>;
  busy: boolean;
  name: string;
  /**
   * 显示名(用户 m44638)。`""` = 未填,列表与 `/v1/models` 回退用 `name`;
   * 编辑态可清空(传 `""` 下去,保存时归一成 NULL 清列)。
   */
  displayName?: string;
  strategy: string;
  members: LogicalMember[];
  /** 运行时档位提示,只读且不参与拖拽/保存。 */
  tierPosition?: (member: LogicalMember) => string | undefined;
  coolingOf?: (member: LogicalMember) => { text: string; title: string } | undefined;
  detailLoading?: boolean;
  onChangeName?: (name: string) => void;
  onChangeDisplayName?: (displayName: string) => void;
  onChangeStrategy?: (strategy: string) => void;
  onChangeMembers?: (members: LogicalMember[]) => void;
  onSave?: () => void;
  onCancel?: () => void;
}

/** 策略键 → 中文显示名(labelOf 同款:未知键原样显示,不让下拉空白)。 */
function labelOf(key: string): string {
  return STRATEGY_LABELS[key as StrategyKey] ?? key;
}

/** 「拖出列表」的宽容差:蹭到边框几像素不算删除。 */
const DROP_MARGIN = 8;

export function LogicalModelEditor({
  creating,
  catalog,
  busy,
  name,
  displayName = "",
  strategy,
  members,
  tierPosition,
  coolingOf,
  detailLoading = false,
  onChangeName,
  onChangeDisplayName,
  onChangeStrategy,
  onChangeMembers,
  onSave,
  onCancel,
}: LogicalModelEditorProps): React.JSX.Element {
  /**
   * 边打边校验。空着不算错(新建时刚打开就是空的),
   * 非空但不合法才标红 —— 真正的拦截仍在保存前的 validateForm。
   */
  const trimmedName = name.trim();
  const nameBad = trimmedName !== "" && !NAME_RE.test(trimmedName);

  /** 全部可登记的真实模型按 provider 去重后的清单。 */
  const providers = [...new Set(catalog.map((c) => c.provider))];

  // ── 拖拽状态(指针版 v3,同调度优先级) ─────────────────────────────────
  /**
   * 顶层项快照:`.nodeList` 的直接子元素 —— `.nodeRow`(带 rowIndex)与末尾
   * 「＋ 添加档位」按钮(rowIndex 为空)。按钮也参与扁平让位(拖到末尾时给它
   * 腾位),但落点计算只认行。
   */
  interface NodeDragItem {
    top: number;
    bottom: number;
    height: number;
    /** 行下标;按钮为 undefined(落点只认行)。 */
    rowIndex?: number;
  }
  interface NodeDragState {
    pointerId: number;
    srcIndex: number;
    srcFlat: number;
    srcTop: number;
    srcHeight: number;
    started: boolean;
    startX: number;
    startY: number;
    list: HTMLElement;
    scrollY0: number;
    gap: number;
    items: NodeDragItem[];
    els: HTMLElement[];
    lastDeltas: Map<number, number>;
    target: { insertAt: number } | null;
    outside: boolean;
  }
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const dragRef = React.useRef<NodeDragState | null>(null);
  /** 只驱动 Escape/blur 取消的 effect;每帧位移走 DOM 直写,不进 React state。 */
  const [dragActive, setDragActive] = React.useState(false);
  const [outside, setOutside] = React.useState(false);

  /** 顶层项之间的间距(gap):实测第一处正间距,取不到用 6(与 .nodeList 一致)。 */
  function measureGap(items: readonly NodeDragItem[]): number {
    for (let i = 0; i + 1 < items.length; i += 1) {
      const gap = items[i + 1]!.top - (items[i]!.top + items[i]!.height);
      if (gap > 0) return gap;
    }
    return 6;
  }

  function onHandlePointerDown(i: number, e: React.PointerEvent<HTMLSpanElement>): void {
    if (e.button !== 0 || dragRef.current !== null) return;
    const list = listRef.current;
    if (list === null) return;
    e.preventDefault();
    // ⚠️ 按下就捕获指针:等移动 >4px 再捕获的话,小把手一滑出就收不到 pointermove。
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 捕获失败不影响:pointermove/up 在把手上仍会派发 */
    }
    // 静态快照:此刻无任何 transform,测一次就够(dnd-kit 同款:拖动期间不读 DOM)。
    const els = [...list.children] as HTMLElement[];
    if (els.length === 0) return;
    const items: NodeDragItem[] = els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        top: r.top,
        bottom: r.bottom,
        height: r.height,
        rowIndex: el.dataset.index !== undefined ? Number(el.dataset.index) : undefined,
      };
    });
    const srcFlat = items.findIndex((it) => it.rowIndex === i);
    if (srcFlat < 0) return;
    dragRef.current = {
      pointerId: e.pointerId,
      srcIndex: i,
      srcFlat,
      srcTop: items[srcFlat]!.top,
      srcHeight: items[srcFlat]!.height,
      started: false,
      startX: e.clientX,
      startY: e.clientY,
      list,
      scrollY0: window.scrollY,
      gap: measureGap(items),
      items,
      els,
      lastDeltas: new Map<number, number>(),
      target: null,
      outside: false,
    };
  }

  /** 移动超过 4px 才算起拖(点把手不误触发)。不克隆节点:源行 `<li>` 直接跟手。 */
  function startDrag(d: NodeDragState): void {
    d.started = true;
    d.els[d.srcFlat]!.classList.add("isDragSource");
    d.list.classList.add("isDragging");
    setDragActive(true);
  }

  /** 指针起始视口 Y → 落点缝隙下标(只认含 rowIndex 的行;按钮不参与落点)。 */
  function insertAtOf(d: NodeDragState, pointerY: number): number {
    const rows = d.items.filter((it): it is NodeDragItem & { rowIndex: number } => it.rowIndex !== undefined);
    return insertIndexAt(
      rows.map((it) => ({ top: it.top, bottom: it.top + it.height })),
      pointerY,
    );
  }

  /** 扁平让位:位移直写各顶层项(行 + 按钮),只在 delta 变化时写。 */
  function writeFlatDeltas(d: NodeDragState): void {
    if (d.target === null) return;
    const rowItems = d.items.filter((it) => it.rowIndex !== undefined);
    const rowsExSrc = rowItems.filter((it) => it.rowIndex !== d.srcIndex);
    const occupy = d.srcHeight + d.gap;
    // tierStartY 取该列原始首行 top(含源行):源行移走后后面的行滑上来占住它。
    const tierStartY = rowItems[0]?.top ?? 0;
    // insertAt 是**含源行**数组的缝隙下标(moveItemTo 同语义);rowsExSrc 去掉
    // 源行后,源行下方的缝隙下标要减 1,否则槽位偏后一行(同调度版 insertAtAdj)。
    const insertAtAdj = d.target.insertAt > d.srcIndex ? d.target.insertAt - 1 : d.target.insertAt;
    const slotTop = slotTopOf(rowsExSrc, insertAtAdj, tierStartY, d.gap, d.srcTop, occupy);
    const deltas = flatItemDeltas(d.items as FlatItem[], d.srcTop, slotTop, occupy);
    d.items.forEach((_, idx) => {
      if (idx === d.srcFlat) return; // 源行即时跟手,不走让位 delta
      const delta = deltas.get(idx) ?? 0;
      if (d.lastDeltas.get(idx) === delta) return; // 只在变化时写
      d.lastDeltas.set(idx, delta);
      d.els[idx]!.style.transform = delta === 0 ? "" : `translateY(${delta}px)`;
    });
  }

  function onHandlePointerMove(e: React.PointerEvent<HTMLSpanElement>): void {
    const d = dragRef.current;
    if (d === null || d.pointerId !== e.pointerId) return;
    if (!d.started) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
      startDrag(d);
    }
    e.preventDefault();
    // 视口边缘自动滚动先做:本帧后续读到的 scrollY 已含本次滚动,Δ 才准。
    if (e.clientY < 80) window.scrollBy(0, -12);
    else if (e.clientY > window.innerHeight - 80) window.scrollBy(0, 12);
    const scrollDelta = window.scrollY - d.scrollY0;
    d.target = { insertAt: insertAtOf(d, pointerYInStartViewport(e.clientY, window.scrollY, d.scrollY0)) };
    writeFlatDeltas(d);
    // 源行本身即时跟手(无过渡,见 CSS .isDragSource);纵向补偿 window 滚动 Δ。
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY + scrollDelta;
    d.els[d.srcFlat]!.style.transform = `translate(${dx}px, ${dy}px) scale(1.01)`;
    // list 自身无 transform,读它的实时 rect 不构成反馈回路;滚动后提示才准。
    const isOutside = outsideRect(d.list.getBoundingClientRect(), e.clientX, e.clientY, DROP_MARGIN);
    if (isOutside !== d.outside) {
      d.outside = isOutside;
      setOutside(isOutside); // 只在翻转时 setState
    }
  }

  /** 清 DOM 侧拖拽痕迹(class/inline transform;源行也在 els 内会被清)。 */
  function cleanupDragDom(d: NodeDragState): void {
    d.list.classList.remove("isDragging");
    d.els[d.srcFlat]?.classList.remove("isDragSource");
    for (const el of d.els) el.style.transform = "";
    d.lastDeltas.clear();
  }

  function onHandlePointerUp(e: React.PointerEvent<HTMLSpanElement>): void {
    const d = dragRef.current;
    dragRef.current = null;
    if (d === null || !d.started) return;
    // 拖动中可能滚动了页面 → 用实时 rect 判「拖出」(不参与拖动中的反馈回路)。
    const isOutside = outsideRect(d.list.getBoundingClientRect(), e.clientX, e.clientY, DROP_MARGIN);
    // 先清 DOM 位移再提交:新顺序 == 预览位置,同帧渲染无跳变。
    cleanupDragDom(d);
    if (isOutside) {
      removeMember(d.srcIndex); // 拖出列表 = 删除该档
    } else if (d.target !== null) {
      onChangeMembers?.(moveItemTo(members, d.srcIndex, d.target.insertAt));
    }
    setOutside(false);
    setDragActive(false);
  }

  function onHandlePointerCancel(e: React.PointerEvent<HTMLSpanElement>): void {
    const d = dragRef.current;
    dragRef.current = null;
    if (d !== null && d.started) cleanupDragDom(d);
    setOutside(false);
    setDragActive(false);
  }

  React.useEffect(() => {
    if (!dragActive) return;
    const cancel = (): void => {
      const d = dragRef.current;
      dragRef.current = null;
      if (d !== null) cleanupDragDom(d);
      setOutside(false);
      setDragActive(false);
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") cancel(); // Escape 取消,不提交
    };
    const onBlur = (): void => cancel(); // 窗口失焦兜底
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [dragActive]);

  // 组件卸载时兜底:拖动中途切走/卸载,class/inline transform 不能残留在行上。
  React.useEffect(() => {
    return () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (d !== null) cleanupDragDom(d);
    };
  }, []);

  /**
   * 当前供应商下的可选模型名。
   *
   * ⚠️ 值是**裸模型名**而不是 `provider/model` —— 上游模型名本身可能带斜杠,
   * 只拿 model 字段跟选中的 provider 配对,不做任何字符串拆分。
   *
   * ⚠️ **不再**把「已选模型始终在列」当作兜底（2026-12-22 用户报的
   * 「选择器通病」）：那会让切换供应商后右侧下拉仍显示旧 provider 的模型,
   * 看起来像没刷新。现在只列当前 provider 目录里的模型;换供应商时
   * `onProviderChange` 会同步清空/改选 model,受控 select 因此总有合法值。
   */
  function modelsOf(provider: string): string[] {
    return modelsForProvider(provider, catalog);
  }

  function setMember(i: number, patch: Partial<LogicalMember>): void {
    onChangeMembers?.(members.map((m, idx) => (idx === i ? { ...m, ...patch } : m)));
  }

  /**
   * 换供应商:立即按新 provider 重算可选模型。
   *
   * 用户 2026-12-22 报「切换左侧供应商时不会刷新右侧模型选择器」——
   * 旧代码这里只 `setMember(i, { provider })`,model 仍是旧 provider 的,
   * 再叠加 `modelsOf` 的兜底,右侧就停在旧模型上。
   * 现在:新 provider 只有一个模型就直接选上,否则清空等用户选。
   */
  function onProviderChange(i: number, provider: string): void {
    setMember(i, { provider, model: nextModelOnProviderChange(provider, catalog) });
  }

  function addMember(): void {
    const first = catalog[0];
    onChangeMembers?.([...members, { provider: first?.provider ?? "", model: first?.model ?? "" }]);
  }

  function removeMember(i: number): void {
    onChangeMembers?.(members.filter((_, idx) => idx !== i));
  }

  return (
    <div className="editor">
      {/* 名字:编辑态只读,直接当标题用;新建态 label 包裹,点文字即聚焦输入框 */}
      {creating ? (
        <label className="fieldRow" htmlFor="lm-name">
          <span className="fieldLabel">逻辑模型名</span>
          <input
            id="lm-name"
            className={`input${nameBad ? " inputBad" : ""}`}
            type="text"
            placeholder="如 deepseek-v4-flash / glm-5.3-flashx"
            title="小写字母开头,只能含小写字母 / 数字 / 点 / 短横线 / 单下划线"
            value={name}
            onChange={(e) => onChangeName?.(e.target.value.trim())}
          />
        </label>
      ) : (
        <div className="fieldRow">
          <span className="fieldLabel">逻辑模型名</span>
          <span className="fieldValue" title={`${name}(改名要删了重建,会破坏已部署的引用)`}>
            {name}
          </span>
        </div>
      )}

      {/* 显示名(用户 m44638):调用串不能改,好看的名字另存一列。留空 = 用逻辑模型名。 */}
      <label className="fieldRow" htmlFor="lm-display-name">
        <span className="fieldLabel">显示名</span>
        <input
          id="lm-display-name"
          className="input"
          type="text"
          placeholder={name || "留空则用逻辑模型名"}
          title="只影响列表与 /v1/models 里显示的名字,调用串仍是逻辑模型名;和别的模型撞名时会自动追加供应商区分"
          value={displayName}
          onChange={(e) => onChangeDisplayName?.(e.target.value.trim())}
        />
      </label>

      <div className="fieldRow">
        <span className="fieldLabel">调度策略</span>
        <select
          className="input selectInput"
          value={strategy}
          onChange={(e) => onChangeStrategy?.(e.target.value)}
        >
          {STRATEGY_KEYS.map((s) => (
            <option key={s} value={s}>
              {labelOf(s)}
            </option>
          ))}
        </select>
      </div>

      <div className="chainHead">
        <span className="fieldLabel">档链</span>
        <span className={`chainHint${outside ? " chainHintDanger" : ""}`}>
          {outside ? "松手即删除该档" : detailLoading ? "正在读取排序与冷却状态…" : "拖动 ⠿ 调整优先级 · 拖出列表即删除"}
        </span>
      </div>

      <div
        ref={listRef}
        className={`nodeList${outside ? " nodeListOutside" : ""}`}
      >
        {members.map((m, i) => (
          <div
            key={i}
            className="nodeRow"
            data-index={i}
          >
            <span
              className="dragHandle"
              title="拖动排序 · 拖出档链区域即删除"
              aria-label={`第 ${i + 1} 档的拖动手柄`}
              onPointerDown={(e) => onHandlePointerDown(i, e)}
              onPointerMove={onHandlePointerMove}
              onPointerUp={onHandlePointerUp}
              onPointerCancel={onHandlePointerCancel}
            >
              ⠿
            </span>
            <select
              className="input nodeProvider"
              value={m.provider}
              aria-label={`第 ${i + 1} 档的供应商`}
              onChange={(e) => onProviderChange(i, e.target.value)}
            >
              <option value="">— 选供应商 —</option>
              {providers.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select
              className="input nodeSelect"
              value={m.model}
              disabled={!m.provider}
              aria-label={`第 ${i + 1} 档的模型`}
              onChange={(e) => setMember(i, { model: e.target.value })}
            >
              <option value="">— 选模型 —</option>
              {modelsOf(m.provider).map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
            {tierPosition?.(m) ? <span className="pill info" title="调度运行顺序中的档位及档内位次">{tierPosition(m)}</span> : null}
            {coolingOf?.(m) ? <span className="pill alert" title={coolingOf(m)?.title}>{coolingOf(m)?.text}</span> : null}
          </div>
        ))}
        <button
          type="button"
          className="addModelButton"
          disabled={catalog.length === 0}
          onClick={addMember}
        >
          ＋ 添加档位
        </button>
      </div>

      <div className="editorActions">
        <button type="button" className="primaryButton" disabled={busy} onClick={() => onSave?.()}>
          {busy ? "保存中…" : creating ? "创建" : "保存"}
        </button>
        <button type="button" className="secondaryButton" disabled={busy} onClick={() => onCancel?.()}>
          取消
        </button>
      </div>
    </div>
  );
}

export default LogicalModelEditor;
