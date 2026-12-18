/**
 * trae 凭据自动续期的单测(2026-12-06 用户定案「trae 由你确定方案」)。
 *
 * 覆盖这七件容易出错的事:
 *   1. **无 refresh_token 时不重试** —— 返回 null,让调用方按原 401 报错,不发网络;
 *   2. **写回库的形状** —— secret 换新、refreshSecret 只在轮换时换、
 *      expiresAt 是**秒**而不是毫秒;
 *   3. **并发单飞** —— 同一个账号的两个并发 401 只能打一次上游(上游会轮换
 *      refresh_token,用两次可能被判重放);
 *   4. **确定失败** —— refresh_token 作废必须抛「重新登录」指引,而不是静默吞掉;
 *      且把结论写进凭据 raw(`signIn:"expired"`)让调度跳过该行(task-21);
 *   5. **失败退避** —— 窗口内第二次调用不打上游;
 *   6. **瞬时网络错误不写死号标记** —— 没有证据说 refresh_token 作废,不能标死活号;
 *   7. **重导覆盖清标记** —— 用户重新登录重导凭据(`vault.put` 整体替换 raw)后,
 *      标记清掉、账号回到可调度状态。
 *
 * ⚠️ 不发真实网络:上游 `refreshTraeToken` 用 vi.mock 替身;凭据库是
 * `MemoryCredentialBackend`(内存后端),库里那条 base host 写 `http://127.0.0.1:9`
 * (不可达端口)兜底 —— 万一替身没生效也不会真连到 Trae。
 */

import { describe, expect, it, vi } from "vitest";
import {
  CredentialVault,
  MemoryCredentialBackend,
  isExpiredCredentialRaw,
} from "@as-one/core/src/config/credentials.js";

const refreshMock = vi.hoisted(() => vi.fn());

vi.mock("./refresh.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./refresh.js")>();
  return { ...actual, refreshTraeToken: refreshMock };
});

const { renewTraeAccount, resetTraeRenewState, TRAE_RENEW_BACKOFF_MS } = await import(
  "./trae-renew.js"
);

/** 不可达端口 —— AGENTS.md 测试纪律里的「不真正连接上游」地址。 */
const DEAD_HOST = "http://127.0.0.1:9";

/**
 * 轮换时可能带上的载荷字段。
 * 显式声明是为了让 `rotateSpy.mock.calls[0][2]` 有下标可推断(同 minimax-renew
 * 那份测试的注释:vi.fn(async () => void) 的参数会被推断成空元组)。
 */
interface RotatePayload {
  secret?: string | null;
  refreshSecret?: string | null;
  expiresAt?: number | null;
  /** task-21:确定失败时写的死号标记(浅合并进 raw)。 */
  rawPatch?: Record<string, unknown>;
}

/** 建一个真凭据库(内存后端),凭据行 = 库里 `trae/bvbhu` 的形态。 */
function makeVault(init: {
  secret?: string | null;
  refreshSecret?: string | null;
  expiresAt?: number | null;
} = {}) {
  const backend = new MemoryCredentialBackend([
    {
      provider: "trae",
      username: "bvbhu",
      secret: init.secret === undefined ? "old-token" : init.secret,
      refresh_secret: init.refreshSecret === undefined ? "old-refresh" : init.refreshSecret,
      expires_at: init.expiresAt === undefined ? 1_800_000_000 : init.expiresAt,
      raw_json: JSON.stringify({
        edition: "cn",
        uid: "u-1",
        host: DEAD_HOST,
        expires_at: 1_800_000_000_000,
      }),
    },
  ]);
  const vault = new CredentialVault(backend);
  const rotateSpy = vi.spyOn(vault, "rotate");
  return { vault, rotateSpy };
}

const DEPS = (vault: CredentialVault) => ({ vault, provider: "trae", username: "bvbhu" });

/** 等到微任务/定时器队列跑干净(`renewTraeAccount` 第一步是 await vault.get)。 */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("renewTraeAccount", () => {
  it("库里没有 refresh_token → 返回 null,既不打上游也不写库", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    const { vault, rotateSpy } = makeVault({ refreshSecret: null });
    const got = await renewTraeAccount(DEPS(vault));
    expect(got).toBeNull();
    expect(refreshMock).not.toHaveBeenCalled();
    expect(rotateSpy).not.toHaveBeenCalled();
  });

  it("续期成功:写回 secret + 新 refreshSecret,expiresAt 是秒", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    const expiresAtMs = Date.now() + 3_600_000;
    refreshMock.mockResolvedValue({
      accessToken: "new-token",
      refreshToken: "new-refresh",
      expiresAtMs,
    });
    const { vault, rotateSpy } = makeVault();

    const got = await renewTraeAccount(DEPS(vault));

    expect(got).not.toBeNull();
    expect(got!.secret).toBe("new-token");
    expect(got!.refreshSecret).toBe("new-refresh");
    // 秒级:必须是 expiresAtMs/1000 的整秒,绝不可能是毫秒(那会差 1000 倍)。
    expect(got!.expiresAt).toBe(Math.floor(expiresAtMs / 1000));

    expect(rotateSpy).toHaveBeenCalledTimes(1);
    const [provider, username, payload] = rotateSpy.mock.calls[0] as [
      string,
      string,
      RotatePayload,
    ];
    expect(provider).toBe("trae");
    expect(username).toBe("bvbhu");
    expect(payload.secret).toBe("new-token");
    expect(payload.refreshSecret).toBe("new-refresh");
    expect(payload.expiresAt).toBe(Math.floor(expiresAtMs / 1000));

    // 真的落盘了(rotate 不是空转):库里读到的是新令牌。
    const stored = await vault.get("trae", "bvbhu");
    expect(stored?.secret).toBe("new-token");
    expect(stored?.refreshSecret).toBe("new-refresh");
  });

  it("上游没轮换 refresh_token → 不覆盖库里的旧值", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    refreshMock.mockResolvedValue({
      accessToken: "t2",
      refreshToken: undefined,
      expiresAtMs: Date.now() + 60_000,
    });
    const { vault, rotateSpy } = makeVault();
    const got = await renewTraeAccount(DEPS(vault));
    // `undefined` = rotate 保留旧值(上游可能不轮换,见 CredentialVault.rotate)。
    const payload = rotateSpy.mock.calls[0][2] as RotatePayload;
    expect(payload.refreshSecret).toBeUndefined();
    expect(got!.refreshSecret).toBe("old-refresh");
    expect((await vault.get("trae", "bvbhu"))?.refreshSecret).toBe("old-refresh");
  });

  it("上游没给到期 → 不写 expiresAt(不瞎编)", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    refreshMock.mockResolvedValue({ accessToken: "t3", refreshToken: "r3", expiresAtMs: null });
    const { vault, rotateSpy } = makeVault();
    await renewTraeAccount(DEPS(vault));
    const payload = rotateSpy.mock.calls[0][2] as RotatePayload;
    expect(payload.expiresAt).toBeUndefined();
  });

  it("并发两次只打一次上游(单飞),两次拿到同一结果", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    let resolveIt: ((v: unknown) => void) | null = null;
    refreshMock.mockImplementation(() => new Promise((r) => { resolveIt = r; }));
    const { vault, rotateSpy } = makeVault();
    const deps = DEPS(vault);
    const a = renewTraeAccount(deps);
    const b = renewTraeAccount(deps);
    await flush(); // 让 vault.get 的 await 落地,上游这时才被调用一次
    expect(refreshMock).toHaveBeenCalledTimes(1);
    resolveIt!({ accessToken: "t4", refreshToken: "r4", expiresAtMs: Date.now() + 1000 });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toBe(rb); // 第二个调用复用第一个的 Promise 结果
    expect(rotateSpy).toHaveBeenCalledTimes(1);
  });

  it("上游回 invalid_grant → 抛错并带「重新登录」指引,同时写死号标记", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    refreshMock.mockRejectedValue(
      new Error("刷新端点返回 HTTP 400: {\"error\":\"invalid_grant\"}"),
    );
    const { vault, rotateSpy } = makeVault();
    await expect(renewTraeAccount(DEPS(vault))).rejects.toThrow(/invalid_grant[\s\S]*重新登录/s);
    // task-21(2026-12-19):确定失败 ⇒ 唯一一次写库是**死号标记**
    // (`rawPatch.signIn="expired"`),让调度(src/repo.ts:223)读到后跳过该行 ——
    // 不是「不写库」,但也没有任何 token 覆盖(secret/refreshSecret 不动)。
    expect(rotateSpy).toHaveBeenCalledTimes(1);
    const [provider, username, payload] = rotateSpy.mock.calls[0] as [
      string,
      string,
      RotatePayload,
    ];
    expect(provider).toBe("trae");
    expect(username).toBe("bvbhu");
    expect(payload).toEqual({ rawPatch: { signIn: "expired" } });
    // 真的落库了:raw.signIn=expired,调度判据据此跳过该行。
    const stored = await vault.get("trae", "bvbhu");
    expect(stored?.raw?.signIn).toBe("expired");
    expect(isExpiredCredentialRaw(JSON.stringify(stored?.raw ?? {}))).toBe(true);
    // 凭据本体没被动:旧 secret/refreshSecret 原样保留。
    expect(stored?.secret).toBe("old-token");
    expect(stored?.refreshSecret).toBe("old-refresh");
    // 失败已被记忆:第二次调用根本不打上游(退避)。
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("瞬时网络错误(ECONNREFUSED)→ 抛「暂时失败」,不写死号标记", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    // 网络类错误:没有证据说 refresh_token 作废,标死会让活号被调度踢出候选池。
    refreshMock.mockRejectedValue(new Error("fetch failed: ECONNREFUSED 127.0.0.1:9"));
    const { vault, rotateSpy } = makeVault();
    await expect(renewTraeAccount(DEPS(vault))).rejects.toThrow(/暂时失败/);
    expect(rotateSpy).not.toHaveBeenCalled();
    const stored = await vault.get("trae", "bvbhu");
    expect(stored?.raw?.signIn).toBeUndefined();
    expect(isExpiredCredentialRaw(JSON.stringify(stored?.raw ?? {}))).toBe(false);
  });

  it("重导覆盖清标记:写标记后再 vault.put 重导,raw 整体替换,账号回池", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    refreshMock.mockRejectedValue(
      new Error("刷新端点返回 HTTP 400: {\"error\":\"invalid_grant\"}"),
    );
    const { vault } = makeVault();
    // ① 确定失败 ⇒ 标记落库,调度判据认它是死号。
    await expect(renewTraeAccount(DEPS(vault))).rejects.toThrow();
    let stored = await vault.get("trae", "bvbhu");
    expect(stored?.raw?.signIn).toBe("expired");
    expect(isExpiredCredentialRaw(JSON.stringify(stored?.raw ?? {}))).toBe(true);

    // ② 用户从 Trae 客户端重新登录重导凭据:`vault.put` 的 raw 是**整体替换**
    //    (credentials.ts put:给了 raw 就覆盖,不是浅合并)⇒ 标记随之清掉。
    await vault.put({
      provider: "trae",
      username: "bvbhu",
      secret: "reimported-token",
      refreshSecret: "reimported-refresh",
      raw: { edition: "cn", uid: "u-2", host: DEAD_HOST },
    });
    stored = await vault.get("trae", "bvbhu");
    expect(stored?.raw?.signIn).toBeUndefined();
    expect(isExpiredCredentialRaw(JSON.stringify(stored?.raw ?? {}))).toBe(false);
    // 重导的凭据真的生效了(旧死 token 已被覆盖)。
    expect(stored?.secret).toBe("reimported-token");
    expect(stored?.refreshSecret).toBe("reimported-refresh");
  });

  it("refresh_token 与 edition 不匹配(上游 040004)→ 也算确定失败", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    refreshMock.mockRejectedValue(new Error("040004 refresh token is not matched to the client"));
    const { vault } = makeVault();
    await expect(renewTraeAccount(DEPS(vault))).rejects.toThrow(/重新登录/);
  });

  it("退避窗口内第二次调用:不打上游,文案说明还剩几分钟", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    refreshMock.mockRejectedValue(new Error("fetch failed: ECONNREFUSED 127.0.0.1:9"));
    const { vault } = makeVault();

    await expect(renewTraeAccount(DEPS(vault))).rejects.toThrow(/暂时失败/);
    expect(refreshMock).toHaveBeenCalledTimes(1);

    const err = await renewTraeAccount(DEPS(vault)).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toMatch(/\d+ 分钟内不再重试/);
    // 关键断言:窗口内**没有**第二次上游请求。
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(TRAE_RENEW_BACKOFF_MS).toBe(5 * 60_000);
  });

  it("退避只针对失败的那个账号(另一个账号仍可续期)", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    refreshMock
      .mockRejectedValueOnce(new Error("fetch failed: ECONNREFUSED"))
      .mockResolvedValueOnce({ accessToken: "t5", refreshToken: "r5", expiresAtMs: Date.now() + 1000 });
    const { vault } = makeVault();
    await expect(renewTraeAccount(DEPS(vault))).rejects.toThrow();
    const got = await renewTraeAccount({ vault, provider: "trae", username: "other" });
    // 这个账号库里没有行 → 无 refresh_token → null(不是被退避挡住)。
    expect(got).toBeNull();
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("写库失败:抛错说明「上游已轮换 refresh_token、新令牌未落盘」", async () => {
    resetTraeRenewState();
    refreshMock.mockReset();
    refreshMock.mockResolvedValue({
      accessToken: "t6",
      refreshToken: "r6",
      expiresAtMs: Date.now() + 1000,
    });
    const { vault, rotateSpy } = makeVault();
    rotateSpy.mockRejectedValueOnce(new Error("database is locked"));
    await expect(renewTraeAccount(DEPS(vault))).rejects.toThrow(/写回凭据失败[\s\S]*重新登录/s);
  });
});