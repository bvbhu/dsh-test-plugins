import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { deleteSigninAccount, listSigninCandidates, type DatabaseWriteLike } from "./signin-candidates.js";

const SEP = "\uF03A";
const temps: string[] = [];

function makeDb(): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "as-one-signin-candidates-"));
  temps.push(dir);
  mkdirSync(join(dir, "data", "db"), { recursive: true });
  const dbPath = join(dir, "data", "db", "data.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE Users (id TEXT, name TEXT, ltuids TEXT, games TEXT)");
  db.exec("CREATE TABLE MysUsers (ltuid TEXT, uids TEXT, ck TEXT, device TEXT)");
  db.close();
  return { dir, dbPath };
}

type InsertValue = string | number | null;
type InsertRow = [InsertValue, InsertValue, InsertValue, InsertValue];

function insert(dbPath: string, rows: { users: InsertRow[]; mys: InsertRow[] }): void {
  const db = new DatabaseSync(dbPath);
  for (const r of rows.users) {
    db.prepare("INSERT INTO Users (id, name, ltuids, games) VALUES (?, ?, ?, ?)")
      .run(r[0], r[1], r[2], r[3]);
  }
  for (const r of rows.mys) {
    db.prepare("INSERT INTO MysUsers (ltuid, uids, ck, device) VALUES (?, ?, ?, ?)")
      .run(r[0], r[1], r[2], r[3]);
  }
  db.close();
}

afterEach(() => {
  // 临时目录由 OS 回收；只清空句柄列表，避免测试间互相污染。
  temps.length = 0;
});

describe("listSigninCandidates (task-37)", () => {
  it("逗号分隔 ltuids、uids JSON、hasCk 布尔、游戏名映射与 QQ 兜底", () => {
    const { dir, dbPath } = makeDb();
    insert(dbPath, {
      users: [[`12345${SEP}openid-aaa`, "昵称A", "111, 222", "[]"]],
      mys: [
        [111, JSON.stringify({ gs: ["290815432"], sr: ["800000001"], wd: ["7001"] }), "dummy-ck-value", "secret-device"],
        [222, "not-json", "", ""],
      ],
    });
    const res = listSigninCandidates(dir);
    expect(res.error).toBeUndefined();
    expect(res.accounts).toHaveLength(2);
    expect(res.accounts[0]).toMatchObject({ ltuid: "111", qq: "12345", nick: "昵称A", hasCk: true });
    expect(res.accounts[0].games).toEqual([
      { game: "原神", uid: "290815432" },
      { game: "崩坏星穹铁道", uid: "800000001" },
      { game: "未定事件簿", uid: "7001" },
    ]);
    expect(res.accounts[1]).toMatchObject({ ltuid: "222", qq: "12345", hasCk: false, games: [] });
    // 绝不透出 ck/device 明文（连字符串包含都要失败）。
    expect(JSON.stringify(res)).not.toContain("dummy-ck-value");
    expect(JSON.stringify(res)).not.toContain("secret-device");
  });

  it("qqMap 反查优先；注入 readQqMap 避免依赖真实 config.yaml", () => {
    const { dir, dbPath } = makeDb();
    insert(dbPath, {
      users: [[`999${SEP}openid-ignored`, "名字", "333", "[]"]],
      mys: [[333, "{}", "ck", ""]],
    });
    const res = listSigninCandidates(dir, { readQqMap: () => new Map([["openid-mapped", "333"]]) });
    expect(res.accounts[0].qq).toBe("openid-mapped");
  });

  it("MysUsers 有但 Users.ltuids 没列也补出来", () => {
    const { dir, dbPath } = makeDb();
    insert(dbPath, { users: [], mys: [[444, "{}", "ck", ""]] });
    const res = listSigninCandidates(dir);
    expect(res.accounts).toHaveLength(1);
    expect(res.accounts[0]).toMatchObject({ ltuid: "444", qq: null, nick: null, hasCk: true });
  });

  it("缺库/坏 JSON 只回 error，不抛断", () => {
    const missing = mkdtempSync(join(tmpdir(), "as-one-signin-candidates-missing-"));
    temps.push(missing);
    expect(listSigninCandidates(missing).error).toContain("未找到");
    const { dir, dbPath } = makeDb();
    insert(dbPath, { users: [[`1${SEP}oid`, "", "555", "{bad"]], mys: [[555, "{}", "", ""]] });
    const res = listSigninCandidates(dir);
    expect(res.error).toBeUndefined();
    expect(res.accounts[0].games).toEqual([]);
  });

  it("注入 openDb 抛错时降级为 error", () => {
    const { dir } = makeDb();
    const res = listSigninCandidates(dir, {
      openDb: () => {
        throw new Error("sqlite locked");
      },
    });
    expect(res.error).toContain("sqlite locked");
    expect(res.accounts).toEqual([]);
  });
});

describe("deleteSigninAccount (task-57/58)", () => {
  /** 造一个库：Users 一行挂两个 ltuid（111/222），MysUsers 两行。 */
  function seedTwoAccounts(): { dir: string; dbPath: string } {
    const { dir, dbPath } = makeDb();
    insert(dbPath, {
      users: [[`12345${SEP}openid-aaa`, "昵称A", "111,222", "[]"]],
      mys: [[111, "{}", "ck-a", ""], [222, "{}", "ck-b", ""]],
    });
    return { dir, dbPath };
  }

  function readLtuids(dbPath: string): string {
    const db = new DatabaseSync(dbPath);
    const row = db.prepare("SELECT ltuids FROM Users").all() as Array<Record<string, unknown>>;
    db.close();
    return String(row[0]?.ltuids ?? "");
  }

  function countMys(dbPath: string): number {
    const db = new DatabaseSync(dbPath);
    const row = db.prepare("SELECT COUNT(*) AS n FROM MysUsers").all() as Array<Record<string, unknown>>;
    db.close();
    return Number(row[0]?.n ?? 0);
  }

  it("删目标 ltuid：Users.ltuids 只剩另一个、MysUsers 删行、Users 行仍在", () => {
    const { dir, dbPath } = seedTwoAccounts();
    const res = deleteSigninAccount(dir, "111");
    expect(res.ok).toBe(true);
    // Users 行保留（QQ 账号级记录），ltuids 剔除后变单值逗号串。
    expect(readLtuids(dbPath)).toBe("222");
    expect(countMys(dbPath)).toBe(1);
    const db = new DatabaseSync(dbPath);
    const users = db.prepare("SELECT COUNT(*) AS n FROM Users").all() as Array<Record<string, unknown>>;
    db.close();
    expect(Number(users[0]?.n)).toBe(1);
  });

  it("ltuids 为 JSON 数组串时同样剔除", () => {
    const { dir, dbPath } = makeDb();
    insert(dbPath, {
      users: [[`12345${SEP}openid-aaa`, "昵称A", JSON.stringify(["111", "222"]), "[]"]],
      mys: [[111, "{}", "", ""], [222, "{}", "", ""]],
    });
    expect(deleteSigninAccount(dir, "111").ok).toBe(true);
    expect(readLtuids(dbPath)).toBe("222");
  });

  it("ltuid 为空串 → ok:false，不动库", () => {
    const { dir, dbPath } = seedTwoAccounts();
    const res = deleteSigninAccount(dir, "   ");
    expect(res.ok).toBe(false);
    expect(readLtuids(dbPath)).toBe("111,222");
    expect(countMys(dbPath)).toBe(2);
  });

  it("库不存在 → ok:false（不抛）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-signin-delete-missing-"));
    temps.push(dir);
    expect(deleteSigninAccount(dir, "111")).toEqual({ ok: false, message: expect.stringContaining("未找到") });
  });

  it("事务内 run 抛错 → ROLLBACK，Users.ltuids 与 MysUsers 均未被改", () => {
    const { dir, dbPath } = seedTwoAccounts();
    const real = new DatabaseSync(dbPath) as unknown as DatabaseWriteLike;
    // 桩：UPDATE/DELETE 的 run 一律抛错（模拟磁盘满/约束冲突），SELECT 与事务语句透传。
    const stub: DatabaseWriteLike = {
      prepare: (sql) => {
        if (/^(UPDATE|DELETE)/u.test(sql.trim())) {
          return {
            all: () => [],
            run: () => {
              throw new Error("disk full");
            },
          };
        }
        return real.prepare(sql);
      },
      exec: (sql) => real.exec(sql),
      close: () => real.close(),
    };
    const res = deleteSigninAccount(dir, "111", { openDbWrite: () => stub });
    expect(res.ok).toBe(false);
    expect(readLtuids(dbPath)).toBe("111,222");
    expect(countMys(dbPath)).toBe(2);
  });

  it("白名单文件存在 → 同步移除目标；不存在 → 不写（writeLtuidsFile 调用次数 0）", () => {
    const { dir } = seedTwoAccounts();
    const wlDir = join(dir, "plugins", "xiaoyao-cvs-plugin", "data");
    mkdirSync(wlDir, { recursive: true });
    const wlFile = join(wlDir, "signin-ltuids.json");
    writeFileSync(wlFile, JSON.stringify(["111", "222", "333"]), "utf8");

    const calls: Array<{ dir: string; ltuids: string[] }> = [];
    const res = deleteSigninAccount(dir, "111", {
      writeLtuidsFile: (d, ltuids) => {
        calls.push({ dir: d, ltuids });
      },
    });
    expect(res.ok).toBe(true);
    expect(calls).toEqual([{ dir, ltuids: ["222", "333"] }]);

    // 文件不存在时：名单视为空，不创建文件（writeLtuidsFile 不被调用）。
    const calls2: string[][] = [];
    const { dir: dir2 } = seedTwoAccounts();
    const res2 = deleteSigninAccount(dir2, "222", {
      writeLtuidsFile: (d, ltuids) => {
        calls2.push(ltuids);
      },
    });
    expect(res2.ok).toBe(true);
    expect(calls2).toEqual([]);
  });
});
