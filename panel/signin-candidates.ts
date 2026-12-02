/**
 * 候选签到账号列表（用户 m17060 定案 / task-37）—— 只读投影。
 *
 * 数据源是 yunzai genshin 插件的 SQLite 库（`data/db/data.db`），只 SELECT
 * `Users(id,name,ltuids,games)` / `MysUsers(ltuid,uids,ck)`。ck/device 属于
 * 凭据，绝不返回或输出：这里仅把 ck 是否存在投影为 `hasCk` 布尔。
 *
 * 为什么放 panel 而不是 core：这是面板的只读查询适配，不进入模型调度；
 * 经依赖注入 sqlite 打开器，测试可用临时库，不碰真实用户数据。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** QQ ↔ openid 映射（config.yaml `qqMap` 段）。 */
export type SigninCandidateDeps = {
  /** 注入数据库打开器；默认 node:sqlite 只读打开。 */
  openDb?: (file: string) => DatabaseLike;
  /** 注入 config.yaml 读取；默认从 `<yunzaiDir>/config/config.yaml` 读。 */
  readQqMap?: (yunzaiDir: string) => Map<string, string>;
};

/** 测试/默认实现共用的最小 DatabaseSync 接口。 */
export interface DatabaseLike {
  prepare(sql: string): { all(): Array<Record<string, unknown>> };
  close(): void;
}

/** 游戏 UID 映射（yunzai `uids` JSON key → 展示名）。 */
const GAME_LABELS: Record<string, string> = {
  gs: "原神",
  sr: "崩坏星穹铁道",
  zzz: "绝区零",
  bh3: "崩坏3",
  bh2: "崩坏2",
  wd: "未定事件簿",
};

/** icqq 库里 `<botQQ><SEP><openid>` 的分隔符（U+F03A）。 */
const SEP = "\uF03A";

/** 一条候选账号（与 task-37 / settings-page task-38 契约一致）。 */
export interface SigninCandidateAccount {
  ltuid: string;
  /** QQ 号；拿不到允许 null（面板仍可让用户选择）。 */
  qq: string | null;
  /** 昵称（Users.name；拿不到 null）。 */
  nick: string | null;
  /** 是否已有 ck（只判断非空，不读取/输出 ck 值）。 */
  hasCk: boolean;
  games: Array<{ game: string; uid: string }>;
}

/** 列表结果：库缺失/损坏时降级为 error，不抛断。 */
export interface SigninCandidateResult {
  accounts: SigninCandidateAccount[];
  error?: string;
}

/** 默认只读打开 yunzai 数据库（`mode=ro` + readOnly 双保险）。 */
function defaultOpenDb(file: string): DatabaseLike {
  return new DatabaseSync(`file:${file.replace(/\\/g, "/")}?mode=ro`, { readOnly: true }) as unknown as DatabaseLike;
}

/**
 * 最小解析 config.yaml 的 `qqMap:` 段（openid → QQ）。
 *
 * yunzai 配置里是 `qqMap:\n  <openid>: <QQ>`；这里刻意不引 yaml 依赖，
 * 读不到就返回空 Map（调用方还有 Users.id 前缀兜底）。
 */
function defaultReadQqMap(yunzaiDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const file = join(yunzaiDir, "config", "config.yaml");
  if (!existsSync(file)) return out;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return out;
  }
  let inQqMap = false;
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.replace(/\s+#.*$/u, "");
    if (line.trim() === "") continue;
    const top = /^[^\s#][^:]*:/u.exec(line);
    if (top) {
      inQqMap = /^qqMap\s*:/u.test(line.trim());
      continue;
    }
    if (!inQqMap) continue;
    const m = /^\s+["']?([^"':#]+?)["']?\s*:\s*["']?(\d{4,})["']?\s*$/u.exec(line);
    if (m) out.set((m[1] ?? "").trim(), (m[2] ?? "").trim());
  }
  return out;
}

/** `Users.ltuids` 既可能是逗号串，也可能是 JSON 数组字符串。 */
function parseLtuids(raw: unknown): string[] {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (text === "") return [];
  const parts = text.split(/[,，]/u).map((v) => v.trim()).filter(Boolean);
  // node:sqlite 会把 SQLite TEXT 列里的纯数字读成 number；小数写法（444.0）要规整回整数串。
  return [...new Set(parts.map((v) => (/^\d+\.0+$/u.test(v) ? v.split(".")[0] ?? v : v)))];
}

/** `MysUsers.uids` 是 JSON `{gs:["..."],sr:[...]}`；坏 JSON 只跳过，不抛断。 */
function parseGameUids(raw: unknown): Array<{ game: string; uid: string }> {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const out: Array<{ game: string; uid: string }> = [];
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const label = GAME_LABELS[key] ?? key;
    const ids = Array.isArray(value) ? value : [];
    for (const item of ids) {
      const uid = typeof item === "number" ? String(item) : typeof item === "string" ? item.trim() : "";
      if (uid !== "" && !out.some((g) => g.game === label && g.uid === uid)) out.push({ game: label, uid });
    }
  }
  return out;
}

/** 从 `Users.id` 或 qqMap 反查 QQ 号。 */
function qqOf(id: string, ltuid: string, qqMap: Map<string, string>): string | null {
  for (const [openid, qq] of qqMap) {
    if (qq === ltuid && openid !== "") return openid;
  }
  // 反查失败时用 Users.id 的 `<botQQ><SEP><openid>` 前缀兜底。
  const prefix = id.split(SEP)[0] ?? "";
  return /^\d{4,}$/u.test(prefix) ? prefix : null;
}

/**
 * 列举全部米游社候选账号（只读；不请求上游、不读 ck 明文）。
 *
 * `deps` 用于测试注入；真实调用不传。任何异常都降级为 `{accounts:[], error}`，
 * 面板页面据此提示而不是整块空白。
 */
export function listSigninCandidates(yunzaiDir: string, deps: SigninCandidateDeps = {}): SigninCandidateResult {
  const dbFile = join(yunzaiDir, "data", "db", "data.db");
  if (!existsSync(dbFile)) return { accounts: [], error: "未找到 yunzai 账号库（data/db/data.db）" };
  const openDb = deps.openDb ?? defaultOpenDb;
  const qqMap = (deps.readQqMap ?? defaultReadQqMap)(yunzaiDir);
  let db: DatabaseLike | null = null;
  try {
    db = openDb(dbFile);
    const users = db.prepare("SELECT id, name, ltuids, games FROM Users").all();
    const mysUsers = db.prepare("SELECT ltuid, uids, ck FROM MysUsers").all();
    const mysByLtuid = new Map<string, Record<string, unknown>>();
    for (const row of mysUsers) {
      const rawLtuid = typeof row.ltuid === "number" ? String(row.ltuid) : String(row.ltuid ?? "").trim();
      const ltuid = /^\d+\.0+$/u.test(rawLtuid) ? rawLtuid.split(".")[0] ?? rawLtuid : rawLtuid;
      if (ltuid !== "" && !mysByLtuid.has(ltuid)) mysByLtuid.set(ltuid, row);
    }
    const accounts: SigninCandidateAccount[] = [];
    const seen = new Set<string>();
    for (const user of users) {
      const id = String(user.id ?? "");
      const name = typeof user.name === "string" ? user.name.trim() : "";
      for (const ltuid of parseLtuids(user.ltuids)) {
        if (seen.has(ltuid)) continue;
        seen.add(ltuid);
        const mys = mysByLtuid.get(ltuid);
        accounts.push({
          ltuid,
          qq: qqOf(id, ltuid, qqMap),
          nick: name !== "" ? name : null,
          hasCk: typeof mys?.ck === "string" ? mys.ck.trim() !== "" : mys?.ck != null,
          games: parseGameUids(mys?.uids),
        });
      }
    }
    // MysUsers 里有但 Users.ltuids 未列出的也列出来（让用户有机会补选）。
    for (const [ltuid, mys] of mysByLtuid) {
      if (seen.has(ltuid)) continue;
      seen.add(ltuid);
      accounts.push({
        ltuid,
        qq: qqOf("", ltuid, qqMap),
        nick: null,
        hasCk: typeof mys.ck === "string" ? mys.ck.trim() !== "" : mys.ck != null,
        games: parseGameUids(mys.uids),
      });
    }
    return { accounts };
  } catch (err) {
    return { accounts: [], error: `读取候选账号失败：${err instanceof Error ? err.message : String(err)}` };
  } finally {
    try {
      db?.close();
    } catch {
      /* 关闭失败不影响已读结果 */
    }
  }
}
