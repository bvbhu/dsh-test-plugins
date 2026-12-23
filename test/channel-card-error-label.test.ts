/**
 * 渠道卡头「探测失败为什么显示登录失效」（2026-12-16 用户报「MiniMax 7565 未采集」）。
 *
 * ## 事故链
 *
 * 7565 的 refresh_token 被上游作废（HTTP 400 `this refresh token can no longer be
 * used, start a new authorization`）⇒ 探测 401 失败 ⇒ 快照 `remaining: null`。
 * 卡头旧渲染只有「`left === null` ⇒ 未采集」一条路 ⇒ 用户以为**没探过**
 * （去点刷新），实际是**登录失效**（该去重新授权）。
 *
 * 修法（三层，本文件测前两层的数据形状，纯函数层在下面）：
 * 1. `panel/channels-sync.ts`：插件额度**失败快照也写缓存**（与原生分支同口径）；
 * 2. `panel/panel.ts`：`ChannelOverviewAccount.error` 带上 `snapshot.error`；
 * 3. `panel-ui/.../ChannelsPage.tsx`：`error` 非空 ⇒ 显示「登录失效」，
 *    完整原文进 `title`（hover 可见）—— 短标签由 `shortChannelErrorLabel` 算。
 */
import { describe, expect, it } from "vitest";

import {
  channelBalanceTextOf,
  shortChannelErrorLabel,
} from "../panel-ui/pages/models/channel-card-error-label.js";

describe("shortChannelErrorLabel：卡头短标签", () => {
  it("鉴权失败（实测 7565 的完整原文）⇒ 「登录失效」", () => {
    const real =
      "minimax credit 鉴权失败(HTTP 401):凭据可能已过期(自动续期未成功: " +
      "minimax 续期被拒(HTTP 400): this refresh token can no longer be used, " +
      "start a new authorization —— 该账号的 refresh_token 已作废,需重新授权)";
    expect(shortChannelErrorLabel(real)).toBe("登录失效");
    // ⚠️ 短标签不照抄原文（卡头紧凑列，原文可能上百字）。
    expect(shortChannelErrorLabel(real).length).toBeLessThanOrEqual(4);
  });

  it("其它 401/403 形态同样辨成「登录失效」", () => {
    expect(shortChannelErrorLabel("HTTP 401 unauthorized")).toBe("登录失效");
    expect(shortChannelErrorLabel("403 forbidden")).toBe("登录失效");
    expect(shortChannelErrorLabel("凭据可能已过期")).toBe("登录失效");
  });

  it("超时 ⇒ 「超时」；钩子缺失 ⇒ 「未加载」", () => {
    expect(shortChannelErrorLabel("minimax 额度查询超时(30000ms)")).toBe("超时");
    expect(shortChannelErrorLabel("request aborted")).toBe("超时");
    expect(shortChannelErrorLabel("插件 minimax 未加载或没有 auth.usage 钩子")).toBe("未加载");
  });

  it("其余错误：剥前缀取正文前 8 字；全空 ⇒ 「读取失败」", () => {
    // 「XXX 失败(HTTP 500): 上游炸了」→ 剥掉前缀后取正文。
    expect(shortChannelErrorLabel("上游错误(HTTP 500): 上游炸了")).toBe("上游炸了");
    // 超过 8 字要截断（卡头不撑爆）。
    expect(shortChannelErrorLabel("错误: 这是一段很长很长的说明文字").length).toBe(8);
    // 全是空白 ⇒ 兜底文案（绝不给空串，那会显示成「7565 」看起来像没渲染）。
    expect(shortChannelErrorLabel("   ")).toBe("读取失败");
  });
});

describe("channelBalanceTextOf：卡头占位与错误优先（2026-12-23 用户定案）", () => {
  it("sensenova 未开启登录（frozenLogin）⇒ `-`，不显示「未采集」", () => {
    expect(
      channelBalanceTextOf({ left: null, error: "登录已冻结：上游风控中，暂不自动登录", frozenLogin: true }),
    ).toBe("-");
  });

  it("left=null 且无错误（codearts / workrally 放弃估算、未计算）⇒ `-`", () => {
    expect(channelBalanceTextOf({ left: null, error: null, frozenLogin: false })).toBe("-");
  });

  it("有 error 且 left=null ⇒ 仍显示错误短标签（错误优先，不被 `-` 覆盖）", () => {
    expect(
      channelBalanceTextOf({ left: null, error: "minimax credit 鉴权失败(HTTP 401):凭据可能已过期", frozenLogin: false }),
    ).toBe("登录失效");
    expect(
      channelBalanceTextOf({ left: null, error: "minimax 额度查询超时(30000ms)", frozenLogin: false }),
    ).toBe("超时");
  });

  it("有读数 ⇒ 千分位取整（正常数字不受占位改动影响）", () => {
    expect(channelBalanceTextOf({ left: 399.99, error: null, frozenLogin: false })).toBe("400");
    expect(channelBalanceTextOf({ left: 4635.19, error: "旧错误", frozenLogin: false })).toBe("4,635");
  });
});
