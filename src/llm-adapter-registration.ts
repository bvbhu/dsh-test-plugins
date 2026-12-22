/**
 * as-one 的 LLM adapter 注册**跨代接管**（2026-12-22）。
 *
 * 背景（用户 2026-12-21 报的故障）：部署/重载 as-one 时，当前会话会报
 * `本轮运行失败 no adapter registered for provider "as-one"`。
 *
 * 根因是 DSH 重组行的**顺序**：`reconcileProfile()` 先 dispose 旧行、再 apply 新行。
 * 旧实现把「注销 adapter」放在 dispose 的清理函数里，于是从那一刻起，到新行
 * apply 完成（要 import 新模块 + `new AsOneLlmAdapter`，几百 ms~数秒）为止，
 * `as-one` 这条 provider 路由在 llm 注册表里**根本不存在**；期间任何请求
 * 都会在 `llm.registration(provider)` 上抛 `NO_ADAPTER`。
 *
 * 为什么不能用宿主的 `AdapterRegistrationHandle.replace` 解决：它只有
 * `replace(providers: string[]): void` —— 换的是「这条注册服务哪些 provider 路由」，
 * **不能换 adapter 实例**。想换实例只能先注销再注册，而 `registerAdapter` 撞
 * 已存在的路由会抛 `DUPLICATE_ADAPTER`（all-or-nothing）。
 *
 * 因此本模块把「注销」的时机从 dispose 挪到**新一代接管的那一刻**：
 *   - dispose：只把本代标 stale，**注册保持不动** → 重建期间请求照常命中旧 adapter；
 *   - 新一代 apply：先构造好新 adapter（慢），再在**同步段**里
 *     「注销旧的 → 注册新的」→ 空窗期缩到一次同步调用，观察者看不到列表为空；
 *   - 行被真正卸载/禁用（不会再有新一代）：宽限期后由定时器兜底清理，
 *     不会把一条死 adapter 永久留在注册表里。
 *
 * ⚠️ 状态必须挂在 `globalThis`（`Symbol.for` 键）而不是模块级 `let`：HMR 重组时
 * 模块可能被重新 import（安装态字节变了、URL 可能带 cache-bust 查询串），
 * 模块级变量会随新模块实例一起重置 —— 那样就再也找不到上一代留下的注册，
 * 只会撞 `DUPLICATE_ADAPTER`。
 */

/** 宿主的注销句柄（`registerAdapter` 的返回值：直接调用即注销）。 */
export type AdapterDisposer = () => void;

/** 跨代共享的注册槽。 */
export interface AdapterSlot {
  /** 当前占着 provider 路由的注销句柄；`null` = 没人占。 */
  handle: AdapterDisposer | null;
  /**
   * `handle` 所属那一代是否**已被 dispose**。
   *
   * 只有「持有者已 dispose」才允许新一代接管。仍为 `false` 却来注册，说明是
   * **同宿主装了第二个实例**（不是 HMR 重组）—— 那种情况保持旧行为：让
   * `registerAdapter` 抛 `DUPLICATE_ADAPTER` 并记日志，不悄悄抢走第一条的注册。
   */
  stale: boolean;
}

/** 槽在 `globalThis` 上的键（`Symbol.for` 跨模块实例唯一）。 */
const SLOT_KEY = Symbol.for("bvbhu.as-one.llm-adapter-slot");

/**
 * 旧代 dispose 后，留给新一代接管的宽限期（毫秒）。
 *
 * 必须大于一次 HMR 重组的耗时（import 新 chunk + 构造 adapter）。取 60s：
 * 比任何实测重载都宽得多，而「行被禁用后再启用」也远在这个窗口之后。
 */
export const ADAPTER_HANDOVER_GRACE_MS = 60_000;

/** 取（首次创建）本进程的注册槽。 */
export function adapterSlot(): AdapterSlot {
  const host = globalThis as unknown as Record<symbol, AdapterSlot | undefined>;
  let slot = host[SLOT_KEY];
  if (slot === undefined) {
    slot = { handle: null, stale: false };
    host[SLOT_KEY] = slot;
  }
  return slot;
}

/** 复位槽（测试用；`slot` 不给就复位本进程那个）。 */
export function resetAdapterSlot(slot: AdapterSlot = adapterSlot()): void {
  slot.handle = null;
  slot.stale = false;
}

/** 只记日志的窄接口（宿主 logger 的形状子集）。 */
export interface AdapterLogSink {
  info?(message: string): void;
  warn?(message: string, ...rest: unknown[]): void;
}

/**
 * 注册/接管 adapter，并返回**延迟注销**的 dispose。
 *
 * @param opts.slot     跨代槽（生产用 {@link adapterSlot}）。
 * @param opts.register 真正的注册动作（内部调 `llm.registerAdapter`）；抛错由本函数吞成日志。
 * @param opts.provider provider id（只用于日志）。
 * @param opts.log      日志口。
 * @param opts.graceMs  宽限期，默认 {@link ADAPTER_HANDOVER_GRACE_MS}。
 * @param opts.setTimer 定时器工厂（测试注入假定时器；默认 `setTimeout`）。
 *
 * @returns `dispose()` —— **不立即注销**，只标 stale 并挂兜底清理（理由见文件头）。
 */
export function takeOverAdapterRegistration(opts: {
  slot: AdapterSlot;
  register: () => AdapterDisposer;
  /** provider id（只用于日志，与 `register` 实际注册的必须一致）。 */
  provider: string;
  log?: AdapterLogSink;
  graceMs?: number;
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void };
}): { handle: AdapterDisposer | null; dispose: () => void } {
  const { slot, register, log, provider } = opts;
  const graceMs = opts.graceMs ?? ADAPTER_HANDOVER_GRACE_MS;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));

  // 只有「上一代确实已经 dispose 了」才允许接管 —— 否则是同宿主的第二个实例，
  // 保持旧行为（让 register 抛 DUPLICATE_ADAPTER）。
  const previous = slot.handle;
  const takeover = previous !== null && slot.stale;

  let handle: AdapterDisposer | null = null;
  try {
    if (takeover && previous !== null) {
      // ⚠️ 同步段：注销旧的 → 注册新的。中间没有 await，观察者看不到空列表。
      try {
        previous();
      } catch (err) {
        // 旧句柄失效（比如宿主已先一步摘掉）不影响注册新的。
        log?.warn?.("[as-one] llm adapter 旧句柄注销失败（继续注册新的）:", err);
      }
      slot.handle = null;
      slot.stale = false;
    }
    handle = register();
    slot.handle = handle;
    slot.stale = false;
    log?.info?.(
      takeover
        ? `[as-one] llm adapter 已接管上一代注册（重建期间无空窗）: "${provider}"`
        : `[as-one] llm adapter registered as "${provider}"`,
    );
  } catch (err) {
    // 已有人占了这条路由（同宿主装了两个 as-one 实例）：记日志继续，
    // 网关与面板不受影响。非接管路径下槽里仍是上一代句柄，保持原样不动。
    log?.warn?.("[as-one] llm adapter registration failed:", err);
  }

  return {
    handle,
    dispose: () => {
      // ⚠️ **故意不在这里注销**（文件头的根因）：只标记本代失效，让注册保持，
      // 等新一代 apply 时同步接管；真正卸载（不再有新一代）由下面的定时器兜底。
      if (handle === null) return;
      if (slot.handle !== handle) return; // 已被新一代接管 / 不是本代的句柄
      slot.stale = true;
      const timer = setTimer(() => {
        // 宽限期内可能已有新一代接管：再判一次，避免误摘别人的注册。
        if (slot.handle !== handle || !slot.stale) return;
        try {
          handle?.();
        } catch (err) {
          log?.warn?.("[as-one] llm adapter 兜底注销失败:", err);
        }
        slot.handle = null;
        slot.stale = false;
      }, graceMs);
      timer.unref?.();
    },
  };
}
