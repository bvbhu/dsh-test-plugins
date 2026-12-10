/**
 * core/net/http.ts 连接复用测试(任务卡 T)。
 *
 * 用本地 http 服务统计 `connection` 事件数:
 *  - keep-alive(默认 Agent)连续两次请求 → 复用同一 socket,连接数 ≤ 1;
 *  - 强制 `Connection: close` 同一套两次请求 → 每次新连接,连接数 ≥ 2(证明计数器有效)。
 *
 * 零真实外网:只连 127.0.0.1 上的临时服务。
 */
import { createServer, type Server } from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import { httpFetch, keepAliveDispatcher } from "./http.js";

const servers: Server[] = [];

/** 起一个只回空 200 的本地服务,返回 base URL 与连接计数闭包。 */
async function startServer(): Promise<{ url: string; connections: () => number }> {
  let count = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
  });
  server.on("connection", () => {
    count += 1;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  servers.push(server);
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  return { url: `http://127.0.0.1:${port}/`, connections: () => count };
}

afterAll(async () => {
  await keepAliveDispatcher().close();
  await Promise.all(
    servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
});

describe("core/net/http.ts 连接复用", () => {
  it("keep-alive:连续两次 httpFetch 复用同一 socket(连接数 ≤ 1)", async () => {
    const { url, connections } = await startServer();
    const r1 = await httpFetch(url);
    expect(r1.status).toBe(200);
    await r1.text();
    // ⚠️ 两次请求之间留一点点间隔,模拟真实步间隔(10~30s):undici 在「读完
    // 响应体后**立刻**发下一次」时,空闲登记有时间竞态,偶发开第二条连接;
    // 真实使用中步间隔远大于此,稳定复用一条。
    await new Promise((resolve) => setTimeout(resolve, 50));
    const r2 = await httpFetch(url);
    expect(r2.status).toBe(200);
    await r2.text();
    // 同一 host + keep-alive Agent → 第二次复用了第一次的 socket。
    expect(connections()).toBeLessThanOrEqual(1);
  });

  it("对照组:强制 Connection: close 时连接数 ≥ 2(证明计数器与复用都可观测)", async () => {
    const { url, connections } = await startServer();
    const r1 = await httpFetch(url, { headers: { connection: "close" } });
    await r1.text();
    const r2 = await httpFetch(url, { headers: { connection: "close" } });
    await r2.text();
    expect(connections()).toBeGreaterThanOrEqual(2);
  });
});
