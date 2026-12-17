/**
 * DSH 宿主侧服务形状的**结构镜像**(零 Node 类型 —— 可被 client 半引用)。
 *
 * 事实来源:.asar-out\dsh\node_modules\@deepseek-ai\dsh-host-webserver\lib\index.js
 * (真实宿主 WebServer 实现)与 dsh-usage-statistics-panel/src/context-types.ts。
 *
 * 已核实的 WebServer 契约:
 * - `register(route)`:route = { kind: 'exact'|'prefix', path, handler };
 *   重复 (kind, path) 直接 throw;返回 disposer(删表条目)。
 * - 匹配顺序:exact 表命中 → prefix 表最长前缀胜(pathname===prefix 或
 *   startsWith(`${prefix}/`))→ fallback(桌面包默认被 SPA dist 占据,勿用)。
 * - handler 抛错被宿主 catch → logger.warn + 若 headersSent 则 res.destroy(),
 *   否则 writeHead(400)+end —— **错误必须在自己 handler 里写 status/body**。
 * - gzip 中间件对 text/event-stream 不缓冲(compression filter 显式放行 SSE)。
 */

/** 请求侧(结构镜像 node IncomingMessage 的子集;body 走 async iterator)。 */
import type { Context } from "cordis";

export interface AsOneHttpRequest {
  url?: string;
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  [Symbol.asyncIterator](): AsyncIterator<string | Uint8Array>;
}

/** 响应侧(结构镜像 node ServerResponse 的子集)。 */
export interface AsOneHttpResponse {
  statusCode: number;
  writeHead(status: number, headers?: Record<string, string>): void;
  write?(chunk: string | Uint8Array): boolean;
  end(body?: string | Uint8Array): void;
}

/** 宿主 webServer 接受的路由对象(与宿主 register 的参数同形)。 */
export interface AsOneWebRoute {
  kind: "exact" | "prefix";
  path: string;
  /**
   * 宿主 auth 策略(DSH 0.3.0-rc.2 起 webServer 路由默认 `required`=要浏览器 cookie)。
   * `anonymous` 免 cookie,但宿主仍对匿名路由做来源检查(loopback/Origin)。
   * 见 dsh-host-webserver/src/index.ts 的 WebRoute.auth。
   */
  auth?: "anonymous" | "required" | "deny";
  handler: (request: AsOneHttpRequest, response: AsOneHttpResponse) => void | Promise<void>;
}

/** 宿主 webServer 服务(ctx.webServer)。 */
export interface AsOneWebServer {
  register(route: AsOneWebRoute): () => void;
}

/**
 * 宿主 `llm` 服务(ctx.llm)—— 结构镜像,见 `llm-types.ts` 的 `DshLlmService`。
 * 这里重复声明一遍是为了让 `declare module "cordis"` 只依赖本地类型。
 */
export interface AsOneLlmService {
  registerAdapter(
    providers: string[],
    adapter: import("./llm-types.js").DshLlmAdapter,
  ): (() => void) & { replace(nextProviders: string[]): void };
}

/** 挂到 cordis Context 上:webServer + llm + DSH 生命周期 effect。 */
declare module "cordis" {
  interface Context {
    /**
     * DSH 生命周期 API:回调立即执行,返回的 disposer 在 ctx 销毁时调用。
     *
     * disposer 允许异步(与 cordis fiber.ts 的 Effect 类型一致):
     * 核心行的 setup 是 `await setupAsOne(...)`,卸载前必须先等它 settle。
     */
    effect(
      dispose: () => void | (() => void) | Promise<void | (() => void)>,
      label?: string,
    ): void;
    /** 注册本 fiber 提供的服务(disposer 在本 fiber 卸载时调用)。 */
    provide(name: string, value: unknown): void;
    webServer: AsOneWebServer;
    llm: AsOneLlmService;
    /**
     * 渠道子组件行已于 2026-12-17 清理（用户定案：channel 系列转成 magpie
     * 插件后不再有 as-one-channel-* 行）。渠道能力由内置 magpie 插件驱动，
     * `runtime.isChannelEnabled` 仍可作为运行期开关（未装过行 = 不受管辖）。
     */
  }

  /**
   * bot 组的自定义事件（emit/on 的 keyof Events 约束）。
   * - asOne:bot-message：bot-dsh 行每收到一条 QQ 官方机器人消息帧就 emit（入站契约见
   *   bot-channel-service.ts 的 AsOneBotFrame）；bot-dsh 行内的 chat/notify 装配订阅。
   * - session/event：宿主会话事件，bot 行观察 assistant/message、turn/end 等。
   *   as-one:bot:mhy-signin 已按 2026-12-13 用户定案删除（零消费者）。
   */
  interface Events {
    "asOne:bot-message": (frame: unknown) => void;
    "session/event": (session: unknown, event: unknown) => void;
  }
}

export type { Context };
