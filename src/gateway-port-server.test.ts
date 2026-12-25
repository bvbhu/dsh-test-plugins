import { describe, expect, it, vi } from "vitest";
import { resetMissingKeyWarning } from "@as-one/core/src/gateway/auth.js";

import {
  DEFAULT_GATEWAY_MODE,
  DEFAULT_GATEWAY_PORT,
  parseGatewayMode,
  readGatewayHost,
  readGatewayMode,
  readGatewayPort,
  startGatewayPortServer,
} from "./gateway-port-server.js";
import type { AsOneCoreService } from "./core-service.js";
import type { AsOneRuntime } from "./setup.js";

interface SettingStore {
  setting: {
    get(key: string): { v: unknown } | undefined;
    set(key: string, value: string): void;
  };
  rows: Map<string, string>;
}

function makeSettingStore(seed: Record<string, string> = {}): SettingStore {
  const rows = new Map<string, string>(Object.entries(seed));
  return {
    rows,
    setting: {
      get(key) {
        const v = rows.get(key);
        return v === undefined ? undefined : { v };
      },
      set(key, value) {
        rows.set(key, value);
      },
    },
  };
}

function makeCore(db: SettingStore): AsOneCoreService {
  const runtime = {
    db,
    keyProvider: { getKey: () => "", onMissingKeyWarning: vi.fn() },
    listModels: vi.fn(async () => [{ id: "free", name: "free" }]),
    resolveUpstream: vi.fn(() => undefined),
    onRequestDone: vi.fn(),
    resolveModelEntry: vi.fn(() => undefined),
    startedAtMs: Date.now(),
    getSetting: () => null,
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

function startServer(db: SettingStore): Promise<{
  baseUrl: string;
  dispose: () => Promise<void>;
  loggerInfo: ReturnType<typeof vi.fn>;
  loggerError: ReturnType<typeof vi.fn>;
}> {
  resetMissingKeyWarning();
  let bound = "";
  const loggerInfo = vi.fn((m: string) => {
    const match = /listening on (\S+):(\d+)/.exec(m);
    if (match) bound = `${match[1]}:${match[2]}`;
  });
  const loggerError = vi.fn();
  const { dispose } = startGatewayPortServer({
    core: makeCore(db),
    logger: { info: loggerInfo, error: loggerError, warn: vi.fn() },
  });
  return (async () => {
    for (let i = 0; i < 50 && bound === ""; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(bound).not.toBe("");
    return { baseUrl: `http://${bound}`, dispose, loggerInfo, loggerError };
  })();
}

describe("gateway row: fixed-port server (合并进网关行)", () => {
  it("端口从 setting 表 gateway.port 读取，缺失时播种默认 4000", () => {
    const store = makeSettingStore();
    expect(readGatewayPort(store)).toBe(DEFAULT_GATEWAY_PORT);
    expect(store.rows.get("gateway.port")).toBe("4000");
  });

  it("端口越界/非整数退回默认值，不覆盖库里已有值", () => {
    expect(readGatewayPort(makeSettingStore({ "gateway.port": "70000" }))).toBe(4000);
    expect(readGatewayPort(makeSettingStore({ "gateway.port": "abc" }))).toBe(4000);
  });

  it("主机从 setting 表 gateway.host 读取，缺失用默认值且不播种", () => {
    const store = makeSettingStore();
    expect(readGatewayHost(store)).toBe("127.0.0.1");
    expect(store.rows.has("gateway.host")).toBe(false);
  });

  it("GET /v1/models 200，未注册路径 404，方法不匹配 405", async () => {
    const store = makeSettingStore({ "gateway.port": "45679", "gateway.host": "127.0.0.1" });
    const { baseUrl, dispose } = await startServer(store);
    try {
      const ok = await fetch(`${baseUrl}/v1/models`);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ object: "list", data: [{ id: "free" }] });

      const nf = await fetch(`${baseUrl}/v9/unknown`);
      expect(nf.status).toBe(404);
      expect(await nf.json()).toEqual({ detail: "Not Found: GET /v9/unknown" });

      const bad = await fetch(`${baseUrl}/v1/models`, { method: "POST", body: "{}" });
      expect(bad.status).toBe(405);
    } finally {
      await dispose();
    }
  });

  it("尾斜杠路径归一化后仍命中路由", async () => {
    const store = makeSettingStore({ "gateway.port": "45680" });
    const { baseUrl, dispose } = await startServer(store);
    try {
      const res = await fetch(`${baseUrl}/v1/models/`);
      expect(res.status).toBe(200);
    } finally {
      await dispose();
    }
  });

  it("gateway.mode 三值解析：缺失/非法回退 all，旧键 0 → external", () => {
    expect(parseGatewayMode("off")).toBe("off");
    expect(parseGatewayMode("external")).toBe("external");
    expect(parseGatewayMode("all")).toBe("all");
    expect(parseGatewayMode(null)).toBe(DEFAULT_GATEWAY_MODE);
    expect(parseGatewayMode("garbage")).toBe("all");
    // 旧键迁移来源
    expect(parseGatewayMode(null, "0")).toBe("external");
    expect(parseGatewayMode(null, "1")).toBe("all");
    // 新键优先于旧键
    expect(parseGatewayMode("off", "1")).toBe("off");
  });

  it("readGatewayMode 从 db 取新键（缺新键按旧键推导）", () => {
    expect(readGatewayMode(makeSettingStore())).toBe("all");
    expect(readGatewayMode(makeSettingStore({ "gateway.dsh_via_port": "0" }))).toBe("external");
    expect(readGatewayMode(makeSettingStore({ "gateway.mode": "off" }))).toBe("off");
  });

  it("gateway.mode=off：不监听端口，disposer 可安全调用", async () => {
    const loggerInfo = vi.fn();
    const loggerError = vi.fn();
    const server = startGatewayPortServer({
      core: makeCore(makeSettingStore({ "gateway.mode": "off", "gateway.port": "45681" })),
      logger: { info: loggerInfo, error: loggerError, warn: vi.fn() },
    });
    expect(server.mode).toBe("off");
    expect(server.port).toBe(45681);
    expect(server.host).toBe("127.0.0.1");
    expect(loggerInfo.mock.calls.some(([m]) => String(m).includes("not started"))).toBe(true);
    await expect(server.dispose()).resolves.toBeUndefined();
    await expect(fetch("http://127.0.0.1:45681/v1/models")).rejects.toThrow();
  });
});
