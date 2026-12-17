/**
 * 网关行自己持有的固定端口 server —— 2026-12-17 用户定案「把 port 子组件合并进网关」。
 *
 * 为什么从独立行挪成共享模块：端口现在由网关行 (`src/index.ts`) 起停，而
 * DSH 的 LLM adapter (`llm-adapter.ts`) 也要读同一个端口作为出站目标；
 * 两边都放 index.ts 会违反「一行只做装配」的分层，互相 import 又违反 R1
 * （行之间不互 import）。本模块**不是行**，只导出配置读取与 http server 装配，
 * 由网关行 import 一次。
 *
 * 用户 m01373/m01374 定案：只保留独立 node:http 端口（默认 4000），
 * 不再挂宿主 webServer；鉴权、预热、熔断与 404/405 都沿用 routes.ts 的 handler。
 */

import { createServer, type Server, type ServerResponse } from "node:http";
import { buildGatewayRoutes } from "./routes.js";
import type { AsOneHttpRequest } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";

const GATEWAY_PORT_SETTING = "gateway.port";
const GATEWAY_HOST_SETTING = "gateway.host";
export const DEFAULT_GATEWAY_PORT = 4000;
export const DEFAULT_GATEWAY_HOST = "127.0.0.1";

/** 只用到 db.setting 的读写口，避免把整个 AsOneDatabase 类型拖进本模块。 */
export interface GatewaySettingAccess {
  setting: {
    get(key: string): { v: unknown } | undefined;
    set(key: string, value: string): void;
  };
}

/**
 * 读 `gateway.port`：缺失/空按 getSettings 语义播种默认值并返回；
 * 存在但非 1..65535 整数时退回默认（不覆盖库里已有的非法值，由设置页负责校验）。
 * 启动时快照一次，改端口重载插件生效（不接受运行时热改）。
 */
export function readGatewayPort(db: GatewaySettingAccess): number {
  const raw = db.setting.get(GATEWAY_PORT_SETTING)?.v;
  const n = raw === undefined || raw === null || raw === "" ? NaN : Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  if (raw === undefined || raw === null || raw === "") {
    db.setting.set(GATEWAY_PORT_SETTING, String(DEFAULT_GATEWAY_PORT));
    return DEFAULT_GATEWAY_PORT;
  }
  return DEFAULT_GATEWAY_PORT;
}

/** 读 `gateway.host`：缺失/空白直接用默认值，不播种（用户 m00240 定案）。 */
export function readGatewayHost(db: GatewaySettingAccess): string {
  const raw = db.setting.get(GATEWAY_HOST_SETTING)?.v;
  const host = typeof raw === "string" ? raw.trim() : "";
  return host.length > 0 ? host : DEFAULT_GATEWAY_HOST;
}

function normalizePath(raw: string | undefined): string {
  return (raw ?? "/").replace(/\/+$/, "") || "/";
}

function sendNotFound(res: ServerResponse, method: string, path: string): void {
  // 与 core/gateway/server.ts 的 notFound 同形状，避免对外错误体漂移。
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ detail: `Not Found: ${method} ${path}` }));
}

function sendServerError(res: ServerResponse, err: unknown): void {
  if (res.headersSent || res.writableEnded) return;
  const message = err instanceof Error ? err.message : String(err);
  res.writeHead(500, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ detail: message }));
}

export interface GatewayPortLogger {
  info?(message: string): void;
  warn?(message: string, ...args: unknown[]): void;
  error?(message: string, ...args: unknown[]): void;
}

/**
 * 按网关 runtime 的 setting 起一个独立 node:http server。
 *
 * 返回 disposer（异步，等连接关完）；端口冲突只记 error 日志，不让行加载失败。
 * 未命中路径自己回 404；handler 内部已有方法检查/鉴权/预热/熔断/错误出口。
 */
export function startGatewayPortServer(opts: {
  core: AsOneCoreService;
  logger?: GatewayPortLogger;
}): { dispose: () => Promise<void>; port: number; host: string } {
  const logger = opts.logger;
  const port = readGatewayPort(opts.core.runtime.db);
  const host = readGatewayHost(opts.core.runtime.db);
  const routes = buildGatewayRoutes(opts.core.runtime, {
    logger: logger as unknown as Pick<Console, "warn" | "error">,
    warmup: opts.core.warmup,
  });
  const byPath = new Map(routes.map((route) => [route.path, route]));

  const server: Server = createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET";
      const path = normalizePath(req.url);
      const route = byPath.get(path);
      if (!route) {
        sendNotFound(res, method, path);
        return;
      }
      try {
        await route.handler(
          req as unknown as AsOneHttpRequest,
          res as unknown as Parameters<typeof route.handler>[1],
        );
      } catch (err) {
        logger?.error?.("[/v1] handler failed:", err);
        sendServerError(res, err);
      }
    })();
  });

  const onError = (err: NodeJS.ErrnoException): void => {
    if (err.code === "EADDRINUSE") {
      logger?.error?.(
        `[as-one] gateway port ${port} already in use (EADDRINUSE); external API unavailable. ` +
          `请在「设置页 → 其他 → 网关端口」修改后重载插件。`,
      );
    } else {
      logger?.error?.("[as-one] gateway server error:", err);
    }
  };
  server.on("error", onError);
  server.listen(port, host, () => {
    const address = server.address();
    const bound = typeof address === "object" && address ? address.port : port;
    logger?.info?.(`[as-one] external gateway listening on ${host}:${bound}`);
  });

  return {
    port,
    host,
    dispose: async () => {
      // EADDRINUSE 时 server 从未 listen，close 回调带 ERR_SERVER_NOT_RUNNING
      // 仍会触发；把错误当「已关闭」，不让它变成卸载期 reject。
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      server.off("error", onError);
    },
  };
}
