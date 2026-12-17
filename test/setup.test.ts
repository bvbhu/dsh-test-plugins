/**
 * 冒烟测试:setupAsOne 纯函数在 tmp 目录建库 / 投影注册表 / 构造 Scheduler+Router。
 *
 * 不碰真实 DSH、不依赖真实上游 token:凭据表里放 dummy secret 即可
 * (测试只断言链构造,不发网络请求)。
 *
 * 存储语义(用户裁定 m28134 / m28051):**数据库是唯一真源**,JSON 退化为
 * 导入 / 导出格式。所以这里的夹具直接往表里播种,不再写 JSON 文件。
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { chQuotaTableForScheduler, dispatchPanel } from "@as-one/panel/src/index.js";
import { setupAsOne } from "../src/setup.js";
import { buildPanelRoutes, createPanelMethods, PANEL_INTERNAL_METHODS } from "../src/panel-routes.js";
import { createPanelHost } from "../src/panel-host.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-plugin-"));
}

/**
 * 环境隔离（2026-12-06 修复）：
 * 面板路由覆盖守卫会遍历调用所有面板方法，其中 saveBotBindings 会写绑定表文件。
 * 绑定表真源是 ~/.as-one/bot-bindings.json，不隔离就会把**用户真实**绑定清空
 * （2026-12-06 事故：跑一次全量测试就把用户路由映射抹成 bindings: []）。
 * 这里把 AS_ONE_HOME / AS_ONE_BOT_BINDINGS 指到临时目录，测完还原。
 */
const REAL_AS_ONE_HOME = process.env.AS_ONE_HOME;
const REAL_AS_ONE_BINDINGS = process.env.AS_ONE_BOT_BINDINGS;

beforeAll(() => {
  const home = mkdtempSync(join(tmpdir(), "as-one-home-"));
  process.env.AS_ONE_HOME = home;
  process.env.AS_ONE_BOT_BINDINGS = join(home, "bot-bindings.json");
});

afterAll(() => {
  if (REAL_AS_ONE_HOME === undefined) delete process.env.AS_ONE_HOME;
  else process.env.AS_ONE_HOME = REAL_AS_ONE_HOME;
  if (REAL_AS_ONE_BINDINGS === undefined) delete process.env.AS_ONE_BOT_BINDINGS;
  else process.env.AS_ONE_BOT_BINDINGS = REAL_AS_ONE_BINDINGS;
});

describe("setupAsOne", () => {
  it("在 tmp 目录建库、加载空配置、构造调度器与路由(不抛)", async () => {
    const dir = makeTmpDir();
    const rt = await setupAsOne({
      dbPath: join(dir, "as-one.db"),
      env: {}, // 无 ONE_API_KEY → 网关放行(与 core EnvKeyProvider 语义一致)
    });

    // 空配置 → 空注册表
    expect(rt.registry.listProviders()).toEqual([]);
    expect(rt.registry.listLogicalModels()).toEqual([]);

    // 空配置 → 任何模型名都无链
    expect(rt.scheduler.chain("anything")).toEqual([]);

    // 路由计划对空配置返回空(all_blackout,item 为 null)
    const plan = rt.router.plan({ chain: [] });
    expect(plan.item).toBeNull();
    expect(plan.reason).toBe("all_blackout");

    // 模型列表为空
    expect(await rt.listModels()).toEqual([]);

    rt.dispose();
  });

  it("带 stub 提供方(表播种)+ dummy 凭据时能构造出链(不上网)", async () => {
    const dir = makeTmpDir();
    const dbPath = join(dir, "as-one.db");

    // 直接把夹具写进表 —— 数据库是唯一真源,启动不再读 JSON。
    const seed = openDatabase(dbPath);
    seed.provider.insert({
      id: "stub",
      base_url: "http://127.0.0.1:9", // 绝不真正连接
      protocol: "openai",
      env_prefix: null,
    });
    seed.realModel.set({
      provider: "stub",
      model: "m1",
      name: null,
      supports_vision: 0,
      max_input_tokens: null,
      max_output_tokens: null,
      hidden: 0,
      concurrency: 1,
    });
    seed.logicalModel.insert({
      name: "lg1",
      strategy: "due-first",
      members: JSON.stringify([{ provider: "stub", model: "m1" }]),
    });
    seed.credential.set({
      provider: "stub",
      username: "u1",
      secret: "sk-dummy-not-real",
      refresh_secret: null,
      expires_at: null,
      raw_json: null,
    });
    seed.close();

    const rt = await setupAsOne({
      dbPath,
      env: {},
    });

    expect(rt.registry.listProviders()).toHaveLength(1);
    expect((await rt.listModels()).map((m) => m.id).sort()).toEqual(["lg1", "stub/m1"]);

    // 逻辑模型链:1 个成员 × 1 个启用账户 = 1 条端点
    const chain = rt.scheduler.chain("lg1");
    expect(chain).toHaveLength(1);
    expect(chain[0].endpoint.provider).toBe("stub");
    expect(chain[0].endpoint.username).toBe("u1");

    // 直连链(provider/model 语法)同样能解析
    const direct = rt.scheduler.chain("stub/m1");
    expect(direct).toHaveLength(1);
    expect(direct[0].endpoint.model).toBe("m1");

    // resolveUpstream 对未知模型返回 undefined
    expect(rt.resolveUpstream("nope")).toBeUndefined();

    // 面板数据面:listProviders 应含 stub 与账户(凭据存在),getStatus 就绪
    const panel = createPanelMethods(rt, { gatewayPort: 4000 });
    const providers = await panel.listProviders();
    const stub = providers.find((p) => p.provider === "stub");
    expect(stub).toBeDefined();
    expect(stub?.kind).toBe("endpoint"); // openai 协议 → endpoint
    expect(stub?.accounts).toHaveLength(1);
    expect(stub?.accounts[0]?.has_key).toBe(true); // dummy 凭据存在
    expect(stub?.accounts[0]?.key_fp).toBeTypeOf("string");
    expect(stub?.accounts[0]?.enabled).toBe(true);
    const status = await panel.getStatus();
    expect(status.ready).toBe(true);
    expect(status.providers.some((p) => p.provider === "stub")).toBe(true);

    // setAccountEnabled 写内存 overlay:停用后再查 enabled=false
    await panel.setAccountEnabled("stub", 0, false);
    const after = await panel.listProviders();
    expect(after.find((p) => p.provider === "stub")?.accounts[0]?.enabled).toBe(false);
    expect(rt.accountOverlay.get("stub/u1")).toBe(false);

    // getSettings 走共享契约(ONE_API_KEY 未设 → master_key 为 null;
    // 设置字段按 SETTING_FIELDS 播种,section 键为段名)
    const settings = await panel.getSettings();
    expect(settings.master_key).toBeNull();
    expect(settings.specs.length).toBeGreaterThan(0);
    expect(settings.sections.scheduler).toBeDefined();
    expect(settings.sections.scheduler["scheduler.pin_seconds"]).toBe("900");

    // 空数据 → 用量汇总为 zeroed totals(共享契约的 getUsageHistory;
    // 旧 client 的 getUsageSummary 别名在路由层映射到这个方法)
    const usage = await panel.getUsageHistory("all", "day", "model");
    expect(usage.totals.tokens).toBe(0);
    expect(usage.totals.requests).toBe(0);

    rt.dispose();
  });

  it("额度快照投影接到共享面板缓存(不是恒 null),自愈注册口由面板后半挂", async () => {
    const dir = makeTmpDir();

    const rt = await setupAsOne({
      dbPath: join(dir, "as-one.db"),
      env: {},
    });

    // ① 额度快照:必须与共享面板的投影**同一份**,不能是恒 null ——
    //    否则 due-first 的 T3 到期排序在插件里失效(用户 m17562/m34799)。
    //    空缓存时两者都是 {};断言同源即可证明接线方向对。
    expect(rt.repo.quotas()).toEqual(chQuotaTableForScheduler());

    // ② sensenova key 自愈注册口:面板构造之前网关侧拿不到实现(静默跳过),
    //    面板构造完之后由 panel-host 挂上来。
    let registered: unknown = null;
    const original = rt.setSensenovaKeyRepair.bind(rt);
    rt.setSensenovaKeyRepair = (fn): void => {
      registered = fn;
      original(fn);
    };
    expect(registered).toBeNull();

    const host = createPanelHost(rt, { gatewayPort: 4000 });
    expect(typeof registered).toBe("function");
    expect(host.bundle.snRepairKey).toBeTypeOf("function");

    // 拆掉也不抛(卸载路径)
    expect(() => rt.setSensenovaKeyRepair(null)).not.toThrow();

    rt.dispose();
  });

  it("账号启停落库:换一个进程(重新 setup)仍然记得停用", async () => {
    const dir = makeTmpDir();
    const dbPath = join(dir, "as-one.db");
    const seed = openDatabase(dbPath);
    seed.provider.insert({ id: "stub", base_url: "http://127.0.0.1:9", protocol: "openai", env_prefix: null });
    seed.credential.set({
      provider: "stub",
      username: "u1",
      secret: "sk-dummy-not-real",
      refresh_secret: null,
      expires_at: null,
      raw_json: null,
    });
    seed.close();

    const first = await setupAsOne({ dbPath, env: {} });
    first.setAccountEnabled("stub/u1", false);
    first.dispose();

    // 模拟重启:同一个库、新的运行时。
    const second = await setupAsOne({ dbPath, env: {} });
    expect(second.accountOverlay.get("stub/u1")).toBe(false);
    // 调度侧立刻按覆盖走(链为空 = 该账号没被算进来)
    expect(second.scheduler.chain("stub/u1")).toEqual([]);
    second.dispose();
  });

  it("purgeChannelCatalog 删库后立刻同步内存注册表(别家 provider 不受影响)", async () => {
    const dir = makeTmpDir();
    const dbPath = join(dir, "as-one.db");

    // 两个 provider:purge 一个,另一个必须原样保留(用户 2026-12-07 定案:
    // 只删 real_model 该 provider 行,provider 行与凭据保留)。
    // ⚠️ 2026-12-07 修正定案后这是**手动**入口(渠道关闭主路径已改为 maskedSnapshot
    // 屏蔽,不删库),用例钉住的是「手动删库也要同步 registry」这条不变量。
    const seed = openDatabase(dbPath);
    for (const [id, base] of [
      ["stub", "http://127.0.0.1:9"],
      ["other", "http://127.0.0.1:9"],
    ] as const) {
      seed.provider.insert({ id, base_url: base, protocol: "openai", env_prefix: null });
      seed.realModel.set({
        provider: id,
        model: `m-${id}`,
        name: null,
        supports_vision: 0,
        max_input_tokens: null,
        max_output_tokens: null,
        hidden: 0,
        concurrency: 1,
      });
      seed.credential.set({
        provider: id,
        username: `u-${id}`,
        secret: "sk-dummy-not-real",
        refresh_secret: null,
        expires_at: null,
        raw_json: null,
      });
    }
    seed.close();

    const rt = await setupAsOne({ dbPath, env: {} });

    // purge 前:两个模型的目录都在注册表里
    expect(rt.registry.getRealModel("stub", "m-stub")).toBeDefined();
    expect(rt.registry.getRealModel("other", "m-other")).toBeDefined();

    // 手动清空 stub 的目录(2026-12-07 修正定案:主路径是「按组件状态屏蔽」,
    // 本用例钉的是手动删库入口 —— 真删后 registry 必须立刻同步)。
    expect(rt.purgeChannelCatalog("stub")).toBe(1);

    // ⚠️ 关键断言:registry 必须**立刻**同步 —— 只删库不重投影的话,
    // 本次进程内 stub 的模型仍然「可用」(路由/调度照旧取号),等于开关没关。
    // (getRealModel 缺行返回 null,不是 undefined。)
    expect(rt.registry.getRealModel("stub", "m-stub")).toBeNull();
    // 别家 provider 的模型不受影响
    expect(rt.registry.getRealModel("other", "m-other")).toBeDefined();

    // provider 行与凭据保留(重开子组件不用重填 CK)
    expect(rt.db.provider.get("stub")).toBeDefined();
    expect(rt.db.credential.listByProvider("stub")).toHaveLength(1);

    // 幂等:再清一次返回 0,仍不抛
    expect(rt.purgeChannelCatalog("stub")).toBe(0);

    rt.dispose();
  });

  it("渠道关闭时按组件状态屏蔽:registry 摘掉该渠道目录,DB 行保留、重开即恢复", async () => {
    const dir = makeTmpDir();
    const dbPath = join(dir, "as-one.db");

    // stub 不是六个渠道之一(不受开关管辖,恒启用)→ 用它当「非渠道 provider」
    // 的对照;astudio 是渠道(有 channel-astudio 行,受 live 开关管辖)。
    const seed = openDatabase(dbPath);
    for (const [id, base] of [
      ["astudio", "http://127.0.0.1:9"],
      ["stub", "http://127.0.0.1:9"],
    ] as const) {
      seed.provider.insert({ id, base_url: base, protocol: "openai", env_prefix: null });
      seed.realModel.set({
        provider: id,
        model: `m-${id}`,
        name: null,
        supports_vision: 0,
        max_input_tokens: null,
        max_output_tokens: null,
        hidden: 0,
        concurrency: 1,
      });
      seed.credential.set({
        provider: id,
        username: `u-${id}`,
        secret: "sk-dummy-not-real",
        refresh_secret: null,
        expires_at: null,
        raw_json: null,
      });
    }
    seed.close();

    const rt = await setupAsOne({ dbPath, env: {} });

    // 初始:两个渠道的目录都在注册表(setup 时行未装载?—— setupAsOne 不登记
    // live 源,渠道行由 DSH 装载时才 setChannelLive;这里先手动登记 astudio 开启)。
    rt.setChannelLive("astudio", () => true);
    expect(rt.registry.getRealModel("astudio", "m-astudio")).toBeDefined();
    expect(rt.registry.getRealModel("stub", "m-stub")).toBeDefined();

    // ① 渠道关闭(行卸载 → setChannelLive(undefined)):registry 重投影摘掉
    //    astudio 的 real_model;DB 行**保留**(屏蔽不是删库)。
    rt.setChannelLive("astudio", undefined);
    expect(rt.registry.getRealModel("astudio", "m-astudio")).toBeNull();
    expect(rt.db.realModel.listByProvider("astudio")).toHaveLength(1);
    // 非渠道 provider 的模型不受影响(白名单外一律不动)。
    expect(rt.registry.getRealModel("stub", "m-stub")).toBeDefined();

    // ② 重开:setChannelLive 恢复 → registry 重投影 → 模型立刻回来(免重启)。
    rt.setChannelLive("astudio", () => true);
    expect(rt.registry.getRealModel("astudio", "m-astudio")).toBeDefined();

    // ③ 再关:可逆、无残留。
    rt.setChannelLive("astudio", undefined);
    expect(rt.registry.getRealModel("astudio", "m-astudio")).toBeNull();
    expect(rt.db.realModel.listByProvider("astudio")).toHaveLength(1);

    rt.dispose();
  });

  it("遗留 channel.governed 启动时被清掉(2026-12-18):6 渠道不再被误判关闭,maskedSnapshot 不摘模型", async () => {
    const dir = makeTmpDir();
    const dbPath = join(dir, "as-one.db");
    const governed = ["trae", "workbuddy", "sensenova", "minimax", "codearts", "astudio"];

    // 模拟 1beb00d 用户的真实库:6 渠道有 provider/real_model/凭据,
    // setting 表残留旧 governed 集合,但渠道行已全部删除(无 live getter)。
    const seed = openDatabase(dbPath);
    for (const id of governed) {
      seed.provider.insert({ id, base_url: "http://127.0.0.1:9", protocol: "openai", env_prefix: null });
      seed.realModel.set({
        provider: id,
        model: `m-${id}`,
        name: null,
        supports_vision: 0,
        max_input_tokens: null,
        max_output_tokens: null,
        hidden: 0,
        concurrency: 1,
      });
      seed.credential.set({
        provider: id,
        username: `u-${id}`,
        secret: "sk-dummy-not-real",
        refresh_secret: null,
        expires_at: null,
        raw_json: null,
      });
    }
    seed.setting.set("channel.governed", JSON.stringify(governed));
    seed.close();

    const rt = await setupAsOne({ dbPath, env: {} });
    // ① 迁移:旧键在启动清理时被删掉。
    expect(rt.db.setting.get("channel.governed")).toBeUndefined();
    // ② 6 渠道全部按「不受管辖 = 恒启用」:不摘模型、面板/清单能看到。
    for (const id of governed) {
      expect(rt.isChannelEnabled(id), id).toBe(true);
      expect(rt.registry.getRealModel(id, `m-${id}`), id).not.toBeNull();
    }
    const ids = (await rt.listModels()).map((m) => m.id).sort();
    for (const id of governed) expect(ids).toContain(`${id}/m-${id}`);
    rt.dispose();

    // ③ 幂等:再次 setup(重启)同样干净、不再误判。
    const rt2 = await setupAsOne({ dbPath, env: {} });
    expect(rt2.db.setting.get("channel.governed")).toBeUndefined();
    for (const id of governed) expect(rt2.isChannelEnabled(id), id).toBe(true);
    rt2.dispose();
  });

  it("重路由设置来自 setting 表(默认空 → 不重路由)", async () => {
    const dir = makeTmpDir();
    const rt = await setupAsOne({ dbPath: join(dir, "as-one.db"), env: {} });
    expect(rt.getSetting("route.compact")).toBeNull();
    rt.db.setting.set("route.compact", "free");
    expect(rt.getSetting("route.compact")).toBe("free");
    rt.dispose();
  });

  it("面板路由覆盖守卫:每个可分发方法都落在共享 dispatchPanel 的已知分支", async () => {
    const dir = makeTmpDir();
    const rt = await setupAsOne({ dbPath: join(dir, "as-one.db"), env: {} });

    // 路由面按面板对象的**实际方法键**建（panel-routes.ts），排除内部方法后
    // 剩下的每个键都必须能被共享 dispatchPanel 分发 —— 否则该路由等于空响应
    // （default 返回「未知面板方法」），用户点开页面才发现。共享包往 Panel
    // 对象上加方法时，这个断言逼你做「可分发还是内部」的决定。
    const panel = createPanelMethods(rt, { gatewayPort: 4000 });
    const record = panel as unknown as Record<string, unknown>;
    const methods = Object.keys(record).filter((name) => typeof record[name] === "function");
    expect(methods.length).toBeGreaterThan(0);

    const internal = new Set<string>(PANEL_INTERNAL_METHODS);
    const unroutable: string[] = [];
    const unknown: string[] = await Promise.all(
      methods.map(async (method) => {
        if (internal.has(method)) return null; // 内部缓存读口,本就不该有路由
        if (method === "restartGateway") return null; // 插件专有,路由层特判
        try {
          const result = await dispatchPanel(panel as Parameters<typeof dispatchPanel>[0], method, []);
          // 只判定 default 分支的签名:{ ok: false, message: "未知面板方法" }。
          // 缺参导致的受控报错算「case 存在」,不是覆盖缺口。
          const message =
            typeof result === "object" && result !== null && (result as { message?: unknown }).message;
          return message === "未知面板方法" ? method : null;
        } catch {
          return null;
        }
      }),
    ).then((found) => found.filter((x): x is string => x !== null));
    unknown.forEach((method) => unroutable.push(method));

    expect(unroutable).toEqual([]);

    rt.dispose();
  });

  it("面板路由声明 auth:'anonymous'（DSH 0.3.0-rc.2 起缺 cookie → 401，脚本需官方豁免）", async () => {
    const dir = makeTmpDir();
    const rt = await setupAsOne({ dbPath: join(dir, "as-one.db"), env: {} });

    // 2026-12-15 用户定案：checkin-all/checkin-free-scan 等本机脚本不走浏览器 cookie，
    // 宿主 WebRoute.auth 的 anonymous 是唯一正路（去 cookie 要求，来源检查仍生效）。
    // 缺这个声明时脚本会 401：签到全部失败，所以必须锁住。
    const routes = buildPanelRoutes(rt, { gatewayPort: 4000 });
    expect(routes.length).toBeGreaterThan(0);
    const missing = routes.filter((r) => r.auth !== "anonymous").map((r) => r.path);
    expect(missing).toEqual([]);

    rt.dispose();
  });
});
