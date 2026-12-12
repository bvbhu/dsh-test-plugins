/**
 * AStudio 桌面端登录态发现单测：候选顺序（注册表 DataRoot 优先于默认目录）、
 * 四件套必填校验、banned 保留但不放行。零真实网络/注册表/文件。
 */
import { describe, it, expect } from "vitest";
import { join } from "node:path";
import {
  AstudioAtRestError,
  discoverAstudioDesktopAccounts,
  discoverAstudioSession,
  parseAstudioSession,
  type AstudioAtRestDeps,
} from "./astudio-at-rest.js";

const SESSION = {
  modelBearerToken: "jwt-token",
  ssoSessionId: "sso-1",
  accountId: "acct-1",
  uid: "uid-1",
  token: "billing-token",
  banned: false,
  loginMethod: "desktop",
  loggedInAt: "2026-12-01T00:00:00",
  mobile: "13800000000",
};

function fakeDeps(files: Record<string, unknown>, regRoot?: string): AstudioAtRestDeps {
  return {
    env: {
      LOCALAPPDATA: "C:\\Users\\Administrator\\AppData\\Local",
      HOMEPATH: "unused",
    },
    exists: async (p) => Object.prototype.hasOwnProperty.call(files, p),
    readText: async (p) => JSON.stringify(files[p]),
    runReg: async (_root, _key, _name) => regRoot ?? null,
  };
}

describe("parseAstudioSession", () => {
  it("四件套齐全 → 解析出 Cookie/token/身份字段", () => {
    const s = parseAstudioSession(SESSION, "C:/session.json")!;
    expect(s.modelBearerToken).toBe("jwt-token");
    expect(s.ssoSessionId).toBe("sso-1");
    expect(s.accountId).toBe("acct-1");
    expect(s.token).toBe("billing-token");
    expect(s.mobile).toBe("13800000000");
    expect(s.banned).toBe(false);
    expect(s.sessionPath).toBe("C:/session.json");
  });

  it("缺 modelBearerToken / ssoSessionId / accountId / token 任一 → null", () => {
    for (const key of ["modelBearerToken", "ssoSessionId", "accountId", "token"]) {
      const row = { ...SESSION, [key]: "" };
      expect(parseAstudioSession(row)).toBeNull();
    }
    expect(parseAstudioSession(null)).toBeNull();
    expect(parseAstudioSession("not json object")).toBeNull();
  });

  it("banned=true 仍解析出来（由 getToken 拒绝，不在发现阶段静默丢弃）", () => {
    expect(parseAstudioSession({ ...SESSION, banned: true })!.banned).toBe(true);
  });
});

describe("discoverAstudioDesktopAccounts 候选顺序", () => {
  it("显式 ASTUDIO_SESSION_FILE 优先于注册表和默认目录", async () => {
    const explicit = "D:/custom/astron-session.json";
    const regPath = "L:/AStudio Data";
    const localPath = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\AStudio Data\\userdata\\astron-session.json";
    const deps = fakeDeps({ [explicit]: SESSION, [localPath]: { ...SESSION, modelBearerToken: "other" } }, regPath);
    deps.env = { ...deps.env, ASTUDIO_SESSION_FILE: explicit };
    const sessions = await discoverAstudioDesktopAccounts(deps);
    expect(sessions[0]!.modelBearerToken).toBe("jwt-token");
    expect(sessions[0]!.sessionPath).toBe(explicit);
  });

  it("注册表 ProductionDataRoot 指向的 session 优先于 LOCALAPPDATA 默认路径（实测主路径）", async () => {
    const regPath = "D:\\AStudio Data";
    const regFile = `${regPath}\\userdata\\astron-session.json`;
    const localFile = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\AStudio Data\\userdata\\astron-session.json";
    const deps = fakeDeps(
      {
        [regFile]: SESSION,
        [localFile]: { ...SESSION, modelBearerToken: "fallback-token" },
      },
      regPath,
    );
    const sessions = await discoverAstudioDesktopAccounts(deps);
    expect(sessions.map((s) => s.sessionPath)).toEqual([regFile, localFile]);
    expect(sessions[0]!.modelBearerToken).toBe("jwt-token");
  });

  it("ASTUDIO_DATA_ROOT 也参与候选；都能用时不重复", async () => {
    const dataRoot = "E:/AStudio Data";
    // 用和生产代码同样的 join 拼接，避免跨平台分隔符差异干扰断言。
    const file = join(dataRoot, "userdata", "astron-session.json");
    const deps = fakeDeps({ [file]: SESSION });
    deps.env = { ...deps.env, ASTUDIO_DATA_ROOT: dataRoot };
    const sessions = await discoverAstudioDesktopAccounts(deps);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.sessionPath).toBe(file);
  });

  it("无任何候选 → no-session-file", async () => {
    const deps = fakeDeps({});
    await expect(discoverAstudioDesktopAccounts(deps)).rejects.toMatchObject({
      code: "no-session-file",
    });
    await expect(discoverAstudioSession(deps)).rejects.toBeInstanceOf(AstudioAtRestError);
  });

  it("文件损坏 / 缺字段 → 跳过，找下一个可用候选", async () => {
    const dataRoot = "D:/good";
    const good = join(dataRoot, "userdata", "astron-session.json");
    const bad = "D:/bad/astron-session.json";
    const deps: AstudioAtRestDeps = {
      env: {},
      exists: async () => true,
      // 只把显式指定的两个路径当可读，其它候选（默认 LOCALAPPDATA / ~/.acode）一律为空。
      readText: async (p) => (p === bad ? "{broken" : p === good ? JSON.stringify(SESSION) : "{}"),
      runReg: async () => null,
    };
    deps.env = { ASTUDIO_SESSION_FILE: bad, ASTUDIO_DATA_ROOT: dataRoot };
    const sessions = await discoverAstudioDesktopAccounts(deps);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.sessionPath).toBe(good);
  });
});
