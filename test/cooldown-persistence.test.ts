/**
 * 端点冷却持久化 —— **SQLite 实机** round-trip(2026-12-15 用户定案
 * 「持久化按端点」,任务卡 docs/cooldown-persistence-task.md §3.3/§五)。
 *
 * 为什么要实机测(而不是只在 core 层用假 store):持久化的**核心价值**是
 * 「进程重启后冷却还在」—— 假 store 测不出 SQL 写错、列名对不上、事务没提交
 * 这些真会出事的形态。这里用临时目录里的真 SQLite 库跑完整往返:
 * 写 → **关库重开**(模拟进程重启)→ 读回 → 断言冷却仍在。
 *
 * 零网络:不碰 DSH、不连任何上游。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { HealthRegistry } from "@as-one/core/src/router/health.js";
import { createEndpointCooldownStore } from "../src/setup.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-cooldown-"));
}

const EP = "workrally/glm-4@workrally/石英";

describe("endpoint_cooldown 持久化(SQLite 实机)", () => {
  let dir: string;

  beforeAll(() => {
    dir = makeTmpDir();
  });

  afterAll(() => {
    // 临时目录由系统清理;这里不删用户数据(测试目录是 mkdtemp 出来的)。
    void dir;
  });

  it("写 → 关库重开 → 冷却仍在(fails / lastError / 冷却截止一并读回)", () => {
    const dbPath = join(dir, "case1.db");
    const EP = "workrally/glm-4@workrally/石英";
    // 第一次开库:写入一条冷却。
    const db1 = openDatabase(dbPath);
    const store1 = createEndpointCooldownStore(db1);
    const reg1 = new HealthRegistry({ wallNow: () => 1_700_000_000, store: store1 });
    reg1.note(EP, {
      ok: false,
      error: "WorkRally 积分不足",
      kind: "bad_request",
      status: 402,
      now: 1_700_000_000,
      until: 1_700_064_000,
    });
    // 行真的进了表(不是只在内存里)。
    const rows = db1.raw
      .prepare("SELECT endpoint_id, cooldown_until, fails FROM endpoint_cooldown")
      .all();
    expect(rows).toHaveLength(1);
    db1.close();

    // 关库重开(模拟进程重启 / HMR 重建 HealthRegistry)。
    const db2 = openDatabase(dbPath);
    const store2 = createEndpointCooldownStore(db2);
    const reg2 = new HealthRegistry({ wallNow: () => 1_700_000_000, store: store2 });
    const rec = reg2.get(EP);
    expect(rec.fails).toBe(1);
    expect(rec.lastError).toBe("WorkRally 积分不足");
    expect(rec.lastKind).toBe("bad_request");
    expect(rec.lastStatus).toBe(402);
    expect(rec.cooldownUntil).toBe(1_700_064_000);
    // 仍在冷却中(选路会把它排除)。
    expect(reg2.cooled(1_700_000_000)).toHaveLength(1);
    db2.close();
  });

  it("过期的冷却行 → 读回后不算冷却中(fails 保留)", () => {
    const dbPath = join(dir, "case2.db");
    const EP = "codearts/glm-4@codearts/账号1";
    const db1 = openDatabase(dbPath);
    const store1 = createEndpointCooldownStore(db1);
    const reg1 = new HealthRegistry({ wallNow: () => 1_700_000_000, store: store1 });
    reg1.note(EP, {
      ok: false,
      error: "早该过期",
      kind: "upstream",
      status: 500,
      now: 1_700_000_000,
      until: 1_700_000_100,
    });
    db1.close();

    const db2 = openDatabase(dbPath);
    const reg2 = new HealthRegistry({
      wallNow: () => 1_700_000_200,
      store: createEndpointCooldownStore(db2),
    });
    expect(reg2.get(EP).fails).toBe(1);
    expect(reg2.cooled(1_700_000_200)).toHaveLength(0);
    db2.close();
  });

  it("成功一次 → 行被删(「没有记录 = 可用」;重启不得复活已解除的冷却)", () => {
    const dbPath = join(dir, "case3.db");
    const EP = "mrouter/dsvip@ mrouter/账号2".replace(" ", "");
    const db1 = openDatabase(dbPath);
    const store1 = createEndpointCooldownStore(db1);
    const reg1 = new HealthRegistry({ wallNow: () => 1_700_000_000, store: store1 });
    reg1.note(EP, {
      ok: false,
      error: "boom",
      kind: "upstream",
      status: 500,
      now: 1_700_000_000,
      until: 1_700_000_900,
    });
    expect(db1.raw.prepare("SELECT COUNT(*) AS n FROM endpoint_cooldown").get()).toEqual({
      n: 1,
    });
    // 成功 → noteSuccess 清零 → 空记录 → 删行。
    reg1.note(EP, { ok: true, now: 1_700_000_010 });
    expect(db1.raw.prepare("SELECT COUNT(*) AS n FROM endpoint_cooldown").get()).toEqual({
      n: 0,
    });
    db1.close();

    const db2 = openDatabase(dbPath);
    const reg2 = new HealthRegistry({
      wallNow: () => 1_700_000_020,
      store: createEndpointCooldownStore(db2),
    });
    expect(reg2.snapshot().tracked).toBe(0);
    db2.close();
  });

  it("老库(没有该表)开库即建表 —— CREATE TABLE IF NOT EXISTS 每次开库执行,无需迁移脚本", () => {
    // 模拟「升级前的老库」:建一个只含旧表的库,再开一次 as-one 库。
    const legacy = openDatabase(join(dir, "legacy.db"));
    legacy.raw.exec("DROP TABLE endpoint_cooldown");
    legacy.close();

    const reopened = openDatabase(join(dir, "legacy.db"));
    const names = reopened.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'endpoint_cooldown'")
      .all();
    expect(names).toHaveLength(1);
    reopened.close();
  });
});
