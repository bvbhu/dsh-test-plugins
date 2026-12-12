/**
 * 「自动发现 → 采纳」后的密钥在场刷新回归（2026-12-13 修复）。
 *
 * 症状：采纳成功、额度能查、签到能过，但对话请求 404「未知模型」、
 * `getSchedulerPlan.accounts` 为 0。根因是 `src/setup.ts:742-748` 在装配期
 * 一次性扫 vault 建 `secretPresence` 快照，而 `src/repo.ts:212` 的
 * `hasSecret` 读的就是这份快照 —— 采纳时只写 vault、不刷新快照 →
 * `repo.#rowsFor` 把新账号整行跳过 → 端点链空 → 404。
 *
 * 这份测试**刻意做成时序敏感**：夹具里的 registry 只在 `syncRegistry()`
 * 之后才"看得见"新账号（与 `models-upsert-order.test.ts` 同款），所以
 * 「先重探测后 syncRegistry」或「压根不刷新」都会挂。
 *
 * 不发真实网络、不碰真实库：vault 是内存 Map，`dataDir` 只用一个临时目录名。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { PanelContext } from "./context.js";
import { createChannelsDomain } from "./channels.js";

const TOKEN = "modelBearerToken-dummy";
const tempDir = mkdtempSync(join(tmpdir(), "as-one-adopt-presence-"));
afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

type StoredCred = { username: string; secret: string | null };

interface Harness {
  ctx: PanelContext;
  domain: ReturnType<typeof createChannelsDomain>;
  /** 模拟注册表里「能看见的账号」：syncRegistry 才把它们搬进去。 */
  visibleAccounts: Set<string>;
  secretPresence: Map<string, boolean>;
  /** 库里的凭据（真源），可直接改 secret 来模拟异常行。 */
  creds: Map<string, StoredCred[]>;
  vault: {
    put: (input: { provider: string; username: string; secret?: string }) => Promise<void>;
  };
}

function harness(options: { putThrows?: boolean } = {}): Harness {
  /** 库里的凭据（真源），`visibleAccounts` 是注册表投影。 */
  const creds = new Map<string, StoredCred[]>();
  const visibleAccounts = new Set<string>();
  const secretPresence = new Map<string, boolean>();

  const vault = {
    async list(pid: string) {
      return (creds.get(pid) ?? []).map(({ username }) => ({ username, raw: {} }));
    },
    async put(input: { provider: string; username: string; secret?: string }) {
      if (options.putThrows === true) throw new Error("database is locked");
      const list = creds.get(input.provider) ?? [];
      const hit = list.find((c) => c.username === input.username);
      if (hit) hit.secret = input.secret ?? hit.secret;
      else list.push({ username: input.username, secret: input.secret ?? null });
      creds.set(input.provider, list);
    },
    async secretsFor(pid: string) {
      const out = new Map<string, string>();
      for (const { username, secret } of creds.get(pid) ?? []) {
        // 与真实 CredentialVault.secretsFor 一致：secret 为 null 的行跳过。
        if (secret !== null) out.set(username, secret);
      }
      return out;
    },
  };

  const ctx = {
    db: {
      setting: { get: () => null, set: () => undefined },
      provider: { get: () => undefined, update: () => undefined },
      credential: { list: () => [] },
      realModel: { list: () => [], get: () => undefined, update: () => undefined },
    },
    registry: {
      getProvider: () => ({ provider: "astudio", protocol: "astudio", baseUrl: "http://127.0.0.1:9" }),
      listProviders: () => [],
      getAccount: () => null,
      // ⚠️ 只看投影集合 —— 没 syncRegistry 过的新账号这里看不见。
      listAccounts: (pid: string) =>
        [...visibleAccounts]
          .filter((ref) => ref.startsWith(`${pid}/`))
          .map((ref) => ({ credentialRef: ref })),
    },
    isChannelEnabled: () => true,
    secretPresence,
    vault,
    scheduler: { invalidate: () => undefined },
    dataDir: tempDir,
    syncRegistry: () => {
      // 重投影：把库里所有凭据搬进"注册表可见"集合。
      for (const [pid, list] of creds) for (const { username } of list) visibleAccounts.add(`${pid}/${username}`);
    },
  } as unknown as PanelContext;

  const domain = createChannelsDomain(ctx, {
    realModelMap: () => new Map(),
    modelViewOf: () => undefined,
    stripMemberFromLogicalModels: () => 0,
  });

  return { ctx, domain, visibleAccounts, secretPresence, creds, vault };
}

describe("adoptChannelAccount：采纳后密钥在场必须当场刷新（2026-12-13）", () => {
  it("成功采纳 → secretPresence.get('astudio/<username>') === true", async () => {
    const { domain, secretPresence, visibleAccounts } = harness();
    const res = await domain.methods.adoptChannelAccount(
      "astudio",
      "u-astudio",
      TOKEN,
      "cn",
      { source: "astudio-desktop" },
    );
    expect(res.ok).toBe(true);
    // 这正是「首次对话 404 未知模型」的根因所在：不刷新这里就是 undefined。
    expect(secretPresence.get("astudio/u-astudio")).toBe(true);
    // 顺序证据：syncRegistry 必须先发生，新账号才在注册表里可见。
    expect(visibleAccounts.has("astudio/u-astudio")).toBe(true);
  });

  it("先 syncRegistry 再重探测：代码里两者的先后顺序固定（时序敏感）", async () => {
    // 上面的 harness 用「registry 只在 syncRegistry 后可见」把顺序锁死；
    // 这里再从源码顺序核对一次，防止后来者把刷新挪回 syncRegistry 之前。
    const src = await import("node:fs").then(({ readFileSync }) =>
      readFileSync(new URL("./channels-methods.ts", import.meta.url), "utf8"),
    );
    const body = src.slice(src.indexOf("async adoptChannelAccount("));
    const syncAt = body.indexOf("ctx.syncRegistry()");
    const probeAt = body.indexOf("ctx.vault.secretsFor(pid)");
    expect(syncAt).toBeGreaterThan(-1);
    expect(probeAt).toBeGreaterThan(syncAt);
  });

  it("vault.put 抛错（采纳失败）→ 不把密钥在场错误置 true", async () => {
    const { domain, secretPresence } = harness({ putThrows: true });
    // 写库失败会向上抛（adoptChannelAccount 不吞写库错误），无论如何都不应留下在场标记。
    await expect(
      domain.methods.adoptChannelAccount("astudio", "u-fail", TOKEN, "cn"),
    ).rejects.toThrow("database is locked");
    expect(secretPresence.has("astudio/u-fail")).toBe(false);
  });

  it("token 为空（采纳失败）→ 不把密钥在场错误置 true", async () => {
    const { domain, secretPresence } = harness();
    const res = await domain.methods.adoptChannelAccount("astudio", "u-empty", "", "cn");
    expect(res.ok).toBe(false);
    expect(secretPresence.has("astudio/u-empty")).toBe(false);
  });

  it("只有 refreshSecret 没有 secret 的行 → 重探测不会把它错误置 true", async () => {
    const { domain, secretPresence, creds, visibleAccounts } = harness();
    // 先以正常 token 采纳一次，证明正例通过。
    await domain.methods.adoptChannelAccount("astudio", "u-ok", TOKEN, "cn");
    expect(secretPresence.get("astudio/u-ok")).toBe(true);
    // 模拟「secret 列被清空、只剩 refreshSecret」的脏行（真源层），
    // 并让它出现在注册表投影里 —— 下一次采纳会触发整池重探测。
    const rows = creds.get("astudio") ?? [];
    rows.push({ username: "u-no-secret", secret: null });
    creds.set("astudio", rows);
    visibleAccounts.add("astudio/u-no-secret");
    await domain.methods.adoptChannelAccount("astudio", "u-ok2", TOKEN, "cn");
    // 重探测以 vault.secretsFor 为准（跳过 secret=null 行），不会凭空置 true。
    expect(secretPresence.get("astudio/u-no-secret")).toBe(false);
    expect(secretPresence.get("astudio/u-ok2")).toBe(true);
  });
});
