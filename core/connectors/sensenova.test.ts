/**
 * SenseNova 连接器测试 —— OAuth2 + PKCE + JWE。
 *
 * 禁止真实网络/真实子进程。
 */

import { describe, it, expect } from "vitest";
import { createDecipheriv, generateKeyPairSync, privateDecrypt } from "node:crypto";
import {
  SensenovaAdapter,
  SensenovaAuthFlow,
  holdDelaySeconds,
  pkce,
  encrypt_password_jwe,
  classify_rate_limit,
  billable_tokens,
  sensenova_username,
  ATTR_ENTITLEMENT,
  schedule_expiry_of,
  ATTR_RPM,
  ATTR_SHARED,
  ATTR_UNKNOWN,
  POOL_SATURATED,
  POOL_EXHAUSTED,
  isTransientInvalidParameter,
  MAX_TRANSIENT_400_RETRIES,
  CLIENT_ID,
  REDIRECT_URI,
  SCOPE,
  JWKS_KID,
  jwt_expiry_epoch_s,
  parse_pool_usage,
  FLASH_LITE_MODEL_RE,
  isFlashLiteModel,
  modelPoolOf,
  poolWindowsAvailable,
  POOL_USAGE_URL,
  APIKEYS_URL,
} from "./sensenova.js";
import { UpstreamError } from "./types.js";
import { SensenovaAccountRuntime } from "./sensenova.js";

/** 造一个能过 jwt_expiry_epoch_s 的假三段 JWT(exp 可注入)。 */
function fakeJwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64(payload)}.sig`;
}

/** pool-usage 报文样例(实测形状)。 */
function samplePoolUsage(): Record<string, unknown> {
  return {
    plan: { id: "free", name: "Free Plan", type: "PLATFORM_FREE" },
    pools: [
      {
        id: "p1",
        name: "通用积分池",
        pool_type: "default",
        model_ids: ["nova-lite"],
        window_5h: {
          limit: "200000",
          used: "98000",
          remaining: "102000",
          reset_at: "1790000000",
        },
        window_7d: {
          limit: "1000000",
          used: "600000",
          remaining: "400000",
          reset_at: "1790000000",
        },
        grant_balance: "2062.5432",
        nearest_grant_expiry: "1793973600",
        nearest_grant_expiring_balance: "0.53",
      },
      {
        name: "Flash-Lite积分池",
        pool_type: "dedicated",
        grant_balance: "0",
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// 用户名归一
// ---------------------------------------------------------------------------

describe("sensenova_username", () => {
  it("sensenova-xxx → xxx", () => {
    expect(sensenova_username("sensenova-test")).toBe("test");
  });

  it("无前缀保持不变", () => {
    expect(sensenova_username("test")).toBe("test");
  });
});

// ---------------------------------------------------------------------------
// PKCE
// ---------------------------------------------------------------------------

describe("pkce", () => {
  it("生成 verifier 和 challenge", () => {
    const { verifier, challenge } = pkce();
    expect(verifier).toBeDefined();
    expect(challenge).toBeDefined();
    expect(verifier).not.toBe(challenge);
  });

  it("verifier 和 challenge 不同", () => {
    const { verifier, challenge } = pkce();
    expect(verifier).not.toBe(challenge);
  });

  it("两次生成不同", () => {
    const p1 = pkce();
    const p2 = pkce();
    expect(p1.verifier).not.toBe(p2.verifier);
    expect(p1.challenge).not.toBe(p2.challenge);
  });
});

// ---------------------------------------------------------------------------
// JWE 加密
// ---------------------------------------------------------------------------

describe("encrypt_password_jwe", () => {
  // 动态生成有效 RSA 密钥对（避免硬编码无效 n 值）
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = publicKey.export({ format: "jwk" }) as { n: string; e: string };
  const testJwk = { n: jwk.n, e: jwk.e };

  it("生成五段 JWE", () => {
    const jwe = encrypt_password_jwe("password123", testJwk);
    const parts = jwe.split(".");
    expect(parts.length).toBe(5);
  });

  it("五段都非空", () => {
    const jwe = encrypt_password_jwe("password123", testJwk);
    const parts = jwe.split(".");
    for (const part of parts) {
      expect(part.length).toBeGreaterThan(0);
    }
  });

  // 2026-10-22 两个线上坑的回归锁:
  //   ①Node 的 GCM `update()` 返回纯密文、`getAuthTag()` 单独给 tag,
  //     照搬 Python「ciphertext‖tag 再减 16 字节」会把密文切坏;
  //   ②AAD 必须显式 setAAD(protected header),否则服务端 GCM 校验失败,
  //     却报 `InvalidArgument / incorrectUsernameOrPassword`(像密码错)。
  it("密文长度 == 明文长度,tag 恰好 16 字节(不切坏)", () => {
    const password = "password123";
    const parts = encrypt_password_jwe(password, testJwk).split(".");
    const ciphertext = Buffer.from(parts[3], "base64url");
    const tag = Buffer.from(parts[4], "base64url");
    expect(ciphertext.length).toBe(Buffer.byteLength(password, "utf-8"));
    expect(tag.length).toBe(16);
  });

  it("能用私钥解出原密码(AAD=protected header 必须参与认证)", () => {
    const password = "password123";
    const parts = encrypt_password_jwe(password, testJwk).split(".");
    const [protectedB64, encKeyB64, ivB64, ctB64, tagB64] = parts;

    const cek = privateDecrypt(
      { key: privateKey, padding: 4, oaepHash: "sha1" },
      Buffer.from(encKeyB64, "base64url"),
    );
    expect(cek.length).toBe(32);

    const decipher = createDecipheriv(
      "aes-256-gcm",
      cek,
      Buffer.from(ivB64, "base64url"),
    );
    // 不设 AAD 就解不开 —— 这条断言正是线上那个 bug 的形状。
    decipher.setAAD(Buffer.from(protectedB64, "utf-8"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(ctB64, "base64url")),
      decipher.final(),
    ]);
    expect(plain.toString("utf-8")).toBe(password);
  });

  it("不设 AAD 解密必须失败(GCM 认证)", () => {
    const parts = encrypt_password_jwe("password123", testJwk).split(".");
    const [protectedB64, encKeyB64, ivB64, ctB64, tagB64] = parts;
    const cek = privateDecrypt(
      { key: privateKey, padding: 4, oaepHash: "sha1" },
      Buffer.from(encKeyB64, "base64url"),
    );
    const decipher = createDecipheriv(
      "aes-256-gcm",
      cek,
      Buffer.from(ivB64, "base64url"),
    );
    // 只设一个别的 AAD(模拟「AAD 对不上」)
    decipher.setAAD(Buffer.from("wrong-aad", "utf-8"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    expect(() =>
      Buffer.concat([
        decipher.update(Buffer.from(ctB64, "base64url")),
        decipher.final(),
      ]),
    ).toThrow();
    expect(protectedB64.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 429 归因
// ---------------------------------------------------------------------------

describe("classify_rate_limit", () => {
  it("429003 → ATTR_SHARED", () => {
    expect(classify_rate_limit('{"code":429003,"message":"tpm/rpm limit"}')).toBe(ATTR_SHARED);
  });

  it("tpm/rpm limit → ATTR_SHARED", () => {
    expect(classify_rate_limit("tpm/rpm limit exceeded")).toBe(ATTR_SHARED);
  });

  it("code=8 → ATTR_RPM", () => {
    expect(classify_rate_limit('{"code":8,"message":"rpm exhausted"}')).toBe(ATTR_RPM);
  });

  it("rpm exhausted → ATTR_RPM", () => {
    expect(classify_rate_limit("rpm exhausted")).toBe(ATTR_RPM);
  });

  it("未知 → ATTR_UNKNOWN", () => {
    expect(classify_rate_limit("unknown error")).toBe(ATTR_UNKNOWN);
  });

  it("空 → ATTR_UNKNOWN", () => {
    expect(classify_rate_limit("")).toBe(ATTR_UNKNOWN);
  });
});

// ---------------------------------------------------------------------------
// holdDelaySeconds —— 窗口型快节奏递增退避 / 单次硬顶 10s / 瞬时型短间隔
// ---------------------------------------------------------------------------

describe("holdDelaySeconds", () => {
  it("窗口型(ATTR_RPM/ATTR_SHARED)→ 递增退避 5/10s，末位停在 10s（≤ MAX_HOLD_DELAY_S）", () => {
    expect(holdDelaySeconds('{"code":8,"message":"tpm exhausted"}', 100, 0)).toBe(5);
    expect(holdDelaySeconds('{"code":8,"message":"tpm exhausted"}', 100, 1)).toBe(10);
    // 超过表长 → 停在末位 10s（每分钟 ≤6 次，用户 m15681 定案）
    expect(holdDelaySeconds('{"code":8,"message":"tpm exhausted"}', 100, 2)).toBe(10);
    expect(holdDelaySeconds('{"code":8,"message":"tpm exhausted"}', 100, 9)).toBe(10);
    expect(holdDelaySeconds('{"code":8,"message":"rpm exhausted"}', 100, 0)).toBe(5);
    expect(holdDelaySeconds("tpm/rpm limit exceeded", 100, 1)).toBe(10);
    expect(holdDelaySeconds('{"code":429003,"message":"shared"}', 100, 9)).toBe(10);
  });

  it("窗口型但预算不足 → 预算截断(等 `Math.min(退避步长, MAX_HOLD_DELAY_S, waitLeft)`)", () => {
    expect(holdDelaySeconds('{"code":8,"message":"tpm exhausted"}', 3, 0)).toBe(3);
    expect(holdDelaySeconds('{"code":8,"message":"tpm exhausted"}', 0, 0)).toBe(0);
  });

  it("未知归因(非窗口型)→ 短间隔 COOLDOWN_ON_HOLD", () => {
    expect(holdDelaySeconds("unknown error", 100)).toBe(5);
    expect(holdDelaySeconds("", 100)).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// billable_tokens
// ---------------------------------------------------------------------------

describe("billable_tokens", () => {
  it("正常计算", () => {
    const usage = {
      prompt_tokens: 100,
      completion_tokens: 50,
      prompt_tokens_details: { cached_tokens: 20 },
    };
    expect(billable_tokens(usage)).toBe(130); // (100-20) + 50
  });

  it("无缓存", () => {
    const usage = {
      prompt_tokens: 100,
      completion_tokens: 50,
    };
    expect(billable_tokens(usage)).toBe(150);
  });

  it("全部缓存", () => {
    const usage = {
      prompt_tokens: 100,
      completion_tokens: 50,
      prompt_tokens_details: { cached_tokens: 100 },
    };
    expect(billable_tokens(usage)).toBe(50);
  });

  it("空 usage", () => {
    expect(billable_tokens(null)).toBe(0);
    expect(billable_tokens(undefined)).toBe(0);
    expect(billable_tokens({})).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// SenseNova 认证流
// ---------------------------------------------------------------------------

describe("SensenovaAuthFlow", () => {
  it("login 缺少 username 抛错", async () => {
    const flow = new SensenovaAuthFlow();
    await expect(flow.login("account", "", "pass")).rejects.toThrow(UpstreamError);
  });

  it("login 缺少 password 抛错", async () => {
    const flow = new SensenovaAuthFlow();
    await expect(flow.login("account", "user", "")).rejects.toThrow(UpstreamError);
  });

  it("fetch_api_key 无 JWT 抛错", async () => {
    const flow = new SensenovaAuthFlow();
    await expect(flow.fetch_api_key("account")).rejects.toThrow(UpstreamError);
  });

  it("jwtFor 未登录返回 undefined", () => {
    const flow = new SensenovaAuthFlow();
    expect(flow.jwtFor("account")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// SensenovaAdapter
// ---------------------------------------------------------------------------

describe("SensenovaAdapter", () => {
  it("vendorId 是 sensenova", () => {
    const adapter = new SensenovaAdapter();
    expect(adapter.vendorId).toBe("sensenova");
  });

  it("getToken 返回 api_key 作为 accessToken", async () => {
    const adapter = new SensenovaAdapter();
    const token = await adapter.getToken({ apiKey: "my-api-key" });
    expect(token.accessToken).toBe("my-api-key");
  });

  it("getToken 从账号池选择(兼容路径:池非空取首个 enabled)", async () => {
    const adapter = new SensenovaAdapter([
      { username: "user1", api_key: "key1" },
      { username: "user2", api_key: "key2", enabled: false },
    ]);
    const token = await adapter.getToken({});
    expect(token.accessToken).toBe("key1");
  });

  it("runtimeFor 钉死账号(creds.sensenova_account)", () => {
    const adapter = new SensenovaAdapter([
      { username: "a", api_key: "ka" },
      { username: "b", api_key: "kb" },
    ]);
    const rt = adapter.runtimeFor({ sensenova_account: "b" });
    expect(rt.name).toBe("b");
    rt.inflight = 0; // runtimeFor 内部 acquireFor 会 +1,归还
  });

  it("runtimeFor 钉死不存在的账号 → bad_request 且带可用名单", () => {
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }]);
    let err: unknown;
    try {
      adapter.runtimeFor({ sensenova_account: "zzz" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).kind).toBe("bad_request");
    expect((err as UpstreamError).message).toContain("zzz");
    expect((err as UpstreamError).message).toContain("a");
  });

  it("runtimeFor 空池 + creds.apiKey → adhoc 单账号(name 是 key 摘要,绝不明文)", () => {
    const adapter = new SensenovaAdapter([]);
    const rt = adapter.runtimeFor({ apiKey: "secret-key" });
    expect(rt.name).not.toContain("secret");
    expect(rt.name.length).toBe(12);
    rt.inflight = 0;
  });

  it("recordSpendFor 记进滚动窗口(命中缓存不计 tpm)", () => {
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }]);
    adapter.recordSpendFor(
      "a",
      { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 900 }, completion_tokens: 200 },
      120,
    );
    const snap = adapter.runtimeSnapshot("a");
    expect(snap).not.toBeNull();
    const rt = adapter.runtimeFor({ apiKey: "ka" });
    // billable = (1000-900)+200 = 300
    expect(rt.billableInWindow(Date.now())).toBe(300);
    rt.inflight = 0;
  });

  it("setAccounts 同名账号保留运行态(冷却/滚动计数不归零)", () => {
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }]);
    const rt = adapter.runtimeFor({ apiKey: "ka" });
    rt.inflight = 0;
    rt.coolFor(30, "tpm", "m1", Date.now());
    const before = rt.coolingRemaining("m1", Date.now());
    expect(before).toBeGreaterThan(0);
    // 凭据刷新(同一账号,key 换了)之后重灌:运行态必须保留(冷却不归零)。
    // ⚠️ 不在这里断言「选号会拒绝它」—— 冷却按 (账号,模型) 分格只作展示、
    // 不参与选号(用户 m23215:不同模型可以用同一个账号)。这里要验的是
    // 「运行态没被 setAccounts 抹掉」,看快照。
    adapter.setAccounts([{ username: "a", api_key: "ka2" }]);
    const snap = adapter.poolSnapshot()["a"] as Record<string, unknown>;
    expect(snap).toBeDefined();
    const cooling = snap["cooldown_models"] as Array<{ model: string; remaining_s: number }>;
    expect(cooling.some((c) => c.model === "m1" && c.remaining_s > 0)).toBe(true);
    // key 已换:再取运行时必须是新 key(冷却仍在,故用内部运行时读取)。
    const rtNow = (adapter as unknown as { pool: { runtime(n: string): SensenovaAccountRuntime } }).pool.runtime("a");
    expect(rtNow.key).toBe("ka2");
    expect(rtNow.coolingRemaining("m1", Date.now())).toBeGreaterThan(0);
  });

  it("setAccounts 已删除账号从池里摘掉", () => {
    const adapter = new SensenovaAdapter([
      { username: "a", api_key: "ka" },
      { username: "b", api_key: "kb" },
    ]);
    adapter.setAccounts([{ username: "a", api_key: "ka" }]);
    expect(adapter.poolSnapshot()["b"]).toBeUndefined();
  });

  it("runWithAccount:429 时**保持同号同模型继续请求**（用户 2026-11-18 定案）", async () => {
    // 历史脉络：m23215「绝不换号」→ 2026-11-01 改成「429 换号」→
    // 2026-11-18 用户再次定案「同号同模型继续请求」，并明确「同号等待一轮
    // 仍限流不作为错误理由」。所以现在：不论池里有没有别的号，都钉在原号上重试。
    const seen: string[] = [];
    let calls = 0;
    const fetchFn = (async (_url: string, init: RequestInit) => {
      calls += 1;
      seen.push(String((init.headers as Record<string, string>)["Authorization"]));
      if (calls >= 3) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: { message: "rpm exhausted", code: "8" } }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    // 池里有两个号 —— 但**不应该**换到 b。
    const adapter = new SensenovaAdapter(
      [
        { username: "a", api_key: "ka" },
        { username: "b", api_key: "kb" },
      ],
      fetchFn,
    );
    const out = await adapter.runWithAccount(
      "https://x/v1/chat/completions",
      {},
      "m1",
      { apiKey: "ka" },
      undefined,
      0.01,
    );
    expect(out.res.ok).toBe(true);
    expect(calls).toBe(3);
    expect(seen).toEqual(["Bearer ka", "Bearer ka", "Bearer ka"]); // 全程同一个号
  });

  it("窗口型 429:不设轮数上限，signal abort 后交回真实 429（总时长由设置项控制）", async () => {
    // 用户定案 m15681:「重试总时长按设置项请求总超时时间 600(秒),等待时间
    // 最长 10s」。不再设轮数上限 —— 总时长由外层 signal(设置项驱动)唯一
    // 控制;撑满预算 abort 后交回**上游原文**真实 429。
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: "rpm exhausted", code: "8" } }), {
        status: 429,
      });
    }) as unknown as typeof fetch;
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }], fetchFn);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    let err: unknown;
    try {
      await adapter.runWithAccount(
        "https://x/v1/chat/completions",
        {},
        "m1",
        { apiKey: "ka" },
        ac.signal,
        0.01, // 单轮预算 10ms，快速进入等待 → abort 打断
      );
    } catch (e) {
      err = e;
    }
    const e = err as UpstreamError;
    expect(e).toBeInstanceOf(UpstreamError);
    // 用户定案「返回上一次的报错信息」:交回的是**上游原文**(真实 429),
    // 不是我们自己编的「池内已无可换」或一句泛泛的 timeout。
    expect(e.message).toContain("rpm exhausted");
    expect(e.message).not.toContain("池内已无可换");
    expect(e.message).not.toContain("总超时预算耗尽");
    // abort 打断等待:至少重试过一次(证明无轮数上限时仍在继续同号等待)。
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("瞬时型 429:不设轮数上限，signal abort 后交回真实 429", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      // 归因未知(非 ATTR_RPM / ATTR_SHARED)→ 瞬时型,COOLDOWN_ON_HOLD 短间隔。
      return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429,
      });
    }) as unknown as typeof fetch;
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }], fetchFn);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    let err: unknown;
    try {
      await adapter.runWithAccount(
        "https://x/v1/chat/completions",
        {},
        "m1",
        { apiKey: "ka" },
        ac.signal,
        0.01,
      );
    } catch (e) {
      err = e;
    }
    const e = err as UpstreamError;
    expect(e).toBeInstanceOf(UpstreamError);
    expect(e.message).toContain("rate limited");
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("一次真实错误都没拿到时，总预算耗尽报 timeout", async () => {
    // fetch 永不返回（模拟连不上），直到 signal abort。
    const fetchFn = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      })) as unknown as typeof fetch;
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }], fetchFn);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const err = await adapter
      .runWithAccount("https://x/v1/chat/completions", {}, "m1", { apiKey: "ka" }, ac.signal, 0.01)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).kind).toBe("timeout");
    expect((err as UpstreamError).message).toMatch(/总超时预算耗尽/);
  });

  it("非 429 失败直接抛:不重试、不换号", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("{}", { status: 401 });
    }) as unknown as typeof fetch;
    const adapter = new SensenovaAdapter(
      [
        { username: "a", api_key: "ka" },
        { username: "b", api_key: "kb" },
      ],
      fetchFn,
    );
    await expect(
      adapter.runWithAccount("https://x/v1/chat/completions", {}, "m1", { apiKey: "ka" }, undefined, 5),
    ).rejects.toMatchObject({ kind: "auth" });
    expect(calls).toBe(1); // 401 是凭据问题,换号只会掩盖真问题
  });

  it("pickAvailable 单并发互斥:占用的账号不再被选(池空 → 可重试)", () => {
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }]);
    const rt = adapter.runtimeFor({ apiKey: "ka" }); // inflight=1,没归还
    let err: unknown;
    try {
      adapter.runtimeFor({});
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).kind).toBe(POOL_EXHAUSTED);
    // 旧语义「换号无效 → 不可重试」已随换号机制删除:现在只是等占用释放,
    // 报可重试的 429(带 retryAfter)。
    expect((err as UpstreamError).retryable).toBe(true);
    expect((err as UpstreamError).retryAfter).toBe(15);
    rt.inflight = 0; // 归还
  });

  it("新会话选号只挑空闲账号:占用中的 a 被跳过,选中 b(用户 m23215)", () => {
    const adapter = new SensenovaAdapter([
      { username: "a", api_key: "ka" },
      { username: "b", api_key: "kb" },
    ]);
    const busy = adapter.runtimeFor({ apiKey: "ka" }); // a: inflight = 1
    const picked = adapter.runtimeFor({}); // 都没带 → 从池里挑一个空闲号
    expect(picked.name).toBe("b");
    picked.inflight = 0;
    busy.inflight = 0;
  });

  it("账号级冷却中的号不被新会话选中;全池都不可用才算池空", () => {
    const adapter = new SensenovaAdapter([
      { username: "a", api_key: "ka" },
      { username: "b", api_key: "kb" },
    ]);
    const pool = (adapter as unknown as {
      pool: { runtime(n: string): SensenovaAccountRuntime };
    }).pool;
    pool.runtime("a").coolAccountFor(30, "429", Date.now());
    const picked = adapter.runtimeFor({});
    expect(picked.name).toBe("b"); // a 账号级冷却中 → 跳过
    picked.inflight = 0;
    pool.runtime("b").coolAccountFor(30, "429", Date.now());
    let err: unknown;
    try {
      adapter.runtimeFor({});
    } catch (e) {
      err = e;
    }
    expect((err as UpstreamError).kind).toBe(POOL_EXHAUSTED);
    expect((err as UpstreamError).retryable).toBe(true);
  });

  it("冷却按 (账号,模型) 分格:卡在 m1 不影响 m2,且**不**因此判池空", () => {
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }]);
    const rt = adapter.runtimeFor({ apiKey: "ka" });
    rt.inflight = 0;
    rt.coolFor(30, "tpm", "m1", Date.now());
    expect(rt.isCooling("m1", Date.now())).toBe(true);
    expect(rt.isCooling("m2", Date.now())).toBe(false);
    // 选号只看「空闲 + 账号级冷却」,不看模型(不同模型可共用同一个账号)。
    const rt2 = adapter.runtimeFor({});
    expect(rt2.name).toBe("a");
    rt2.inflight = 0;
  });

  it("getToken 账号池为空抛错", async () => {
    const adapter = new SensenovaAdapter([]);
    await expect(adapter.getToken({})).rejects.toThrow(UpstreamError);
  });

  it("decorateRequest 注入 Bearer <_REDACTED>", () => {
    const adapter = new SensenovaAdapter();
    const decorated = adapter.decorateRequest(
      { headers: {} },
      { accessToken: "my-token", expiresAt: Number.POSITIVE_INFINITY },
    );
    expect(decorated.headers["Authorization"]).toBe("Bearer my-token");
  });

  it("classifyError 429 + code=8 → pool_exhausted", () => {
    const adapter = new SensenovaAdapter();
    const err = adapter.classifyError(429, { code: 8 });
    expect(err.kind).toBe(POOL_EXHAUSTED);
  });

  it("classifyError 429 + code=429003 → pool_saturated", () => {
    const adapter = new SensenovaAdapter();
    const err = adapter.classifyError(429, { code: 429003 });
    expect(err.kind).toBe(POOL_SATURATED);
  });

  it("classifyError 401 → auth", () => {
    const adapter = new SensenovaAdapter();
    const err = adapter.classifyError(401, {});
    expect(err.kind).toBe("auth");
  });

  it("classifyError 500 → upstream", () => {
    const adapter = new SensenovaAdapter();
    const err = adapter.classifyError(500, {});
    expect(err.kind).toBe("upstream");
  });
});

// ---------------------------------------------------------------------------
// 控制台 JWT 过期判定
// ---------------------------------------------------------------------------

describe("jwt_expiry_epoch_s", () => {
  it("标准三段 JWT 读 exp(epoch 秒)", () => {
    expect(jwt_expiry_epoch_s(fakeJwt({ exp: 1793973600 }))).toBe(1793973600);
  });

  it("坏 payload(非 JSON) → null", () => {
    const b64 = Buffer.from("not json").toString("base64url");
    expect(jwt_expiry_epoch_s(`a.${b64}.c`)).toBeNull();
  });

  it("缺 exp / 段数不足 / 空串 → null", () => {
    expect(jwt_expiry_epoch_s(fakeJwt({ sub: "x" }))).toBeNull();
    expect(jwt_expiry_epoch_s("only-two-parts")).toBeNull();
    expect(jwt_expiry_epoch_s("")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 积分池解析
// ---------------------------------------------------------------------------

describe("parse_pool_usage", () => {
  it("解析实测报文形状(通用池 + 专属池)", () => {
    const p = parse_pool_usage(samplePoolUsage());
    expect(p.plan_name).toBe("Free Plan");
    expect(p.plan_type).toBe("PLATFORM_FREE");
    expect(p.pools).toHaveLength(2);

    const general = p.pools[0]!;
    expect(general.pool_type).toBe("default");
    expect(general.pool_name).toBe("通用积分池");
    // 窗口字段齐全
    expect(general.w5).toEqual({
      limit: 200000,
      used: 98000,
      remaining: 102000,
      reset_at: 1790000000,
    });
    expect(general.w7!.remaining).toBe(400000);
    // 固定积分 round,在途发放不取整
    expect(general.grant_balance).toBe(2063);
    expect(general.grant_expiry).toBe(1793973600);
    expect(general.grant_expiring_balance).toBe(0.53);

    const dedicated = p.pools[1]!;
    expect(dedicated.pool_type).toBe("dedicated");
    expect(dedicated.grant_balance).toBe(0); // 明确是 0,不是 null
    expect(dedicated.w5).toBeNull();
    expect(dedicated.w7).toBeNull();
    expect(dedicated.grant_expiry).toBeNull();

    // 总余量 = round(2063 + 400000),**只算通用池**;周上限 1000000。
    // 专属池(Flash-Lite积分池)的 grant_balance=0 不进这里 —— 它有模型白名单,
    // 并进来会让「可用余额」既不能随便花、也不等于任何单池余额(用户 2026-11-07 定案)。
    expect(p.grant_total).toBe(2063);
    expect(p.grant_known).toBe(true);
    expect(p.remaining).toBe(402063);
    expect(p.limit).toBe(1000000);
    // 专属池单独计数,供按池展示用。
    expect(p.dedicated_grant_known).toBe(true);
    expect(p.dedicated_grant_total).toBe(0);
  });

  it("pools 为 dict 时取 values", () => {
    const p = parse_pool_usage({ pools: { a: { name: "池A", pool_type: "default" } } });
    expect(p.pools).toHaveLength(1);
    expect(p.pools[0]!.pool_name).toBe("池A");
  });

  it("上游只给 limit/used 时按 max(0, limit-used) 补余量", () => {
    const p = parse_pool_usage({
      pools: [
        {
          name: "池B",
          pool_type: "default",
          window_7d: { limit: "100", used: "60" },
        },
      ],
    });
    expect(p.pools[0]!.w7!.remaining).toBe(40);
    expect(p.remaining).toBe(40);
    expect(p.limit).toBe(100);
  });

  it("窗口缺省时退池级 week_* 字段", () => {
    const p = parse_pool_usage({
      pools: [
        { name: "池C", pool_type: "default", week_limit: "5000", week_balance: "3000" },
      ],
    });
    expect(p.pools[0]!.w5).toBeNull();
    expect(p.pools[0]!.w7).toBeNull();
    expect(p.remaining).toBe(3000);
    expect(p.limit).toBe(5000);
    expect(p.grant_total).toBeNull(); // 没给 grant → null(不是 0)
  });

  it("空报文 → 全空(remaining 也是 null,不是 0)", () => {
    const p = parse_pool_usage(null);
    expect(p.plan_name).toBeNull();
    expect(p.pools).toHaveLength(0);
    expect(p.grant_total).toBeNull();
    expect(p.grant_known).toBe(false);
    expect(p.remaining).toBeNull();
    expect(p.limit).toBeNull();
    // 没有任何专属池 → 专属合计也是 null(不是 0)
    expect(p.dedicated_grant_total).toBeNull();
    expect(p.dedicated_grant_known).toBe(false);
  });

  it("grant_balance 缺 vs 0 不混淆", () => {
    const p = parse_pool_usage({
      pools: [{ name: "池D", pool_type: "default" }],
    });
    expect(p.pools[0]!.grant_balance).toBeNull();
    expect(p.grant_known).toBe(false);
  });

  // -------------------------------------------------------------------
  // 通用池 / 专属池必须分开统计(用户 2026-11-07 定案)
  // -------------------------------------------------------------------

  it("专属池的发放与周窗口都不并入 remaining", () => {
    const p = parse_pool_usage({
      pools: [
        {
          name: "通用积分池",
          pool_type: "default",
          grant_balance: "100",
          window_7d: { limit: "1000", used: "400" },
        },
        {
          // 专属池:有模型白名单,只能跑特定模型 —— 它的额度不能当通用余额花。
          name: "Flash-Lite积分池",
          pool_type: "dedicated",
          grant_balance: "9999",
          window_7d: { limit: "88888", used: "0" },
        },
      ],
    });
    // remaining/limit 只来自通用池:100 + 600,上限 1000。
    expect(p.grant_total).toBe(100);
    expect(p.remaining).toBe(700);
    expect(p.limit).toBe(1000);
    // 专属池单独记账,供按池展示。
    expect(p.dedicated_grant_total).toBe(9999);
    expect(p.dedicated_grant_known).toBe(true);
    // 两个池都还在 pools[] 里逐条可见 —— 不隐藏,只是不合并。
    expect(p.pools).toHaveLength(2);
    expect(p.pools[1]!.grant_balance).toBe(9999);
    expect(p.pools[1]!.w7!.remaining).toBe(88888);
  });

  it("只有专属池时 remaining 为 null(不拿受限额度冒充通用余额)", () => {
    const p = parse_pool_usage({
      pools: [{ name: "Flash-Lite积分池", pool_type: "dedicated", grant_balance: "500" }],
    });
    expect(p.remaining).toBeNull();
    expect(p.grant_total).toBeNull();
    expect(p.grant_known).toBe(false);
    expect(p.dedicated_grant_total).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// 模型 → 生效额度池(用户 2026-12-16 定案:Flash Lite 不受通用积分额度影响)
// ---------------------------------------------------------------------------

/**
 * 平台把额度拆成两个池:通用池(default,所有 Free 模型共用)与 Flash-Lite 专属池
 * (dedicated,只有 Flash-Lite 系列能花)。通用池见底时**不能**拦 Flash-Lite。
 */
describe("FLASH_LITE_MODEL_RE / isFlashLiteModel", () => {
  it("命中上游真实模型 id(裸名与带供应商前缀都要兼容)", () => {
    expect(isFlashLiteModel("sensenova-6.8-flash-lite")).toBe(true);
    expect(isFlashLiteModel("6.8-flash-lite")).toBe(true);
    // 全 id(带路由前缀)也命中 —— 判定只做 test,不做等值比较。
    expect(isFlashLiteModel("sensenova/6.8-flash-lite")).toBe(true);
  });

  it("分隔符变体与大小写都容忍", () => {
    for (const id of [
      "6.8-Flash-Lite",
      "6.8-flash_lite",
      "6.8-flash lite",
      "6.8-FlashLite",
      "flashlite",
      "6.8-flash--lite",
    ]) {
      expect(isFlashLiteModel(id), id).toBe(true);
    }
  });

  it("非 Flash-Lite 模型不命中(不会误伤 flashlight 这类词)", () => {
    for (const id of ["deepseek-v3", "glm-4.5", "nov-6.8-flash", "flashlight-1", "", "  "]) {
      expect(isFlashLiteModel(id), id).toBe(false);
    }
  });

  it("空/未定义 → false(按普通模型处理,不抛)", () => {
    expect(isFlashLiteModel(null)).toBe(false);
    expect(isFlashLiteModel(undefined)).toBe(false);
  });

  it("正则本身是大小写不敏感的,且带 flash+lite 才命中", () => {
    expect(FLASH_LITE_MODEL_RE.flags).toContain("i");
    expect(FLASH_LITE_MODEL_RE.test("FLASH_LITE")).toBe(true);
  });
});

describe("modelPoolOf", () => {
  const general = { pool_type: "default", pool_name: "通用积分池" };
  const dedicated = { pool_type: "dedicated", pool_name: "Flash-Lite专属积分池" };
  const dedicatedOther = { pool_type: "dedicated", pool_name: "某模型专属池" };

  it("普通模型看通用池(哪怕专属池排在前面)", () => {
    expect(modelPoolOf([dedicated, general], "deepseek-v3")).toBe(general);
  });

  it("Flash-Lite 模型看专属池(通用池见底也不管)", () => {
    expect(modelPoolOf([general, dedicated], "sensenova-6.8-flash-lite")).toBe(dedicated);
  });

  it("多个专属池时优先「池名也带 flash lite」的那个", () => {
    expect(modelPoolOf([general, dedicatedOther, dedicated], "6.8-flash-lite")).toBe(dedicated);
    // 池名都不带 flash lite → 退回第一个 dedicated
    expect(modelPoolOf([general, dedicatedOther], "6.8-flash-lite")).toBe(dedicatedOther);
  });

  it("Flash-Lite 但上游没给专属池 → null(不拿通用池冒充)", () => {
    expect(modelPoolOf([general], "6.8-flash-lite")).toBeNull();
  });

  it("普通模型但只有专属池 → null(专属额度不能当通用余额)", () => {
    expect(modelPoolOf([dedicated], "deepseek-v3")).toBeNull();
  });

  it("空数组 / undefined → null", () => {
    expect(modelPoolOf([], "6.8-flash-lite")).toBeNull();
    expect(modelPoolOf(undefined, "deepseek-v3")).toBeNull();
  });
});

describe("poolWindowsAvailable", () => {
  it("两窗口都有余量 → true;任一为 0 → false(窗口是「与」关系)", () => {
    expect(poolWindowsAvailable({ w5_remaining: 120000, w7_remaining: 1200000 })).toBe(true);
    expect(poolWindowsAvailable({ w5_remaining: 0, w7_remaining: 1200000 })).toBe(false);
    expect(poolWindowsAvailable({ w5_remaining: 120000, w7_remaining: 0 })).toBe(false);
  });

  it("单侧有数就用那一侧,不把另一侧当 0", () => {
    expect(poolWindowsAvailable({ w5_remaining: 500, w7_remaining: null })).toBe(true);
    expect(poolWindowsAvailable({ w5_remaining: null, w7_remaining: 0 })).toBe(false);
  });

  it("两侧都没数 / 没有池 → null(未知 ≠ 没额度)", () => {
    expect(poolWindowsAvailable({ w5_remaining: null, w7_remaining: null })).toBeNull();
    expect(poolWindowsAvailable(null)).toBeNull();
  });

  it("脏值(NaN/Infinity)当没数据 → null,不是 false", () => {
    expect(poolWindowsAvailable({ w5_remaining: Number.NaN, w7_remaining: null })).toBeNull();
    expect(poolWindowsAvailable({ w5_remaining: Number.POSITIVE_INFINITY, w7_remaining: null })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// fetch_pool_usage(注入 mock fetchFn,禁真实网络)
// ---------------------------------------------------------------------------

describe("SensenovaAuthFlow.fetch_pool_usage", () => {
  it("无 JWT 抛 UpstreamError(401)", async () => {
    const flow = new SensenovaAuthFlow();
    await expect(flow.fetch_pool_usage("user1")).rejects.toThrow(UpstreamError);
  });

  it("显式传 jwt,响应体原样返回", async () => {
    const body = samplePoolUsage();
    const mockFetch = (async () => ({
      status: 200,
      json: async () => body,
    })) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    const raw = await flow.fetch_pool_usage("user1", "some.jwt");
    expect(raw).toBe(body);
  });

  it("非 2xx 抛 UpstreamError(HTTP 状态透传)", async () => {
    const mockFetch = (async () => ({
      status: 403,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    const err = await flow
      .fetch_pool_usage("user1", "some.jwt")
      .then(() => null, (e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).httpStatus).toBe(403);
  });

  it("请求头带 Bearer + Referer + UA,URL 是 POOL_USAGE_URL", async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const mockFetch = (async (url: unknown, init: unknown) => {
      captured = { url: String(url), init: init as RequestInit };
      return { status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    await flow.fetch_pool_usage("user1", "abc.jwt");
    expect(captured!.url).toBe(POOL_USAGE_URL);
    const headers = captured!.init!.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer abc.jwt");
    expect(headers["Referer"]).toBe("https://platform.sensenova.cn/console");
    expect(String(headers["User-Agent"])).toContain("Chrome");
  });
});

// ---------------------------------------------------------------------------
// API key 自愈链:list / create / delete / ensure(用户 m16204)
// ---------------------------------------------------------------------------

/** 往私有的 jwtCache 里塞一把假 JWT(测试不该真走登录链)。 */
function withJwt(flow: SensenovaAuthFlow, account: string): void {
  const priv = flow as unknown as { jwtCache: Map<string, string> };
  priv.jwtCache.set(sensenova_username(account), "fake.jwt.token");
}

describe("SensenovaAuthFlow API key 自愈链", () => {
  it("list_api_keys:把每一把都交出去(含 id/status/type)", async () => {
    const mockFetch = (async () => ({
      status: 200,
      json: async () => ({
        api_keys: [
          { id: "k1", displayname: "0", api_key: "sk-old", status: "enabled", type: "nova.tokenplan.v1", is_default: true },
          { id: "k2", displayname: "tmp", api_key: "sk-tmp", status: "disabled", type: "" },
        ],
      }),
    })) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    withJwt(flow, "u1");
    const keys = await flow.list_api_keys("u1");
    expect(keys).toHaveLength(2);
    expect(keys[0]!.id).toBe("k1");
    expect(keys[0]!.type).toBe("nova.tokenplan.v1");
    expect(keys[0]!.is_default).toBe(true);
    expect(keys[1]!.status).toBe("disabled");
    expect(keys[1]!.is_default).toBe(false);
  });

  it("create_api_key:字段名必须是 displayname(用 name 会被上游 400)", async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const mockFetch = (async (url: unknown, init: unknown) => {
      captured = { url: String(url), init: init as RequestInit };
      return { status: 200, json: async () => ({ api_key: "sk-new" }) };
    }) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    withJwt(flow, "u1");
    const key = await flow.create_api_key("u1", "as-one-probe");
    expect(key).toBe("sk-new");
    expect(captured!.url).toBe(APIKEYS_URL);
    expect(captured!.init!.method).toBe("POST");
    const body = JSON.parse(String(captured!.init!.body));
    expect(body.displayname).toBe("as-one-probe");
    expect(body.name).toBeUndefined();
  });

  it("create_api_key:非 200 抛 UpstreamError(状态透传)", async () => {
    const mockFetch = (async () => ({
      status: 400,
      text: async () => '{"code":3,"message":"InvalidArgument"}',
    })) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    withJwt(flow, "u1");
    const err = await flow.create_api_key("u1").then(() => null, (e) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).httpStatus).toBe(400);
  });

  it("delete_api_key:按 id 拼路径 + DELETE", async () => {
    let captured: { url: string; init: RequestInit } | null = null;
    const mockFetch = (async (url: unknown, init: unknown) => {
      captured = { url: String(url), init: init as RequestInit };
      return { status: 200, text: async () => "{}" };
    }) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    withJwt(flow, "u1");
    await flow.delete_api_key("u1", "k-abc");
    expect(captured!.url).toBe(`${APIKEYS_URL}/k-abc`);
    expect(captured!.init!.method).toBe("DELETE");
  });

  it("ensure_api_key:已有 enabled → 复用,created=false(优先套餐那把)", async () => {
    const mockFetch = (async () => ({
      status: 200,
      json: async () => ({
        api_keys: [
          { id: "k2", displayname: "tmp", api_key: "sk-tmp", status: "enabled", type: "" },
          { id: "k1", displayname: "0", api_key: "sk-plan", status: "enabled", type: "nova.tokenplan.v1" },
        ],
      }),
    })) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    withJwt(flow, "u1");
    const r = await flow.ensure_api_key("u1");
    expect(r.created).toBe(false);
    expect(r.apiKey).toBe("sk-plan"); // 不是数组第一个,是套餐那把
    expect(r.total).toBe(2);
  });

  it("ensure_api_key:一把都没有 → 新建,created=true", async () => {
    let phase = 0;
    const mockFetch = (async (url: unknown, init: unknown) => {
      const i = init as RequestInit | undefined;
      if (i?.method === "POST") {
        return { status: 200, json: async () => ({ api_key: "sk-fresh" }) };
      }
      phase += 1;
      // 创建前:列表里只有一把已删除的
      return {
        status: 200,
        json: async () =>
          phase === 1
            ? { api_keys: [{ id: "k0", displayname: "gone", api_key: "sk-gone", status: "deleted", type: "" }] }
            : { api_keys: [{ id: "k9", displayname: "as-one", api_key: "sk-fresh", status: "enabled", type: "" }] },
      };
    }) as unknown as typeof fetch;
    const flow = new SensenovaAuthFlow(mockFetch);
    withJwt(flow, "u1");
    const r = await flow.ensure_api_key("u1");
    expect(r.created).toBe(true);
    expect(r.apiKey).toBe("sk-fresh");
  });

  it("无 JWT 时三个入口都抛 UpstreamError(绝不静默成功)", async () => {
    const flow = new SensenovaAuthFlow();
    await expect(flow.list_api_keys("nobody")).rejects.toThrow(UpstreamError);
    await expect(flow.create_api_key("nobody")).rejects.toThrow(UpstreamError);
    await expect(flow.ensure_api_key("nobody")).rejects.toThrow(UpstreamError);
  });
});

describe("classifyError 上游原样(用户 m05267)", () => {
  const ad = new SensenovaAdapter([{ username: "a", api_key: "ka" }]);

  it("429 带上游 body 摘要(双码归因仍生效)", () => {
    const shared = ad.classifyError(429, { code: 429003, message: "inference exceeds tpm/rpm limit" });
    expect(shared.kind).toBe(POOL_SATURATED);
    expect(shared.retryable).toBe(false);
    expect(shared.message).toContain("上游:");
    expect(shared.message).toContain("inference exceeds tpm/rpm limit");

    const rpm = ad.classifyError(429, { code: 8, message: "rpm exhausted" });
    expect(rpm.kind).toBe(POOL_EXHAUSTED);
    expect(rpm.message).toContain("rpm exhausted");
  });

  it("401/400 也带上游原文,不透传凭据片段以外的东西", () => {
    const auth = ad.classifyError(401, { message: "Invalid API key" });
    expect(auth.kind).toBe("auth");
    expect(auth.message).toContain("Invalid API key");

    const bad = ad.classifyError(400, { message: "bad model" });
    expect(bad.kind).toBe("bad_request");
    expect(bad.message).toContain("bad model");
  });

  it("body 为空时退化为纯 kind 文案(不出现空「上游:」)", () => {
    expect(ad.classifyError(500, "").message).toBe("上游错误");
    expect(ad.classifyError(500, null).message).toBe("上游错误");
  });

  // 用户 2026-12-19 定案:「特殊情况允许加自己的字段,如 sensenova」——
  // reset_at 这类附加信息可以有,但上游原文仍必须在 message 里。
  it("额度耗尽(429 + entitlement):原文在 message,reset_at 这类自有字段照加", () => {
    const err = ad.classifyError(
      429,
      { error: { message: "token plan entitlement exhausted", type: "quota_exceeded_error", code: "8" } },
      { "x-as-one-reset-at": "1790000000" },
    );
    expect(err.kind).toBe("quota_exhausted");
    expect(err.message).toContain("token plan entitlement exhausted");
    expect(err.resetAt).toBe(1790000000);
  });
});

describe("isTransientInvalidParameter（2026-11-28 伪 400）", () => {
  it("只认 inference request is invalid + InvalidParameter 的 400", () => {
    expect(
      isTransientInvalidParameter(400, {
        error: {
          message: "inference request is invalid",
          type: "invalid_request_error",
          code: "InvalidParameter",
        },
      }),
    ).toBe(true);
    expect(
      isTransientInvalidParameter(
        400,
        '{"error":{"message":"inference request is invalid","code":"InvalidParameter"}}',
      ),
    ).toBe(true);
    // code:"3" 的同文案另有「坏图」等真错误语义，不能进瞬态重试。
    expect(
      isTransientInvalidParameter(400, {
        error: { message: "inference request is invalid", code: "3" },
      }),
    ).toBe(false);
    expect(isTransientInvalidParameter(400, { error: { message: "bad model" } })).toBe(false);
    expect(isTransientInvalidParameter(429, { error: { code: "InvalidParameter" } })).toBe(false);
  });

  it("runWithAccount: 伪 400 同号有界重试，第 3 次即成功（真实会话场景）", async () => {
    let calls = 0;
    const fetchFn = (async (_url: string, init: RequestInit) => {
      calls += 1;
      if (calls <= 2) {
        return new Response(
          JSON.stringify({
            error: {
              message: "inference request is invalid",
              type: "invalid_request_error",
              code: "InvalidParameter",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const adapter = new SensenovaAdapter(
      [
        { username: "a", api_key: "ka" },
        { username: "b", api_key: "kb" },
      ],
      fetchFn,
    );
    const out = await adapter.runWithAccount(
      "https://x/v1/chat/completions",
      {},
      "deepseek-flash",
      { apiKey: "ka" },
      undefined,
      0.01,
    );
    expect(out.res.ok).toBe(true);
    expect(calls).toBe(3);
  });

  it("runWithAccount: 伪 400 超过上限时交还原始 400，不无限重试", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          error: {
            message: "inference request is invalid",
            type: "invalid_request_error",
            code: "InvalidParameter",
          },
        }),
        { status: 400 },
      );
    }) as unknown as typeof fetch;
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }], fetchFn);
    const err = await adapter
      .runWithAccount("https://x/v1/chat/completions", {}, "m1", { apiKey: "ka" }, undefined, 0.01)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpstreamError);
    expect((err as UpstreamError).kind).toBe("bad_request");
    expect((err as UpstreamError).message).toContain("InvalidParameter");
    expect(calls).toBe(MAX_TRANSIENT_400_RETRIES + 1);
  });

  it("runWithAccount: 普通 400 仍立即抛，不重试", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: "bad model" } }), { status: 400 });
    }) as unknown as typeof fetch;
    const adapter = new SensenovaAdapter([{ username: "a", api_key: "ka" }], fetchFn);
    await expect(
      adapter.runWithAccount("https://x/v1/chat/completions", {}, "m1", { apiKey: "ka" }, undefined, 0.01),
    ).rejects.toMatchObject({ kind: "bad_request" });
    expect(calls).toBe(1);
  });
});

/**
 * 额度耗尽 vs 限流的区分(用户 2026-12-12 定案)。
 *
 * 上游两类报文**同为 HTTP 429 + `code:"8"` + `type:"quota_exceeded_error"`**,
 * 只有 message 能区分,而处置相反:
 * - `resource pool [instance] tpm|rpm exhausted` = **限流** → 同号硬等是对的;
 * - `token plan entitlement exhausted` = **额度耗尽** → 等多久都不会变好,必须换账号。
 *
 * 判错的代价:把额度耗尽当限流,会白等满 `real.wait_budget_s`(默认 600s)。
 */
describe("额度耗尽与限流的区分(2026-12-12)", () => {
  it("token plan entitlement exhausted → ATTR_ENTITLEMENT(不是限流)", () => {
    const body = '{"error":{"message":"token plan entitlement exhausted","type":"quota_exceeded_error","code":"8"}}';
    expect(classify_rate_limit(body)).toBe(ATTR_ENTITLEMENT);
  });

  it("三种真实的限流报文仍归 ATTR_RPM / ATTR_SHARED(不能被额度耗尽判据抢走)", () => {
    // 实测取自 12-11 日志的原文
    expect(
      classify_rate_limit('{"error":{"message":"resource pool instance tpm exhausted","type":"quota_exceeded_error","code":"8"}}'),
    ).toBe(ATTR_RPM);
    expect(
      classify_rate_limit('{"error":{"message":"resource pool instance rpm exhausted","type":"quota_exceeded_error","code":"8"}}'),
    ).toBe(ATTR_RPM);
    expect(
      classify_rate_limit('{"error":{"message":"resource pool tpm exhausted","type":"quota_exceeded_error","code":"8"}}'),
    ).toBe(ATTR_RPM);
    expect(classify_rate_limit('{"code":429003,"message":"tpm/rpm limit"}')).toBe(ATTR_SHARED);
  });

  it("判据只认完整短语:单独出现 entitlement / token plan 都不算额度耗尽", () => {
    // 这条是防误伤 —— 判错会把健康账号踢出轮换。
    expect(classify_rate_limit('{"error":{"message":"entitlement check passed"}}')).not.toBe(ATTR_ENTITLEMENT);
    expect(classify_rate_limit('{"error":{"message":"token plan renewed"}}')).not.toBe(ATTR_ENTITLEMENT);
    expect(classify_rate_limit("")).toBe(ATTR_UNKNOWN);
  });

  it("大小写与空白不影响判定", () => {
    expect(
      classify_rate_limit('{"error":{"message":"Token  Plan  Entitlement  Exhausted"}}'),
    ).toBe(ATTR_ENTITLEMENT);
  });

  it("额度耗尽不进「窗口型退避」:holdDelaySeconds 走瞬时型短间隔", () => {
    // 窗口型(tpm/rpm)按 [5,10]s 递增;额度耗尽不该享受那个节奏 ——
    // 它会在连接器里被直接抛出,根本走不到 sleep。
    const ent = '{"error":{"message":"token plan entitlement exhausted"}}';
    expect(holdDelaySeconds(ent, 600, 0)).toBe(holdDelaySeconds("{}", 600, 0));
    // 而真限流是递增的
    expect(holdDelaySeconds('{"error":{"message":"resource pool instance rpm exhausted"}}', 600, 1)).toBeGreaterThan(
      holdDelaySeconds('{"error":{"message":"resource pool instance rpm exhausted"}}', 600, 0),
    );
  });
});

/**
 * 调度用到期时刻(用户 2026-12-12 定案)。
 *
 * > 按剩余额度(5h 和周额度取较小值)> 0 的账号的 5h 重置/周重置中较近的值。
 *
 * 旧实现恒返回 `Date.now() + 3h`(控制台 JWT 换新时刻),与额度无关 ——
 * 三个 sensenova 账号因此到期值完全并列,due-first 排序退化成配置序。
 */
describe("schedule_expiry_of(调度用到期时刻)", () => {
  const T5 = 1_800_000_000; // 5h 重置点(较近)
  const T7 = 1_800_500_000; // 周重置点(较远)

  it("还有额度 → 取两个重置点里较近的", () => {
    expect(
      schedule_expiry_of({
        w5: { remaining: 100, reset_at: T5 },
        w7: { remaining: 5000, reset_at: T7 },
      }),
    ).toBe(T5);
  });

  it("重置点顺序反过来也取较小的那个", () => {
    expect(
      schedule_expiry_of({
        w5: { remaining: 100, reset_at: T7 },
        w7: { remaining: 5000, reset_at: T5 },
      }),
    ).toBe(T5);
  });

  it("剩余额度取 5h/周 的**较小值**:5h 见底即算没额度(哪怕周还有)", () => {
    // 5h = 0 而周 = 5000 → min = 0 → 没额度 → null(沉底)
    expect(
      schedule_expiry_of({
        w5: { remaining: 0, reset_at: T5 },
        w7: { remaining: 5000, reset_at: T7 },
      }),
    ).toBeNull();
  });

  it("周见底、5h 还有 → 同样算没额度", () => {
    expect(
      schedule_expiry_of({
        w5: { remaining: 100, reset_at: T5 },
        w7: { remaining: 0, reset_at: T7 },
      }),
    ).toBeNull();
  });

  it("负数剩余(上游超额)也算用光", () => {
    expect(
      schedule_expiry_of({
        w5: { remaining: -5, reset_at: T5 },
        w7: { remaining: 100, reset_at: T7 },
      }),
    ).toBeNull();
  });

  it("额度未知(null)→ null,不虚报(沉底而不是置顶)", () => {
    expect(schedule_expiry_of({ w5: null, w7: null })).toBeNull();
    expect(
      schedule_expiry_of({
        w5: { remaining: null, reset_at: T5 },
        w7: { remaining: null, reset_at: T7 },
      }),
    ).toBeNull();
  });

  it("只有一侧有数时用那一侧(不因另一侧缺失而放弃)", () => {
    expect(
      schedule_expiry_of({ w5: { remaining: 100, reset_at: T5 }, w7: null }),
    ).toBe(T5);
    expect(
      schedule_expiry_of({ w5: null, w7: { remaining: 100, reset_at: T7 } }),
    ).toBe(T7);
  });

  it("有额度但没有重置点 → null(没有可用的「较近值」)", () => {
    expect(
      schedule_expiry_of({
        w5: { remaining: 100, reset_at: null },
        w7: { remaining: 100, reset_at: null },
      }),
    ).toBeNull();
  });

  it("一侧没有重置点 → 用另一侧的重置点", () => {
    expect(
      schedule_expiry_of({
        w5: { remaining: 100, reset_at: null },
        w7: { remaining: 100, reset_at: T7 },
      }),
    ).toBe(T7);
  });

  it("绝不返回 0:0 会被 due-first 当成「立刻到期」而置顶", () => {
    const cases = [
      null,
      undefined,
      { w5: null, w7: null },
      { w5: { remaining: 0, reset_at: T5 }, w7: { remaining: 0, reset_at: T7 } },
      { w5: { remaining: 100, reset_at: null }, w7: null },
    ];
    for (const c of cases) expect(schedule_expiry_of(c as never)).not.toBe(0);
  });

  it("reset_at 为 0 视为「没给」(不是「1970 立刻重置」)", () => {
    expect(
      schedule_expiry_of({
        w5: { remaining: 100, reset_at: 0 },
        w7: { remaining: 100, reset_at: T7 },
      }),
    ).toBe(T7);
  });
});

/**
 * 用**生产实测数据**回归(2026-12-12 抓取的三账号窗口值)。
 *
 * 关键发现:三个账号的 `w5_reset_at` 与 `w7_reset_at` **完全相同**
 * (5h 重置 1797083140 / 周重置 1797302740)—— 因为它们是同一租户下的
 * 同套餐账号,窗口边界对齐。所以「取较近重置点」这一步**不会**把三个号
 * 区分开;真正能区分的只有「有没有额度」。
 *
 * 这也说明本条规则的实际作用:它不是「按额度大小排序」(due-first 本来就
 * 不按额度排),而是**把额度用光的号沉底**。在重置点对齐的前提下,
 * 有额度的号全部并列在同一档 —— 这是数据的真实形态,不是排序失效。
 */
describe("schedule_expiry_of(生产实测数据回归)", () => {
  const REAL = [
    { n: "buhhuv", r5: 107702.422976, r7: 837868.431728 },
    { n: "hubhuv", r5: 119268.60768, r7: 1079230.733712 },
    { n: "huvhub", r5: 120000, r7: 1173269.93384 },
  ];
  const T5 = 1797083140; // 三号相同的 5h 重置点
  const T7 = 1797302740; // 三号相同的周重置点

  it("三账号都有额度 → 都取 5h 重置点(较近的那个),与旧值 now+3h 不同", () => {
    for (const a of REAL) {
      expect(
        schedule_expiry_of({
          w5: { remaining: a.r5, reset_at: T5 },
          w7: { remaining: a.r7, reset_at: T7 },
        }),
      ).toBe(T5);
    }
  });

  it("某个号 5h 用光 → 它沉底(null),其余号照常", () => {
    expect(
      schedule_expiry_of({
        w5: { remaining: 0, reset_at: T5 },
        w7: { remaining: 1079230.733712, reset_at: T7 },
      }),
    ).toBeNull();
    // 同批的另一个号仍有额度
    expect(
      schedule_expiry_of({
        w5: { remaining: 119268.60768, reset_at: T5 },
        w7: { remaining: 1079230.733712, reset_at: T7 },
      }),
    ).toBe(T5);
  });

  it("专属池(dedicated)不参与 —— 只有通用池决定到期", () => {
    // buhhuv 的专属池(Flash-Lite)5h 余 119414,通用池 107702。
    // 若误用专属池,数字会不同;这里只验证通用池口径下的结果稳定。
    expect(
      schedule_expiry_of({
        w5: { remaining: 107702.422976, reset_at: T5 },
        w7: { remaining: 837868.431728, reset_at: T7 },
      }),
    ).toBe(T5);
  });
});

/**
 * 额度耗尽后**跳过选号**(用户 2026-12-12 定案:「sensenova 会把请求送到没额度的
 * 账号」不允许)。
 *
 * 真实故障:实测 `buhhuv` 的通用池 5h 余额 = 0(周余还有 73 万),但连接器选号只
 * 看「在途数 + 冷却」,完全不看额度 —— 于是请求持续打到它身上,一轮换档仍吃
 * `token plan entitlement exhausted`,而 `hubhuv`/`huvhub` 两个健康号在旁边闲着。
 */
describe("SensenovaAccountRuntime.额度耗尽", () => {
  it("markQuotaExhausted 之后 isQuotaExhausted 为真,且过了时刻自动解除", () => {
    const rt = new SensenovaAccountRuntime();
    const now = 1_800_000_000_000;
    expect(rt.isQuotaExhausted(now)).toBe(false);
    rt.markQuotaExhausted(now + 60_000, "token plan entitlement exhausted", now);
    expect(rt.isQuotaExhausted(now)).toBe(true);
    // 到期自动解除 —— 不能永久误禁(那会让池子凭空少一个号)。
    expect(rt.isQuotaExhausted(now + 60_001)).toBe(false);
  });

  it("已有的更晚标记不会被更早的缩短", () => {
    const rt = new SensenovaAccountRuntime();
    const now = 1_800_000_000_000;
    rt.markQuotaExhausted(now + 3_600_000, "first", now);
    rt.markQuotaExhausted(now + 60_000, "second", now);
    expect(rt.isQuotaExhausted(now + 120_000)).toBe(true); // 仍按较晚的那个禁
  });

  it("过去的时刻 / 非法值不生效(不能让标记反向激活)", () => {
    const rt = new SensenovaAccountRuntime();
    const now = 1_800_000_000_000;
    rt.markQuotaExhausted(now - 1000, "past", now);
    expect(rt.isQuotaExhausted(now)).toBe(false);
    rt.markQuotaExhausted(Number.NaN, "nan", now);
    expect(rt.isQuotaExhausted(now)).toBe(false);
  });
});

/**
 * 钉死 key 的额度检查(2026-12-12 用户报「重试 3/5 次仍打同一个耗尽的号」)。
 *
 * 真根因:`accountFor` 的分支 3(「web 注入的 apiKey 属池 → 从它开始」)**无条件**
 * 返回那个号,根本不经过 `pickIdle` 的额度检查。网关粘性 pin 把某个 key 钉住后,
 * 每次重试都走这条分支 → 即使该号 5h 余额已是 0、别的号全闲着,也照样打它,
 * 于是 DSH 层看到的是「重试了 3 次仍然 entitlement exhausted」。
 */
describe("accountFor:钉死 key 的额度检查", () => {
  const makeAdapter = (quotaByUser: Record<string, boolean | null>) => {
    const keys: Record<string, string> = { a: "key-a", b: "key-b", c: "key-c" };
    const ad = new SensenovaAdapter(
      Object.entries(keys).map(([username, api_key]) => ({ username, api_key, enabled: true })),
    );
    ad.setQuotaAvailable((u) => quotaByUser[u] ?? null);
    return ad;
  };

  /** 取本轮起点账号名(`runtimeFor` 会 acquire/inflight+1,只读名字不影响断言)。 */
  const startNameOf = (ad: SensenovaAdapter, apiKey: string): string => {
    return ad.runtimeFor({ apiKey } as never).name;
  };

  it("钉死的号还有额度 → 原样用它(保持粘性)", () => {
    const ad = makeAdapter({ a: true, b: true, c: true });
    expect(startNameOf(ad, "key-a")).toBe("a");
  });

  it("钉死的号没额度 → 改挑别的号(不再原样返回它)", () => {
    const ad = makeAdapter({ a: false, b: true, c: true });
    const picked = startNameOf(ad, "key-a");
    expect(picked).not.toBe("a");
    expect(["b", "c"]).toContain(picked);
  });

  it("钉死的号额度未知(null)→ fail-open 原样用它", () => {
    const ad = makeAdapter({ a: null, b: true, c: true });
    expect(startNameOf(ad, "key-a")).toBe("a");
  });

  it("整池都没额度 → 抛可重试的池空(不是硬打一个注定失败的)", () => {
    const ad = makeAdapter({ a: false, b: false, c: false });
    expect(() => ad.runtimeFor({ apiKey: "key-a" } as never)).toThrow(/没有空闲账号/);
  });
});

/**
 * 「Flash Lite 不受通用积分额度影响」的**选号级**验证(用户 2026-12-16 定案)。
 *
 * 这里刻意走**生产同一条链**:`runWithAccount`/`runtimeFor` → `acquireFor` →
 * `accountFor`/`pickIdle` → `isQuotaEmpty(name, model)` → 装配层注入的钩子,
 * 钩子内部用 core 的 `modelPoolOf` + `poolWindowsAvailable`(与
 * `panel/sensenova.ts` 的 `poolAvailableOf` 同款)判池。
 *
 * 截图实况:通用积分池余量 0,Flash-Lite 专属积分池满额 120,000 ——
 * 旧实现只看通用池,于是专属池有钱的 Flash-Lite 请求照样被跳过。
 */
describe("额度判定带模型上下文:Flash-Lite 走专属池", () => {
  /** 池形状(既满足 `modelPoolOf` 的 pool_type/pool_name,也满足窗口判定)。 */
  interface PoolView {
    pool_type: string | null;
    pool_name: string | null;
    w5_remaining: number | null;
    w7_remaining: number | null;
  }

  /** 造一份快照:通用池与专属池各自的 5h/周余量都设成同一个数。 */
  const poolsOf = (generalRemaining: number | null, dedicatedRemaining: number | null): PoolView[] => {
    const win = (v: number | null) =>
      v === null ? {} : { remaining: String(v), limit: "120000" };
    const parsed = parse_pool_usage({
      pools: [
        {
          name: "通用积分池",
          pool_type: "default",
          window_5h: win(generalRemaining),
          window_7d: win(generalRemaining),
        },
        {
          name: "Flash-Lite专属积分池",
          pool_type: "dedicated",
          window_5h: win(dedicatedRemaining),
          window_7d: win(dedicatedRemaining),
        },
      ],
    });
    return parsed.pools.map((p) => ({
      pool_type: p.pool_type,
      pool_name: p.pool_name,
      w5_remaining: p.w5?.remaining ?? null,
      w7_remaining: p.w7?.remaining ?? null,
    }));
  };

  /** 单账号 + 面板同款钩子;`seen` 用来证明模型真的传到了钩子里。 */
  const makeAdapter = (pools: PoolView[], seen: string[], fetchFn?: typeof fetch) => {
    const ad = new SensenovaAdapter([{ username: "a", api_key: "key-a" }], fetchFn);
    ad.setQuotaAvailable((_username, model) => {
      seen.push(model);
      return poolWindowsAvailable(modelPoolOf(pools, model));
    });
    return ad;
  };

  it("Flash Lite + 通用池 0 + 专属池有量 → 可用(钉死 key 与选号两条路都不跳)", () => {
    const seen: string[] = [];
    // 钉死 key 的分支(`accountFor` 的 `isQuotaEmpty` 检查)
    const pinned = makeAdapter(poolsOf(0, 120000), seen);
    const rt = pinned.runtimeFor({ apiKey: "key-a" }, "sensenova-6.8-flash-lite");
    expect(rt.name).toBe("a");
    // 空白 creds 走 `pickIdle`
    const picked = makeAdapter(poolsOf(0, 120000), seen).runtimeFor({}, "sensenova/6.8-flash-lite");
    expect(picked.name).toBe("a");
    // 模型确实是**原样**传进钩子的(不是空串/不是账号名)
    expect(seen).toContain("sensenova-6.8-flash-lite");
    expect(seen).toContain("sensenova/6.8-flash-lite");
  });

  it("普通模型 + 通用池 0 → 仍被拦截(回归:不能顺手放行所有模型)", () => {
    const ad = makeAdapter(poolsOf(0, 120000), []);
    expect(() => ad.runtimeFor({ apiKey: "key-a" }, "deepseek-v3")).toThrow(/没有空闲账号/);
    expect(() => makeAdapter(poolsOf(0, 120000), []).runtimeFor({}, "glm-4.5")).toThrow(/没有空闲账号/);
  });

  it("专属池也没量 → Flash Lite 一样被拦截(专属池不是免死金牌)", () => {
    const ad = makeAdapter(poolsOf(0, 0), []);
    expect(() => ad.runtimeFor({ apiKey: "key-a" }, "sensenova-6.8-flash-lite")).toThrow(/没有空闲账号/);
  });

  it("未知(快照没有专属池 / 都没窗口数据)→ fail-open 语义不变", () => {
    // 只有通用池:Flash-Lite 找不到专属池 → null → 放行(不能拿通用池的数字冒充)
    const generalOnly = parse_pool_usage({
      pools: [{ name: "通用积分池", pool_type: "default", window_5h: { remaining: "0" } }],
    }).pools.map((p) => ({
      pool_type: p.pool_type,
      pool_name: p.pool_name,
      w5_remaining: p.w5?.remaining ?? null,
      w7_remaining: p.w7?.remaining ?? null,
    }));
    expect(makeAdapter(generalOnly, []).runtimeFor({ apiKey: "key-a" }, "6.8-flash-lite").name).toBe("a");
    // 两个池都没有窗口数据 → 未知 → 放行
    expect(makeAdapter(poolsOf(null, null), []).runtimeFor({ apiKey: "key-a" }, "6.8-flash-lite").name).toBe("a");
    expect(makeAdapter(poolsOf(null, null), []).runtimeFor({ apiKey: "key-a" }, "deepseek-v3").name).toBe("a");
  });

  it("runWithAccount 也把模型带到选号:专属池有量 → 真的发出请求", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const ad = makeAdapter(poolsOf(0, 120000), [], fetchFn);
    const out = await ad.runWithAccount(
      "https://x/v1/chat/completions",
      {},
      "sensenova-6.8-flash-lite",
      { apiKey: "key-a" },
      undefined,
      0.01,
    );
    expect(out.res.status).toBe(200);
    expect(calls).toBe(1);
  });

  it("runWithAccount:普通模型通用池 0 → 选号阶段就抛池空,一次请求都不发", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const ad = makeAdapter(poolsOf(0, 120000), [], fetchFn);
    await expect(
      ad.runWithAccount(
        "https://x/v1/chat/completions",
        {},
        "deepseek-v3",
        { apiKey: "key-a" },
        undefined,
        0.01,
      ),
    ).rejects.toMatchObject({ kind: POOL_EXHAUSTED });
    expect(calls).toBe(0);
  });
});
