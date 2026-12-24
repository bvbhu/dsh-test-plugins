/**
 * 控制台 JWT 到期自动续期（2026-12-17 用户报「jwt到期没有更新」）。
 *
 * 根因：JWT 续期只在 `snQuotaFetch` 里发生，而它以前被额度缓存的 5h 冷却闸
 * (`snMaybeFetchQuota` 的两道 gate) 挡住 ⇒ JWT 约 3h 寿命，过期后约 2h 内
 * 不会自动续期。修法：状态轮询先判 JWT 快到期（jwtNeedsRenewal，5 分钟
 * 提前量），是就绕过冷却立即续期；JWT 健康仍守额度冷却。
 *
 * 这组测试走 `getSensenovaStatus` → `snMaybeFetchQuota` 的真实链，用
 * `vi.stubGlobal("fetch")` 假上游计数「有没有触发续期/拉取」，不发真实网络。
 *
 * ⚠️ `snMaybeFetchQuota` 是 fire-and-forget（先 await 读凭据才开始拉），所以
 * 断言前要**等它跑完**：这里用真实时钟 + 轮询等待计数变化，不用 fake timers
 * （fake timers 只推进 setTimeout，flush 不了那串 await）。
 *
 * 模块级缓存（snQuotaCache/snQuotaGate/snQuotaInflight/snQuotaError）用每个用例
 * 独特的 username 隔离（键形如 `sensenova/<username>`）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import { SENSENOVA_LOGIN_STATE } from "@as-one/core/src/config/credentials.js";
import type { PanelContext } from "./context.js";
import { createSensenovaDomain, type SensenovaDomainDeps } from "./sensenova.js";

let db: AsOneDatabase;

/** 造一个 payload 带指定 exp 的标准三段 JWT。 */
function jwtWithExp(exp: number): string {
  const h = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");
  const p = Buffer.from(JSON.stringify({ exp })).toString("base64url");
  return h + "." + p + ".sig";
}

/** 假 vault：单账号，可指定 console_jwt / refresh_token / 密码。 */
function makeCtx(
  username: string,
  raw: Record<string, unknown>,
  hasPassword = true,
  putCalls: { raw: Record<string, unknown>[] } = { raw: [] },
): PanelContext {
  const ref = "sensenova/" + username;
  return {
    db,
    registry: {
      getProvider: () => null,
      listAccounts: () => [{ credentialRef: ref, enabled: true }],
      getAccount: () => ({ credentialRef: ref, enabled: true }),
    },
    vault: {
      list: async () => [{ provider: "sensenova", username: username, key: ref }],
      get: async (_p: string, u: string) =>
        u === username
          ? {
              provider: "sensenova",
              username: u,
              secret: "sk-fake",
              refreshSecret: hasPassword ? "pwd-fake" : null,
              raw: raw,
            }
          : null,
      secret: async (_p: string, u: string) => (u === username ? "sk-fake" : null),
      put: async (row: { provider: string; username: string; raw?: Record<string, unknown> }) => {
        // 记录写入的 raw（续期落库断言用）；其余字段不关心。
        if (row.raw) putCalls.raw.push(row.raw);
      },
    },
    scheduler: { invalidate: () => undefined },
    router: {},
    ledger: { detail: () => [] },
    health: { get: () => ({ cooldownUntil: 0, lastError: null, lastKind: null, updatedAt: 0 }) },
    keyProvider: {},
    gatewayState: { gateway: null, error: null },
    gatewayHost: "127.0.0.1",
    restartGateway: async () => "",
    startedAtMs: Date.now(),
    accountOverlay: new Map<string, boolean>(),
    dataDir: tmpdir(),
    dbPath: ":memory:",
    secretPresence: () => false,
    syncRegistry: () => {},
  } as unknown as PanelContext;
}

function makeDeps(): SensenovaDomainDeps {
  return {
    lastStatsDay: () => null,
    realModelMap: () => new Map(),
    modelViewOf: () => undefined,
    mergedChannelModels: () => [],
    chCatalogCache: new Map(),
    chCatalogGate: new Map(),
    chAwaitCatalog: async () => ({ entries: [], warnings: [] }),
    mergeCatalog: () => 0,
    syncSensenovaPool: async () => {},
  } as unknown as SensenovaDomainDeps;
}

/** 假上游：记录 fetch 调用次数，回一个最简 pool-usage 报文。 */
function stubFetch(calls: { n: number }): void {
  const now = Math.floor(Date.now() / 1000);
  const window5 = { limit: "120000", used: "1000", remaining: "119000", reset_at: String(now + 3600) };
  const window7 = { limit: "1200000", used: "1000", remaining: "1199000", reset_at: String(now + 86400) };
  const pool = {
    plan: { name: "Free" },
    pools: [
      {
        name: "通用池",
        pool_type: "default",
        grant_balance: "0",
        window_5h: window5,
        window_7d: window7,
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls.n += 1;
      return new Response(JSON.stringify(pool), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

/** 等计数达到 atLeast（fire-and-forget 是异步的，轮询等待而非固定 sleep）。 */
async function waitCallsAtLeast(calls: { n: number }, atLeast: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (calls.n >= atLeast) return;
    await delay(10);
  }
}

/**
 * 假上游（可续期版）：`oauth2/token` 回 access+refresh（续期成功），
 * pool-usage 回最简报文。用于「续期成功后 JWT/refresh_token 都落库」的断言。
 */
function stubFetchRenewable(calls: { n: number }): void {
  const now = Math.floor(Date.now() / 1000);
  const pool = {
    plan: { name: "Free" },
    pools: [
      {
        name: "通用池",
        pool_type: "default",
        grant_balance: "0",
        window_5h: { limit: "120000", used: "1000", remaining: "119000", reset_at: String(now + 3600) },
        window_7d: { limit: "1200000", used: "1000", remaining: "1199000", reset_at: String(now + 86400) },
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      calls.n += 1;
      const url = String(input);
      // 续期端点：回 access_token + refresh_token（模拟上游下发新凭证）。
      if (url.includes("/oauth2/token")) {
        return new Response(
          JSON.stringify({ access_token: "new-jwt", refresh_token: "new-rt" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(pool), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

beforeEach(() => {
  db = openDatabase(":memory:");
  // ⚠️ 2026-12-20：冻结语义扩到「连 refresh_token 续期也不打」后，续期/退避
  // 用例测的是**解冻态**行为 —— 显式解冻再断言（默认冻结态会先命中冻结闸）。
  // 「登录冻结闸」那组用例各自显式设 frozen，不受这里影响。
  SENSENOVA_LOGIN_STATE.frozen = false;
});

afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
  SENSENOVA_LOGIN_STATE.frozen = true; // 恢复默认冻结态（长期态）
});

describe("getSensenovaStatus 的 JWT 续期绕过额度冷却", () => {
  it("首次 status 会拉一次（基线）", async () => {
    const username = "renew-baseline";
    const calls = { n: 0 };
    stubFetch(calls);
    const domain = createSensenovaDomain(
      makeCtx(username, { console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) + 7200) }),
      makeDeps(),
    );
    await domain.methods.getSensenovaStatus();
    await waitCallsAtLeast(calls, 1);
    expect(calls.n).toBeGreaterThanOrEqual(1);
  });

  it("JWT 未过期且额度缓存新鲜 -> 第二次 status 不再打上游", async () => {
    const username = "renew-healthy";
    const calls = { n: 0 };
    stubFetch(calls);
    const domain = createSensenovaDomain(
      makeCtx(username, { console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) + 7200) }),
      makeDeps(),
    );
    await domain.methods.getSensenovaStatus();
    await waitCallsAtLeast(calls, 1);
    const afterFirst = calls.n;
    // 稍等让本轮彻底结束（inflight 清空）。
    await delay(200);
    await domain.methods.getSensenovaStatus();
    await delay(300);
    // JWT 健康 + 额度新鲜 ⇒ 守 5h 冷却，不新增请求。
    expect(calls.n).toBe(afterFirst);
  });

  it("JWT 已过期但额度缓存新鲜 -> 第二次 status 仍续期（绕过冷却）", async () => {
    const username = "renew-expired";
    const calls = { n: 0 };
    // 用可续期的假上游（token 端点回新凭证）+ 有 refresh_token：让续期**成功**，
    // 否则续期失败会触发 5 分钟退避，第二轮就被退避挡住（那测的是退避不是绕过冷却）。
    stubFetchRenewable(calls);
    const domain = createSensenovaDomain(
      makeCtx(username, {
        console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) - 10),
        console_refresh_token: "rt-live",
      }),
      makeDeps(),
    );
    await domain.methods.getSensenovaStatus();
    await waitCallsAtLeast(calls, 1);
    // 等第一轮彻底结束（含 token 端点 + pool-usage 两个请求都回来，
    // 否则 inflight 未清，第二轮会被单飞挡住而测不出「绕过冷却」）。
    await delay(400);
    const afterFirst = calls.n;
    await domain.methods.getSensenovaStatus();
    // JWT 已过期 ⇒ 绕过冷却，再拉一次（续期）。
    await waitCallsAtLeast(calls, afterFirst + 1);
    expect(calls.n).toBeGreaterThan(afterFirst);
  });

  it("JWT 在 5 分钟提前量内（快过期但还没过期）→ 续期是 no-op，额度端点守冷却", async () => {
    // 2026-12-24 定案（续期与额度端点解耦）：快到期但**仍有效**的 JWT 无需续期
    // （snRenewConsoleJwt 见未过期直接原样返回，零网络）；额度端点由周期闸决定 ——
    // 首次拉取已写缓存，周期内不再打。旧实现此场景会「绕过冷却」顺带查池，
    // 那正是「1h 内重打上游」的违规形态。
    const username = "renew-soon";
    const calls = { n: 0 };
    stubFetch(calls);
    const domain = createSensenovaDomain(
      makeCtx(username, { console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) + 120) }),
      makeDeps(),
    );
    await domain.methods.getSensenovaStatus();
    await waitCallsAtLeast(calls, 1);
    const afterFirst = calls.n;
    await delay(200);
    await domain.methods.getSensenovaStatus();
    await delay(300);
    expect(calls.n).toBe(afterFirst); // 续期 no-op + 额度守冷却 ⇒ 无新增请求
  });

  it("无 JWT 且无 refresh_token -> 不打上游，但失败原因进 last_error（失败可见）", async () => {
    // ⚠️ snQuotaFetch 的既有口径：无 JWT 且无 refresh_token 时**不打上游**
    //（要用户手动「登录并抓 key」）—— 这里验证的是「绕过冷却确实发生了
    //（进了 snQuotaFetch）」，且失败原因对用户可见（要求 4），而不是伪造一次拉取。
    const username = "renew-no-jwt";
    const calls = { n: 0 };
    stubFetch(calls);
    const domain = createSensenovaDomain(makeCtx(username, {}), makeDeps());
    await domain.methods.getSensenovaStatus();
    // 等 fire-and-forget 的 snQuotaFetch 跑完（它 bail，不打网络）。
    await delay(300);
    expect(calls.n).toBe(0);
    // 再读一次 status：last_error 应带「没有控制台令牌」（而不是静默无错）。
    const status = await domain.methods.getSensenovaStatus();
    const acct = status.accounts.find((a) => a.username === username);
    expect(acct?.last_error).toContain("没有控制台令牌");
  });

  it("续期成功 -> 新 JWT 与 refresh_token 都落库（要求 3）", async () => {
    const username = "renew-store";
    const calls = { n: 0 };
    stubFetchRenewable(calls);
    const puts: { raw: Record<string, unknown>[] } = { raw: [] };
    // JWT 已过期 + 有 refresh_token ⇒ 走 refreshConsoleJwt 免密码续期。
    const domain = createSensenovaDomain(
      makeCtx(username, {
        console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) - 10),
        console_refresh_token: "old-rt",
      }, true, puts),
      makeDeps(),
    );
    await domain.methods.getSensenovaStatus();
    await waitCallsAtLeast(calls, 2); // 续期端点 + pool-usage 各一次
    const wroteJwt = puts.raw.some((r) => typeof r["console_jwt"] === "string");
    const wroteRt = puts.raw.some((r) => typeof r["console_refresh_token"] === "string");
    expect(wroteJwt).toBe(true); // snStoreConsoleJwt
    expect(wroteRt).toBe(true); // snStoreFlowRefreshToken（上游这次给了新 rt）
  });

  it("续期失败（上游拒 refresh_token）-> snQuotaError 有文案、last_error 可见", async () => {
    const username = "renew-fail";
    const calls = { n: 0 };
    // token 端点回 400 ⇒ refreshConsoleJwt 抛错；回落密码重登也失败（无密码）。
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        calls.n += 1;
        const url = String(input);
        if (url.includes("/oauth2/token")) {
          return new Response(JSON.stringify({ error: "invalid_grant" }), {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ plan: { name: "Free" }, pools: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const domain = createSensenovaDomain(
      makeCtx(username, {
        console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) - 10),
        console_refresh_token: "dead-rt",
      }, false), // 无密码：续期失败后连回落重登都没有
      makeDeps(),
    );
    await domain.methods.getSensenovaStatus();
    await delay(300);
    const status = await domain.methods.getSensenovaStatus();
    const acct = status.accounts.find((a) => a.username === username);
    // 失败原因可见（要求 4），不是静默显示旧额度。refresh_token 被拒 + 无密码
    // ⇒ bail 文案如实说「没有可用的续期凭证」。
    expect(acct?.last_error).toContain("没有可用的续期凭证");
  });
});

/**
 * 续期失败退避（2026-12-17 追加，用户报「jwt到期没有更新」的剩余风险 2）。
 *
 * `snSerialized`（锁 + 2s 间隔）只防并发不防高频；续期失败时 JWT 仍过期 ⇒
 * 每轮 status 都命中 `jwtNeedsRenewal`。失败后记 5 分钟退避，期间不发请求。
 */
describe("JWT 续期失败退避（5 分钟）", () => {
  /** 假上游：token 端点一律 400（续期必失败）+ 记录所有 fetch。 */
  function stubFetchFailing(calls: { n: number }): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls.n += 1;
        return new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }),
    );
  }

  it("失败一次 -> 5 分钟窗口内再来 N 次 status 都不再发请求；窗口过后再试一次", async () => {
    const username = "backoff-1";
    const calls = { n: 0 };
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    stubFetchFailing(calls);
    const domain = createSensenovaDomain(
      makeCtx(
        username,
        {
          console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) - 10),
          console_refresh_token: "dead-rt",
        },
        false,
      ),
      makeDeps(),
    );
    try {
      await domain.methods.getSensenovaStatus();
      await vi.advanceTimersByTimeAsync(200);
      const afterFirst = calls.n;
      expect(afterFirst).toBeGreaterThanOrEqual(1); // 第一次真的试了（token 端点被拒）
      // 窗口内：多次 status 都不再发请求。
      for (let i = 0; i < 5; i++) {
        await vi.advanceTimersByTimeAsync(30_000); // 累计 150s < 300s
        await domain.methods.getSensenovaStatus();
      }
      expect(calls.n).toBe(afterFirst);
      // 窗口过后（累计 > 5 分钟）：再试一次。
      await vi.advanceTimersByTimeAsync(240_000); // 累计 390s > 300s
      await domain.methods.getSensenovaStatus();
      await vi.advanceTimersByTimeAsync(200);
      expect(calls.n).toBeGreaterThan(afterFirst);
    } finally {
      vi.useRealTimers();
    }
  });

  it("退避期间 last_error 仍能看到上次失败原因", async () => {
    const username = "backoff-2";
    const calls = { n: 0 };
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    stubFetchFailing(calls);
    const domain = createSensenovaDomain(
      makeCtx(
        username,
        {
          console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) - 10),
          console_refresh_token: "dead-rt",
        },
        false,
      ),
      makeDeps(),
    );
    try {
      await domain.methods.getSensenovaStatus();
      await vi.advanceTimersByTimeAsync(200);
      // 窗口内再轮询：不发请求，但 last_error 仍带上次失败原因。
      await vi.advanceTimersByTimeAsync(30_000);
      const status = await domain.methods.getSensenovaStatus();
      const acct = status.accounts.find((a) => a.username === username);
      expect(acct?.last_error).toContain("没有可用的续期凭证");
    } finally {
      vi.useRealTimers();
    }
  });

  it("续期成功后失败退避被清掉（下一轮 JWT 过期能立即续）", async () => {
    const username = "backoff-clear";
    const calls = { n: 0 };
    // 第一轮：续期失败（token 端点 400）；第二轮：上游恢复（token 端点 200）。
    let tokenOk = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        calls.n += 1;
        const url = String(input);
        if (url.includes("/oauth2/token")) {
          if (!tokenOk) {
            return new Response(JSON.stringify({ error: "invalid_grant" }), {
              status: 400,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ access_token: "new-jwt" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ plan: { name: "Free" }, pools: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const domain = createSensenovaDomain(
      makeCtx(
        username,
        {
          console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) - 10),
          console_refresh_token: "rt-1",
        },
        false,
      ),
      makeDeps(),
    );
    try {
      await domain.methods.getSensenovaStatus();
      await vi.advanceTimersByTimeAsync(200);
      expect(calls.n).toBeGreaterThanOrEqual(1);
      // 窗口过后（>5min），上游恢复 → 续期成功。
      tokenOk = true;
      await vi.advanceTimersByTimeAsync(310_000);
      await domain.methods.getSensenovaStatus();
      await vi.advanceTimersByTimeAsync(200);
      // 成功后再来一轮（JWT 仍过期，因为 vault 是假的没真存新 JWT）：
      // 退避已清 → 会再试一次（证明成功清了退避）。
      const afterRenew = calls.n;
      await vi.advanceTimersByTimeAsync(30_000);
      await domain.methods.getSensenovaStatus();
      await vi.advanceTimersByTimeAsync(200);
      expect(calls.n).toBeGreaterThan(afterRenew);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * 登录冻结闸（2026-12-18 用户定案「至少不再尝试登录」）。
 *
 * 背景：`core/config/credentials.ts` 的 `SENSENOVA_LOGIN_STATE` 注释早就声明
 * 「插件 usageOf 与原生 snQuotaFetch 的回落分支」都不再发起密码登录，但原生
 * 侧三处 `flow.login()` 一直没接线 —— 探针每轮照样打 `/nova/login`，而上游
 * 风控看的正是频率（用户原话「我在网页端也无法登录」）。这组用例钉死：
 * 冻结期间**一个 `/nova/login` 都不许发**。
 */
describe("登录冻结闸:sensenova 原生侧不再打 /nova/login", () => {
  it("冻结中:手动登录入口直接返回失败文案,零上游请求", async () => {
    const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;
    SENSENOVA_LOGIN_STATE.frozen = true;
    const calls = { n: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls.n += 1;
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    try {
      const username = "frozen-login";
      const domain = createSensenovaDomain(makeCtx(username, {}, true), makeDeps());
      const res = await domain.methods.sensenovaLogin("sensenova/" + username, username, "pw-1");
      expect(res.ok).toBe(false);
      expect(res.message).toContain("已冻结");
      // 关键断言:冻结 = 一次上游都不打(不是「打了才失败」)。
      expect(calls.n).toBe(0);
    } finally {
      SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
    }
  });

  it("解冻后:同一入口恢复发起登录(证明闸不是永久死路)", async () => {
    const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;
    SENSENOVA_LOGIN_STATE.frozen = false;
    const calls = { n: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls.n += 1;
        return new Response(JSON.stringify({ code: 500, message: "stub denial" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    try {
      const username = "unfrozen-login";
      const domain = createSensenovaDomain(makeCtx(username, {}, true), makeDeps());
      const res = await domain.methods.sensenovaLogin("sensenova/" + username, username, "pw-1");
      // 解冻后允许真的去打(即使被上游拒),与冻结的「零请求」形成对照。
      expect(calls.n).toBeGreaterThan(0);
      expect(res.ok).toBe(false);
    } finally {
      SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
    }
  });

  it("冻结中:额度探针零上游请求 —— JWT 过期 + 有 refresh_token 也不续期", async () => {
    // 2026-12-20 lead 收窄：refresh 续期同样是「拿新 JWT」的登录尝试。
    // 旧实现 refresh 尝试在冻结闸之前 ⇒ 每轮探针仍打一次注定失败的 token 端点。
    const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;
    SENSENOVA_LOGIN_STATE.frozen = true;
    const calls = { n: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls.n += 1;
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    try {
      const username = "frozen-probe";
      const domain = createSensenovaDomain(
        makeCtx(username, {
          console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) - 10),
          console_refresh_token: "rt-live",
        }),
        makeDeps(),
      );
      await domain.methods.getSensenovaStatus();
      await delay(300); // 等 fire-and-forget 的 snQuotaFetch 跑完
      // 关键断言:冻结 = token 端点与 /nova/login 一次都不发。
      expect(calls.n).toBe(0);
      const status = await domain.methods.getSensenovaStatus();
      const acct = status.accounts.find((a) => a.username === username);
      expect(acct?.last_error).toContain("登录已冻结");
      expect(acct?.last_error).toContain("风控");
    } finally {
      SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
    }
  });

  it("冻结中:手动重抓 key(snAuthFlow)被闸住,零上游请求", async () => {
    // snRepairKey → snAuthFlow：拿 JWT 管 key 的自愈链，冻结期间整体不发请求。
    const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;
    SENSENOVA_LOGIN_STATE.frozen = true;
    const calls = { n: 0 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls.n += 1;
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    try {
      const username = "frozen-repair";
      // 覆盖 vault.get：secret 置空 —— snRepairKey 会先探现存 key（那不是登录
      // 尝试，但会打一次 /v1/models），没 secret 才直接走到 snAuthFlow 的冻结闸。
      const baseCtx = makeCtx(username, {}, true);
      const vault = baseCtx.vault as unknown as Record<string, unknown>;
      vault.get = async (_p: string, u: string) =>
        u === username
          ? { provider: "sensenova", username: u, secret: null, refreshSecret: "pwd-fake", raw: {} }
          : null;
      const domain = createSensenovaDomain(baseCtx, makeDeps());
      const res = await domain.methods.sensenovaRefetchKey("sensenova/" + username);
      expect(res.ok).toBe(false);
      expect(res.message).toContain("登录已冻结");
      expect(calls.n).toBe(0);
    } finally {
      SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
    }
  });

  it("冻结中但 JWT 仍有效 -> 照常直读 pool-usage(冻结只拦登录尝试)", async () => {
    // lead 确认过的口径:探针用**有效 JWT** 读 pool-usage 不打登录接口,可以保留。
    const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;
    SENSENOVA_LOGIN_STATE.frozen = true;
    const calls = { n: 0 };
    stubFetch(calls);
    try {
      const username = "frozen-valid-jwt";
      const domain = createSensenovaDomain(
        makeCtx(username, { console_jwt: jwtWithExp(Math.floor(Date.now() / 1000) + 7200) }),
        makeDeps(),
      );
      await domain.methods.getSensenovaStatus();
      await waitCallsAtLeast(calls, 1);
      expect(calls.n).toBeGreaterThanOrEqual(1); // pool-usage 照读
      const status = await domain.methods.getSensenovaStatus();
      const acct = status.accounts.find((a) => a.username === username);
      expect(acct?.last_error).toBeNull();
    } finally {
      SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
    }
  });
});
