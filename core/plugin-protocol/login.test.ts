/**
 * magpie 登录状态机纯逻辑单测（Phase 1）。
 *
 * 覆盖任务要求的分支：api 直接成功 / oauth+code / oauth+auto / 失败 /
 * 输入校验缺项、accountKeyOf 规则。全部本地构造假形状，零网络、零 IO。
 */

import { describe, expect, it } from "vitest";

import {
  accountKeyOf,
  applyAuthorizeResult,
  applyCallbackResult,
  beginLogin,
  emptySessionView,
  loginSessionView,
  normalizeAuthMethods,
  validatePrompts,
  type AuthorizeRedirect,
  type LoginSession,
  type LoginSuccess,
} from "./login.js";

/** 构造一个 api 型方法（authorize 直接成功）。 */
function apiMethod(): unknown {
  return {
    type: "api",
    label: "API Key",
    prompts: [{ type: "password", key: "key", message: "输入 API Key" }],
    authorize: async (inputs: Record<string, unknown>) => ({
      type: "success",
      key: String(inputs.key),
    }),
  };
}

/** 构造一个 oauth+code 型方法（authorize 返回重定向 + callback 闭包）。 */
function oauthCodeMethod(): unknown {
  return {
    type: "oauth",
    label: "短信登录",
    prompts: [{ type: "text", key: "phone", message: "手机号" }],
    authorize: async (inputs: Record<string, unknown>) => ({
      url: "https://example.com/authorize",
      instructions: "完成授权后把 code 粘回来",
      method: "code",
      callback: async () => ({ type: "success", access: "acc-1", uid: "u-1" }),
    }),
  };
}

/** 取方法的 authorize 钩子（测试里直接调，假插件形状）。 */
function authorizeOf(method: unknown): (inputs: Record<string, unknown>) => Promise<unknown> {
  return (method as { authorize: (i: Record<string, unknown>) => Promise<unknown> }).authorize;
}

describe("normalizeAuthMethods", () => {
  it("收窄 label/type/prompts，剥离函数字段（validate/callback 不能进视图）", () => {
    const raw = [
      {
        type: "oauth",
        label: "网页登录",
        labels: ["网页", "浏览器"],
        placeholder: "粘贴 code",
        keyless: true,
        prompts: [
          { type: "text", key: "phone", message: "手机号", validate: () => undefined },
          { type: "select", key: "region", message: "区域", options: ["cn", "global"] },
        ],
        authorize: async () => ({}),
        callback: async () => ({}),
      },
    ];
    const methods = normalizeAuthMethods(raw);
    expect(methods).toHaveLength(1);
    expect(methods[0]).toEqual({
      index: 0,
      type: "oauth",
      label: "网页登录",
      labels: ["网页", "浏览器"],
      placeholder: "粘贴 code",
      keyless: true,
      prompts: [
        { type: "text", key: "phone", message: "手机号" },
        { type: "select", key: "region", message: "区域", options: ["cn", "global"] },
      ],
    });
  });

  it("坏条目跳过：type 非法 / 缺 label / prompts 缺 key 的条目被剔除，其余保留", () => {
    const raw = [
      { type: "weird", label: "x" },
      { type: "api" },
      { type: "api", label: "好的", prompts: [{ type: "text", message: "没 key" }, { type: "text", key: "a", message: "ok" }] },
    ];
    const methods = normalizeAuthMethods(raw);
    expect(methods.map((m) => m.label)).toEqual(["好的"]);
    expect(methods[0].prompts).toEqual([{ type: "text", key: "a", message: "ok" }]);
  });

  it("非数组 → 空数组", () => {
    expect(normalizeAuthMethods(undefined)).toEqual([]);
    expect(normalizeAuthMethods({})).toEqual([]);
  });
});

describe("validatePrompts", () => {
  const method = {
    type: "api",
    label: "k",
    prompts: [
      { type: "text", key: "phone", message: "手机号" },
      { type: "password", key: "pwd", message: "密码" },
      { type: "select", key: "region", message: "区域", options: ["cn", "global"] },
      { type: "text", key: "code", message: "验证码", validate: (v: string) => (v.length === 6 ? undefined : "必须是 6 位") },
    ],
  };

  it("全部合法 → ok", () => {
    expect(validatePrompts(method, { phone: "13800000000", pwd: "secret", region: "cn", code: "123456" })).toEqual({ ok: true });
  });

  it("缺项如实报错并点名字段（文案说清哪个字段）", () => {
    const r = validatePrompts(method, { phone: "13800000000", pwd: "secret", region: "cn" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("请填写「验证码」");
  });

  it("select 值不在可选项里", () => {
    const r = validatePrompts(method, { phone: "1", pwd: "x", region: "jp", code: "123456" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("「区域」的值不在可选项里");
  });

  it("自定义 validate 的文案透传", () => {
    const r = validatePrompts(method, { phone: "1", pwd: "x", region: "cn", code: "12" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("必须是 6 位");
  });

  it("校验器抛错 → 如实转报，不吞", () => {
    const bad = { ...method, prompts: [{ type: "text", key: "x", message: "x", validate: () => { throw new Error("boom"); } }] };
    const r = validatePrompts(bad, { x: "v" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("校验器异常");
    if (!r.ok) expect(r.error).toContain("boom");
  });

  it("prompts 缺 key 的条目 → 如实报插件方的错", () => {
    const r = validatePrompts({ prompts: [{ type: "text", message: "没 key" }] }, {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("缺少 key");
  });
});

describe("beginLogin + applyAuthorizeResult（状态机分支）", () => {
  it("api 型直接成功：authorize 返回 success → 会话 success，result 落位", async () => {
    const api = apiMethod();
    const started = beginLogin({ providerId: "scnet", methodIndex: 0, rawMethods: [api], inputs: { key: "sk-1" } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    // authorize 前的会话是 polling（宿主该去调 authorize）
    expect(started.session.state).toBe("polling");
    const result = await authorizeOf(api)({ key: "sk-1" });
    const session = applyAuthorizeResult(started.session, result);
    expect(session.state).toBe("success");
    expect(session.result?.key).toBe("sk-1");
    expect(session.url).toBeUndefined();
  });

  it("oauth+code：authorize 返回重定向 → awaiting_code，url/instructions 保留", async () => {
    const method = oauthCodeMethod();
    const started = beginLogin({ providerId: "scnet", methodIndex: 0, rawMethods: [method], inputs: { phone: "138" } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const redirect = await authorizeOf(method)({ phone: "138" });
    const session = applyAuthorizeResult(started.session, redirect as AuthorizeRedirect);
    expect(session.state).toBe("awaiting_code");
    expect(session.url).toBe("https://example.com/authorize");
    expect(session.instructions).toContain("code");
    // 视图：needsCode=true（前端据此显示 code 输入框）
    expect(loginSessionView(session).needsCode).toBe(true);
  });

  it("oauth+auto：authorize 返回 method:auto → polling（待回调，无需用户填 code）", async () => {
    const method = {
      type: "oauth",
      label: "免登录",
      prompts: [],
      authorize: async () => ({ url: "https://example.com/auto", instructions: "正在自动完成", method: "auto", opened: true }),
    };
    const started = beginLogin({ providerId: "duckai", methodIndex: 0, rawMethods: [method], inputs: {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const session = applyAuthorizeResult(started.session, await authorizeOf(method)({}));
    expect(session.state).toBe("polling");
    expect(session.opened).toBe(true);
    expect(loginSessionView(session).needsCode).toBe(false);
  });

  it("失败：authorize 返回 failed → failed 且带插件给的 error", async () => {
    const method = apiMethod();
    const started = beginLogin({ providerId: "p", methodIndex: 0, rawMethods: [method], inputs: { key: "k" } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const session = applyAuthorizeResult(started.session, { type: "failed", error: "key 被上游拒绝" });
    expect(session.state).toBe("failed");
    expect(session.error).toBe("key 被上游拒绝");
  });

  it("callback 成功 → success（code 流程走完）", async () => {
    const method = oauthCodeMethod();
    const started = beginLogin({ providerId: "scnet", methodIndex: 0, rawMethods: [method], inputs: { phone: "138" } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const redirect = (await authorizeOf(method)({ phone: "138" })) as AuthorizeRedirect;
    const session = applyAuthorizeResult(started.session, redirect);
    expect(session.state).toBe("awaiting_code");
    const cb = redirect.callback!;
    const session2 = applyCallbackResult(session, await cb("654321"));
    expect(session2.state).toBe("success");
    expect(session2.result?.access).toBe("acc-1");
  });

  it("callback 失败 → failed，如实带 error", async () => {
    const method = oauthCodeMethod();
    const started = beginLogin({ providerId: "scnet", methodIndex: 0, rawMethods: [method], inputs: { phone: "138" } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const redirect = (await authorizeOf(method)({ phone: "138" })) as AuthorizeRedirect;
    const session = applyAuthorizeResult(started.session, redirect);
    const session2 = applyCallbackResult(session, { type: "failed", error: "验证码错误" });
    expect(session2.state).toBe("failed");
    expect(session2.error).toBe("验证码错误");
  });

  it("无法识别的形状 → failed 且错误文案说明契约（插件违约不静默吞）", () => {
    const method = apiMethod();
    const started = beginLogin({ providerId: "p", methodIndex: 0, rawMethods: [method], inputs: { key: "k" } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const session = applyAuthorizeResult(started.session, { nope: true });
    expect(session.state).toBe("failed");
    expect(session.error).toContain("无法识别");
  });

  it("校验缺项 → 不建会话，如实报错", () => {
    const started = beginLogin({ providerId: "p", methodIndex: 0, rawMethods: [apiMethod()], inputs: {} });
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error).toBe("请填写「输入 API Key」");
  });

  it("methodIndex 越界 → 如实报错", () => {
    const started = beginLogin({ providerId: "p", methodIndex: 5, rawMethods: [apiMethod()], inputs: { key: "k" } });
    expect(started.ok).toBe(false);
    if (!started.ok) expect(started.error).toContain("第 5 个登录方法");
  });

  it("providerId 空 → 如实报错", () => {
    const started = beginLogin({ providerId: "", methodIndex: 0, rawMethods: [apiMethod()], inputs: { key: "k" } });
    expect(started.ok).toBe(false);
  });
});

describe("accountKeyOf（多账号键规则）", () => {
  const success = (uid?: string, accountId?: string): LoginSuccess => ({
    type: "success",
    ...(uid ? { uid } : {}),
    ...(accountId ? { accountId } : {}),
  });

  it("第一账号 = providerId（镜像 magpie 扁平键 provider）", () => {
    expect(accountKeyOf("scnet", success())).toEqual({ username: "scnet", reused: false });
  });

  it("第二账号 = providerId#2，第三 = #3（座位连续）", () => {
    expect(accountKeyOf("scnet", success(), [{ username: "scnet" }]).username).toBe("scnet#2");
    expect(accountKeyOf("scnet", success(), [{ username: "scnet" }, { username: "scnet#2" }]).username).toBe("scnet#3");
  });

  it("跳过洞：已有 #2 与 #4，新账号取 #3", () => {
    const existing = [{ username: "scnet" }, { username: "scnet#2" }, { username: "scnet#4" }];
    expect(accountKeyOf("scnet", success(), existing).username).toBe("scnet#3");
  });

  it("uid 命中已有账号 → 复用其 username（重登=就地刷新，不开新座位）", () => {
    const existing = [{ username: "scnet#3", uid: "u-9" }];
    expect(accountKeyOf("scnet", success("u-9"), existing)).toEqual({ username: "scnet#3", reused: true });
  });

  it("accountId 命中已有账号 → 同样复用", () => {
    const existing = [{ username: "scnet#2", accountId: "ac-1" }];
    expect(accountKeyOf("scnet", success(undefined, "ac-1"), existing)).toEqual({ username: "scnet#2", reused: true });
  });

  it("没有身份且 providerId 已被占用（历史账号无 uid）→ 开新座位", () => {
    expect(accountKeyOf("scnet", success(), [{ username: "scnet" }]).username).toBe("scnet#2");
  });
});

describe("loginSessionView / emptySessionView", () => {
  it("成功视图带 username；失败视图无 url", () => {
    const session: LoginSession = {
      id: "s1", providerId: "p", methodIndex: 0, state: "success", inputs: {},
      result: { type: "success", key: "k" },
    };
    const view = loginSessionView(session, "p");
    expect(view).toMatchObject({ sessionId: "s1", state: "success", needsCode: false, username: "p" });
    expect(view.url).toBeUndefined();
  });

  it("awaiting_code 视图 needsCode=true 且带 url", () => {
    const session: LoginSession = { id: "s2", providerId: "p", methodIndex: 1, state: "awaiting_code", inputs: {}, url: "https://x" };
    const view = loginSessionView(session);
    expect(view.needsCode).toBe(true);
    expect(view.url).toBe("https://x");
  });

  it("空会话视图（会话不存在/校验失败）回显 id", () => {
    const view = emptySessionView("s-missing", "会话不存在或已结束");
    expect(view).toMatchObject({ sessionId: "s-missing", state: "failed", error: "会话不存在或已结束" });
  });
});
