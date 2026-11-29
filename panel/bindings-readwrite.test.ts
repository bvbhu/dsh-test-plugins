/**
 * 会话绑定表面板方法回归（2026-11-29 用户定案：bot-bindings.json 为唯一真源，面板只做编辑）。
 *
 * 钉住：
 * 1. getBotBindings 只回 bindings/errors，不把 file 路径暴露给前端（用户 m07761 定案）。
 * 2. saveBotBindings 透传宿主 save()，校验失败时把 errors 带回 ApiResult。
 * 3. searchBotSessions 透传宿主搜索。
 * 4. 宿主未注入 botBindings 能力时：读返回明确错误、写返回 ok:false、搜索返回空。
 */
import { describe, expect, it } from "vitest";

import { createOverviewDomain } from "./overview.js";
import type { PanelContext } from "./context.js";

const deps = { realModelMap: () => new Map() };

function ctxWith(botBindings?: PanelContext["botBindings"]): PanelContext {
  return {
    db: {
      setting: { entries: () => [], get: () => undefined, set: () => undefined },
      botSetting: { entries: () => [], get: () => undefined, set: () => undefined },
    },
    keyProvider: { getKey: () => "sk-test" },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
    ...(botBindings ? { botBindings } : {}),
  } as unknown as PanelContext;
}

const loaded = {
  file: "/home/.as-one/bot-bindings.json", // 宿主 load 仍返回 file，面板方法必须不转发
  bindings: [
    { route: "private:123", session: "session-a", mode: "personal-assistant", wakeWords: ["爱莉"], schedule: null },
  ],
  errors: [],
} satisfies {
  file: string;
  bindings: Array<{
    route: string;
    session: string;
    mode: "chat" | "group-assistant" | "personal-assistant";
    wakeWords: string[];
    schedule: { everySeconds: number; prompt: string } | null;
  }>;
  errors: string[];
};

describe("getBotBindings / saveBotBindings / searchBotSessions", () => {
  it("读：只回 bindings/errors，不暴露 file 路径", async () => {
    const dom = createOverviewDomain(ctxWith({ load: () => loaded, save: () => ({ ok: true, message: "x" }), searchSessions: () => [] }), deps);
    const read = await dom.methods.getBotBindings();
    expect(read).not.toHaveProperty("file");
    expect(read.bindings).toEqual(loaded.bindings);
    expect(read.errors).toEqual([]);
  });

  it("写：透传宿主 save；校验失败把 errors 带回", async () => {
    const save = (raw: unknown[]) => ({
      ok: true,
      message: `已保存 ${raw.length} 条绑定`,
    });
    const dom = createOverviewDomain(ctxWith({ load: () => loaded, save, searchSessions: () => [] }), deps);
    const ok = await dom.methods.saveBotBindings([{ route: "private:1", session: "s" }]);
    expect(ok.ok).toBe(true);
    expect(ok.message).toBe("已保存 1 条绑定");

    const failing = { ok: false, message: "绑定表校验失败，未写回", errors: ["第 0 条:route 不能为空"] };
    const dom2 = createOverviewDomain(ctxWith({ load: () => loaded, save: () => failing, searchSessions: () => [] }), deps);
    const bad = await dom2.methods.saveBotBindings([]);
    expect(bad.ok).toBe(false);
    expect(bad.errors).toEqual(failing.errors);
  });

  it("搜索：透传宿主 searchSessions", async () => {
    const dom = createOverviewDomain(ctxWith({ load: () => loaded, save: () => ({ ok: true, message: "" }), searchSessions: (q, l) => [{ id: "session-a", title: "标题", workspace: "slug-a" }] }), deps);
    const hits = await dom.methods.searchBotSessions("标题", 10);
    expect(hits).toEqual([{ id: "session-a", title: "标题", workspace: "slug-a" }]);
  });

  it("宿主未注入能力：读明确报错、写 ok:false、搜索返回空", async () => {
    const dom = createOverviewDomain(ctxWith(), deps);
    const read = await dom.methods.getBotBindings();
    expect(read.bindings).toEqual([]);
    expect(read.errors[0]).toContain("宿主未注入 botBindings");
    expect((await dom.methods.saveBotBindings([])).ok).toBe(false);
    expect(await dom.methods.searchBotSessions("x")).toEqual([]);
  });
});
