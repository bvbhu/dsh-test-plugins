/**
 * bot-mhy 行 —— 签到「记录当日签到 + 启动补签」单测（用户 2026-12-07 定案）。
 *
 * 纯逻辑测试：注入假 clock + 假 deps，不起真实进程、不发真实网络。
 * 覆盖任务卡 7 条场景：
 *   ① 昨天 lastDate + 已过签到时刻 → 补一次，通知标「补签」
 *   ② lastDate == 今天 → 不补
 *   ③ lastDate 空 + 已过 → 补
 *   ④ 未到签到时刻 + 昨天 → 不补
 *   ⑤ signin.enabled=false → 不补
 *   ⑥ 成功 → 写 lastDate=今天；失败 → 不写、不清空、不重试、warn 一次
 *   ⑦ 跨日：23:59 成功写当天 → 次日判「今天没签」
 */
import { describe, expect, it } from "vitest";
import {
  acquireSigninClaim,
  executeSignin,
  planSigninCatchup,
  shanghaiClock,
  startCatchupSignin,
  SIGNIN_CLAIM_KEY,
  SIGNIN_LAST_DATE_KEY,
  type BotMhySigninPayload,
  type SigninDeps,
  type SigninKind,
  type SignResultFile,
} from "./bot-mhy-row.js";

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 构造「上海本地某个时刻」对应的 Date（注入 clock 用）。 */
function atShanghai(year: number, month: number, day: number, hh: number, mm: number): Date {
  return new Date(Date.UTC(year, month - 1, day, hh, mm) - SHANGHAI_OFFSET_MS);
}

/** 假签到结果文件：一个账号、一个游戏成功。 */
function okResultFile(time: string): {
  time: string;
  ok: boolean;
  okCount: number;
  results: Array<{
    qq: string;
    ltuid: string;
    ok: boolean;
    games: Array<{ game: string; uid: string; nick: string; status: string; text: string }>;
  }>;
} {
  return {
    time,
    ok: true,
    okCount: 1,
    results: [
      {
        qq: "3187192488",
        ltuid: "309046837",
        ok: true,
        games: [
          { game: "原神", uid: "100000001", nick: "旅行者", status: "success", text: "签到成功" },
        ],
      },
    ],
  };
}

/** 假 deps 记录器。 */
function makeHarness(
  options: {
    ok?: boolean;
    summary?: string;
    file?: SignResultFile | null;
    throwOnRun?: Error;
  } = {},
): {
  deps: SigninDeps;
  runs: number;
  notified: string[];
  emitted: BotMhySigninPayload[];
  written: string[];
  warns: string[];
  infos: string[];
} {
  const state = {
    runs: 0,
    notified: [] as string[],
    emitted: [] as BotMhySigninPayload[],
    written: [] as string[],
    warns: [] as string[],
    infos: [] as string[],
  };
  const deps: SigninDeps = {
    runScript: async () => {
      state.runs += 1;
      if (options.throwOnRun) throw options.throwOnRun;
      return { ok: options.ok ?? true, summary: options.summary ?? "签到完成：1 个通行证" };
    },
    readResult: () =>
      options.file === undefined ? okResultFile("2026-12-07T05:00:00.000Z") : options.file,
    notify: async (text: string) => {
      state.notified.push(text);
    },
    emit: (payload: BotMhySigninPayload) => {
      state.emitted.push(payload);
    },
    writeLastDate: (day: string) => {
      state.written.push(day);
    },
    logger: {
      info: (message: string) => {
        state.infos.push(message);
      },
      warn: (message: string) => {
        state.warns.push(message);
      },
    },
  };
  // Object.assign：deps 与计数同属一个对象，计数是活引用。
  return Object.assign(state, { deps });
}

/** 让 fire-and-forget 的 promise 落定。 */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("shanghaiClock", () => {
  it("UTC 时刻 → 上海本地日 + 当日分钟数", () => {
    // 2026-12-06T16:05Z = 上海 2026-12-07 00:05
    const clock = shanghaiClock(new Date("2026-12-06T16:05:00.000Z"));
    expect(clock.day).toBe("2026-12-07");
    expect(clock.minutes).toBe(5);
  });
});

describe("planSigninCatchup（补签判定）", () => {
  const now = atShanghai(2026, 12, 7, 13, 0);

  it("① 昨天 lastDate + 已过签到时刻 → 补一次", () => {
    const plan = planSigninCatchup({
      enabled: true,
      lastDate: "2026-12-06",
      signinTime: "00:02",
      now,
    });
    expect(plan.catchup).toBe(true);
    expect(plan.reason).toContain("2026-12-06");
  });

  it("② lastDate == 今天 → 不补（幂等）", () => {
    const plan = planSigninCatchup({
      enabled: true,
      lastDate: "2026-12-07",
      signinTime: "00:02",
      now,
    });
    expect(plan.catchup).toBe(false);
    expect(plan.reason).toContain("今日已签到");
  });

  it("③ lastDate 空 + 已过 → 补一次", () => {
    const plan = planSigninCatchup({
      enabled: true,
      lastDate: undefined,
      signinTime: "00:02",
      now,
    });
    expect(plan.catchup).toBe(true);
    expect(plan.reason).toContain("无签到记录");
  });

  it("④ 未到签到时刻 + 昨天 lastDate → 不补（交给定时）", () => {
    const plan = planSigninCatchup({
      enabled: true,
      lastDate: "2026-12-06",
      signinTime: "00:02",
      now: atShanghai(2026, 12, 7, 0, 1),
    });
    expect(plan.catchup).toBe(false);
    expect(plan.reason).toContain("尚未到");
  });

  it("⑤ signin.enabled=false → 不补（尊重开关）", () => {
    const plan = planSigninCatchup({
      enabled: false,
      lastDate: "2026-12-06",
      signinTime: "00:02",
      now,
    });
    expect(plan.catchup).toBe(false);
    expect(plan.reason).toContain("开关关闭");
  });

  it("签到时刻格式非法 → 不补（不猜）", () => {
    const plan = planSigninCatchup({
      enabled: true,
      lastDate: "2026-12-06",
      signinTime: "乱填",
      now,
    });
    expect(plan.catchup).toBe(false);
    expect(plan.reason).toContain("格式非法");
  });

  it("⑦ 跨日：昨天 23:59 签到成功 → 次日判「今天没签」", () => {
    // 前一天 23:59 成功 → lastDate = 当天
    const before = atShanghai(2026, 12, 7, 23, 59);
    expect(shanghaiClock(before).day).toBe("2026-12-07");
    // 次日 00:00（签到时刻 00:02 之前）→ 未到点，不补
    const midnight = planSigninCatchup({
      enabled: true,
      lastDate: "2026-12-07",
      signinTime: "00:02",
      now: atShanghai(2026, 12, 8, 0, 0),
    });
    expect(midnight.catchup).toBe(false);
    expect(midnight.reason).toContain("尚未到");
    // 次日 00:05（已过点）→ 判「今天没签」→ 补
    const after = planSigninCatchup({
      enabled: true,
      lastDate: "2026-12-07",
      signinTime: "00:02",
      now: atShanghai(2026, 12, 8, 0, 5),
    });
    expect(after.catchup).toBe(true);
    expect(after.reason).toContain("2026-12-07");
  });
});

describe("startCatchupSignin（行挂载后的补签触发）", () => {
  it("需要补 → 异步触发一次补签（不阻塞、不重试）", async () => {
    const kinds: SigninKind[] = [];
    const start = startCatchupSignin({
      enabled: true,
      lastDate: "2026-12-06",
      signinTime: "00:02",
      now: atShanghai(2026, 12, 7, 13, 0),
      run: async (kind) => {
        kinds.push(kind);
      },
      logger: { info: () => {}, warn: () => {} },
    });
    expect(start.triggered).toBe(true);
    await flush();
    expect(kinds).toEqual(["catchup"]);
  });

  it("不需要补 → 不触发", () => {
    let called = 0;
    const start = startCatchupSignin({
      enabled: true,
      lastDate: "2026-12-07",
      signinTime: "00:02",
      now: atShanghai(2026, 12, 7, 13, 0),
      run: async () => {
        called += 1;
      },
      logger: { info: () => {}, warn: () => {} },
    });
    expect(start.triggered).toBe(false);
    expect(called).toBe(0);
  });

  it("补签抛错 → warn 一次、不重试", async () => {
    const warns: string[] = [];
    let called = 0;
    const start = startCatchupSignin({
      enabled: true,
      lastDate: "2026-12-06",
      signinTime: "00:02",
      now: atShanghai(2026, 12, 7, 13, 0),
      run: async () => {
        called += 1;
        throw new Error("yunzai 目录不存在");
      },
      logger: { info: () => {}, warn: (m: string) => warns.push(m) },
    });
    expect(start.triggered).toBe(true);
    await flush();
    await flush();
    expect(called).toBe(1);
    expect(warns.filter((w) => w.includes("补签失败"))).toHaveLength(1);
  });
});

/** 最小 SQL 假库：BEGIN IMMEDIATE 串行化，模拟两个实例共享 bot_setting。 */
function makeFakeSql(seed: Record<string, string> = {}): {
  raw: {
    exec(sql: string): unknown;
    prepare(sql: string): { get(...p: unknown[]): unknown; run(...p: unknown[]): unknown };
  };
  values: Map<string, string>;
  transactions: number;
} {
  const values = new Map(Object.entries(seed));
  let inTx = false;
  const state = { values, transactions: 0 };
  const raw = {
    exec(sql: string): unknown {
      if (sql === "BEGIN IMMEDIATE") {
        if (inTx) throw new Error("cannot start a transaction within a transaction");
        inTx = true;
        state.transactions += 1;
      } else if (sql === "COMMIT" || sql === "ROLLBACK") {
        inTx = false;
      }
      return undefined;
    },
    prepare(sql: string): { get(...p: unknown[]): unknown; run(...p: unknown[]): unknown } {
      const isSelect = /^SELECT/u.test(sql);
      return isSelect
        ? { get: (key: unknown) => ({ v: values.get(String(key)) ?? null }), run: () => undefined }
        : { get: () => undefined, run: (key: unknown, value: unknown) => {
            values.set(String(key), String(value));
            return undefined;
          } };
    },
  };
  return Object.assign(state, { raw });
}

describe("acquireSigninClaim（跨实例当天执行权抢占）", () => {
  it("双实例共享库：只有第一个抢到，第二个被挡且不执行脚本/不通知", async () => {
    const db = makeFakeSql();
    const claimFor = (): boolean =>
      acquireSigninClaim(db.raw, SIGNIN_LAST_DATE_KEY, SIGNIN_CLAIM_KEY, "2026-12-08").acquired;
    // 模拟两个 DSH 实例在同一晚挂载：先后调用事务抢占（串行化后第二个读到新值）。
    expect(claimFor()).toBe(true);
    expect(claimFor()).toBe(false);
    expect(String(db.values.get(SIGNIN_CLAIM_KEY) ?? "").startsWith("2026-12-08#")).toBe(true);

    const h = makeHarness();
    h.deps.claim = () => claimFor();
    await executeSignin(h.deps, "scheduled", atShanghai(2026, 12, 8, 0, 17));
    expect(h.runs).toBe(0);
    expect(h.notified).toHaveLength(0);
    expect(h.emitted).toHaveLength(0);
    expect(h.written).toHaveLength(0);
    expect(h.infos.some((m) => m.includes("已被抢占"))).toBe(true);
  });

  it("lastDate=今天 → 不抢（已签过）；claim 是昨天的 → 今天可重新抢", () => {
    const signed = makeFakeSql({ [SIGNIN_LAST_DATE_KEY]: "2026-12-08" });
    expect(acquireSigninClaim(signed.raw, SIGNIN_LAST_DATE_KEY, SIGNIN_CLAIM_KEY, "2026-12-08").acquired).toBe(false);
    expect(signed.values.has(SIGNIN_CLAIM_KEY)).toBe(false);

    const stale = makeFakeSql({ [SIGNIN_CLAIM_KEY]: "2026-12-07#123#456" });
    expect(acquireSigninClaim(stale.raw, SIGNIN_LAST_DATE_KEY, SIGNIN_CLAIM_KEY, "2026-12-08").acquired).toBe(true);
    expect(String(stale.values.get(SIGNIN_CLAIM_KEY)).startsWith("2026-12-08#")).toBe(true);
  });

  it("SQL 不可用时放行（fail-open，不饿死定时签到）", () => {
    expect(
      acquireSigninClaim(undefined, SIGNIN_LAST_DATE_KEY, SIGNIN_CLAIM_KEY, "2026-12-08").acquired,
    ).toBe(true);
  });
});

describe("executeSignin（定时与补签共用的执行函数）", () => {
  const now = atShanghai(2026, 12, 7, 13, 0);

  it("⑥ 成功 → 写 lastDate=今天（上海本地日）+ emit + 通知", async () => {
    const h = makeHarness({ ok: true, file: okResultFile("2026-12-07T05:00:00.000Z") });
    const res = await executeSignin(h.deps, "scheduled", now);
    expect(res.ok).toBe(true);
    expect(h.written).toEqual(["2026-12-07"]);
    expect(h.emitted).toEqual([{ ok: true, summary: "签到完成：1 个通行证" }]);
    expect(h.notified[0]).toContain("米游社 309046837");
    expect(h.notified[0]).not.toContain("补签");
  });

  it("⑥ 失败 → 不写 lastDate、不清空旧值、warn 一次", async () => {
    const h = makeHarness({
      ok: false,
      summary: "签到失败：0 个通行证",
      file: {
        time: "2026-12-07T05:00:00.000Z",
        ok: false,
        okCount: 0,
        results: [
          {
            qq: "3187192488",
            ltuid: "309046837",
            ok: false,
            games: [
              { game: "原神", uid: "100000001", nick: "旅行者", status: "failed", text: "签到功能维护中" },
            ],
          },
        ],
      },
    });
    const res = await executeSignin(h.deps, "scheduled", now);
    expect(res.ok).toBe(false);
    expect(h.written).toEqual([]);
    expect(h.warns.filter((w) => w.includes("签到失败：0 个通行证"))).toHaveLength(1);
    // 失败也要通知（口径与改造前一致）
    expect(h.notified).toHaveLength(1);
  });

  it("① 补签 → 通知标题标「补签」", async () => {
    const h = makeHarness({ ok: true, file: okResultFile("2026-12-07T05:00:00.000Z") });
    await executeSignin(h.deps, "catchup", now);
    expect(h.notified[0]).toContain("补签");
    expect(h.notified[0]).toContain("米游社 309046837");
    expect(h.written).toEqual(["2026-12-07"]);
  });

  it("结果文件是旧的（不是今天这次）→ 不写 lastDate + warn", async () => {
    const h = makeHarness({ ok: true, file: okResultFile("2026-12-05T16:05:00.000Z") });
    await executeSignin(h.deps, "catchup", now);
    expect(h.written).toEqual([]);
    expect(h.warns.some((w) => w.includes("不是今天的"))).toBe(true);
  });

  it("没有结果文件 → 不写 lastDate（无法证伪成功）", async () => {
    const h = makeHarness({ ok: true, file: null });
    await executeSignin(h.deps, "scheduled", now);
    expect(h.written).toEqual([]);
  });

  it("全部「今日已签到」（okCount=0 且无失败）→ 不发通知，只 info", async () => {
    const h = makeHarness({
      ok: true,
      file: {
        time: "2026-12-07T17:00:00.000Z",
        ok: true,
        okCount: 0,
        failedCount: 0,
        results: [
          {
            qq: "3187192488",
            ltuid: "309046837",
            ok: true,
            games: [
              { game: "崩坏2", uid: "100000001", nick: "旅行者", status: "success", text: "今日已签到~" },
            ],
          },
        ],
      },
    });
    await executeSignin(h.deps, "scheduled", now);
    expect(h.notified).toHaveLength(0);
    expect(h.infos.some((m) => m.includes("全是「今日已签到」"))).toBe(true);
  });

  it("有真实成功 → 仍通知一次（不影响原口径）", async () => {
    const h = makeHarness({ ok: true, file: okResultFile("2026-12-07T05:00:00.000Z") });
    await executeSignin(h.deps, "scheduled", now);
    expect(h.notified).toHaveLength(1);
  });
});
