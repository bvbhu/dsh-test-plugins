/**
 * trae 认证失效 → `onTraeAuthExpired` 网关钩子的测试(2026-12-06 用户定案)。
 *
 * 覆盖两件判据:
 *   1. 首块前拿到 **auth 失败** → 通知一次(装配层据此后台续期);
 *   2. **风控码 4015 / 4019 不通知** —— 那两条刷新凭据无效,只会加重风控。
 *
 * ⚠️ 风控码的**位置**:trae 连接器在 HTTP 401/403 时只给一句「认证失败」,
 * 码在**上游 body** 里(`raw.text`),不在 `detail` 里 —— 所以第二个用例必须用
 * `{"code":4015,...}` 这种 body,只看 detail 的实现会漏判并通过不了。
 *
 * 全程用注入的假 fetch,不发真实网络(AGENTS.md 测试纪律);端点 base_url 写
 * `http://127.0.0.1:9`(不可达端口)兜底。
 */

import { describe, expect, it, vi } from "vitest";
import {
  UpstreamError,
  UpstreamErrorKind,
  type UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";
import { isTraeRiskControl } from "./gateway-upstream-errors.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import {
  CredentialVault,
  MemoryCredentialBackend,
} from "@as-one/core/src/config/credentials.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";

/** 不可达端口 —— 断言「没发真实网络」的兜底地址。 */
const DEAD_HOST = "http://127.0.0.1:9";

/** 带一条 trae 凭据的库(网关 preparePeer 会从它读 secret / raw)。 */
function traeVault(): CredentialVault {
  return new CredentialVault(
    new MemoryCredentialBackend([
      {
        provider: "trae",
        username: "bvbhu",
        secret: "old-token",
        refresh_secret: "old-refresh",
        expires_at: 1_800_000_000,
        raw_json: JSON.stringify({ edition: "cn", uid: "u-1", host: DEAD_HOST }),
      },
    ]),
  );
}

const TRAE_ENDPOINT = {
  provider: "trae",
  model: "trae-model",
  credential_key: ["trae", "bvbhu"],
  protocol: "trae",
  base_url: DEAD_HOST,
  concurrency: 4,
  supports_vision: false,
};

/** 假调度仓库:chain() 直接返回给定行(绕过档位/额度逻辑,同 empty 那份测试)。 */
function makeRuntime(rows: unknown[], onTraeAuthExpired?: (username: string) => void) {
  const scheduler = new Scheduler({
    getSetting: () => null,
    setSetting: () => {},
    logicalModelRow: () => null,
    membersOf: () => [],
    endpointChain: () => rows as never,
    directChain: () => [],
    quotas: () => ({}),
    settings: () => ({}),
    ttftHistoryOf: () => new Map(),
  });
  const router = new Router(new InMemoryRouterDeps(), {
    clock: { wallNow: () => 0, monoNow: () => 0 },
    rng: seededRandom(1),
  });
  const runtime: UpstreamRuntime = {
    scheduler,
    router,
    vault: traeVault(),
    registry: {} as UpstreamRuntime["registry"],
    ...(onTraeAuthExpired ? { onTraeAuthExpired } : {}),
  };
  return { runtime };
}

/** 上游 401 应答(可选 body,用来带风控码)。 */
function unauthorized(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 401,
    headers: { "content-type": "application/json" },
  });
}

const STREAM_REQ: UpstreamRequest = {
  messages: [{ role: "user", content: "hi" }],
  model: "logical-model",
  stream: true,
};

const COMPLETE_REQ: UpstreamRequest = { ...STREAM_REQ, stream: false };

/** 把一条流抽干(错误在第一次 next() 前后抛出)。 */
async function drain(gen: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of gen) {
    /* 丢弃 */
  }
}

describe("trae 401 → onTraeAuthExpired(2026-12-06)", () => {
  it("stream():首块前 401 → 钩子被调用一次,账号名 = 凭据行的 username", async () => {
    const hook = vi.fn();
    const { runtime } = makeRuntime([{ endpoint: TRAE_ENDPOINT }], hook);
    const fetchMock = vi.fn(async () => unauthorized({ error: { message: "unauthorized" } }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const gen = buildResolveUpstream(runtime)("logical-model")!.stream(STREAM_REQ);
      await expect(drain(gen)).rejects.toMatchObject({ kind: UpstreamErrorKind.Auth });
      // 证明真的走到了「上游回了 401」这条路径(而不是本地就去掉了请求)。
      expect(fetchMock).toHaveBeenCalled();
      expect(hook).toHaveBeenCalledTimes(1);
      expect(hook).toHaveBeenCalledWith("bvbhu");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("complete():首块前 401 → 钩子同样被调用(与 stream() 同口径)", async () => {
    const hook = vi.fn();
    const { runtime } = makeRuntime([{ endpoint: TRAE_ENDPOINT }], hook);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => unauthorized({ error: { message: "token expired" } })),
    );
    try {
      await expect(
        buildResolveUpstream(runtime)("logical-model")!.complete(COMPLETE_REQ),
      ).rejects.toMatchObject({ kind: UpstreamErrorKind.Auth });
      expect(hook).toHaveBeenCalledTimes(1);
      expect(hook).toHaveBeenCalledWith("bvbhu");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("401 body 带风控码 4015 → **不**触发续期(刷新无效且加重风控)", async () => {
    const hook = vi.fn();
    const { runtime } = makeRuntime([{ endpoint: TRAE_ENDPOINT }], hook);
    const fetchMock = vi.fn(async () =>
      unauthorized({ code: 4015, msg: "风控校验未通过" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const gen = buildResolveUpstream(runtime)("logical-model")!.stream(STREAM_REQ);
      // 仍然是 auth 失败(照常冷却/换档),只是不通知续期。
      await expect(drain(gen)).rejects.toMatchObject({ kind: UpstreamErrorKind.Auth });
      expect(fetchMock).toHaveBeenCalled();
      expect(hook).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("401 body 带风控码 4019 → **不**触发续期", async () => {
    const hook = vi.fn();
    const { runtime } = makeRuntime([{ endpoint: TRAE_ENDPOINT }], hook);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => unauthorized({ code: 4019, msg: "account risk control" })),
    );
    try {
      await expect(
        buildResolveUpstream(runtime)("logical-model")!.complete(COMPLETE_REQ),
      ).rejects.toMatchObject({ kind: UpstreamErrorKind.Auth });
      expect(hook).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("别的 provider 的 auth 失败不触发 trae 钩子(闸门按 provider)", async () => {
    const hook = vi.fn();
    const OTHER = { ...TRAE_ENDPOINT, provider: "sensenova", protocol: "openai" };
    const { runtime } = makeRuntime([{ endpoint: OTHER }], hook);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => unauthorized({ error: { message: "unauthorized" } })),
    );
    try {
      await expect(
        buildResolveUpstream(runtime)("logical-model")!.complete(COMPLETE_REQ),
      ).rejects.toMatchObject({ kind: UpstreamErrorKind.Auth });
      expect(hook).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * 风控码判据本身(2026-12-06 用户定案:4015 / 4019 不刷新、不重放)。
 *
 * 单列一组是因为**判据的位置**容易改错:trae 连接器在 HTTP 401/403 时只给
 * 「认证失败」,码在 `raw.text` 里 —— 只看 `detail` 会漏判。
 */
describe("isTraeRiskControl", () => {
  const authErr = (detail: string, rawText?: string): UpstreamError =>
    new UpstreamError(UpstreamErrorKind.Auth, detail, {
      statusCode: 401,
      ...(rawText === undefined
        ? {}
        : { raw: { text: rawText, status: 401, contentType: "application/json" } }),
    });

  it("detail 里带 4015 / 4019 → true", () => {
    expect(isTraeRiskControl(authErr("账号风控校验未通过(4015)"))).toBe(true);
    expect(isTraeRiskControl(authErr("code=4019, 请稍后重试"))).toBe(true);
  });

  it("码只在上游 body 里(detail 是「认证失败」)→ 仍然判得出来", () => {
    expect(
      isTraeRiskControl(authErr("认证失败", JSON.stringify({ code: 4015, msg: "风控" }))),
    ).toBe(true);
    expect(
      isTraeRiskControl(authErr("认证失败", JSON.stringify({ code: 4019 }))),
    ).toBe(true);
  });

  it("边界:40151 / 140159 / 普通 401 文案都不算", () => {
    expect(isTraeRiskControl(authErr("认证失败"))).toBe(false);
    expect(isTraeRiskControl(authErr("401"))).toBe(false);
    expect(isTraeRiskControl(authErr("40151 不是风控码"))).toBe(false);
    expect(isTraeRiskControl(authErr("认证失败", "{\"code\":140159}"))).toBe(false);
    expect(isTraeRiskControl(authErr("token expired"))).toBe(false);
  });
});