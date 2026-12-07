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
    // 2026-12-07 定案:行卸载时清空渠道模型目录(apply 不调)。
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
    const row = defineChannelRow("qoder", "Qoder");
    const config = {
      enabled: { get: () => flag },
    } as unknown as ChannelRowConfig;

    row.apply(fake.ctx, config);

    // ① live 服务(服务名与 CHANNEL_ROWS 同源约定)
    const service = fake.provided.get("asOneChannelQoder") as AsOneChannelService;
    expect(service.provider).toBe("qoder");
    expect(service.label).toBe("Qoder");
    expect(service.enabled).toBe(true);

    // ② 登记给 core runtime(行 → core 单向)
    expect(setChannelLive).toHaveBeenCalledTimes(1);
    expect(setChannelLive.mock.calls[0]?.[0]).toBe("qoder");
    expect(setChannelLive.mock.calls[0]?.[1]).toBe(service);

    // ③ 镜像一次都没写(旧实现 apply 时先写一次、之后每秒漂移写一次)
    expect(dbSet).not.toHaveBeenCalled();

    // ④ getter 现读:Volatile 拨动后立即反映,不需要重新 apply
    flag = false;
    expect(service.enabled).toBe(false);
    expect(dbSet).not.toHaveBeenCalled();
  });

  it("行卸载时注销 live 源并清空渠道目录(行未装载 = 该渠道关闭)", () => {
    const setChannelLive = vi.fn();
    const purgeChannelCatalog = vi.fn();
    const fake = fakeCtx({ setChannelLive, purgeChannelCatalog });
    const row = defineChannelRow("trae", "Trae");
    row.apply(fake.ctx, { enabled: { get: () => true } } as unknown as ChannelRowConfig);

    // 工厂注册了一个 ctx.effect 的 disposer(交给 cordis 在行卸载时调用)。
    expect(fake.disposers).toHaveLength(1);
    // apply(装载/开)不自动联网刷新目录 —— 清空只发生在卸载。
    expect(purgeChannelCatalog).not.toHaveBeenCalled();

    setChannelLive.mockClear();
    fake.disposers[0]!();

    // 传 undefined = 注销(不是传 false:false 是「行在、开关关」,语义不同)。
    expect(setChannelLive).toHaveBeenCalledWith("trae", undefined);
    // 2026-12-07 定案:卸载时清空该渠道的模型目录(provider/credential 不动)。
    expect(purgeChannelCatalog).toHaveBeenCalledTimes(1);
    expect(purgeChannelCatalog.mock.calls[0]?.[0]).toBe("trae");
  });

  it("六个渠道行名与 patch 行一致(改名会静默丢掉开关)", () => {
    for (const provider of ["trae", "workbuddy", "sensenova", "minimax", "qoder", "codearts"]) {
      expect(defineChannelRow(provider, provider).name).toBe(`@bvbhu/as-one/channel-${provider}`);
    }
  });
});