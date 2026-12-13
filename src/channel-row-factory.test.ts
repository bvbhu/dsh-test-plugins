/**
 * 渠道行工厂的语义回归 —— 2026-12-06 用户定案「子组件开关不是设置项,就是 DSH 的
 * 子组件」「所以就别做镜像」。
 *
 * 这个文件钉住两件事:
 * 1. **不写 `setting` 表**:旧实现每秒把 live 值镜像进 `channel.enabled.<provider>`,
 *    行被关掉后镜像还写着 `1`,回退读取就把已关渠道「复活」。现在一点都不能写。
 * 2. **live 登记与注销**:apply 时把服务登记给 `asOneCore.runtime.setChannelLive`,
 *    行卸载时注销(行未装载 = 该渠道关闭),且 `service.enabled` 必须是**每次现读**
 *    的 getter(设置页拨动免重启)。
 */

import { describe, expect, it, vi } from "vitest";
import type { Context } from "../src/context-types.js";
import { defineChannelRow, type ChannelRowConfig } from "../src/channel-row-factory.js";
import type { AsOneChannelService } from "../src/channel-service.js";

/** 假宿主 ctx:只实现工厂真正用到的那三个成员。 */
function fakeCtx(options: {
  dbSet?: ReturnType<typeof vi.fn>;
  setChannelLive: ReturnType<typeof vi.fn>;
  purgeChannelCatalog?: ReturnType<typeof vi.fn>;
}) {
  const provided = new Map<string, unknown>();
  const disposers: Array<() => void> = [];
  const runtime = {
    setChannelLive: options.setChannelLive,
    // 2026-12-07 修正定案:行卸载**不再**调 purgeChannelCatalog —— 留这个 spy
    // 只是为了断言「一次都没被调用」。
    purgeChannelCatalog: options.purgeChannelCatalog ?? vi.fn(),
    // 旧实现会往这里写镜像;留着它才能证明「一次都没被调用」。
    db: { setting: { set: options.dbSet ?? vi.fn() } },
  };
  const ctx = {
    provide(name: string, value: unknown): void {
      provided.set(name, value);
    },
    get(name: string): unknown {
      return name === "asOneCore" ? { runtime } : undefined;
    },
    effect(dispose: () => void | (() => void)): void {
      const fn = dispose();
      if (typeof fn === "function") disposers.push(fn);
    },
  };
  return {
    ctx: ctx as unknown as Context,
    provided,
    disposers,
    runtime,
  };
}

describe("defineChannelRow(渠道子组件行工厂)", () => {
  it("apply 后 provide live 服务并登记给 runtime,且**绝不写** setting 表镜像", () => {
    let flag = true;
    const setChannelLive = vi.fn();
    const dbSet = vi.fn();
    const fake = fakeCtx({ setChannelLive, dbSet });
    const row = defineChannelRow("astudio", "AStudio");
    const config = {
      enabled: { get: () => flag },
    } as unknown as ChannelRowConfig;

    row.apply(fake.ctx, config);

    // ① live 服务(服务名与 CHANNEL_ROWS 同源约定)
    const service = fake.provided.get("asOneChannelAstudio") as AsOneChannelService;
    expect(service.provider).toBe("astudio");
    expect(service.label).toBe("AStudio");
    expect(service.enabled).toBe(true);

    // ② 登记给 core runtime(行 → core 单向)
    expect(setChannelLive).toHaveBeenCalledTimes(1);
    expect(setChannelLive.mock.calls[0]?.[0]).toBe("astudio");
    expect(setChannelLive.mock.calls[0]?.[1]).toBe(service);

    // ③ 镜像一次都没写(旧实现 apply 时先写一次、之后每秒漂移写一次)
    expect(dbSet).not.toHaveBeenCalled();

    // ④ getter 现读:Volatile 拨动后立即反映,不需要重新 apply
    flag = false;
    expect(service.enabled).toBe(false);
    expect(dbSet).not.toHaveBeenCalled();
  });

  it("行卸载时只注销 live 源、**不再**清空渠道目录(2026-12-07 修正定案)", () => {
    const setChannelLive = vi.fn();
    const purgeChannelCatalog = vi.fn();
    const fake = fakeCtx({ setChannelLive, purgeChannelCatalog });
    const row = defineChannelRow("trae", "Trae");
    row.apply(fake.ctx, { enabled: { get: () => true } } as unknown as ChannelRowConfig);

    // 工厂注册了一个 ctx.effect 的 disposer(交给 cordis 在行卸载时调用)。
    expect(fake.disposers).toHaveLength(1);
    // 2026-12-07 修正定案:目录按组件状态**屏蔽**(setup 的 maskedSnapshot),
    // 卸载不再触发改库 —— 库行保留,渠道重开立刻恢复。
    expect(purgeChannelCatalog).not.toHaveBeenCalled();

    setChannelLive.mockClear();
    fake.disposers[0]!();

    // 传 undefined = 注销(不是传 false:false 是「行在、开关关」,语义不同)。
    expect(setChannelLive).toHaveBeenCalledWith("trae", undefined);
    // 删目录那一步必须消失:删库会让 DSH 正常退出也清空目录,重启后全得手动刷新。
    expect(purgeChannelCatalog).not.toHaveBeenCalled();
  });

  it("渠道行名与 patch 行一致(改名会静默丢掉开关)", () => {
    for (const provider of ["trae", "workbuddy", "sensenova", "minimax", "codearts", "astudio"]) {
      expect(defineChannelRow(provider, provider).name).toBe(`@bvbhu/as-one/channel-${provider}`);
    }
  });
});