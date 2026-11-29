import { describe, expect, it, vi } from "vitest";
import type { Context } from "cordis";
import { resetMissingKeyWarning } from "@as-one/core/src/gateway/auth.js";

import { apply, inject, name, readGatewayHost, readGatewayPort } from "./external-port-row.js";
import type { AsOneCoreService } from "./core-service.js";
import type { AsOneRuntime } from "./setup.js";

type Disposer = () => void | Promise<void>;

/** 测试里的轻量 setting 访问器，形状与 db.setting 对齐。 */
interface SettingStore {
  setting: {
    get(key: string): { v: unknown } | undefined;
    set(key: string, value: string): void;
  };
  rows: Map<string, string>;
}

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

/** setting 表的进程内假实现：Map 存键值，够覆盖本行读写路径。 */
function makeSettingStore(seed: Record<string, string> = {}): SettingStore & {
  rows: Map<string, string>;
} {
  const rows = new Map<string, string>(Object.entries(seed));
  return {
    rows,
    setting: {
      get(key: string) {
        const v = rows.get(key);
        return v === undefined ? undefined : { v };
      },
      set(key: string, value: string) {
        rows.set(key, value);
      },
    },
  };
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
function makeCore(db: SettingStore): AsOneCoreService {
  const runtime = {
    db,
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

/** 起真实 node:http server（端口取自 setting），从启动日志里取实际端口。 */
async function startRow(db: SettingStore): Promise<{
  baseUrl: string;
  dispose: Disposer;
  ctx: FakeCtx;
}> {
  resetMissingKeyWarning();
  const ctx = makeCtx(makeCore(db));
  let bound = "";
  ctx.logger.info = (...args: unknown[]) => {
    const m = /listening on (\S+):(\d+)/.exec(String(args[0] ?? ""));
    if (m) bound = `${m[1]}:${m[2]}`;
  };
  apply(ctx as unknown as Context);
  const effect = ctx.effects[0];
  expect(effect).toBeDefined();
  // 等 listening 回调把 host:port 写进 bound。
  for (let i = 0; i < 50 && bound === ""; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(bound).not.toBe("");
  return { baseUrl: `http://${bound}`, dispose: effect!.dispose, ctx };
}

describe("external-port row: standalone gateway", () => {
  it("只依赖 asOneCore，不再挂宿主 webServer", () => {
    expect(inject).toEqual(["asOneCore"]);
    expect(name).toBe("@bvbhu/as-one/external-port");
  });

  it("端口从 setting 表 gateway.port 读取，缺失时播种默认 4000", () => {
    const store = makeSettingStore();
    expect(readGatewayPort(store)).toBe(4000);
    expect(store.rows.get("gateway.port")).toBe("4000");
  });

  it("端口越界/非整数退回默认值，不覆盖库里已有值", () => {
    const store = makeSettingStore({ "gateway.port": "70000" });
    expect(readGatewayPort(store)).toBe(4000);
    expect(store.rows.get("gateway.port")).toBe("70000");
    const store2 = makeSettingStore({ "gateway.port": "abc" });
    expect(readGatewayPort(store2)).toBe(4000);
    expect(store2.rows.get("gateway.port")).toBe("abc");
  });

  it("主机从 setting 表 gateway.host 读取，缺失用默认值且不播种", () => {
    const store = makeSettingStore();
    expect(readGatewayHost(store)).toBe("127.0.0.1");
    expect(store.rows.has("gateway.host")).toBe(false);
    expect(readGatewayHost(makeSettingStore({ "gateway.host": "  " }))).toBe("127.0.0.1");
    expect(readGatewayHost(makeSettingStore({ "gateway.host": "localhost" }))).toBe("localhost");
  });

  it("起 server 时端口/主机取自 setting（45678），GET /v1/models 200", async () => {
    const store = makeSettingStore({ "gateway.port": "45678", "gateway.host": "127.0.0.1" });
    const { baseUrl, dispose } = await startRow(store);
    try {
      const res = await fetch(`${baseUrl}/v1/models`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ object: "list", data: [{ id: "free" }] });
    } finally {
      await dispose();
    }
  });

  it("未注册路径返回与 core 同形状的 404", async () => {
    const store = makeSettingStore({ "gateway.port": "45678" });
    const { baseUrl, dispose } = await startRow(store);
    try {
      const res = await fetch(`${baseUrl}/v9/unknown`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ detail: "Not Found: GET /v9/unknown" });
    } finally {
      await dispose();
    }
  });

  it("尾斜杠路径归一化后仍命中路由", async () => {
    const store = makeSettingStore({ "gateway.port": "45678" });
    const { baseUrl, dispose } = await startRow(store);
    try {
      const res = await fetch(`${baseUrl}/v1/models/`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ object: "list" });
    } finally {
      await dispose();
    }
  });

  it("方法不匹配由 handler 写 405，外层不重复鉴权", async () => {
    const store = makeSettingStore({ "gateway.port": "45678" });
    const { baseUrl, dispose } = await startRow(store);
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
