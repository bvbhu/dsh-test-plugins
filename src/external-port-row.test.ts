import { describe, expect, it, vi } from "vitest";
import type { Context } from "cordis";
import { resetMissingKeyWarning } from "@as-one/core/src/gateway/auth.js";

import { apply, Config, inject, name } from "./external-port-row.js";
import type { AsOneCoreService } from "./core-service.js";
import type { AsOneRuntime } from "./setup.js";

type Disposer = () => void | Promise<void>;

interface FakeCtx {
  get(key: string): unknown;
  logger: {
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    info: (...args: unknown[]) => void;
  };
  effects: { dispose: Disposer; label?: string }[];
  effect(dispose: Disposer, label?: string): void;
}

function makeCtx(core: AsOneCoreService | undefined): FakeCtx {
  const effects: FakeCtx["effects"] = [];
  return {
    get: (key) => (key === "asOneCore" ? core : undefined),
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    effects,
    effect(setup, label) {
      // cordis 的 effect(setup) 会立即执行 setup，把它的返回值当作 disposer。
      const result = setup() as Disposer | Promise<Disposer | void> | void;
      const dispose: Disposer =
        typeof result === "function"
          ? result
          : typeof (result as Promise<Disposer | void>)?.then === "function"
            ? async () => {
                const inner = await (result as Promise<Disposer | void>);
                if (typeof inner === "function") await inner();
              }
            : () => undefined;
      effects.push({ dispose, label });
    },
  };
}

/**
 * 只填 `/v1/models` 与装配期真正会用到的字段；其余用最小桩补齐，避免把
 * `setup.ts` 整套数据库装配拖进单测。鉴权走 `requireKey`：未配 key 放行。
 */
function makeCore(): AsOneCoreService {
  const runtime = {
    keyProvider: {
      getKey: () => "",
      onMissingKeyWarning: vi.fn(),
    },
    listModels: vi.fn(async () => [{ id: "free", name: "free" }]),
    resolveUpstream: vi.fn(() => undefined),
    onRequestDone: vi.fn(),
    resolveModelEntry: vi.fn(() => undefined),
    startedAtMs: Date.now(),
  } as unknown as AsOneRuntime;
  return {
    runtime,
    subagentSessions: new Set<string>(),
    warmup: {
      wait: vi.fn(async () => ({ ok: true, timedOut: false, elapsedMs: 0, error: null, reason: "startup" as const })),
      settled: vi.fn(() => true),
      outcome: vi.fn(() => null),
    },
  };
}

/** 起真实 node:http server（port 0 由 OS 分配），从启动日志里取实际端口。 */
async function startRow(): Promise<{
  baseUrl: string;
  dispose: Disposer;
  ctx: FakeCtx;
}> {
  resetMissingKeyWarning();
  const ctx = makeCtx(makeCore());
  let boundPort = 0;
  ctx.logger.info = (...args: unknown[]) => {
    const m = /listening on 127\.0\.0\.1:(\d+)/.exec(String(args[0] ?? ""));
    if (m) boundPort = Number(m[1]);
  };
  apply(ctx as unknown as Context, { port: 0, host: "127.0.0.1" });
  const effect = ctx.effects[0];
  expect(effect).toBeDefined();
  // 等 listening 回调把端口写进 boundPort。
  for (let i = 0; i < 50 && boundPort === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(boundPort).toBeGreaterThan(0);
  return { baseUrl: `http://127.0.0.1:${boundPort}`, dispose: effect!.dispose, ctx };
}

describe("external-port row: standalone gateway", () => {
  it("只依赖 asOneCore，不再挂宿主 webServer", () => {
    expect(inject).toEqual(["asOneCore"]);
    expect(name).toBe("@bvbhu/as-one/external-port");
  });

  it("Config 默认端口 4000、主机 127.0.0.1，端口范围 1..65535", () => {
    type Standard = { validate(input: unknown): { value?: unknown; issues?: unknown[] } };
    const schema = Config as unknown as { "~standard": Standard };
    const ok = schema["~standard"].validate({});
    expect((ok as { value?: unknown }).value).toMatchObject({ port: 4000, host: "127.0.0.1" });
    const bad = schema["~standard"].validate({ port: 70000 });
    expect((bad as { issues?: unknown[] }).issues?.length).toBeGreaterThan(0);
  });

  it("GET /v1/models 未配 key 返回 200 与模型列表", async () => {
    const { baseUrl, dispose } = await startRow();
    try {
      const res = await fetch(`${baseUrl}/v1/models`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ object: "list", data: [{ id: "free" }] });
    } finally {
      await dispose();
    }
  });

  it("未注册路径返回与 core 同形状的 404", async () => {
    const { baseUrl, dispose } = await startRow();
    try {
      const res = await fetch(`${baseUrl}/v9/unknown`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ detail: "Not Found: GET /v9/unknown" });
    } finally {
      await dispose();
    }
  });

  it("尾斜杠路径归一化后仍命中路由", async () => {
    const { baseUrl, dispose } = await startRow();
    try {
      const res = await fetch(`${baseUrl}/v1/models/`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ object: "list" });
    } finally {
      await dispose();
    }
  });

  it("方法不匹配由 handler 写 405，外层不重复鉴权", async () => {
    const { baseUrl, dispose } = await startRow();
    try {
      const res = await fetch(`${baseUrl}/v1/models`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(res.status).toBe(405);
      expect(await res.json()).toEqual({ detail: "Method Not Allowed: POST GET" });
    } finally {
      await dispose();
    }
  });
});
