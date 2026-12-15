/**
 * AStudio 计费/签到纯逻辑单测：fetchFn 注入假上游，零真实网络。
 */
import { describe, it, expect } from "vitest";
import {
  parse_astudio_points,
  astudioProbeQuota,
  probe_astudio_quota,
  parse_astudio_pending_popups,
  astudioDailyGrantExists,
  astudioCheckin,
  astudioCheckinClaim,
} from "./astudio-usage.js";
import {
  ASTUDIO_AGENT_BASE,
  ASTUDIO_POINTS_BALANCE_PATH,
  ASTUDIO_MEMBERSHIP_PATH,
  ASTUDIO_POINTS_DETAILS_PATH,
  ASTUDIO_POPUPS_PENDING_PATH,
  ASTUDIO_POPUPS_COMPLETE_PATH,
} from "./astudio.js";
import { CheckinCredentialError } from "./checkin.js";

const BALANCE = {
  data: {
    totalBalance: 1096,
    activityBalance: 1096,
    activityTotal: 1100,
    activityNextExpireTime: "2027-01-12T21:45:51",
    memberBalance: 0,
    memberNextExpireTime: "2027-02-01T00:00:00",
    buyBalance: 0,
    sparkTotalBalance: 0,
    sparkNextExpireTime: "2027-03-01T00:00:00",
  },
};
const MEMBERSHIP = { data: { planName: "体验版", planCode: "TRIAL", active: true } };

describe("parse_astudio_points", () => {
  it("三池合计进 remaining；星火分池只展示不进 remaining；expires_at 取有余额池最早", () => {
    const snap = parse_astudio_points(BALANCE, MEMBERSHIP, "astudio:a", 1_700_000_000);
    expect(snap.credentialKey).toBe("astudio:a");
    expect(snap.remaining).toBe(1096);
    expect(snap.limit).toBeNull();
    expect(snap.error).toBeNull();
    expect(snap.expires_at).toBe(Math.floor(Date.parse("2027-01-12T21:45:51+08:00") / 1000));
    const spark = snap.packs.find((p) => p.name === "星火分池")!;
    expect(spark.counts_for_expiry).toBe(false);
    expect(spark.remain).toBe(0);
    const activity = snap.packs.find((p) => p.name === "活动积分")!;
    expect(activity.counts_for_expiry).toBe(true);
    const member = snap.packs.find((p) => p.name === "会员积分")!;
    expect(member.counts_for_expiry).toBe(true);
    const plan = snap.packs.find((p) => p.extra && (p.extra as Record<string, unknown>)["kind"] === "membership")!;
    expect(plan.name).toBe("体验版");
    expect(plan.counts_for_expiry).toBe(false);
    expect(plan.expires_at).toBeNull();
  });

  it("星火分池有余额也只进 packs，不进 remaining；有余额池最早到期剔除空池", () => {
    const balance = {
      data: {
        activityBalance: 0,
        activityNextExpireTime: "2027-01-01T00:00:00",
        memberBalance: 10,
        memberNextExpireTime: "2027-05-01T00:00:00",
        buyBalance: 20,
        buyNextExpireTime: "2027-06-01T00:00:00",
        sparkTotalBalance: 500,
        sparkNextExpireTime: "2027-01-02T00:00:00",
      },
    };
    const snap = parse_astudio_points(balance, {}, "astudio:a", 1);
    expect(snap.remaining).toBe(30);
    expect(snap.expires_at).toBe(Math.floor(Date.parse("2027-05-01T00:00:00+08:00") / 1000));
    expect(snap.packs.find((p) => p.name === "星火分池")!.remain).toBe(500);
  });

  it("全空 → remaining=0, expires_at=null（有字段但全 0）", () => {
    const snap = parse_astudio_points({ data: { activityBalance: 0, memberBalance: 0, buyBalance: 0, sparkTotalBalance: 0 } }, {}, "k", 1);
    expect(snap.remaining).toBe(0);
    expect(snap.expires_at).toBeNull();
  });

  it("缺余额字段 → remaining=null（未知不是 0）", () => {
    expect(parse_astudio_points({}, {}, "k", 1).remaining).toBeNull();
  });
});

/** 造一个记录 URL 与 headers 的假 fetch。 */
function fakeFetch(routes: Record<string, unknown>): {
  fetchFn: typeof fetch;
  calls: Array<{ url: string; init: RequestInit }>;
} {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = String(url).replace(ASTUDIO_AGENT_BASE, "");
    calls.push({ url: u, init: init ?? {} });
    const body = routes[u];
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200 });
  };
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

describe("astudioProbeQuota", () => {
  it("拉 balance + membership，合成 QuotaSnapshot", async () => {
    const { fetchFn, calls } = fakeFetch({
      [ASTUDIO_POINTS_BALANCE_PATH]: BALANCE,
      [ASTUDIO_MEMBERSHIP_PATH]: MEMBERSHIP,
    });
    const snap = await astudioProbeQuota(
      {
        credentialKey: "astudio/acct",
        provider: "astudio",
        username: "acct",
        token: "model-jwt",
        uid: "acct",
        extras: { ssoSessionId: "s", accountId: "acct", token: "t" },
      },
      { fetchFn },
    );
    expect(snap.remaining).toBe(1096);
    // ⚠️ 2026-12-13:credentialKey 与其它渠道同形(`provider/username`)——
    // 冒号键会让调度器查不到这行、provider 聚合也推不出裸 `astudio` 行,
    // 到期时间永远到不了调度器(用户报「渠道页显示 03-15,调度器 null」)。
    expect(snap.credentialKey).toBe("astudio/acct");
    expect(calls).toHaveLength(2);
    expect((calls[0]!.init.headers as Record<string, string>).Cookie).toBe("ssoSessionId=s; account_id=acct; token=t");
    expect(probe_astudio_quota).toBe(astudioProbeQuota);
  });

  it("缺 Cookie → QuotaError，不发请求", async () => {
    const { fetchFn, calls } = fakeFetch({});
    await expect(
      astudioProbeQuota(
        { credentialKey: "astudio/a", provider: "astudio", username: "a", token: "model-jwt", extras: {} },
        { fetchFn },
      ),
    ).rejects.toThrow(/缺少/);
    expect(calls).toHaveLength(0);
  });

  it("extras 里只有 cookie_token（无 token）也能构造 Cookie —— adopt 落库的真实形状", async () => {
    // SKIP_RAW_KEYS 会跳过 token 键，adopt 之后 raw_json 里只有 cookie_token。
    const { fetchFn, calls } = fakeFetch({
      [ASTUDIO_POINTS_BALANCE_PATH]: BALANCE,
      [ASTUDIO_MEMBERSHIP_PATH]: MEMBERSHIP,
    });
    const snap = await astudioProbeQuota(
      {
        credentialKey: "astudio/acct",
        provider: "astudio",
        username: "acct",
        token: "model-jwt",
        uid: "acct",
        extras: { ssoSessionId: "s", accountId: "acct", cookie_token: "sso-36" },
      },
      { fetchFn },
    );
    expect(snap.remaining).toBe(1096);
    expect((calls[0]!.init.headers as Record<string, string>).Cookie).toBe(
      "ssoSessionId=s; account_id=acct; token=sso-36",
    );
  });

  it("extras 里只有 token（历史形状）仍可用 —— 兼容手工写库/旧数据行", async () => {
    const { fetchFn, calls } = fakeFetch({
      [ASTUDIO_POINTS_BALANCE_PATH]: BALANCE,
      [ASTUDIO_MEMBERSHIP_PATH]: MEMBERSHIP,
    });
    const snap = await astudioProbeQuota(
      {
        credentialKey: "astudio/acct",
        provider: "astudio",
        username: "acct",
        token: "model-jwt",
        uid: "acct",
        extras: { ssoSessionId: "s", accountId: "acct", token: "legacy-sso" },
      },
      { fetchFn },
    );
    expect(snap.remaining).toBe(1096);
    expect((calls[0]!.init.headers as Record<string, string>).Cookie).toBe(
      "ssoSessionId=s; account_id=acct; token=legacy-sso",
    );
  });
});

describe("pending / details 解析", () => {
  it("只收 DAILY_REWARD_DIALOG + popupId 正整数 + 非空 instanceKey", () => {
    const parsed = parse_astudio_pending_popups({
      data: [
        { componentType: "DAILY_REWARD_DIALOG", popupId: 42, instanceKey: "key-1" },
        { componentType: "OTHER", popupId: 43, instanceKey: "key-2" },
        { componentType: "DAILY_REWARD_DIALOG", popupId: 0, instanceKey: "key-3" },
        { componentType: "DAILY_REWARD_DIALOG", popupId: 44, instanceKey: "" },
      ],
    });
    expect(parsed).toEqual([{ componentType: "DAILY_REWARD_DIALOG", popupId: 42, instanceKey: "key-1" }]);
  });

  it("当日 GRANT「每日登录赠送」→ 短路；其它类型/旧日期不算", () => {
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    expect(astudioDailyGrantExists({
      data: { list: [{ type: "GRANT", title: "每日登录赠送", createTime: `${today}T10:00:00` }] },
    })).toBe(true);
    expect(astudioDailyGrantExists({
      data: { list: [{ type: "GRANT", title: "每日登录赠送", createTime: "2020-01-01T10:00:00" }] },
    })).toBe(false);
    expect(astudioDailyGrantExists({ data: { list: [{ type: "CONSUME", title: "每日登录赠送" }] } })).toBe(false);
  });

  /**
   * 2026-12-15 实测形态（真实响应）：明细在 `data.items`、类型字段是 `operation`
   * —— 旧实现只认 `list`/`records` + `type`，所以「今日已签」永远判不中。
   */
  it("实测形态 data.items + operation=GRANT → 今日已签（修字段错配）", () => {
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    const details = {
      flag: true,
      code: 0,
      data: {
        total: 5,
        pageNum: 1,
        pageSize: 20,
        items: [
          {
            assetCode: "GENERAL_POINTS",
            direction: "CREDIT",
            operation: "GRANT",
            amount: 100,
            balanceAfter: 1148,
            sourceType: "ACTIVITY",
            reason: "每日登录赠送",
            createTime: `${today}T00:26:48`,
            expireTime: "2027-01-15T00:26:48",
          },
        ],
      },
    };
    expect(astudioDailyGrantExists(details)).toBe(true);
  });

  it("实测形态操作是 operation=CONSUME → 不算今日签到", () => {
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    expect(
      astudioDailyGrantExists({
        data: {
          items: [{ operation: "CONSUME", reason: "每日登录赠送", createTime: `${today}T09:00:00` }],
        },
      }),
    ).toBe(false);
  });

  it("实测形态：只有旧日期（12-14）的 GRANT → 不算今天", () => {
    expect(
      astudioDailyGrantExists({
        data: {
          items: [
            {
              operation: "GRANT",
              reason: "每日登录赠送",
              createTime: "2026-12-14T00:10:00",
            },
          ],
        },
      }),
    ).toBe(false);
  });

  it("实测形态：data.items 为空 → 不走短路（走 pending 分支）", async () => {
    const { fetchFn, calls } = fakeFetch({
      [`${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`]: {
        flag: true,
        code: 0,
        data: { total: 0, items: [] },
      },
      [ASTUDIO_POPUPS_PENDING_PATH]: { flag: true, code: 0, data: [] },
    });
    await astudioCheckin(ACCOUNT, { confirm: true, fetchFn });
    // 空明细 ⇒ 必须继续打 pending 去判断有没有弹窗。
    expect(calls.map((c) => c.url)).toEqual([
      `${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`,
      ASTUDIO_POPUPS_PENDING_PATH,
    ]);
  });
});

const ACCOUNT = {
  index: 1,
  username: "13800000000",
  ssoSessionId: "s",
  accountId: "acct",
  token: "t",
};

describe("astudioCheckin 三步", () => {
  const dayPaths = [`${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`, ASTUDIO_POPUPS_PENDING_PATH];

  it("当日已签 → details 零写短路，不发 pending/complete", async () => {
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    const { fetchFn, calls } = fakeFetch({
      [dayPaths[0]!]: { data: { list: [{ type: "GRANT", title: "每日登录赠送", createTime: `${today}T08:00:00` }] } },
      [dayPaths[1]!]: { data: [{ componentType: "DAILY_REWARD_DIALOG", popupId: 1, instanceKey: "k" }] },
    });
    const r = await astudioCheckin(ACCOUNT, { confirm: true, fetchFn });
    expect(r.already).toBe(true);
    expect(r.would_claim).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(dayPaths[0]);
  });

  it("confirm=false 干跑：只发 details + pending，不发 complete", async () => {
    const { fetchFn, calls } = fakeFetch({
      [dayPaths[0]!]: { data: { list: [] } },
      [dayPaths[1]!]: { data: [{ componentType: "DAILY_REWARD_DIALOG", popupId: 7, instanceKey: "inst" }] },
    });
    const r = await astudioCheckin(ACCOUNT, { confirm: false, fetchFn });
    expect(r.would_claim).toBe(true);
    expect(r.claimed).toBe(false);
    expect(r.popup).toEqual({ componentType: "DAILY_REWARD_DIALOG", popupId: 7, instanceKey: "inst" });
    expect(calls.map((c) => c.url)).toEqual(dayPaths);
  });

  it("confirm=true 领取：complete 带 {popupId,instanceKey}，cred=100", async () => {
    const { fetchFn, calls } = fakeFetch({
      [dayPaths[0]!]: { data: { list: [] } },
      [dayPaths[1]!]: { data: [{ componentType: "DAILY_REWARD_DIALOG", popupId: 7, instanceKey: "inst" }] },
      [ASTUDIO_POPUPS_COMPLETE_PATH]: { code: 0, message: "ok" },
    });
    const r = await astudioCheckin(ACCOUNT, { confirm: true, fetchFn });
    expect(r.claimed).toBe(true);
    expect(r.credit).toBe(100);
    expect(calls).toHaveLength(3);
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ popupId: 7, instanceKey: "inst" });
    expect(astudioCheckinClaim).toBe(astudioCheckin);
  });

  it("没有弹窗 → 不领取；业务码非 0 → 不报成功", async () => {
    const none = fakeFetch({ [dayPaths[0]!]: { data: { list: [] } }, [dayPaths[1]!]: { data: [] } });
    const noPopup = await astudioCheckin(ACCOUNT, { confirm: true, fetchFn: none.fetchFn });
    expect(noPopup.enabled).toBe(false);
    expect(noPopup.claimed).toBe(false);
    expect(none.calls).toHaveLength(2);

    const rejected = fakeFetch({
      [dayPaths[0]!]: { data: { list: [] } },
      [dayPaths[1]!]: { data: [{ componentType: "DAILY_REWARD_DIALOG", popupId: 7, instanceKey: "k" }] },
      [ASTUDIO_POPUPS_COMPLETE_PATH]: { code: 5001, message: "今日已领取" },
    });
    const r = await astudioCheckin(ACCOUNT, { confirm: true, fetchFn: rejected.fetchFn });
    expect(r.claimed).toBe(false);
    expect(r.code).toBe(5001);
  });

  it("缺 Cookie → CheckinCredentialError，不发请求", async () => {
    const { fetchFn, calls } = fakeFetch({});
    await expect(
      astudioCheckin({ index: 1, username: "u", ssoSessionId: "", accountId: "", token: "" }, { confirm: true, fetchFn }),
    ).rejects.toBeInstanceOf(CheckinCredentialError);
    expect(calls).toHaveLength(0);
  });

  it("Cookie 取值优先级：显式字段 > cookie_token > token(历史兜底)", async () => {
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    const details = { data: { list: [{ type: "GRANT", title: "每日登录赠送", createTime: `${today}T08:00:00` }] } };

    // extras 只有 cookie_token(adopt 落库形状) → 用它;显式 ssoSessionId/accountId 仍优先。
    const viaCookie = fakeFetch({ [`${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`]: details });
    await astudioCheckin(
      { index: 0, username: "u", extras: { ssoSessionId: "s", accountId: "a", cookie_token: "ck" } },
      { confirm: true, fetchFn: viaCookie.fetchFn },
    );
    expect((viaCookie.calls[0]!.init.headers as Record<string, string>).Cookie).toBe(
      "ssoSessionId=s; account_id=a; token=ck",
    );

    // extras 里 cookie_token 与 token 同时存在 → cookie_token 赢(raw 里 token 是历史遗留)。
    const both = fakeFetch({ [`${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`]: details });
    await astudioCheckin(
      { index: 0, username: "u", extras: { ssoSessionId: "s", accountId: "a", cookie_token: "ck", token: "legacy" } },
      { confirm: true, fetchFn: both.fetchFn },
    );
    expect((both.calls[0]!.init.headers as Record<string, string>).Cookie).toBe(
      "ssoSessionId=s; account_id=a; token=ck",
    );

    // 显式 account.token 优先级最高(面板调用方显式给的就该用)。
    const explicit = fakeFetch({ [`${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`]: details });
    await astudioCheckin(
      { index: 0, username: "u", token: "explicit-t", extras: { ssoSessionId: "s", accountId: "a", cookie_token: "ck" } },
      { confirm: true, fetchFn: explicit.fetchFn },
    );
    expect((explicit.calls[0]!.init.headers as Record<string, string>).Cookie).toBe(
      "ssoSessionId=s; account_id=a; token=explicit-t",
    );

    // extras 只有 token(历史形状)也仍可用。
    const legacy = fakeFetch({ [`${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`]: details });
    await astudioCheckin(
      { index: 0, username: "u", extras: { ssoSessionId: "s", accountId: "a", token: "legacy" } },
      { confirm: true, fetchFn: legacy.fetchFn },
    );
    expect((legacy.calls[0]!.init.headers as Record<string, string>).Cookie).toBe(
      "ssoSessionId=s; account_id=a; token=legacy",
    );
  });
});
