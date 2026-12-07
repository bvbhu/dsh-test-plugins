/**
 * 渠道开关的语义回归(用户 m11109 建子组件;2026-12-06 定案:
 * 「子组件开关不是设置项,就是 DSH 的子组件」「所以就别做镜像」)。
 *
 * **唯一真源 = DSH 子组件行的 live `enabled`**:
 *   - 行未装载(用户关掉该子组件 / 没装上)→ 渠道关闭;
 *   - 行装载着且 `enabled` 为真 → 渠道启用,且**免重启**跟着设置页变;
 *   - `setting` 表的 `channel.enabled.<provider>` 镜像**已废弃**:不写、不读,
 *     旧行留在库里也不许把已关渠道「复活」(这正是 qoder 关了还在渠道页显示的根因);
 *   - 没有对应子组件的 provider(openrouter / maas / stub…)不受开关管辖。
 */

import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { AppSchedulerRepo } from "../src/repo.js";
import { setupAsOne } from "../src/setup.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-channel-"));
}

/**
 * 播种一个**真渠道**(qoder)的 provider + 账号 + 一条最小可用的逻辑模型。
 *
 * 用 qoder 而不是随便一个 `stub`:只有 `channel-service.ts` 里 CHANNEL_ROWS 的六个
 * 渠道受子组件开关管辖,拿不受管辖的 provider 测会「恒启用」而测不出开关。
 */
function seedChannel(dbPath: string, provider = "qoder"): void {
  const db = openDatabase(dbPath);
  if (!db.provider.get(provider)) {
    db.provider.insert({ id: provider, base_url: "http://127.0.0.1:9", protocol: "openai", env_prefix: null });
    db.realModel.set({
      provider,
      model: "m1",
      name: null,
      supports_vision: 0,
      max_input_tokens: null,
      max_output_tokens: null,
      hidden: 0,
      concurrency: 1,
    });
    db.logicalModel.insert({
      name: "lg1",
      strategy: "due-first",
      members: JSON.stringify([{ provider, model: "m1" }]),
    });
  }
  db.credential.set({
    provider,
    username: "u1",
    secret: "dummy",
    refresh_secret: null,
    expires_at: null,
    raw_json: null,
  });
  db.close();
}

describe("渠道开关 = DSH 子组件(2026-12-06 定案)", () => {
  it("行未装载 → 该渠道关闭(容量 0、清单里也没有它的真实模型)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "qoder");

    const rt = await setupAsOne({ dbPath, env: {} });
    // 没有任何子组件登记 live 源 = 用户把这个渠道的子组件关掉了。
    expect(rt.isChannelEnabled("qoder")).toBe(false);
    expect(rt.subagentCapOf("qoder", "m1")).toBe(0);
    // 逻辑模型照旧在(它是用户自己建的清单项),它的成员真实模型不在。
    expect((await rt.listModels()).map((m) => m.id)).toEqual(["lg1"]);
    // 链也进不去:渠道关闭 → 该渠道账号全部不进链。
    expect(rt.scheduler.chain("lg1")).toEqual([]);
    rt.dispose();
  });

  it("行装载(enabled=true)→ 启用;设置页拨到 false → 立即关闭(读的是 getter,不是快照)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "qoder");

    const rt = await setupAsOne({ dbPath, env: {} });

    // 模拟渠道行 apply:行传的是 **getter 属性**(AsOneChannelService 的真身),
    // 不是函数 —— 旧实现只认函数形状,于是 live 源从没登记成功、一直靠 db 镜像兜底。
    let flag = true;
    rt.setChannelLive("qoder", {
      get enabled(): boolean {
        return flag;
      },
    });

    expect(rt.isChannelEnabled("qoder")).toBe(true);
    expect(rt.subagentCapOf("qoder", "m1")).toBeGreaterThan(0);
    expect((await rt.listModels()).map((m) => m.id).sort()).toEqual(["lg1", "qoder/m1"]);
    expect(rt.scheduler.chain("lg1")).toHaveLength(1);

    // Volatile 拨动:同一个进程、不重启,下一次读取就是新值。
    flag = false;
    expect(rt.isChannelEnabled("qoder")).toBe(false);
    expect(rt.subagentCapOf("qoder", "m1")).toBe(0);
    expect(rt.scheduler.chain("lg1")).toEqual([]);

    rt.dispose();
  });

  it("函数形状的 live 源同样可用(注销 = 关闭)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "trae");

    const rt = await setupAsOne({ dbPath, env: {} });
    rt.setChannelLive("trae", () => true);
    expect(rt.isChannelEnabled("trae")).toBe(true);

    // 行卸载 → 工厂 ctx.effect 回调注销 live 源 → 渠道关闭(不留悬空 getter)。
    rt.setChannelLive("trae", undefined);
    expect(rt.isChannelEnabled("trae")).toBe(false);
    expect(rt.subagentCapOf("trae", "m1")).toBe(0);
    rt.dispose();
  });

  it("不再写 setting 表镜像;旧镜像行也不许把已关渠道「复活」", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "qoder");

    // 旧版本留下的镜像行:qoder 曾被写进 setting 表(channel.enabled.qoder=1)。
    const seed = openDatabase(dbPath);
    seed.setting.set("channel.enabled.qoder", "1");
    seed.setting.set("channel.enabled.trae", "0");
    seed.close();

    const rt = await setupAsOne({ dbPath, env: {} });

    // ① 户关掉 qoder 子组件(没有 live 源)→ 镜像里的 "1" **不再**让它复活。
    expect(rt.isChannelEnabled("qoder")).toBe(false);
    expect(rt.subagentCapOf("qoder", "m1")).toBe(0);
    // ② 反过来:trae 行装载着、live=true → 镜像里的 "0" 也不能把它压成关闭。
    rt.setChannelLive("trae", () => true);
    expect(rt.isChannelEnabled("trae")).toBe(true);

    // ③ 代码不再往 setting 表写这个键族(旧实现每秒写一次;给足 1s 也不能出现新行)。
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(rt.db.setting.get("channel.enabled.qoder")?.v).toBe("1"); // 旧行原样保留(G:不迁移删除)
    expect(rt.db.setting.get("channel.enabled.trae")?.v).toBe("0");
    expect(rt.db.setting.entries("channel.enabled.")).toHaveLength(2);
    rt.dispose();
  });

  it("没有对应子组件的 provider 不受开关管辖(恒启用,否则再无开启途径)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "openrouter");

    const rt = await setupAsOne({ dbPath, env: {} });
    // openrouter / maas / stub 这些没有 channel 行,不存在「行未装载」这回事。
    expect(rt.isChannelEnabled("openrouter")).toBe(true);
    expect(rt.isChannelEnabled("stub")).toBe(true);
    expect(rt.subagentCapOf("openrouter", "m1")).toBeGreaterThan(0);
    expect((await rt.listModels()).map((m) => m.id).sort()).toEqual(["lg1", "openrouter/m1"]);
    rt.dispose();
  });

  it("两个运行时(两个实例)各按自己的子组件行判定,不靠库里的镜像", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "qoder");

    const a = await setupAsOne({ dbPath, env: {} });
    const b = await setupAsOne({ dbPath, env: {} });

    // 同一份库:谁装载了子组件行谁就开,与另一个实例无关。
    a.setChannelLive("qoder", () => true);
    expect(a.isChannelEnabled("qoder")).toBe(true);
    expect(b.isChannelEnabled("qoder")).toBe(false);
    // 库里的镜像键族始终没有新行(A 装载了行也不会写)。
    expect(a.db.setting.get("channel.enabled.qoder")).toBeUndefined();
    a.dispose();
    b.dispose();
  });

  // 2026-12-07 修正定案:渠道关闭时目录**按组件状态屏蔽**(库行保留,重开即恢复),
  // 路由侧由 repo 的渠道门禁 + registry 屏蔽双保险 —— 关闭渠道不可能取到号。
  it("渠道关闭(屏蔽)后 repo 端点链为空且 DB 行保留(路由门禁)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "qoder");

    const rt = await setupAsOne({ dbPath, env: {} });
    // 子组件装载:登记 live 源(setup 此刻还没有,默认按「行未装载 = 关闭」屏蔽)。
    rt.setChannelLive("qoder", () => true);
    const envOn = {
      hasSecret: () => true,
      isAccountEnabled: () => true,
      isChannelEnabled: rt.isChannelEnabled,
      quotaSnapshot: () => null,
    };
    const repoOn = new AppSchedulerRepo(rt.db, rt.registry, envOn);
    expect(repoOn.endpointChain("lg1")).toHaveLength(1);

    // ① 渠道关闭:行未装载(注销 live 源)→ setChannelLive 内部重投影,
    //    registry 里该渠道的 real_model 被摘掉。
    rt.setChannelLive("qoder", undefined);
    expect(rt.registry.getRealModel("qoder", "m1")).toBeNull();
    expect(repoOn.endpointChain("lg1")).toEqual([]);

    // ② 库行**保留**(屏蔽不是删库):real_model 行数不变,provider/credential 不动,
    //    渠道重开即恢复 —— 这是选屏蔽不选删库的核心收益。
    expect(rt.db.realModel.listByProvider("qoder")).toHaveLength(1);
    expect(rt.db.provider.get("qoder")).toBeDefined();

    // ③ 重开:setChannelLive 恢复 getter → registry 重投影 → 端点链立刻回来
    //    (免重启、免刷新页面)。
    rt.setChannelLive("qoder", () => true);
    expect(rt.registry.getRealModel("qoder", "m1")).not.toBeNull();
    expect(repoOn.endpointChain("lg1")).toHaveLength(1);

    // ④ 再关:屏蔽可逆、无残留(关→开→关时序实测)。
    rt.setChannelLive("qoder", undefined);
    expect(repoOn.endpointChain("lg1")).toEqual([]);

    rt.dispose();
  });
});