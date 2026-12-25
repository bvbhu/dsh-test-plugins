/**
 * 请求日志档位面板读写回归(用户 2026-12-19 定案「新增仅元数据档位并优先展示」)。
 *
 * 钉住三件事:
 * 1. getRequestLog 回传的 content_modes 顺序 = metadata / structure / off / full / edges
 *    —— 后端给什么顺序,UI 就展示什么顺序(前端不重排),精简档位必须在最上面;
 * 2. setRequestLog 白名单接受 metadata,非法档位仍被拒(不写入库);
 * 3. getRequestLog 的 parseContentMode 认得 metadata(库里存了就能回显)。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createOverviewDomain } from "./overview.js";
import { REQUEST_LOG_CONTENT_MODES } from "./constants.js";
import type { PanelContext } from "./context.js";

interface RepoFake {
  rows: Map<string, string>;
  get(key: string): { k: string; v: string | null } | undefined;
  set(key: string, value: string | null): void;
}

function makeRepo(seed: Record<string, string> = {}): RepoFake {
  const rows = new Map(Object.entries(seed));
  return {
    rows,
    get(key) {
      return rows.has(key) ? { k: key, v: rows.get(key) ?? null } : undefined;
    },
    set(key, value) {
      if (value === null) rows.delete(key);
      else rows.set(key, value);
    },
  };
}

function ctxWith(setting: RepoFake, dataDir: string): PanelContext {
  return {
    db: {
      setting,
      statsDaily: { counters: () => ({ stats_rows: 0, last_24h: 0, errors: 0 }) },
    },
    dataDir,
    keyProvider: { getKey: () => "sk-test" },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
  } as unknown as PanelContext;
}

const deps = { realModelMap: () => new Map() };

describe("请求日志档位(metadata/errors 仅元数据档)", () => {
  it("content_modes 顺序:metadata/errors 在结构与正文档位前", async () => {
    expect(REQUEST_LOG_CONTENT_MODES.map((m) => m.value)).toEqual([
      "metadata",
      "errors",
      "structure",
      "off",
      "full",
      "edges",
    ]);
    // label 是中文说明,metadata 明说「不记正文」
    const metadata = REQUEST_LOG_CONTENT_MODES.find((m) => m.value === "metadata")!;
    expect(metadata.label).toContain("不记正文");

    const dir = mkdtempSync(join(tmpdir(), "as-one-reqlog-panel-"));
    try {
      const dom = createOverviewDomain(ctxWith(makeRepo(), dir), deps);
      const status = await dom.methods.getRequestLog();
      expect(status.content_modes.map((m) => m.value)).toEqual([
        "metadata",
        "errors",
        "structure",
        "off",
        "full",
        "edges",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("setRequestLog 白名单接受 metadata 并落库;getRequestLog 回显 metadata", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-reqlog-panel-"));
    try {
      const setting = makeRepo();
      const dom = createOverviewDomain(ctxWith(setting, dir), deps);

      const saved = await dom.methods.setRequestLog({ content_mode: "metadata" });
      expect(saved.ok).toBe(true);
      expect(setting.rows.get("request_log.content_mode")).toBe("metadata");
      // 回显经 parseContentMode(白名单必须认得 metadata,否则会退回 off)
      expect((await dom.methods.getRequestLog()).content_mode).toBe("metadata");

      // 六档全部接受
      for (const mode of ["metadata", "errors", "off", "structure", "full", "edges"] as const) {
        expect((await dom.methods.setRequestLog({ content_mode: mode })).ok).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("setRequestLog 非法档位被拒且不落库", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-reqlog-panel-"));
    try {
      const setting = makeRepo();
      const dom = createOverviewDomain(ctxWith(setting, dir), deps);
      const res = await dom.methods.setRequestLog({ content_mode: "banana" as "off" });
      expect(res.ok).toBe(false);
      expect(res.message).toContain("metadata");
      expect(setting.rows.get("request_log.content_mode")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("请求日志滚动清理参数(用户 2026-12-25 定案)", () => {
  it("getRequestLog 缺省回显 5 天 / 16 MB，size_bytes 统计全部匹配文件", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-reqlog-panel-"));
    try {
      const logs = join(dir, "logs");
      mkdirSync(logs, { recursive: true });
      // 造 35 个匹配文件，验证不再截最近 30 个
      for (let i = 1; i <= 35; i += 1) {
        const day = `2026${String(Math.floor((i - 1) / 31) + 1).padStart(2, "0")}${String(((i - 1) % 31) + 1).padStart(2, "0")}`;
        writeFileSync(join(logs, `requests-${day}.jsonl`), "x".repeat(10));
      }
      const dom = createOverviewDomain(ctxWith(makeRepo(), dir), deps);
      const status = await dom.methods.getRequestLog();
      expect(status.retention_days).toBe(5);
      expect(status.max_total_mb).toBe(16);
      expect(status.size_bytes).toBe(350);
      expect(status.log_files).toHaveLength(35);
      expect(status.counters?.written).toBe(35);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("setRequestLog 接受新键并落库、getRequestLog 回显；越界/非数字被拒且不落库", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-reqlog-panel-"));
    try {
      const setting = makeRepo();
      const dom = createOverviewDomain(ctxWith(setting, dir), deps);
      expect((await dom.methods.setRequestLog({ retention_days: 30, max_total_mb: 100 })).ok).toBe(true);
      expect(setting.rows.get("request_log.retention_days")).toBe("30");
      expect(setting.rows.get("request_log.max_total_mb")).toBe("100");
      const status = await dom.methods.getRequestLog();
      expect(status.retention_days).toBe(30);
      expect(status.max_total_mb).toBe(100);

      for (const days of [0, -1, 366, 1.5, Number.NaN]) {
        expect((await dom.methods.setRequestLog({ retention_days: days })).ok).toBe(false);
      }
      for (const mb of [0, -1, 4097, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect((await dom.methods.setRequestLog({ max_total_mb: mb })).ok).toBe(false);
      }
      expect(setting.rows.get("request_log.retention_days")).toBe("30");
      expect(setting.rows.get("request_log.max_total_mb")).toBe("100");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("setRequestLog 先校验全部字段再写库（避免半写）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-reqlog-panel-"));
    try {
      const setting = makeRepo();
      const dom = createOverviewDomain(ctxWith(setting, dir), deps);
      const res = await dom.methods.setRequestLog({
        content_mode: "metadata",
        retention_days: 0,
      });
      expect(res.ok).toBe(false);
      expect(setting.rows.get("request_log.content_mode")).toBeUndefined();
      expect(setting.rows.get("request_log.retention_days")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
