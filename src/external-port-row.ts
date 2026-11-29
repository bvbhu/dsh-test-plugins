import { createServer, type Server, type ServerResponse } from "node:http";
import { buildGatewayRoutes } from "./routes.js";
import type { AsOneHttpRequest } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";
import type { Context } from "cordis";

export const name = "@bvbhu/as-one/external-port";

// 用户 m01374 定案：external-port 只保留独立固定端口，不再把 /v1/* 挂到宿主 webServer。
// 端口/主机的来源（用户 m02265/m02331 定案）：setting 表 `gateway.port` / `gateway.host`，
// 启动时快照一次读入；改端口后重载插件生效（不接受运行时热改）。
// - `gateway.port` 由设置页「其他 → 网关端口」维护（settings-page 角色登记）；
//   缺失时按 getSettings 语义播种默认值「4000」。
// - `gateway.host` 不在设置页登记（用户 m00240 定案），setting 缺失直接用默认值，不播种。
const GATEWAY_PORT_SETTING = "gateway.port";
const GATEWAY_HOST_SETTING = "gateway.host";
const DEFAULT_GATEWAY_PORT = 4000;
const DEFAULT_GATEWAY_HOST = "127.0.0.1";

// inject 只留 asOneCore：本行自起 node:http，不依赖宿主 webServer。
export const inject: string[] = ["asOneCore"];

/** 只用到 db.setting 的读写口，避免把整个 AsOneDatabase 类型拖进行文件。 */
interface GatewaySettingAccess {
  setting: {
    get(key: string): { v: unknown } | undefined;
    set(key: string, value: string): void;
  };
}

/**
 * 读 `gateway.port`：缺失/空按 getSettings 语义播种默认值并返回；
 * 存在但非 1..65535 整数时退回默认（不覆盖库里已有的非法值，由设置页负责校验）。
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

export function apply(ctx: Context): void {
  const core = (ctx as unknown as { get(name: string): unknown }).get(
    "asOneCore",
  ) as AsOneCoreService | undefined;
  if (!core) {
    ctx.logger?.warn?.(
      "[as-one] core service unavailable, external port row skipped",
    );
    return;
  }

  // 启动时快照一次：端口/主机此刻定死，改设置后需重载插件才生效。
  const port = readGatewayPort(core.runtime.db);
  const host = readGatewayHost(core.runtime.db);

  const routes = buildGatewayRoutes(core.runtime, {
    logger: ctx.logger as unknown as Pick<Console, "warn" | "error">,
    warmup: core.warmup,
  });
  const byPath = new Map(routes.map((route) => [route.path, route]));

  // 用户定案：单一入口 = 独立端口。宿主 webServer 不再注册这些路由；
  // handler 内部已包含方法检查、鉴权、预热、熔断与错误出口，外层不重复。
  ctx.effect(() => {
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
          ctx.logger?.error?.("[/v1] handler failed:", err);
          sendServerError(res, err);
        }
      })();
    });

    const onError = (err: NodeJS.ErrnoException): void => {
      if (err.code === "EADDRINUSE") {
        ctx.logger?.error?.(
          `[as-one] gateway port ${port} already in use (EADDRINUSE); external API unavailable. 请在「设置页 → 其他 → 网关端口」修改后重载插件。`,
        );
      } else {
        ctx.logger?.error?.("[as-one] gateway server error:", err);
      }
    };
    server.on("error", onError);
    server.listen(port, host, () => {
      const address = server.address();
      const bound = typeof address === "object" && address ? address.port : port;
      ctx.logger?.info?.(`[as-one] external gateway listening on ${host}:${bound}`);
    });

    return async () => {
      // 异步等待 close 回调确认端口真正释放（Cordis disposer 支持 Promise）。
      // EADDRINUSE 时 server 从未成功 listen，close 回调带 ERR_SERVER_NOT_RUNNING
      // 仍会触发；这里把错误当「已关闭」，不让它变成卸载期的 reject。
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      server.off("error", onError);
    };
  }, "@bvbhu/as-one/external-port: standalone gateway server");
}
