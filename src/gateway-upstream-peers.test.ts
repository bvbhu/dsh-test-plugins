/**
 * `codeartsSignedHeaders` 的出站签名头单测。
 *
 * 钉死一件事：identity 头不进 `SignedHeaders`，签名头集合只能是
 * `host;x-sdk-date`（挂 STS 时三件）。历史上这里还测过 bili 重签臂头，
 * 但 bili 的 fetch 拦截器根本不读那两枚头（用户 m24000 定案撤销）。
 */

import { describe, expect, it } from "vitest";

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

/** 从 `Authorization` 里抽 `SignedHeaders=...` 的名单。 */
function signedHeaderNames(authorization: string | undefined): string[] {
  const m = /SignedHeaders=([^, ]+)/.exec(authorization ?? "");
  return m === null ? [] : m[1].split(";").filter((s) => s !== "");
}

describe("codeartsSignedHeaders：签名字段集合", () => {
  it("Authorization 使用 SDK-HMAC-SHA256，且没有 bili 重签头", () => {
    const h = codeartsSignedHeaders(peer(), URL, BODY);
    expect(h.Authorization).toMatch(/^SDK-HMAC-SHA256 Access=/);
    for (const key of Object.keys(h)) expect(key.toLowerCase()).not.toContain("x-bili");
  });

  it("签名头集合是 host;x-sdk-date", () => {
    const h = codeartsSignedHeaders(peer(), URL, BODY);
    expect(signedHeaderNames(h.Authorization)).toEqual(["host", "x-sdk-date"]);
  });

  it("挂 STS 时签名头集合是三件，且仍不含 x-bili", () => {
    const h = codeartsSignedHeaders(peer({ securityToken: "STS-TOKEN" }), URL, BODY);
    expect(signedHeaderNames(h.Authorization)).toEqual(["host", "x-sdk-date", "x-security-token"]);
    for (const key of Object.keys(h)) expect(key.toLowerCase()).not.toContain("x-bili");
  });
});
