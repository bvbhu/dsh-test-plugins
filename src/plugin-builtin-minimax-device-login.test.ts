/**
 * minimax 插件「设备码登录」端到端回归（2026-12-16，零网络假 fetch）。
 *
 * 用户报「minimax 没有手动触发的登录功能」：refresh_token 被上游作废后只能跑
 * `scripts/minimax-device-login.mjs`。本次把设备码流程（RFC 8628 + PKCE S256）
 * 搬进插件的 `auth.methods` —— 面板「接入账号」区按 `pluginMethods` 通用渲染，
 * 声明即出现入口（无需改 panel-ui）。
 *
 * 这里走**真实登录宿主**（createPluginLoginHost）驱动整条链：
 *   pluginMethods → pluginLogin（authorize 申请设备码，回 polling 视图带授权页）
 *   → 后台 callback 轮询 token → persistSuccess 落库（含 uuid/device_id 设备指纹）。
 */

import { describe, expect, it, vi } from "vitest";

import { MemoryCredentialBackend, CredentialVault } from "@as-one/core/src/config/credentials.js";
import type { PluginBridgeHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import { createPluginLoginHost, type PluginLoginHost } from "./plugin-login-host.js";

/** 假上游：device/code 一次 + token 轮询（默认首次 pending、第二次成功）。 */
function deviceUpstream(opts: {
  interval?: number;
  expiresIn?: number;
  tokenResponse?: () => Response;
  /**
   * membership 探测（get_membership_info）的 op_group_id 应答：按调用次数从
   * sequence 里取（取完停在最后一个）—— 同一 sequence 值 = 同一账号两次登录。
   */
  membershipSequence?: string[];
  /** membership 探测回非 200（模拟 401/上游故障）；身份探测必须失败但不阻断登录。 */
  membershipStatus?: number;
} = {}) {
  const calls: Array<{ url: string; body: string }> = [];
  let membershipCalls = 0;
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url: u, body });
    if (u.includes("get_membership_info")) {
      const seq = opts.membershipSequence ?? [];
      const value = seq.length > 0 ? seq[Math.min(membershipCalls++, seq.length - 1)] : "grp-default";
      return new Response(JSON.stringify({ data: { op_group_id: value } }), {
        status: opts.membershipStatus ?? 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.endsWith("/oauth2/device/code")) {
      return new Response(
        JSON.stringify({
          device_code: "dc-e2e",
          user_code: "ZZ-42",
          verification_uri_complete: "https://account.minimax.cn/oauth-authorize?user_code=ZZ-42",
          expires_in: opts.expiresIn ?? 300,
          interval: opts.interval ?? 1,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.endsWith("/oauth2/token")) {
      return opts.tokenResponse
        ? opts.tokenResponse()
        : new Response(
            JSON.stringify({
              access_token: "mmoat_e2e_new",
              refresh_token: "mmort_e2e_new",
              expires_in: 43200,
              id_token: `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(
                '{"phone":"13900002222","user_id":"u-e2e"}',
              ).toString("base64url")}.sig`,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
    }
    throw new Error(`未预期的请求: ${u}`);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

/** 造登录宿主（真 vault，最小装配）。 */
function makeHost(hooks: PluginBridgeHooks, providerId = "minimax") {
  const vault = new CredentialVault(new MemoryCredentialBackend());
  const secretPresence = new Map<string, boolean>();
  let registrySynced = false;
  const accountsInRegistry: string[] = [];
  vault.onChange((events) => {
    for (const e of events) {
      if (e.type === "put" && e.provider === providerId && !accountsInRegistry.includes(e.username)) {
        accountsInRegistry.push(e.username);
      }
    }
  });
  const host = createPluginLoginHost({
    hooksOf: (pid) => (pid === providerId ? hooks : undefined),
    vault,
    syncRegistry: () => {
      registrySynced = true;
    },
    secretPresence,
    listAccounts: (pid) => (pid === providerId && registrySynced ? accountsInRegistry : []),
    ensureProvider: () => {},
  });
  return { host, vault };
}

/** 载入 minimax 插件（工厂产物）并注入假 fetch。 */
async function loadPlugin(fetchFn: typeof fetch) {
  const mod = await import("./plugin-builtin-minimax.js");
  const plugin = (mod as unknown as { default: { id: string; server: (i: unknown, o?: Record<string, unknown>) => unknown } }).default;
  return plugin.server({}, { fetch: fetchFn }) as PluginBridgeHooks;
}

describe("minimax 插件设备码登录（面板化，2026-12-16）", () => {
  it("pluginMethods：声明了设备码登录方式（面板据此自动渲染入口）", async () => {
    const up = deviceUpstream();
    const hooks = await loadPlugin(up.fetchFn);
    const { host } = makeHost(hooks);
    const res = await host.pluginMethods("minimax");
    expect(res.ok).toBe(true);
    expect(res.methods).toHaveLength(1);
    expect(res.methods?.[0]).toMatchObject({ type: "oauth", label: "设备码登录 / 重新授权" });
    // keyless：不问用户要 key（凭据由设备码流程换回）。
    expect(res.methods?.[0].keyless).toBe(true);
  });

  it("整条链：pluginLogin → polling（带授权页 URL）→ 后台轮询 → 落库含设备指纹", async () => {
    const up = deviceUpstream();
    const hooks = await loadPlugin(up.fetchFn);
    const { host, vault } = makeHost(hooks);

    const started = await host.pluginLogin("minimax", 0, {});
    expect(started.ok).toBe(true);
    // 立即返回 polling 视图 + 授权页（面板自动打开浏览器）。
    expect(started.session?.state).toBe("polling");
    expect(started.session?.url).toContain("https://account.minimax.cn/oauth-authorize");
    expect(started.session?.opened).toBe(false);
    const sessionId = started.session!.sessionId;

    // 后台 callback 轮询到终态（interval=1s，等一小会儿）。
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const s = await host.pluginLoginStatus(sessionId);
      if (s.session?.state === "success") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const status = await host.pluginLoginStatus(sessionId);
    expect(status.ok).toBe(true);
    expect(status.session?.state).toBe("success");
    // 身份：id_token 的 phone claim → uid → 展示名（首账号 = providerId）。
    expect(status.session?.username).toBe("minimax");

    // 落库形状：secret/refresh_secret + raw_json 的设备指纹与脚本逐字同形。
    const row = await vault.get("minimax", "minimax");
    expect(row?.secret).toBe("mmoat_e2e_new");
    expect(row?.refreshSecret).toBe("mmort_e2e_new");
    const raw = (row?.raw ?? {}) as Record<string, unknown>;
    expect(raw["kind"]).toBe("oauth");
    expect(raw["region"]).toBe("cn");
    expect(raw["source"]).toBe("device");
    expect(raw["phone"]).toBe("13900002222");
    expect(raw["user_id"]).toBe("u-e2e");
    expect(String(raw["uuid"] ?? "")).toMatch(/^[0-9a-f-]{36}$/);
    expect(String(raw["device_id"] ?? "")).toMatch(/^\d{8}$/);
    // expires_at：expires_in=43200 秒，落库为秒级时间戳。
    expect(typeof row?.expiresAt).toBe("number");
    expect((row?.expiresAt ?? 0)).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("用户码有效期到未被授权：会话转 failed，错误可从 pluginLoginStatus 读到", async () => {
    // token 端点永远 pending；设备码只给 1 秒寿命 ⇒ 轮询一轮后撞生死线。
    const up = deviceUpstream({
      interval: 1,
      expiresIn: 1,
      tokenResponse: () => new Response('{"error":"authorization_pending"}', { status: 400 }),
    });
    const hooks = await loadPlugin(up.fetchFn);
    const { host } = makeHost(hooks);
    const started = await host.pluginLogin("minimax", 0, {});
    const deadline = Date.now() + 8000;
    let final = started.session;
    while (Date.now() < deadline) {
      const s = await host.pluginLoginStatus(started.session!.sessionId);
      if (s.session && s.session.state !== "polling") {
        final = s.session;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(final?.state).toBe("failed");
    expect(final?.error).toContain("未被授权");
  });
});

/**
 * task-24（2026-12-19 用户报「我今天早上登录的是两个不同的账号」）：座位判重改用
 * 上游 `op_group_id`。
 *
 * 事故链：minimax 设备码登录拿不到稳定本地身份（uid 全空）⇒ 判重按 region ⇒
 * 同一账号的两个设备会话被登成两个座位（实测 minimax 与 minimax#3 的
 * op_group_id 逐字相同、额度与发放明细也逐字相同）。修法：callback 换到新 token
 * 后**只读**打一次 membership 取 op_group_id 随 metadata 带回，宿主优先按它
 * 判重（命中已有座位就地覆盖，不开新座位）；探测失败退化旧判据，登录不失败。
 *
 * 判据（任务卡）：①同 op_group_id 两次登录 → 只一张座位；②不同 op_group_id →
 * 两张座位；③探测失败 → 退化旧判据且登录仍成功。
 */
describe("minimax 座位判重按上游 op_group_id（task-24，端到端）", () => {
  /** 完整跑一次设备码登录（authorize → 后台 callback → 终态），返回终态视图。 */
  async function loginToEnd(host: PluginLoginHost) {
    const started = await host.pluginLogin("minimax", 0, {});
    const sessionId = started.session!.sessionId;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const s = await host.pluginLoginStatus(sessionId);
      if (s.session?.state === "success" || s.session?.state === "failed") return s;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("登录没有在 8s 内到终态");
  }

  it("①同一 op_group_id 两次登录 → 只一张座位（覆盖而非新建）", async () => {
    const up = deviceUpstream({
      membershipSequence: ["2113583107994030795", "2113583107994030795"],
    });
    const hooks = await loadPlugin(up.fetchFn);
    const { host, vault } = makeHost(hooks);

    const first = await loginToEnd(host);
    expect(first.session?.username).toBe("minimax");
    expect(first.session?.seatNotice).toBeUndefined(); // 首次登录：新建座位
    expect((await vault.get("minimax", "minimax"))?.raw?.opGroupId).toBe(
      "2113583107994030795",
    );

    // 第二次登录（同一账号、另一个设备会话）：op_group_id 相同 ⇒ 就地覆盖。
    const second = await loginToEnd(host);
    expect(second.ok).toBe(true);
    expect(second.session?.username).toBe("minimax");
    expect(second.session?.seatNotice).toContain("已覆盖座位 minimax");
    expect((await vault.list("minimax")).length).toBe(1); // 仍只有一个座位
    expect((await vault.get("minimax", "minimax"))?.raw?.opGroupId).toBe(
      "2113583107994030795",
    );
  });

  it("②不同 op_group_id → 两张座位（真新账号不并座）", async () => {
    const up = deviceUpstream({
      membershipSequence: ["grp-AAA", "grp-BBB"],
      // token 不带身份 claim（uid 空）⇒ 唯一的判重信号就是 op_group_id。
      tokenResponse: () =>
        new Response(
          JSON.stringify({ access_token: "mmoat_e2e_new", refresh_token: "mmort_e2e_new", expires_in: 43200 }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    const hooks = await loadPlugin(up.fetchFn);
    const { host, vault } = makeHost(hooks);

    const first = await loginToEnd(host);
    expect(first.session?.username).toBe("minimax");
    const second = await loginToEnd(host);
    expect(second.session?.username).toBe("minimax#2"); // op_group_id 不同 ⇒ 新座位
    expect(second.session?.seatNotice).toBeUndefined();
    expect((await vault.list("minimax")).length).toBe(2);
    expect((await vault.get("minimax", "minimax"))?.raw?.opGroupId).toBe("grp-AAA");
    expect((await vault.get("minimax", "minimax#2"))?.raw?.opGroupId).toBe("grp-BBB");
  });

  it("③身份探测失败（membership 401）→ 退化旧判据、登录仍成功", async () => {
    const up = deviceUpstream({
      membershipStatus: 401,
      // token 不带 phone claim ⇒ uid 空 ⇒ 退化到 region 判据（旧行为路径）。
      tokenResponse: () =>
        new Response(
          JSON.stringify({ access_token: "mmoat_probe_fail", refresh_token: "mmort_pf", expires_in: 43200 }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    const hooks = await loadPlugin(up.fetchFn);
    const { host, vault } = makeHost(hooks);

    const first = await loginToEnd(host);
    expect(first.ok).toBe(true); // 探测失败不阻断登录
    expect(first.session?.username).toBe("minimax");
    expect((await vault.get("minimax", "minimax"))?.raw?.opGroupId).toBeUndefined();

    // 退化到 region 判据：同 region 已有座位被复用（不开新座位），登录成功。
    const second = await loginToEnd(host);
    expect(second.ok).toBe(true);
    expect(second.session?.username).toBe("minimax");
    expect(second.session?.seatNotice).toContain("已覆盖座位 minimax");
    expect((await vault.list("minimax")).length).toBe(1);
    // 身份探测只打一次/登录、绝不因 401 重试或续期（只读纪律）。
    expect(up.calls.filter((c) => c.url.includes("get_membership_info"))).toHaveLength(2);
  });
});
