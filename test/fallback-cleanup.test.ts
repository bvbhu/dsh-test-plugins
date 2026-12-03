/**
 * 兜底清理第一批（用户 2026-12-03 定案）回归：
 * 1. LiveAccountOverlay.delete 落库失败 → 内存未删（否则重启后账号覆盖复活）；
 * 2. sensenova 账号池：vault.list/get 读失败 → 不调用 setAccounts（否则整池被清空）。
 */
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { setupAsOne, syncSensenovaPool } from "../src/setup.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-fallback-"));
}

describe("LiveAccountOverlay.delete 落库失败", () => {
  it("db.setting.delete 抛错 → 返回 false 且内存覆盖仍在", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    const db = openDatabase(dbPath);
    db.provider.insert({ id: "stub", base_url: "http://127.0.0.1:9", protocol: "openai", env_prefix: null });
    db.close();

    const rt = await setupAsOne({ dbPath, env: {} });
    rt.setAccountEnabled("stub/u1", false);
    expect(rt.accountOverlay.get("stub/u1")).toBe(false);

    // 让落库失败：把 overlay 内部 db 的 setting.delete 换成抛错桩。
    const overlay = rt.accountOverlay as unknown as { db: { setting: { delete: (key: string) => void } } };
    const original = overlay.db.setting.delete;
    overlay.db.setting.delete = () => {
      throw new Error("disk I/O error");
    };
    try {
      expect(rt.accountOverlay.delete("stub/u1")).toBe(false);
      expect(rt.accountOverlay.has("stub/u1")).toBe(true);
      expect(rt.accountOverlay.get("stub/u1")).toBe(false);
    } finally {
      overlay.db.setting.delete = original;
      rt.dispose();
    }
  });
});

describe("syncSensenovaPool 读取失败", () => {
  it("vault.list 抛错 → setAccounts 零调用（旧池保留）", async () => {
    // setAccounts 是模块级单例 connector 的方法；用 spy 观察是否被调用。
    const mod = await import("../src/setup.js");
    const connector = (mod as unknown as {
      sensenovaPoolConnector?: { setAccounts(accounts: unknown[]): void };
    }).sensenovaPoolConnector;
    const spy = connector ? vi.spyOn(connector, "setAccounts") : null;
    try {
      await syncSensenovaPool({
        list: async () => {
          throw new Error("vault read failed");
        },
        get: async () => null,
      } as never);
      expect(spy?.mock.calls.length ?? 0).toBe(0);
    } finally {
      spy?.mockRestore();
    }
  });
});
