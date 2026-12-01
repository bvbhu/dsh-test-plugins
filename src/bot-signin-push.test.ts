/**
 * 签到通知推送（yunzai 官方机器人）单测 —— 用户 2026-12-01 定案。
 * 不打真实网络：fetch 用 stub；openid 映射用临时 sqlite 文件。
 */
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import {
  collectYunzaiOpenIds,
  fetchAccessToken,
  parseQqbotYamlToken,
  parseTokenEntry,
  pushSigninMessage,
  readYunzaiQqbotCredential,
  resolvePushCredential,
  scanOpenIds,
  signinPushUrl,
} from "./bot-signin-push.js";

describe("parseQqbotYamlToken / parseTokenEntry", () => {
  it("六段条目 id:appid:Token:secret:1:0 → appid=第2段、secret=第4段", () => {
    const yaml = "token:\n  - 1000:1905667918:Tok3n:Sec4et:1:0\n";
    expect(parseQqbotYamlToken(yaml)).toEqual({ appId: "1905667918", secret: "Sec4et" });
  });

  it("多条目取第一个；两段简写也认", () => {
    const yaml = "token:\n  - 1000:1905667918:A:B:1:0\n  - 2000:999:C:D:1:0\n";
    expect(parseQqbotYamlToken(yaml)).toEqual({ appId: "1905667918", secret: "B" });
    expect(parseTokenEntry("123:456")).toEqual({ appId: "123", secret: "456" });
  });

  it("空/非法 → null", () => {
    expect(parseQqbotYamlToken("token: []")).toBeNull();
    expect(parseQqbotYamlToken("port: 2536")).toBeNull();
    expect(parseQqbotYamlToken("token:\n  - 不合法条目")).toBeNull();
    expect(parseTokenEntry("abc")).toBeNull();
  });

  it("readYunzaiQqbotCredential 读 config/QQBot.yaml；缺失 → null", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-push-"));
    expect(readYunzaiQqbotCredential(dir)).toBeNull();
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "QQBot.yaml"), "token:\n  - 1000:1905667918:T:S:1:0\n");
    expect(readYunzaiQqbotCredential(dir)).toEqual({ appId: "1905667918", secret: "S" });
  });

  it("resolvePushCredential：bot_setting token 优先，其次 yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-push2-"));
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "QQBot.yaml"), "token:\n  - 1000:111:A:B:1:0\n");
    expect(resolvePushCredential("222:C", dir)).toEqual({ appId: "222", secret: "C" });
    expect(resolvePushCredential("", dir)).toEqual({ appId: "111", secret: "B" });
    expect(resolvePushCredential(undefined, mkdtempSync(join(tmpdir(), "as-one-push3-")))).toBeNull();
  });

  it("三档优先级（用户 2026-12-01 定案）：appId+secret > token > QQBot.yaml", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-push4-"));
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "QQBot.yaml"), "token:\n  - 1000:YAML_ID:YAML_TOK:YAML_SEC:1:0\n");

    // 1) appId + secret 最高优先（设置页「机器人账号」卡填的两个键）
    expect(resolvePushCredential("TOK_ID:TOK_SEC", dir, { appId: "1905667918", secret: "S3" })).toEqual({
      appId: "1905667918",
      secret: "S3",
    });
    // 2) 只有 token → 用它（覆盖 yaml）
    expect(resolvePushCredential("TOK_ID:TOK_SEC", dir, { appId: "", secret: "" })).toEqual({
      appId: "TOK_ID",
      secret: "TOK_SEC",
    });
    // 3) 都空 → 回落 yunzai QQBot.yaml
    expect(resolvePushCredential("", dir, {})).toEqual({ appId: "YAML_ID", secret: "YAML_SEC" });
    // 半配（只填 appId 或只填 secret）不算数 → 继续往下走
    expect(resolvePushCredential("TOK_ID:TOK_SEC", dir, { appId: "ONLY_ID" })).toEqual({
      appId: "TOK_ID",
      secret: "TOK_SEC",
    });
    expect(resolvePushCredential("", dir, { secret: "ONLY_SEC" })).toEqual({ appId: "YAML_ID", secret: "YAML_SEC" });
    // 三步全空 → null（调用方 warn 不猜）
    expect(resolvePushCredential(undefined, mkdtempSync(join(tmpdir(), "as-one-push5-")), {})).toBeNull();
  });
});

describe("fetchAccessToken / pushSigninMessage", () => {
  const okText = (obj: unknown) => async () => JSON.stringify(obj);

  it("fetchAccessToken：POST getAppAccessToken（appId/clientSecret）→ access_token", async () => {
    const doFetch = vi.fn(async () => ({ ok: true, status: 200, text: okText({ access_token: "tok", expires_in: 7200 }) }));
    const token = await fetchAccessToken({ appId: "1905667918", secret: "S" }, doFetch as never);
    expect(token).toBe("tok");
    const [url, init] = doFetch.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe("https://bots.qq.com/app/getAppAccessToken");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ appId: "1905667918", clientSecret: "S" });
  });

  it("fetchAccessToken 失败 → 抛错带原因", async () => {
    const doFetch = async () => ({ ok: true, status: 200, text: okText({ code: 40054, message: "bad secret" }) });
    await expect(fetchAccessToken({ appId: "x", secret: "y" }, doFetch as never)).rejects.toThrow(/bad secret/);
  });

  it("pushSigninMessage：URL/Authorization/X-Union-Appid/body + 错误码抛错", async () => {
    const doFetch = vi.fn(async () => ({ ok: true, status: 200, text: okText({ id: "m1" }) }));
    await pushSigninMessage(
      { credential: { appId: "1905667918", secret: "S" }, accessToken: "tok", kind: "private", openId: "OPEN1", text: "hi" },
      doFetch as never,
    );
    const [url, init] = doFetch.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe("https://api.bot.qq.com/v2/users/OPEN1/messages");
    expect(init.headers.Authorization).toBe("QQBot tok");
    expect(init.headers["X-Union-Appid"]).toBe("1905667918");
    expect(JSON.parse(init.body)).toEqual({ msg_type: 0, content: "hi" });

    const failFetch = async () => ({ ok: true, status: 200, text: okText({ errcode: 11244, errmsg: "无权限" }) });
    await expect(
      pushSigninMessage(
        { credential: { appId: "1", secret: "2" }, accessToken: "t", kind: "group", openId: "G", text: "x" },
        failFetch as never,
      ),
    ).rejects.toThrow(/无权限/);
  });

  it("signinPushUrl：私聊 users、群 groups", () => {
    expect(signinPushUrl("private", "U1")).toBe("https://api.bot.qq.com/v2/users/U1/messages");
    expect(signinPushUrl("group", "G1")).toBe("https://api.bot.qq.com/v2/groups/G1/messages");
  });
});

describe("openid 映射（yunzai sqlite 扫描）", () => {
  it("scanOpenIds：找到 openid + uin 列 → qq→openid", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-oid-"));
    const file = join(dir, "qqbot.db");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE QQBot (uin TEXT, openid TEXT)");
    db.exec("INSERT INTO QQBot VALUES ('10001','OPEN_A'), ('10002','OPEN_B')");
    db.close();
    const map = scanOpenIds(file);
    expect(map.get("10001")).toBe("OPEN_A");
    expect(map.get("10002")).toBe("OPEN_B");
  });

  it("scanOpenIds：无 openid 表 / 坏文件 → 空表（不猜）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-oid2-"));
    const file = join(dir, "other.db");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE x (a TEXT)");
    db.close();
    expect(scanOpenIds(file).size).toBe(0);
    expect(scanOpenIds(join(dir, "missing.db")).size).toBe(0);
  });

  it("collectYunzaiOpenIds：扫 data/** 下 sqlite 库", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-oid3-"));
    mkdirSync(join(dir, "data"), { recursive: true });
    const file = join(dir, "data", "cache.db");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE cache_group_member (user_id TEXT, openid TEXT)");
    db.exec("INSERT INTO cache_group_member VALUES ('20001','OPEN_G')");
    db.close();
    const map = collectYunzaiOpenIds(dir);
    expect(map.get("20001")).toBe("OPEN_G");
  });
});
