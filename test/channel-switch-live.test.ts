/**
 * 渠道开关的语义回归(用户 m11109 建子组件;2026-12-06 定案:
 * 「子组件开关不是设置项,就是 DSH 的子组件」「所以就别做镜像」)。
 *
 * **唯一真源 = DSH 子组件行的 live `enabled`**:
 *   - 行未装载(用户关掉该子组件 / 没装上)→ 渠道关闭;
 *   - 行装载着且 `enabled` 为真 → 渠道启用,且**免重启**跟着设置页变;
 *   - `setting` 表的 `channel.enabled.<provider>` 镜像**已废弃**:不写、不读,
 *     旧行留在库里也不许把已关渠道「复活」(这正是 astudio 关了还在渠道页显示的根因);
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
 * 播种一个**真渠道**(astudio)的 provider + 账号 + 一条最小可用的逻辑模型。
 *
 * 用 astudio 而不是随便一个 `stub`:只有 `channel-service.ts` 里 CHANNEL_ROWS 的六个
 * 渠道受子组件开关管辖,拿不受管辖的 provider 测会「恒启用」而测不出开关。
 */
function seedChannel(dbPath: string, provider = "astudio"): void {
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

/**
 * 播种两个渠道(astudio + codearts):codearts 是「从未装行」的回归场景 ——
 * 第二个渠道用独立逻辑模型名,避免与 seedChannel 的 lg1 撞名。
 */
function seedTwoChannels(dbPath: string): void {
  seedChannel(dbPath, "astudio");
  const db = openDatabase(dbPath);
  db.provider.insert({ id: "codearts", base_url: "http://127.0.0.1:9", protocol: "openai", env_prefix: null });
  db.realModel.set({
    provider: "codearts",
    model: "deepseek-v4.1-flash-1017",
    name: null,
    supports_vision: 0,
    max_input_tokens: null,
    max_output_tokens: null,
    hidden: 0,
    concurrency: 1,
  });
  db.logicalModel.insert({
    name: "lg2",
    strategy: "due-first",
    members: JSON.stringify([{ provider: "codearts", model: "deepseek-v4.1-flash-1017" }]),
  });
  db.credential.set({
    provider: "codearts",
    username: "u1",
    secret: "dummy",
    refresh_secret: null,
    expires_at: null,
    raw_json: null,
  });
  db.close();
}

describe("渠道开关 = DSH 子组件(2026-12-06 定案)", () => {
  // 2026-12-07 修正定案回归点:全新库(集合为空)时渠道**全部可见** ——
  // 此前硬编码六渠道白名单,没装行的渠道被判关闭。
  it("从未 apply 的渠道不受管辖(集合为空 → 恒启用,模型可见)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "astudio");

    const rt = await setupAsOne({ dbPath, env: {} });
    // 没有任何子组件 apply 过 = governed 集合为空 → astudio 不受开关管辖。
    expect(rt.isChannelEnabled("astudio")).toBe(true);
    expect(rt.subagentCapOf("astudio", "m1")).toBeGreaterThan(0);
    expect((await rt.listModels()).map((m) => m.id).sort()).toEqual(["astudio/m1", "lg1"]);
    expect(rt.scheduler.chain("lg1")).toHaveLength(1);
    rt.dispose();
  });

  it("行装载(enabled=true)→ 启用;设置页拨到 false → 立即关闭(读的是 getter,不是快照)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "astudio");

    const rt = await setupAsOne({ dbPath, env: {} });

    // 模拟渠道行 apply:行传的是 **getter 属性**(AsOneChannelService 的真身),
    // 不是函数 —— 旧实现只认函数形状,于是 live 源从没登记成功、一直靠 db 镜像兜底。
    let flag = true;
    rt.setChannelLive("astudio", {
      get enabled(): boolean {
        return flag;
      },
    });

    expect(rt.isChannelEnabled("astudio")).toBe(true);
    expect(rt.subagentCapOf("astudio", "m1")).toBeGreaterThan(0);
    expect((await rt.listModels()).map((m) => m.id).sort()).toEqual(["astudio/m1", "lg1"]);
    expect(rt.scheduler.chain("lg1")).toHaveLength(1);

    // Volatile 拨动:同一个进程、不重启,下一次读取就是新值。
    flag = false;
    expect(rt.isChannelEnabled("astudio")).toBe(false);
    expect(rt.subagentCapOf("astudio", "m1")).toBe(0);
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
    seedChannel(dbPath, "astudio");

    // 旧版本留下的镜像行:astudio 曾被写进 setting 表(channel.enabled.astudio=1)。
    const seed = openDatabase(dbPath);
    seed.setting.set("channel.enabled.astudio", "1");
    seed.setting.set("channel.enabled.trae", "0");
    seed.close();

    const rt = await setupAsOne({ dbPath, env: {} });

    // ① astudio **从未 apply** → 不在 governed 集合 → 恒启用:镜像里的 "1"
    //    与「行缺席」都不再把它判成关闭(2026-12-07 修正定案的核心回归点)。
    expect(rt.isChannelEnabled("astudio")).toBe(true);
    expect(rt.subagentCapOf("astudio", "m1")).toBeGreaterThan(0);
    // ② astudio apply 过再注销 → governed 集合保留 → 关闭(镜像 "1" 也不能复活)。
    rt.setChannelLive("astudio", () => true);
    rt.setChannelLive("astudio", undefined);
    expect(rt.isChannelEnabled("astudio")).toBe(false);
    expect(rt.subagentCapOf("astudio", "m1")).toBe(0);
    // ③ 反过来:trae 行装载着、live=true → 镜像里的 "0" 也不能把它压成关闭。
    rt.setChannelLive("trae", () => true);
    expect(rt.isChannelEnabled("trae")).toBe(true);

    // ④ 代码不再往 setting 表写 channel.enabled.* 镜像;governed 集合写的是
    //    另一个键(channel.governed),旧镜像行原样保留(G:不迁移删除)。
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(rt.db.setting.get("channel.enabled.astudio")?.v).toBe("1");
    expect(rt.db.setting.get("channel.enabled.trae")?.v).toBe("0");
    expect(rt.db.setting.entries("channel.enabled.")).toHaveLength(2);
    // ⑤ governed 集合落库且幂等:astudio + trae 两个 apply 过,值无重复项。
    expect(JSON.parse(rt.db.setting.get("channel.governed")?.v ?? "[]")).toEqual(["astudio", "trae"]);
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
    seedChannel(dbPath, "astudio");

    // A 先 apply(写 governed 集合落库),**之后**才起 B —— B 启动时从库读到
    // governed 集合,于是 astudio 受管辖但 B 没有 live 源 → 关闭。
    // (若 B 先于 A 启动,其内存集合为空,astudio 不受管辖 → 恒启用;这也是
    // 「从未装过行」语义的自然结果,重启后以库为准。)
    const a = await setupAsOne({ dbPath, env: {} });
    a.setChannelLive("astudio", () => true);
    const b = await setupAsOne({ dbPath, env: {} });

    // 同一份库:A 装载了行就开;B 的 live 状态与 A 无关(各自的 channelLive)。
    expect(a.isChannelEnabled("astudio")).toBe(true);
    expect(b.isChannelEnabled("astudio")).toBe(false);
    // 库里的镜像键族始终没有新行;governed 集合写的是另一个键。
    expect(a.db.setting.get("channel.enabled.astudio")).toBeUndefined();
    expect(JSON.parse(a.db.setting.get("channel.governed")?.v ?? "[]")).toEqual(["astudio"]);
    a.dispose();
    b.dispose();
  });

  // 2026-12-07 修正定案:apply 过的渠道关掉后,governed 集合持久化在库 →
  // **重启后仍屏蔽**(重新 setup 同一库即模拟重启)。
  it("apply astudio 后关闭:屏蔽且写库;重启(重新 setup 同一库)后仍屏蔽", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "astudio");

    const rt1 = await setupAsOne({ dbPath, env: {} });
    rt1.setChannelLive("astudio", () => true);
    rt1.setChannelLive("astudio", undefined);
    expect(rt1.isChannelEnabled("astudio")).toBe(false);
    expect(rt1.registry.getRealModel("astudio", "m1")).toBeNull();

    // 模拟重启:重新 setup 同一个库。governed 集合从 setting 读回 → astudio 仍受
    // 管辖、仍无 live → 仍屏蔽;DB 里的 real_model 行原样保留(屏蔽不删库)。
    const rt2 = await setupAsOne({ dbPath, env: {} });
    expect(rt2.isChannelEnabled("astudio")).toBe(false);
    expect(rt2.registry.getRealModel("astudio", "m1")).toBeNull();
    expect(rt2.db.realModel.listByProvider("astudio")).toHaveLength(1);
    expect(rt2.db.provider.get("astudio")).toBeDefined();
    rt1.dispose();
    rt2.dispose();
  });

  // 本次故障回归点:codearts 从未 apply(没装行)→ 任何路径都不屏蔽,即使别的
  // 渠道(astudio)被关掉 —— 2026-12-07「As One 没有这个模型:codearts/…」根因。
  it("codearts 从未 apply → 始终可见(含 astudio 被关的干扰场景)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedTwoChannels(dbPath);

    const rt = await setupAsOne({ dbPath, env: {} });
    // 干扰:astudio apply 后关掉(被屏蔽)。
    rt.setChannelLive("astudio", () => true);
    rt.setChannelLive("astudio", undefined);
    expect(rt.isChannelEnabled("astudio")).toBe(false);

    // codearts 从未 apply → 不受管辖 → 模型可见、端点链非空。
    expect(rt.isChannelEnabled("codearts")).toBe(true);
    expect(rt.registry.getRealModel("codearts", "deepseek-v4.1-flash-1017")).not.toBeNull();
    expect((await rt.listModels()).map((m) => m.id).sort()).toEqual([
      "codearts/deepseek-v4.1-flash-1017",
      "lg1",
      "lg2",
    ]);
    rt.dispose();
  });

  it("channel.governed 写库幂等:重复 apply 不产生重复项", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "astudio");

    const rt = await setupAsOne({ dbPath, env: {} });
    rt.setChannelLive("astudio", () => true);
    rt.setChannelLive("astudio", () => false); // 重复 apply(设置页拨动也会走这)
    rt.setChannelLive("astudio", undefined); // 卸载:集合项保留
    expect(JSON.parse(rt.db.setting.get("channel.governed")?.v ?? "[]")).toEqual(["astudio"]);
    rt.dispose();
  });

  // 2026-12-07 修正定案:渠道关闭时目录**按组件状态屏蔽**(库行保留,重开即恢复),
  // 路由侧由 repo 的渠道门禁 + registry 屏蔽双保险 —— 关闭渠道不可能取到号。
  it("渠道关闭(屏蔽)后 repo 端点链为空且 DB 行保留(路由门禁)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedChannel(dbPath, "astudio");

    const rt = await setupAsOne({ dbPath, env: {} });
    // 子组件装载:登记 live 源(setup 此刻还没有,默认按「行未装载 = 关闭」屏蔽)。
    rt.setChannelLive("astudio", () => true);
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
    rt.setChannelLive("astudio", undefined);
    expect(rt.registry.getRealModel("astudio", "m1")).toBeNull();
    expect(repoOn.endpointChain("lg1")).toEqual([]);

    // ② 库行**保留**(屏蔽不是删库):real_model 行数不变,provider/credential 不动,
    //    渠道重开即恢复 —— 这是选屏蔽不选删库的核心收益。
    expect(rt.db.realModel.listByProvider("astudio")).toHaveLength(1);
    expect(rt.db.provider.get("astudio")).toBeDefined();

    // ③ 重开:setChannelLive 恢复 getter → registry 重投影 → 端点链立刻回来
    //    (免重启、免刷新页面)。
    rt.setChannelLive("astudio", () => true);
    expect(rt.registry.getRealModel("astudio", "m1")).not.toBeNull();
    expect(repoOn.endpointChain("lg1")).toHaveLength(1);

    // ④ 再关:屏蔽可逆、无残留(关→开→关时序实测)。
    rt.setChannelLive("astudio", undefined);
    expect(repoOn.endpointChain("lg1")).toEqual([]);

    rt.dispose();
  });
});