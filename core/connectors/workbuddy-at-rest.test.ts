/**
 * WorkBuddy 本机登录态读取的离线单测(2026-12-02)。
 *
 * 全程不碰真实 App、不发网络:加密信封在测试里用同一套 AAD/派生规则自己造,
 * App 主进程那一段用 `deps.runApp` 注入假 payload。
 */
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  WorkbuddyAtRestError,
  clearAtRestKeyCache,
  decodeJwtPayload,
  deriveAtRestKey,
  deriveAtRestKeyId,
  discoverWorkbuddyDesktopAccounts,
  fieldAad,
  findWorkbuddyAppExecutable,
  isEncryptedFieldWrapper,
  openCredentialField,
  openEncryptedField,
  parseWorkbuddyRegistryPaths,
  parseWorkbuddyAuthFile,
  readWorkbuddyAuthFile,
  toEpochMsOrNull,
  workbuddyAuthFileCandidates,
  workbuddyRegionOf,
} from "./workbuddy-at-rest.js";

/** 造一个假 App 密钥 payload(atRestSecretKey 是 base64 字符串,与真实一致)。 */
const SECRET = "Sik9U5aXhCdwTVEwsEySDOmDoB9r9ntFxHF1fst9LQI=";

/** 测试用密钥(与 `deriveAtRestKey` 同算法)。 */
const key = deriveAtRestKey({ atRestSecretKey: SECRET });
const keyId = deriveAtRestKeyId(key);

/** 按真实信封格式加密一个字段。 */
function makeEnvelope(plaintext: string, opts: { key?: Buffer; keyId?: string } = {}): {
  $wbEncrypted: 1;
  envelope: string;
} {
  const k = opts.key ?? key;
  const id = opts.keyId ?? keyId;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, nonce, { authTagLength: 16 });
  cipher.setAAD(fieldAad(id, 1));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const envelope = {
    suite: 1,
    keyId: id,
    nonce: nonce.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
  return { $wbEncrypted: 1, envelope: Buffer.from(JSON.stringify(envelope)).toString("base64") };
}

/** 造一个只有 payload 的 JWT(签名段无所谓,解码不看)。 */
function makeJwt(payload: Record<string, unknown>): string {
  const enc = (o: Record<string, unknown>): string => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "RS256", typ: "JWT" })}.${enc(payload)}.sig`;
}

/** 临时目录 + auth 文件。 */
function withAuthFile(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "as-one-wb-"));
  const file = join(dir, "workbuddy-desktop.info");
  writeFileSync(file, JSON.stringify(content), "utf8");
  return file;
}

afterEach(() => {
  clearAtRestKeyCache();
});

describe("密钥派生与信封解码", () => {
  it("派生密钥对 base64 字符串本身做哈希(不是解码后字节)", () => {
    // 参考实现的关键细节:hash 的是 payload.atRestSecretKey 的 utf8 文本。
    expect(key.equals(createHash("sha256").update(SECRET, "utf8").digest())).toBe(true);
    expect(key.equals(createHash("sha256").update(Buffer.from(SECRET, "base64")).digest())).toBe(false);
  });

  it("keyId 是 sha256(key) 的前 16 位 hex,与真实信封一致", () => {
    expect(keyId).toBe("9127dea1b44020a7");
    expect(keyId).toHaveLength(16);
  });

  it("信封 roundtrip:自造的加密字段能解回原文", () => {
    const wrapper = makeEnvelope("hello-token");
    expect(isEncryptedFieldWrapper(wrapper)).toBe(true);
    expect(openEncryptedField(wrapper, key)).toBe("hello-token");
  });

  it("中文/长文本也能解", () => {
    const long = "米游社".repeat(50);
    expect(openEncryptedField(makeEnvelope(long), key)).toBe(long);
  });

  it("keyId 不符时抛 decrypt-failed(说明 App 换代换了密钥)", () => {
    const other = makeEnvelope("x", { keyId: "0000000000000000" });
    expect(() => openEncryptedField(other, key)).toThrow(WorkbuddyAtRestError);
    expect(() => openEncryptedField(other, key)).toThrow(/keyId|密钥不匹配/);
  });

  it("密文被篡改时 GCM 校验失败", () => {
    const wrapper = makeEnvelope("token-value");
    const env = JSON.parse(Buffer.from(wrapper.envelope, "base64").toString("utf8")) as { ciphertext: string };
    const bytes = Buffer.from(env.ciphertext, "base64");
    bytes[0] ^= 0xff;
    env.ciphertext = bytes.toString("base64");
    const tampered = { ...wrapper, envelope: Buffer.from(JSON.stringify(env)).toString("base64") };
    expect(() => openEncryptedField(tampered, key)).toThrow(/解密失败/);
  });

  it("不接受非信封包装", () => {
    expect(isEncryptedFieldWrapper("plain")).toBe(false);
    expect(isEncryptedFieldWrapper({ $wbEncrypted: 2, envelope: "x" })).toBe(false);
    expect(isEncryptedFieldWrapper({ $wbEncrypted: 1 })).toBe(false);
  });

  it("openCredentialField:明文直接返回、信封解密、其它类型返回 null", () => {
    expect(openCredentialField("  tok  ", key)).toBe("tok");
    expect(openCredentialField(makeEnvelope("enc-tok"), key)).toBe("enc-tok");
    expect(openCredentialField(undefined, key)).toBeNull();
    expect(openCredentialField(123, key)).toBeNull();
    expect(openCredentialField("   ", key)).toBeNull();
  });
});

describe("auth 文件定位与解析", () => {
  it("WORKBUDDY_AUTH_FILE 优先,且不再追加默认候选", () => {
    const cands = workbuddyAuthFileCandidates({
      env: { WORKBUDDY_AUTH_FILE: "D:\\x\\a.info", LOCALAPPDATA: "C:\\L" },
      platformName: "win32",
    });
    expect(cands).toEqual(["D:\\x\\a.info"]);
  });

  it("Windows 默认候选含 CodeBuddyExtension 的 auth 路径", () => {
    const cands = workbuddyAuthFileCandidates({
      env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" },
      platformName: "win32",
    });
    expect(cands[0]).toContain(join("CodeBuddyExtension", "Data", "Public", "auth", "workbuddy-desktop.info"));
  });

  it("容忍外层包一层 auth", () => {
    const file = withAuthFile({ auth: { accessToken: "t", domain: "www.workbuddy.cn" } });
    expect(readWorkbuddyAuthFile(file).accessToken).toBe("t");
  });

  it("坏 JSON 抛 auth-unreadable", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-wb-"));
    const file = join(dir, "bad.info");
    writeFileSync(file, "{not json", "utf8");
    expect(() => readWorkbuddyAuthFile(file)).toThrow(/不是合法 JSON/);
  });

  it("parseWorkbuddyAuthFile 接受裸对象与外层 auth", () => {
    expect(parseWorkbuddyAuthFile(JSON.stringify({ accessToken: "a" })).accessToken).toBe("a");
    expect(parseWorkbuddyAuthFile(JSON.stringify({ auth: { accessToken: "b" } })).accessToken).toBe("b");
    expect(() => parseWorkbuddyAuthFile("[]")).toThrow(/结构不认识/);
  });
});

describe("App 可执行文件与注册表", () => {
  it("注册表 DisplayIcon 去掉 \",0\" 后缀、InstallLocation 补 exe", () => {
    const out = [
      "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\WorkBuddy",
      "    DisplayIcon    REG_SZ    L:\\WorkBuddy\\WorkBuddy.exe,0",
      "    InstallLocation    REG_SZ    D:\\Tools\\WorkBuddy",
    ].join("\r\n");
    expect(parseWorkbuddyRegistryPaths(out)).toEqual([
      "L:\\WorkBuddy\\WorkBuddy.exe",
      "D:\\Tools\\WorkBuddy\\WorkBuddy.exe",
    ]);
  });

  it("WORKBUDDY_APP_EXECUTABLE 命中即返回", () => {
    const exe = findWorkbuddyAppExecutable({
      env: { WORKBUDDY_APP_EXECUTABLE: "L:\\WorkBuddy\\WorkBuddy.exe" },
      platformName: "win32",
      exists: (p) => p === "L:\\WorkBuddy\\WorkBuddy.exe",
    });
    expect(exe).toBe("L:\\WorkBuddy\\WorkBuddy.exe");
  });

  it("非 Windows 且未显式指定时返回 null(不去扫注册表)", () => {
    expect(
      findWorkbuddyAppExecutable({ env: {}, platformName: "linux", exists: () => false, runReg: () => "" }),
    ).toBeNull();
  });
});

describe("JWT / 区域 / 时间", () => {
  it("解 JWT payload", () => {
    const jwt = makeJwt({ sub: "abc", exp: 1798581562 });
    expect(decodeJwtPayload(jwt)).toEqual({ sub: "abc", exp: 1798581562 });
    expect(decodeJwtPayload("not-a-jwt")).toBeNull();
  });

  it("区域由 domain 推导", () => {
    expect(workbuddyRegionOf("www.workbuddy.cn")).toBe("cn");
    expect(workbuddyRegionOf("www.codebuddy.cn")).toBe("cn");
    expect(workbuddyRegionOf(null)).toBe("cn");
    expect(workbuddyRegionOf("www.workbuddy.ai")).toBe("global");
  });

  it("epoch 归一(毫秒/秒/字符串)", () => {
    expect(toEpochMsOrNull(1798581561439)).toBe(1798581561439);
    expect(toEpochMsOrNull(1798581561)).toBe(1798581561000);
    expect(toEpochMsOrNull("1798581561439")).toBe(1798581561439);
    expect(toEpochMsOrNull(null)).toBeNull();
    expect(toEpochMsOrNull("abc")).toBeNull();
  });
});

describe("discoverWorkbuddyDesktopAccounts", () => {
  it("明文 auth 文件:直接用,不拉起 App", () => {
    const jwt = makeJwt({ sub: "d6daadce-0265-4963-8959-f89589c45b85", exp: 1798581562 });
    const file = withAuthFile({
      auth: {
        accessToken: jwt,
        refreshToken: "refresh-plain",
        domain: "www.workbuddy.cn",
        expiresAt: 1798581561439,
        refreshExpiresAt: 1798754360439,
      },
    });
    let appCalls = 0;
    const [acc] = discoverWorkbuddyDesktopAccounts({
      authFile: file,
      exists: () => true,
      runApp: () => {
        appCalls += 1;
        return { status: 1, stdout: "", stderr: "unused" };
      },
    });
    expect(appCalls).toBe(0);
    expect(acc.username).toBe("d6daadce-0265-4963-8959-f89589c45b85");
    expect(acc.token).toBe(jwt);
    expect(acc.refreshToken).toBe("refresh-plain");
    expect(acc.region).toBe("cn");
    expect(acc.domain).toBe("www.workbuddy.cn");
    expect(acc.tokenExpiresAtMs).toBe(1798581561439);
    expect(acc.refreshExpiresAtMs).toBe(1798754360439);
    expect(acc.source).toBe("workbuddy-desktop-auth");
  });

  it("加密 auth 文件:经注入的 runApp 取密钥后解密", () => {
    const access = makeJwt({ sub: "uid-1", exp: 1798581562 });
    const file = withAuthFile({
      auth: {
        accessToken: makeEnvelope(access),
        refreshToken: makeEnvelope("refresh-enc"),
        domain: "www.workbuddy.cn",
        expiresAt: 1798581561439,
        refreshExpiresAt: 1798754360439,
      },
    });
    const [acc] = discoverWorkbuddyDesktopAccounts({
      authFile: file,
      exists: () => true,
      runApp: (_exe, source) => {
        expect(source).toContain("electron_browser_workbuddy_storage");
        return { status: 0, stdout: JSON.stringify({ version: 1, atRestSecretKey: SECRET }), stderr: "" };
      },
    });
    expect(acc.token).toBe(access);
    expect(acc.refreshToken).toBe("refresh-enc");
    expect(acc.username).toBe("uid-1");
  });

  it("昵称优先于 JWT sub", () => {
    const file = withAuthFile({
      auth: { accessToken: makeEnvelope(makeJwt({ sub: "uid-2" })), nickname: makeEnvelope("ZZZ昵称") },
    });
    const [acc] = discoverWorkbuddyDesktopAccounts({
      authFile: file,
      exists: () => true,
      runApp: () => ({ status: 0, stdout: JSON.stringify({ version: 1, atRestSecretKey: SECRET }), stderr: "" }),
    });
    expect(acc.username).toBe("ZZZ昵称");
  });

  // ── 2026-12-15 用户报「WorkBuddy 重复导入客户端的账号」────────────────────
  // 桌面端发现阶段原先**不产出 uid/uin** ⇒ adopt 后 raw_json 里没有 uid
  // ⇒ 面板判重（accountKeyOf 按 raw.uid 比对）失败 ⇒ 扫码登录同一个账号
  // 开了第二个座位（实测：`workbuddy/1118` 与 `workbuddy/workbuddy` 两条
  // access token 的 JWT sub 完全相同）。
  // ─────────────────────────────────────────────────────────────────────────

  it("account 对象里的 uid/uin 被产出（判重的关键身份字段）", () => {
    // 真实桌面端 auth 文件里 accessToken 与 account.nickname **都是信封**
    //（hasEncryptedFields 据此拉起 App 取密钥;只加密一边会导致密钥不被取）。
    const jwt = makeJwt({ sub: "d6daadce-0265-4963-8959-f89589c45b85", exp: 1798581562 });
    const file = withAuthFile({
      auth: {
        accessToken: makeEnvelope(jwt),
        refreshToken: makeEnvelope("refresh-plain"),
        domain: "www.workbuddy.cn",
        expiresAt: 1798581561439,
        refreshExpiresAt: 1798754360439,
      },
      // 真实桌面端 auth 文件的形状：身份字段在 `account` 对象里
      //（顶层 nickname 常为空,`account.nickname` 是加密信封）。
      account: {
        uid: "d6daadce-0265-4963-8959-f89589c45b85",
        uin: "330134472138",
        nickname: makeEnvelope("167****1118"),
      },
    });
    const [acc] = discoverWorkbuddyDesktopAccounts({
      authFile: file,
      exists: () => true,
      runApp: () => ({ status: 0, stdout: JSON.stringify({ version: 1, atRestSecretKey: SECRET }), stderr: "" }),
    });
    // uid 优先取 account.uid（与扫码登录 result.uid 同源 ⇒ 判重可命中）。
    expect(acc.uid).toBe("d6daadce-0265-4963-8959-f89589c45b85");
    expect(acc.uin).toBe("330134472138");
    // account.nickname（解密）作为展示昵称产出。
    expect(acc.nickname).toBe("167****1118");
  });

  it("account.uid 缺失时回落 JWT sub（uid 兜底链）", () => {
    const jwt = makeJwt({ sub: "uid-from-jwt", exp: 1798581562 });
    const file = withAuthFile({
      auth: { accessToken: jwt, domain: "www.workbuddy.cn" },
      // 老版本 auth 文件：account 对象存在但没有 uid 字段。
      account: { uin: "330134472138" },
    });
    const [acc] = discoverWorkbuddyDesktopAccounts({
      authFile: file,
      exists: () => true,
      runApp: () => ({ status: 0, stdout: JSON.stringify({ version: 1, atRestSecretKey: SECRET }), stderr: "" }),
    });
    expect(acc.uid).toBe("uid-from-jwt");
    expect(acc.uin).toBe("330134472138");
    expect(acc.nickname).toBeNull();
  });

  it("account 对象缺失时 uid/uin/nickname 全为 null（不猜）", () => {
    const jwt = makeJwt({ sub: "d6daadce-uid", exp: 1798581562 });
    const file = withAuthFile({
      auth: { accessToken: jwt, domain: "www.workbuddy.cn" },
    });
    const [acc] = discoverWorkbuddyDesktopAccounts({
      authFile: file,
      exists: () => true,
      runApp: () => ({ status: 1, stdout: "", stderr: "unused" }),
    });
    // JWT sub 仍在兜底链上（uid 有值）—— 但 uin/nickname 没有就是 null。
    expect(acc.uid).toBe("d6daadce-uid");
    expect(acc.uin).toBeNull();
    expect(acc.nickname).toBeNull();
  });

  it("没有 auth 文件时抛 no-auth-file(消息里给出环境变量指引)", () => {
    expect(() =>
      discoverWorkbuddyDesktopAccounts({ env: {}, platformName: "win32", exists: () => false }),
    ).toThrow(WorkbuddyAtRestError);
    const err = (() => {
      try {
        discoverWorkbuddyDesktopAccounts({ env: {}, platformName: "win32", exists: () => false });
      } catch (e) {
        return e as WorkbuddyAtRestError;
      }
      return null;
    })();
    expect(err?.code).toBe("no-auth-file");
    expect(err?.message).toContain("WORKBUDDY_AUTH_FILE");
  });

  it("加密但 App 没给密钥时抛 key-unavailable(消息带退出码)", () => {
    const file = withAuthFile({ auth: { accessToken: makeEnvelope("tok") } });
    expect(() =>
      discoverWorkbuddyDesktopAccounts({
        authFile: file,
        exists: (p) => p === file || p === "L:\\WorkBuddy\\WorkBuddy.exe",
        env: { WORKBUDDY_APP_EXECUTABLE: "L:\\WorkBuddy\\WorkBuddy.exe" },
        platformName: "win32",
        runApp: () => ({ status: 3, stdout: "", stderr: "linked binding not found" }),
      }),
    ).toThrow(/退出码 3/);
  });

  it("找不到 App 时抛 no-app-executable(消息给 WORKBUDDY_APP_EXECUTABLE)", () => {
    const file = withAuthFile({ auth: { accessToken: makeEnvelope("tok") } });
    expect(() =>
      discoverWorkbuddyDesktopAccounts({
        authFile: file,
        exists: (p) => p === file,
        env: {},
        platformName: "linux",
        runApp: () => ({ status: 0, stdout: "", stderr: "" }),
      }),
    ).toThrow(/WORKBUDDY_APP_EXECUTABLE/);
  });
});

// 空表断言:防止 `parseWorkbuddyAuthFile` 被误删成「空实现」。
void parseWorkbuddyAuthFile;
