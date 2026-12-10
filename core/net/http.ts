/**
 * 热路径 HTTP 客户端 —— 连接复用(keep-alive)。
 *
 * 背景(任务卡 T,用户 2026-12-10 定案):Node 内置的全局 `fetch` 用的是 Node 自带
 * 的 undici 副本,其 `keepAliveTimeout` 默认只有 **4s**;而 agent 的步间隔常在
 * 10~30s,所以几乎**每一步都在重建 TLS 连接**(实测每步白付 0.3~0.8s,是当时
 * 「首字慢」里唯一还没被消除的固定开销)。
 *
 * ⚠️ 头号坑:从 npm 安装的 `undici` 与 Node 内置的 undici 是**两个模块实例**,
 * 「`setGlobalDispatcher(new Agent(...))`」**不会**改变 `globalThis.fetch` 的行为。
 * 因此必须用本模块导出的 {@link httpFetch}(内部自带一个 keep-alive Agent)显式替换
 * 热路径上的 `fetch(`,而不能指望改全局。
 *
 * ⚠️ 测试替身:单测用 `vi.stubGlobal("fetch", mock)` 注入假 fetch 时,本模块尊重
 * 该替身(检测到 `globalThis.fetch` 已被替换就走它)—— 与
 * `core/connectors/sensenova.ts` 里「注入的 fetchFn 优先于全局 fetch」同款姿态,
 * 保证单测零真实网络。
 */
import { Agent, fetch as undiciFetch } from "undici";

/**
 * 连接复用 Agent:空闲 60s 内保持存活、最长 10 分钟、池上限 64 条连接。
 * 跨请求复用 → 同 host 连续请求不再每步重建 TCP+TLS。
 */
const keepAliveAgent = new Agent({
  keepAliveTimeout: 60_000,
  keepAliveMaxTimeout: 600_000,
  connections: 64,
});

/** 模块加载时的全局 fetch 快照:测试替换全局 fetch 后,httpFetch 走替身。 */
const originalGlobalFetch = globalThis.fetch;

/**
 * 热路径 fetch:undici 的 fetch + 自建 keep-alive Agent。
 *
 * 请求语义(超时 / abort / 头 / body)全部原样透传给 undici —— 只多挂一个
 * `dispatcher`,与调用点原来的 `fetch(url, init)` 行为逐字段一致。
 */
export function httpFetch(
  input: Parameters<typeof globalThis.fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  // 测试注入的全局 fetch(vi.stubGlobal)优先:单测不真的连网。
  if (globalThis.fetch !== originalGlobalFetch) {
    return globalThis.fetch(input, init);
  }
  // undici 的 Response 与 DOM 的 Response 结构兼容、但类型定义不同源;下游只读
  // ok/status/body/headers 等公共面,这里显式过桥到 DOM Response 形状。
  return undiciFetch(input as never, {
    ...(init as Record<string, unknown>),
    dispatcher: keepAliveAgent,
  } as never) as unknown as Promise<Response>;
}

/** 仅供测试/诊断:暴露底层 keep-alive Agent(可 close())。 */
export function keepAliveDispatcher(): Agent {
  return keepAliveAgent;
}
