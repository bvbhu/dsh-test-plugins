import { createServer, type Server, type ServerResponse } from "node:http";
import z from "@deepseek-ai/schemastery";
import { buildGatewayRoutes } from "./routes.js";
import type { AsOneHttpRequest } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";
import type { Context } from "cordis";

export const name = "@bvbhu/as-one/external-port";

// 用户 m01374 定案：external-port 只保留独立固定端口，不再把 /v1/* 挂到宿主 webServer。
// 端口/主机是可调值，必须能在 cordis.yml 里改到（2026-11-29 改为 Config schema），
// 所以放在本行的 schemastery Config 中，由 Loader 校验并填默认值。
// Config 在插件加载期读一次；改端口需要重载本插件才会重新 listen。
export const Config = z.object({
  port: z.number().min(1).max(65535).default(4000),
  host: z.string().default("127.0.0.1"),
});

export interface ExternalPortConfig {
  port: number;
  host: string;
}

// inject 只留 asOneCore：本行自起 node:http，不依赖宿主 webServer。
export const inject: string[] = ["asOneCore"];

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

export function apply(
  ctx: Context,
  config: ExternalPortConfig = { port: 4000, host: "127.0.0.1" },
): void {
  const core = (ctx as unknown as { get(name: string): unknown }).get(
    "asOneCore",
  ) as AsOneCoreService | undefined;
  if (!core) {
    ctx.logger?.warn?.(
      "[as-one] core service unavailable, external port row skipped",
    );
    return;
  }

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
          `[as-one] gateway port ${config.port} already in use (EADDRINUSE); external API unavailable. Change "port" in this row's config and reload the plugin.`,
        );
      } else {
        ctx.logger?.error?.("[as-one] gateway server error:", err);
      }
    };
    server.on("error", onError);
    server.listen(config.port, config.host, () => {
      const address = server.address();
      const bound = typeof address === "object" && address ? address.port : config.port;
      ctx.logger?.info?.(`[as-one] external gateway listening on ${config.host}:${bound}`);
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
