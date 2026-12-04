/**
 * `codeartsSignedHeaders` 的 bili 重签臂头单测（用户 m20278 / task-76 定案）。
 *
 * 钉死三件事：
 * 1. 开关开 → 出站头多两枚 `x-bili-resign*`，值能被 bili 的 `decodeApigCredential` 解回；
 * 2. 开关关（缺省）→ **一枚都不许有**（bili 没跑时 base64 SK 会直达上游）；
 * 3. 两枚头**绝不进 SignedHeaders**（进了上游就 401），签名头集合保持
 *    `host;x-sdk-date`（挂 STS 时三件）。
 */

import { describe, expect, it } from "vitest";

import {
  BILI_RESIGN_CREDENTIAL_HEADER,
  BILI_RESIGN_HEADER,
} from "@as-one/core/src/connectors/codearts-sign.js";

import { codeartsSignedHeaders, type Peer } from "./gateway-upstream-peers.js";

const URL = "https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions";
const BODY = { model: "deepseek-v4.1-flash-1017", messages: [{ role: "user", content: "hi" }] };

function peer(creds: Record<string, unknown> = {}): Peer {
  return {
    url: URL,
    headers: {},
    connector: undefined,
    creds: { accessKey: "AKID-TEST", secretKey: "SK-TEST", ...creds },
  };
}

function decodeCredential(encoded: string): { ak: string; sk: string; token: string } {
  return JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as {
    ak: string;
    sk: string;
    token: string;
  };
}

/** 从 `Authorization` 里抽 `SignedHeaders=...` 的名单。 */
function signedHeaderNames(authorization: string | undefined): string[] {
  const m = /SignedHeaders=([^, ]+)/.exec(authorization ?? "");
  return m === null ? [] : m[1].split(";").filter((s) => s !== "");
}

describe("codeartsSignedHeaders：bili 重签臂", () => {
  it("开关关（缺省）→ 没有任何 x-bili 头", () => {
    for (const opts of [undefined, {}, { biliResign: false }]) {
      const h = codeartsSignedHeaders(peer(), URL, BODY, {}, opts);
      expect(h[BILI_RESIGN_HEADER]).toBeUndefined();
      expect(h[BILI_RESIGN_CREDENTIAL_HEADER]).toBeUndefined();
      expect(h.Authorization).toMatch(/^SDK-HMAC-SHA256 Access=/);
    }
  });

  it("开关开 → 两枚头值正确，credential 解回 {ak,sk,token:\"\"}", () => {
    const h = codeartsSignedHeaders(peer(), URL, BODY, {}, { biliResign: true });
    expect(h[BILI_RESIGN_HEADER]).toBe("sdk-hmac-sha256");
    expect(decodeCredential(h[BILI_RESIGN_CREDENTIAL_HEADER])).toEqual({
      ak: "AKID-TEST",
      sk: "SK-TEST",
      token: "",
    });
  });

  it("挂 STS 安全令牌时，credential 的 token 原样带上", () => {
    const h = codeartsSignedHeaders(peer({ securityToken: "STS-TOKEN" }), URL, BODY, {}, { biliResign: true });
    expect(decodeCredential(h[BILI_RESIGN_CREDENTIAL_HEADER]).token).toBe("STS-TOKEN");
  });

  it("两枚头绝不进 SignedHeaders；签名头集合仍是 host;x-sdk-date", () => {
    const h = codeartsSignedHeaders(peer(), URL, BODY, {}, { biliResign: true });
    expect(signedHeaderNames(h.Authorization)).toEqual(["host", "x-sdk-date"]);
    // 反向确认：签名串里出现 x-bili 就是 401 的直接原因。
    expect(h.Authorization).not.toContain("x-bili");
  });

  it("挂 STS 时签名头集合是三件，且仍不含 x-bili", () => {
    const h = codeartsSignedHeaders(peer({ securityToken: "STS-TOKEN" }), URL, BODY, {}, { biliResign: true });
    expect(signedHeaderNames(h.Authorization)).toEqual(["host", "x-sdk-date", "x-security-token"]);
    expect(h.Authorization).not.toContain("x-bili");
  });
});
