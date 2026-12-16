/**
 * L1 插件渠道登场（2026-12-13 定案）—— 后端枚举 + 前端判定纯函数。
 *
 * 覆盖两条线：
 * ① **后端**：`channelOverview` 要把 plugin 协议的 provider 枚举成渠道卡。
 *    这是「插件渠道能不能出现在渠道页」的根 —— 前端只是把后端给的卡画出来。
 *    走真实 `setupAsOne` + `createPanelHost`（不是假 ctx），顺带证明 registry
 *    投影能把 protocol="plugin" 的 provider 行带进注册表。
 * ② **前端**：会话视图 → 界面提示、表单值 → 提交入参（`panel-ui/components/
 *    plugin-login-view.ts` 的纯函数）。组件本身在 panel-ui/ 里（vitest 落点不含
 *    panel-ui），所以判定逻辑必须留在纯函数里才能单测。
 *
 * ⚠️ 本文件不在任务卡原定的写入范围内（task-11 的 writeScopes 只列了
 * panel/panel.ts、src/panel-routes.ts、panel-ui/**、docs/），但验收标准要求
 * 「pnpm verify 通过（含新单元测试）」且卫生检查只允许测试落在 src/ core/ panel/ test/
 * —— 故落在 test/。
 */

import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { setupAsOne } from "../src/setup.js";
import { createPanelHost } from "../src/panel-host.js";
import {
  pluginLoginInputs,
  pluginMethodLabel,
  pluginMethodNeedsForm,
  pluginSessionUi,
  type PluginAuthMethodLike,
  type PluginLoginSessionLike,
} from "../panel-ui/components/plugin-login-view.js";
import { pluginKindOf } from "../panel-ui/pages/models/ChannelPage.js";
import { isChannelCardVisible } from "../panel-ui/pages/models/channel-card-visibility.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-plugin-channel-"));
}

/** 造一个 plugin 协议的 provider 行（插件宿主加载插件时补建的那种行）。 */
function seedPluginProvider(dbPath: string, provider: string): void {
  const db = openDatabase(dbPath);
  if (!db.provider.get(provider)) {
    db.provider.insert({ id: provider, base_url: null, protocol: "plugin", env_prefix: null });
  }
  db.close();
}

/** 给 provider 加一条凭据（登录成功后落库的那种）。 */
function seedCredential(dbPath: string, provider: string, username: string): void {
  const db = openDatabase(dbPath);
  db.credential.set({
    provider,
    username,
    secret: "dummy",
    refresh_secret: null,
    expires_at: null,
    raw_json: null,
  });
  db.close();
}

describe("channelOverview：枚举插件渠道", () => {
  it("protocol=plugin 的 provider 出卡：enabled 恒 true、账号按凭据行、无凭据也出卡", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedPluginProvider(dbPath, "workrally");
    seedCredential(dbPath, "workrally", "wr-main");
    seedPluginProvider(dbPath, "duckai");

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const ov = await host.panel.channelOverview();
    const pluginCard = ov.cards.find((c) => c.provider === "workrally");
    // ① 插件渠道确实出现在渠道页的卡里。
    expect(pluginCard).toBeDefined();
    // ② 插件渠道没有 channel 行 → enabled 恒 true(开关语义不适用)。
    expect(pluginCard?.enabled).toBe(true);
    // ③ 账号口径与原生渠道同款(凭据行)。
    expect(pluginCard?.accounts.map((a) => a.label)).toEqual(["wr-main"]);
    expect(pluginCard?.signedIn).toBe(true);
    // ④ 没凭据的插件**照样出卡** —— 账号正是靠展开后的「接入账号」区接进来的，
    //    按原生渠道「没凭据=不存在」的判据会把入口一起藏掉。
    const noAcct = ov.cards.find((c) => c.provider === "duckai");
    expect(noAcct).toBeDefined();
    expect(noAcct?.signedIn).toBe(false);
    expect(noAcct?.accounts).toEqual([]);

    // ⑤ 原生渠道的卡不受影响(回归)。
    expect(ov.cards.find((c) => c.provider === "astudio")).toBeDefined();

    rt.dispose();
  });

  it("数据层不过滤:原生渠道与插件渠道的卡都出(过滤职责只在渲染层)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedPluginProvider(dbPath, "workrally");

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const ov = await host.panel.channelOverview();
    // 数据层口径不变:原生渠道即使没凭据也照样出卡(「有凭据才出卡」是渲染层的判据)。
    expect(ov.cards.find((c) => c.provider === "trae")).toBeDefined();
    // 插件渠道同样出卡。
    expect(ov.cards.find((c) => c.provider === "workrally")).toBeDefined();

    rt.dispose();
  });
});

describe("渲染层判据:原生渠道隐藏无凭据卡,插件渠道不受该判据约束", () => {
  it("已配置但还没登录的插件也出卡(否则永远走不到「接入账号」入口)", async () => {
    // 死锁回归:插件的 provider 行是**登录时**才补建的(ensureProvider 在
    // pluginLogin 里调用)—— 只看 provider 行的话,第一次登录前渠道页就没有这张卡,
    // 用户永远走不到接入入口。所以渠道卡还要认 setting 表 `plugin.providers`。
    //
    // ⚠️ spec 必须指向**真实存在的路径**:2026-12-13 定案「入口不存在的配置项
    // 不出卡」(见下方残留用例),所以这里造一个真目录冒充插件入口。
    const dir = makeTmpDir();
    const entry = join(dir, "fake-plugin");
    mkdirSync(entry, { recursive: true });
    const dbPath = join(dir, "as-one.db");
    const db = openDatabase(dbPath);
    db.setting.set("plugin.providers", JSON.stringify({ workrally: { spec: entry } }));
    db.close();

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const ov = await host.panel.channelOverview();
    const card = ov.cards.find((c) => c.provider === "workrally");
    expect(card).toBeDefined();
    expect(card?.enabled).toBe(true);
    expect(card?.signedIn).toBe(false);
    expect(card?.accounts).toEqual([]);

    rt.dispose();
  });

  it("配置残留:spec 指向的目录已不存在 → 不出卡(删插件没清配置)", async () => {
    // 2026-12-13 用户定案:渠道页是「能用的渠道」清单,不是配置表的镜子。
    // 真机场景:删掉 phanthycode 插件目录后,plugin.providers 里还留着它的 spec,
    // 旧实现会凭空出一张空壳卡(展开才报「插件未加载」),既误导又占位。
    const dbPath = join(makeTmpDir(), "as-one.db");
    const db = openDatabase(dbPath);
    db.setting.set(
      "plugin.providers",
      JSON.stringify({ gone: { spec: "C:/definitely/not/exists/magpie-gone" } }),
    );
    db.close();

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const ov = await host.panel.channelOverview();
    expect(ov.cards.find((c) => c.provider === "gone")).toBeUndefined();

    rt.dispose();
  });

  it("provider 行已在(登录过)时,即使配置清掉了也照样出卡", async () => {
    // 反方向的守:判据是「协议=plugin 的 provider 行 ∪ 有效配置项」,**先并前一项**。
    // 已经登录过的插件不能被配置清理顺手抹掉(凭据和模型都还在用)。
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedPluginProvider(dbPath, "keepme");

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const ov = await host.panel.channelOverview();
    expect(ov.cards.find((c) => c.provider === "keepme")).toBeDefined();

    rt.dispose();
  });

  it("配置里的坏条目(没有 spec)不算插件渠道", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    const db = openDatabase(dbPath);
    db.setting.set("plugin.providers", JSON.stringify({ broken: { runtime: "node" } }));
    db.close();

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const ov = await host.panel.channelOverview();
    expect(ov.cards.find((c) => c.provider === "broken")).toBeUndefined();

    rt.dispose();
  });

  it("isChannelCardVisible 对无凭据的原生渠道返回 false(插件渠道不走这条判据)", () => {
    // 这条判据是原生渠道的「没凭据 = 对用户不存在」;插件渠道**不能**用它 ——
    // 插件账号正是靠展开后的「接入账号」区接进来的,按这条判据会把入口一起藏掉。
    expect(isChannelCardVisible({ enabled: true, accounts: [] })).toBe(false);
    expect(isChannelCardVisible({ enabled: true, accounts: [{}] })).toBe(true);
    expect(isChannelCardVisible({ enabled: false, accounts: [{}] })).toBe(false);
    expect(isChannelCardVisible(undefined)).toBe(false);
  });
});

describe("插件登录：会话视图 → 界面提示", () => {
  const session = (over: Partial<PluginLoginSessionLike>): PluginLoginSessionLike => ({
    sessionId: "s1",
    providerId: "workrally",
    methodIndex: 0,
    state: "polling",
    needsCode: false,
    ...over,
  });

  it("success：显示已接入与用户名(终态)", () => {
    const ui = pluginSessionUi(session({ state: "success", username: "wr-main" }));
    expect(ui.title).toBe("已接入：wr-main");
    expect(ui.done).toBe(true);
    expect(ui.canCallback).toBe(false);
    expect(ui.canCancel).toBe(false);
    expect(ui.needCode).toBe(false);
  });

  it("awaiting_code：要 code 输入框 + 可提交授权码 + 有授权链接", () => {
    const ui = pluginSessionUi(
      session({ state: "awaiting_code", needsCode: true, url: "https://example.test/auth", instructions: "在页面完成授权" }),
    );
    expect(ui.needCode).toBe(true);
    expect(ui.canCallback).toBe(true);
    expect(ui.canCancel).toBe(true);
    expect(ui.hasUrl).toBe(true);
    expect(ui.detail).toBe("在页面完成授权");
    expect(ui.done).toBe(false);
  });

  it("failed：显示插件给的失败原因", () => {
    const ui = pluginSessionUi(session({ state: "failed", error: "账号被风控" }));
    expect(ui.title).toBe("接入失败");
    expect(ui.detail).toBe("账号被风控");
    expect(ui.done).toBe(true);
  });

  it("polling：进行中,可取消", () => {
    const ui = pluginSessionUi(session({ state: "polling" }));
    expect(ui.title).toBe("进行中…");
    expect(ui.canCancel).toBe(true);
    expect(ui.done).toBe(false);
  });

  it("整体失败(没有会话)：显示外层错误,不当成成功", () => {
    const ui = pluginSessionUi(null, "插件未加载");
    expect(ui.title).toBe("插件未加载");
    expect(ui.done).toBe(true);
    expect(ui.canCallback).toBe(false);
  });

  it("会话内的错误优先于外层错误(展示最贴近失败原因的那句)", () => {
    const ui = pluginSessionUi(session({ state: "failed", error: "内层原因" }), "外层原因");
    expect(ui.detail).toBe("内层原因");
  });

  it("polling 带 url → 给显著提示「若浏览器没有自动弹出授权页，请点这里…」（2026-12-15）", () => {
    const ui = pluginSessionUi(session({ state: "polling", url: "https://www.codebuddy.cn/login?state=x" }));
    expect(ui.hasUrl).toBe(true);
    expect(ui.urlHint).toContain("浏览器没有自动弹出");
    expect(ui.urlHint).toContain("确认登录");
  });

  it("polling 无 url → 不给链接提示（没链接就不该说「点这里」）", () => {
    const ui = pluginSessionUi(session({ state: "polling" }));
    expect(ui.hasUrl).toBe(false);
    expect(ui.urlHint).toBeNull();
  });

  it("awaiting_code 带 url → 提示在授权页完成授权后点链接", () => {
    const ui = pluginSessionUi(
      session({ state: "awaiting_code", needsCode: true, url: "https://example.test/auth" }),
    );
    expect(ui.urlHint).toContain("授权页");
  });
});

describe("插件登录：表单值 → 提交入参", () => {
  const method: PluginAuthMethodLike = {
    index: 0,
    type: "oauth",
    label: "浏览器登录",
    prompts: [
      { type: "text", key: "invite", message: "邀请码" },
      { type: "password", key: "pwd", message: "密码" },
    ],
  };

  it("每个 prompt 的 key 都必须出现(没填交空串,空串是合法值)", () => {
    const inputs = pluginLoginInputs(method, { invite: "abc" });
    expect(inputs).toEqual({ invite: "abc", pwd: "" });
  });

  it("多余的值不进提交体(插件没问的字段不传)", () => {
    const inputs = pluginLoginInputs(method, { invite: "x", pwd: "y", extra: "z" });
    expect(Object.keys(inputs).sort()).toEqual(["invite", "pwd"]);
  });

  it("没有 prompt 的方式 → 提交体为空对象", () => {
    const inputs = pluginLoginInputs(
      { index: 1, type: "api", label: "API Key", prompts: [] },
      { ignored: "v" },
    );
    expect(inputs).toEqual({});
  });

  it("方式标题带类型;没有 prompt 就不需要填表", () => {
    expect(pluginMethodLabel(method)).toBe("浏览器登录（浏览器授权）");
    expect(pluginMethodNeedsForm(method)).toBe(true);
    expect(pluginMethodNeedsForm({ index: 2, type: "api", label: "Key", prompts: [] })).toBe(false);
  });
});

/**
 * 渠道页 `isPlugin` 判定（2026-12-16 修「minimax 登录没有入口」）。
 *
 * 旧实现 `isPlugin = !NATIVE_PROVIDERS.has(provider)`：五家已插件化的渠道
 * （minimax/trae/codearts/astudio/workbuddy）被误判成原生 ⇒ 登录入口、额度徽章、
 * 「从插件拉模型列表」按钮全部失效；真原生渠道（fortytwo 等 protocol=openai）
 * 反被误判成插件。现在按 `pluginMethods` 的真实信号判定。
 */
describe("pluginKindOf：渠道页插件判定源（2026-12-16）", () => {
  it("pluginMethods ok:true（哪怕 methods 为空，如 sensenova）⇒ plugin", () => {
    expect(pluginKindOf({ ok: true, methods: [] })).toBe("plugin");
    expect(pluginKindOf({ ok: true, methods: [{ index: 0, type: "oauth", label: "设备码登录" }] })).toBe(
      "plugin",
    );
  });

  it("pluginMethods ok:false（「插件 X 未加载」）⇒ native（真原生渠道）", () => {
    expect(pluginKindOf({ ok: false, error: "插件 fortytwo 未加载或没有 auth 钩子" })).toBe("native");
  });

  it("探测失败/返回 undefined/null ⇒ native（fail-open，不白屏不卡 unknown）", () => {
    expect(pluginKindOf(undefined)).toBe("native");
    expect(pluginKindOf(null)).toBe("native");
    expect(pluginKindOf({ ok: false })).toBe("native");
  });
});
