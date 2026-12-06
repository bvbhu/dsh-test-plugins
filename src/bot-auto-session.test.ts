/**
 * 聊天档自动会话管理器单测 —— 用户 2026-12-01 定案（docs/bot-settings-page-impl.md §三.4）。
 */
import { describe, expect, it, vi } from "vitest";
import { createAutoSessions } from "./bot-auto-session.js";
import type { AutoSessionDeps } from "./bot-auto-session.js";

type MockDeps = AutoSessionDeps & {
  create: ReturnType<typeof vi.fn>;
  log: ReturnType<typeof vi.fn>;
};

function deps(over: Partial<AutoSessionDeps> = {}): MockDeps {
  let seq = 0;
  const create = vi.fn(async (a: { workspace: string; title: string }) => ({
    ok: true,
    sessionId: `s${++seq}-${a.title}`,
  }));
  return { create, workspace: () => "D:\\ws", log: vi.fn(), ...over } as MockDeps;
}

describe("createAutoSessions", () => {
  it("workspace 为空 → 不启用、不建会话", async () => {
    const d = deps({ workspace: () => "" });
    const auto = createAutoSessions(d);
    expect(auto.enabled()).toBe(false);
    expect(await auto.sessionFor("private:1")).toBe("");
    expect(d.create).not.toHaveBeenCalled();
  });

  it("2026-12-06 定案：yunzai 无自动建会话（即使有缓存也不复用）", async () => {
    const d = deps();
    const auto = createAutoSessions(d);
    await auto.sessionFor("private:1", "dsh");
    expect(d.create).toHaveBeenCalledTimes(1);
    expect(await auto.sessionFor("private:1", "yunzai")).toBe("");
    expect(d.create).toHaveBeenCalledTimes(1);
    expect(await auto.sessionFor("private:2", "yunzai")).toBe("");
    expect(d.create).toHaveBeenCalledTimes(1);
  });

  it("首次按聊天对象建会话并缓存；重复取用不重建", async () => {
    const d = deps();
    const auto = createAutoSessions(d);
    expect(await auto.sessionFor("private:1")).toBe("s1-QQ private:1");
    expect(await auto.sessionFor("private:1")).toBe("s1-QQ private:1");
    expect(d.create).toHaveBeenCalledTimes(1);
    expect(d.create.mock.calls[0]![0]).toEqual({ workspace: "D:\\ws", title: "QQ private:1" });
    // 不同对象各自建
    await auto.sessionFor("group:2");
    expect(auto.snapshot().size).toBe(2);
  });

  it("isAlive=false（归档/删除/损坏）→ 丢弃缓存重建", async () => {
    const alive = new Set<string>();
    const d = deps({ isAlive: (sid) => alive.has(sid) });
    const auto = createAutoSessions(d);
    const first = await auto.sessionFor("private:1");
    alive.delete(first);
    const second = await auto.sessionFor("private:1");
    expect(second).not.toBe(first);
    expect(d.create).toHaveBeenCalledTimes(2);
  });

  it("isAlive=undefined（无法校验）→ 乐观复用缓存", async () => {
    const d = deps({ isAlive: () => undefined });
    const auto = createAutoSessions(d);
    expect(await auto.sessionFor("private:1")).toBe("s1-QQ private:1");
    expect(await auto.sessionFor("private:1")).toBe("s1-QQ private:1");
    expect(d.create).toHaveBeenCalledTimes(1);
  });

  it("创建失败 → 返回空串并记日志（下条消息会重试）", async () => {
    const d = deps({ create: vi.fn(async () => ({ ok: false, error: "workspace 不在列表" })) });
    const auto = createAutoSessions(d);
    expect(await auto.sessionFor("private:1")).toBe("");
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining("workspace 不在列表"));
    expect(auto.snapshot().size).toBe(0);
  });

  it("invalidate 丢弃缓存", async () => {
    const d = deps();
    const auto = createAutoSessions(d);
    await auto.sessionFor("private:1");
    auto.invalidate("private:1");
    expect(auto.snapshot().size).toBe(0);
    await auto.sessionFor("private:1");
    expect(d.create).toHaveBeenCalledTimes(2);
  });
});

describe("createAutoSessions（2026-12-03 m18599：storage 条目 + 后台补昵称）", () => {
  it("storage 读写往返：条目形态 + retitled 持久化", async () => {
    const saved: Record<string, { sessionId: string; retitled?: boolean }> = {};
    const d = deps({
      storage: {
        load: () => ({ ...saved }),
        save: (entries) => {
          Object.assign(saved, entries);
        },
      },
    });
    const auto = createAutoSessions(d);
    await auto.sessionFor("private:1");
    auto.markRetitled("private:1");
    expect(saved).toEqual({
      "private:1": { sessionId: "s1-QQ private:1", retitled: true },
    });
    // 重载后 retitled 标记仍在（幂等闸跨重启生效）：缓存命中，不再 create。
    const d2 = deps({
      storage: { load: () => ({ ...saved }), save: vi.fn() },
    });
    const auto2 = createAutoSessions(d2);
    expect(await auto2.sessionFor("private:1")).toBe("s1-QQ private:1");
    expect(d2.create).not.toHaveBeenCalled();
  });

  it("旧纯字符串 storage 值兼容读入（retitled 不存在）", async () => {
    const d = deps({
      storage: {
        load: () => ({ "private:1": "s9" }) as unknown as Record<string, never>,
        save: vi.fn(),
      },
    });
    const auto = createAutoSessions(d);
    expect(await auto.sessionFor("private:1")).toBe("s9");
    expect(d.create).not.toHaveBeenCalled();
  });

  it("afterCreate：新建会话后触发一次；rename 成功后 markRetitled 幂等不再触发", async () => {
    const afterCreate = vi.fn();
    const d = deps({ afterCreate });
    const auto = createAutoSessions(d);
    await auto.sessionFor("private:1");
    // afterCreate 是 fire-and-forget：等微任务链跑完再断言。
    await new Promise((r) => setTimeout(r, 0));
    expect(afterCreate).toHaveBeenCalledTimes(1);
    expect(afterCreate.mock.calls[0]![0]).toBe("private:1");
    expect(afterCreate.mock.calls[0]![1]).toBe("s1-QQ private:1");

    // 模拟后台补昵称 rename 成功 → 标记 → 复用会话不再触发
    auto.markRetitled("private:1");
    await auto.sessionFor("private:1");
    await new Promise((r) => setTimeout(r, 0));
    expect(afterCreate).toHaveBeenCalledTimes(1);
  });

  it("afterCreate：rename 失败不标记 → 复用会话再触发一次（自愈）", async () => {
    const afterCreate = vi.fn(async () => {
      /* 调用方内部自行处理 rename；这里只计数 */
    });
    const d = deps({ afterCreate });
    const auto = createAutoSessions(d);
    await auto.sessionFor("private:1");
    await new Promise((r) => setTimeout(r, 0));
    // 未 markRetitled：复用会话再触发（后台补昵称的第二次机会）
    await auto.sessionFor("private:1");
    await new Promise((r) => setTimeout(r, 0));
    expect(afterCreate).toHaveBeenCalledTimes(2);
  });

  it("afterCreate 抛异常 → 只记日志，不影响会话复用", async () => {
    const d = deps({
      afterCreate: () => {
        throw new Error("通道未就绪");
      },
    });
    const auto = createAutoSessions(d);
    await auto.sessionFor("private:1");
    await new Promise((r) => setTimeout(r, 0));
    expect(await auto.sessionFor("private:1")).toBe("s1-QQ private:1");
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining("后台补昵称失败"));
  });
});
