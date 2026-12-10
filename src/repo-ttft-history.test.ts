/**
 * AppSchedulerRepo.ttftHistoryOf 口径测试(用户 2026-12-10 定案)。
 *
 * 必须与模型总览页 panel/models.ts:modelDayStats() 同源:最近一个有计时数据的
 * 日子决定 avg,不能把更早更慢的日子混进来。改口径要同步改 modelDayStats。
 */
import { describe, expect, it } from "vitest";
import type { AsOneDatabase } from "@as-one/core/src/db/database.js";
import type { ProviderRegistry } from "@as-one/core/src/config/providers.js";

import { AppSchedulerRepo, type RepoEnv } from "./repo.js";

type Row = {
  day: string;
  provider: string;
  model: string;
  latency_sum_ms: number;
  ttft_sum_ms: number;
  ttft_requests: number;
};

function repoWithRows(rows: Row[]): AppSchedulerRepo {
  const db = {
    statsDaily: {
      // AppSchedulerRepo 内部自行按 provider/model/day 过滤;这里只模拟全量读取。
      range: () => rows,
    },
  } as unknown as AsOneDatabase;
  return new AppSchedulerRepo(db, {} as ProviderRegistry, {} as RepoEnv);
}

describe("AppSchedulerRepo.ttftHistoryOf", () => {
  it("最近一天有数据 + 更早一天更慢 → 只按最近那天算(不混近 N 天)", () => {
    const repo = repoWithRows([
      { day: "2026-12-10", provider: "p", model: "m", latency_sum_ms: 100, ttft_sum_ms: 400, ttft_requests: 2 },
      { day: "2026-12-09", provider: "p", model: "m", latency_sum_ms: 100, ttft_sum_ms: 2000, ttft_requests: 2 },
    ]);
    expect(repo.ttftHistoryOf([["p", "m"]])).toEqual(
      new Map([["p/m", { avgMs: 200, samples: 2 }]]),
    );
  });

  it("最近一天计时列不全 > 0 → 跳过,继续找更早的有效日", () => {
    const repo = repoWithRows([
      { day: "2026-12-10", provider: "p", model: "m", latency_sum_ms: 0, ttft_sum_ms: 400, ttft_requests: 2 },
      { day: "2026-12-09", provider: "p", model: "m", latency_sum_ms: 100, ttft_sum_ms: 800, ttft_requests: 2 },
    ]);
    expect(repo.ttftHistoryOf([["p", "m"]])).toEqual(
      new Map([["p/m", { avgMs: 400, samples: 2 }]]),
    );
  });

  it("无样本键不出现(调用方视为待探测)", () => {
    const repo = repoWithRows([]);
    expect(repo.ttftHistoryOf([["p", "m"]])).toEqual(new Map());
  });
});
