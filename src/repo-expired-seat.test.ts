/**
 * AppSchedulerRepo.#rowsFor 的死号跳过（task-9，2026-12-18）。
 *
 * 事故形态：minimax 的 refresh_token 被上游作废后，`panel/minimax-renew.ts`
 * 会把 `signIn:"expired"` 写进凭据 raw（结论标记，不是临时冷却）。此前调度
 * 只靠 endpoint_cooldown（15 分钟）挡死号，到期又拉出来撞一次 401 ——
 * fails 已滚到 13/8。这里锁死「标记为 expired 的凭据不进端点候选池」。
 */
import { describe, expect, it } from "vitest";
import type { AsOneDatabase } from "@as-one/core/src/db/database.js";
import type { ProviderRegistry } from "@as-one/core/src/config/providers.js";
import type { CredentialRow } from "@as-one/core/src/db/types.js";

import { AppSchedulerRepo, type RepoEnv } from "./repo.js";

interface Account {
  credentialRef: string;
}

/**
 * 最小 fake：registry 吐两个账号（1118 / 7565），db.credential 按 provider+username
 * 回行 —— 测试只关心 `raw_json.signIn` 有没有把行挡在候选池外。
 */
function repoWithCredentials(creds: Record<string, CredentialRow>): AppSchedulerRepo {
  const accounts: Account[] = Object.keys(creds).map((username) => ({
    credentialRef: `minimax/${username}`,
  }));
  const db = {
    realModel: { get: () => null },
    credential: { get: (provider: string, username: string) => creds[username] ?? null },
  } as unknown as AsOneDatabase;
  const registry = {
    getProvider: () => ({ provider: "minimax", protocol: "plugin", baseUrl: null }),
    getRealModel: () => ({
      concurrency: 1,
      supportsVision: false,
      maxInputTokens: 0,
      maxOutputTokens: 0,
    }),
    listAccounts: () => accounts,
  } as unknown as ProviderRegistry;
  const env: RepoEnv = {
    hasSecret: () => true,
    isAccountEnabled: () => true,
    isChannelEnabled: () => true,
  };
  return new AppSchedulerRepo(db, registry, env);
}

/** 直连展开：directChain("provider/model") 走 #rowsFor 的全部账号循环。 */
function usernamesOf(repo: AppSchedulerRepo): string[] {
  return repo
    .directChain("minimax/m")
    .map((row) => (row as unknown as { username: string }).username)
    .sort();
}

describe("AppSchedulerRepo：死号（raw.signIn=expired）不进候选池", () => {
  it("未标记的账号照常展开，标记 expired 的账号被跳过", () => {
    const repo = repoWithCredentials({
      "1118": {
        provider: "minimax",
        username: "1118",
        secret: "s",
        refresh_secret: null,
        expires_at: null,
        raw_json: JSON.stringify({ region: "cn", signIn: "expired" }), // 死号
      },
      "7565": {
        provider: "minimax",
        username: "7565",
        secret: "s",
        refresh_secret: null,
        expires_at: null,
        raw_json: JSON.stringify({ region: "cn" }), // 活号
      },
    });
    expect(usernamesOf(repo)).toEqual(["7565"]);
  });

  it("signIn 是其他值（如 kept / renewed）→ 不误杀", () => {
    const repo = repoWithCredentials({
      "1118": {
        provider: "minimax",
        username: "1118",
        secret: "s",
        refresh_secret: null,
        expires_at: null,
        raw_json: JSON.stringify({ region: "cn", signIn: "renewed" }),
      },
    });
    expect(usernamesOf(repo)).toEqual(["1118"]);
  });

  it("raw_json 为 null / 坏 JSON → 照常展开（宁可多试一次）", () => {
    const repo = repoWithCredentials({
      "1118": {
        provider: "minimax",
        username: "1118",
        secret: "s",
        refresh_secret: null,
        expires_at: null,
        raw_json: null,
      },
      "7565": {
        provider: "minimax",
        username: "7565",
        secret: "s",
        refresh_secret: null,
        expires_at: null,
        raw_json: "{broken",
      },
    });
    expect(usernamesOf(repo)).toEqual(["1118", "7565"]);
  });
});
