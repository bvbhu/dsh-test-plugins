/**
 * sensenova 额度判定的**按模型选池**测试(用户 2026-12-16 定案)。
 *
 * 需求原话:「调整 sensenova 渠道,Flash Lite(正则匹配模型 id 中的 flash lite)
 * 系列模型不受显示的通用积分额度影响(通用积分额度为 0 时不拦截 Flash Lite
 * 模型调用)」。
 *
 * 平台把额度拆成两个池:通用池(`default`,所有 Free 模型共用)与
 * Flash-Lite 专属池(`dedicated`,只有 Flash-Lite 系列能花)。截图实况:
 * 通用池余量 0、专属池满额 120,000 —— 只按通用池判会把有钱的 Flash-Lite 拦掉。
 *
 * 这里直接测面板层的纯函数(选池 + 三态 + 重置点),不碰网络/数据库;
 * 连接器把模型传下来的那条链在 `core/connectors/sensenova.test.ts` 里测。
 */
import { describe, expect, it } from "vitest";

import {
  jwtNeedsRenewal,
  snQuotaAvailableOf,
  snQuotaPoolViewsOf,
  snQuotaResetHintOf,
} from "./sensenova.js";
import type { SensenovaPool, SensenovaQuota } from "./types.js";

/** 造一个标准三段 JWT（payload 只放 exp，够 jwtNeedsRenewal 用）。 */
function jwtWithExp(exp: number): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
  return `${header}.${payload}.sig`;
}

describe("jwtNeedsRenewal：控制台 JWT 是否需要提前续期", () => {
  const NOW = 1_800_000_000;

  it("无 JWT / 空串 → true（要先拿一个）", () => {
    expect(jwtNeedsRenewal(null, NOW)).toBe(true);
    expect(jwtNeedsRenewal(undefined, NOW)).toBe(true);
    expect(jwtNeedsRenewal("", NOW)).toBe(true);
    expect(jwtNeedsRenewal("   ", NOW)).toBe(true);
  });

  it("exp 已过 → true", () => {
    expect(jwtNeedsRenewal(jwtWithExp(NOW - 1), NOW)).toBe(true);
  });

  it("exp 在 lead 内 → true（默认 300s 提前量）", () => {
    expect(jwtNeedsRenewal(jwtWithExp(NOW + 299), NOW)).toBe(true);
    expect(jwtNeedsRenewal(jwtWithExp(NOW + 300), NOW)).toBe(true);
  });

  it("exp 在 lead 外 → false（还早，别频繁续期）", () => {
    expect(jwtNeedsRenewal(jwtWithExp(NOW + 301), NOW)).toBe(false);
    expect(jwtNeedsRenewal(jwtWithExp(NOW + 3600), NOW)).toBe(false);
  });

  it("自定义 leadS 生效", () => {
    const jwt = jwtWithExp(NOW + 600);
    expect(jwtNeedsRenewal(jwt, NOW, 300)).toBe(false);
    expect(jwtNeedsRenewal(jwt, NOW, 900)).toBe(true);
  });

  it("畸形 / 非标准 JWT（解析不出 exp）→ false（别为此反复登录）", () => {
    expect(jwtNeedsRenewal("not-a-jwt", NOW)).toBe(false);
    expect(jwtNeedsRenewal("a.b.c", NOW)).toBe(false); // b 不是合法 base64 JSON
    // 无 exp 的标准三段 JWT
    const noExp = `h.${Buffer.from("{}").toString("base64url")}.s`;
    expect(jwtNeedsRenewal(noExp, NOW)).toBe(false);
  });
});

/**
 * 一个池的形状。`window` 用同一组窗口字段,`name` 走面板字段名(不是 core 的
 * `pool_name`)—— 正是 `snQuotaPoolViewsOf` 要映射的那一处。
 */
function pool(opts: {
  name: string;
  type: string;
  w5?: number | null;
  w7?: number | null;
  w5ResetAt?: number | null;
  w7ResetAt?: number | null;
}): SensenovaPool {
  const w5 = opts.w5 === undefined ? null : opts.w5;
  const w7 = opts.w7 === undefined ? null : opts.w7;
  return {
    pool_type: opts.type,
    name: opts.name,
    w5_limit: w5 === null ? null : 120000,
    w5_used: null,
    w5_remaining: w5,
    w5_reset_at: opts.w5ResetAt ?? null,
    w7_limit: w7 === null ? null : 1200000,
    w7_used: null,
    w7_remaining: w7,
    w7_reset_at: opts.w7ResetAt ?? null,
    grant_balance: null,
    grant_expiry: null,
    grant_expiring_balance: null,
  };
}

/** 截图实况:通用池(pool_type=default)与 Flash-Lite 专属池各一组窗口余量。 */
function quota(opts: {
  general?: { w5: number | null; w7: number | null; w5ResetAt?: number; w7ResetAt?: number };
  dedicated?: { w5: number | null; w7: number | null; w5ResetAt?: number; w7ResetAt?: number };
  /** 专属池的池名,默认取上游人话名。 */
  dedicatedName?: string;
}): SensenovaQuota {
  const pools: SensenovaPool[] = [];
  if (opts.general) {
    pools.push(
      pool({
        name: "通用积分池",
        type: "default",
        w5: opts.general.w5,
        w7: opts.general.w7,
        w5ResetAt: opts.general.w5ResetAt,
        w7ResetAt: opts.general.w7ResetAt,
      }),
    );
  }
  if (opts.dedicated) {
    pools.push(
      pool({
        name: opts.dedicatedName ?? "Flash-Lite专属积分池",
        type: "dedicated",
        w5: opts.dedicated.w5,
        w7: opts.dedicated.w7,
        w5ResetAt: opts.dedicated.w5ResetAt,
        w7ResetAt: opts.dedicated.w7ResetAt,
      }),
    );
  }
  return {
    account: "buhhuv",
    pools,
    grant_balance: null,
    plan: "Free Plan",
    fetched_at: 1794000000000,
    remaining: null,
    expires_at: null,
  };
}

const FLASH_LITE = "sensenova-6.8-flash-lite";

describe("snQuotaPoolViewsOf", () => {
  it("把面板的 name 映射成判定用的 pool_name(其余字段原样带过)", () => {
    const views = snQuotaPoolViewsOf(quota({
      general: { w5: 0, w7: 0 },
      dedicated: { w5: 120000, w7: 1200000 },
    }));
    expect(views.map((v) => v.pool_name)).toEqual(["通用积分池", "Flash-Lite专属积分池"]);
    expect(views.map((v) => v.pool_type)).toEqual(["default", "dedicated"]);
    expect(views[1]!.w5_remaining).toBe(120000);
  });
});

describe("snQuotaAvailableOf:通用池见底不拦 Flash-Lite", () => {
  const realWorld = () => quota({
    general: { w5: 0, w7: 0 },
    dedicated: { w5: 120000, w7: 1200000 },
  });

  it("Flash Lite + 通用池 0 + 专属池有量 → true(不被跳过)", () => {
    expect(snQuotaAvailableOf(realWorld(), FLASH_LITE)).toBe(true);
    // 裸模型名 / 带渠道前缀的全 id 也要认
    expect(snQuotaAvailableOf(realWorld(), "6.8-flash-lite")).toBe(true);
    expect(snQuotaAvailableOf(realWorld(), "sensenova/6.8-flash-lite")).toBe(true);
  });

  it("普通模型 + 通用池 0 → false(回归:不能被顺手放行)", () => {
    expect(snQuotaAvailableOf(realWorld(), "deepseek-v3")).toBe(false);
    expect(snQuotaAvailableOf(realWorld(), "")).toBe(false);
  });

  it("Flash Lite + 专属池也没量 → false(专属池不是免死金牌)", () => {
    const bothEmpty = quota({
      general: { w5: 0, w7: 0 },
      dedicated: { w5: 0, w7: 0 },
    });
    expect(snQuotaAvailableOf(bothEmpty, FLASH_LITE)).toBe(false);
  });

  it("Flash Lite 但快照里没有专属池 → null(未知,不拿通用池冒充)", () => {
    const generalOnly = quota({ general: { w5: 0, w7: 0 } });
    expect(snQuotaAvailableOf(generalOnly, FLASH_LITE)).toBeNull();
  });

  it("两个窗口都没数据 / 没有快照 → null(fail-open 语义不变)", () => {
    const noWindows = quota({
      general: { w5: null, w7: null },
      dedicated: { w5: null, w7: null },
    });
    expect(snQuotaAvailableOf(noWindows, FLASH_LITE)).toBeNull();
    expect(snQuotaAvailableOf(noWindows, "deepseek-v3")).toBeNull();
    expect(snQuotaAvailableOf(null, FLASH_LITE)).toBeNull();
    expect(snQuotaAvailableOf(undefined, "deepseek-v3")).toBeNull();
  });

  it("专属池 5h 见底但周还有 → false(两窗口是「与」关系)", () => {
    const w5Empty = quota({
      general: { w5: 0, w7: 0 },
      dedicated: { w5: 0, w7: 900000 },
    });
    expect(snQuotaAvailableOf(w5Empty, FLASH_LITE)).toBe(false);
  });

  it("多个专属池:管 Flash-Lite 的那个说话,别的专属池见底不算", () => {
    const multi: SensenovaQuota = {
      ...quota({
        general: { w5: 0, w7: 0 },
        dedicated: { w5: 120000, w7: 1200000 },
      }),
      pools: [
        pool({ name: "通用积分池", type: "default", w5: 0, w7: 0 }),
        pool({ name: "某模型专属池", type: "dedicated", w5: 0, w7: 0 }),
        pool({ name: "Flash-Lite专属积分池", type: "dedicated", w5: 120000, w7: 1200000 }),
      ],
    };
    expect(snQuotaAvailableOf(multi, FLASH_LITE)).toBe(true);
  });
});

describe("snQuotaResetHintOf:按模型选池读重置点", () => {
  it("Flash Lite 专属池见底 → 用专属池的重置点(不是通用池的)", () => {
    const q = quota({
      general: { w5: 50000, w7: 900000, w5ResetAt: 1800000000, w7ResetAt: 1800604800 },
      dedicated: { w5: 0, w7: 900000, w5ResetAt: 1794007200, w7ResetAt: 1800604800 },
    });
    // 专属池 5h 用光 → 恢复点是专属池的 5h 重置(epoch 秒 → ms)
    expect(snQuotaResetHintOf(q, FLASH_LITE)).toBe(1794007200 * 1000);
    // 普通模型看通用池 —— 通用池还有余量,两侧都不算"用光",退到较近的重置点
    expect(snQuotaResetHintOf(q, "deepseek-v3")).toBe(1800000000 * 1000);
  });

  it("专属池 5h 与周都用光 → 取较近(先恢复)的那个", () => {
    const q = quota({
      general: { w5: 0, w7: 0, w5ResetAt: 1800000000, w7ResetAt: 1800604800 },
      dedicated: { w5: 0, w7: 0, w5ResetAt: 1794007200, w7ResetAt: 1800604800 },
    });
    expect(snQuotaResetHintOf(q, FLASH_LITE)).toBe(1794007200 * 1000);
  });

  it("Flash Lite 但没有专属池 / 没有快照 → null(交给连接器兜底)", () => {
    expect(snQuotaResetHintOf(quota({ general: { w5: 0, w7: 0 } }), FLASH_LITE)).toBeNull();
    expect(snQuotaResetHintOf(null, FLASH_LITE)).toBeNull();
  });

  it("知道重置点但余量读不到 → 保守给较近的那个", () => {
    const q = quota({
      general: { w5: null, w7: null, w5ResetAt: 1800000000, w7ResetAt: 1800604800 },
    });
    expect(snQuotaResetHintOf(q, "deepseek-v3")).toBe(1800000000 * 1000);
  });
});
