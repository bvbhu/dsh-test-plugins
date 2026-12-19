/**
 * 渠道页(Trae / WorkBuddy)—— 1:1 复刻 `ProviderCard.vue` 的数据与交互,
 * 版式按用户 2026-10-30 定案统一(与 SenseNova 同形):
 *
 * ⭐ 两段式(卡序固定,与 SenseNova 同形):
 *   ① 账号状态 —— **一个账号一行**(`components/AccountRows.tsx`):
 *      左 = 用户名(只写名字,不写「workbuddy/」这类渠道前缀,已加粗);
 *      右 = 「剩余积分 N」+「最近到期 TIME」。
 *   ② 模型目录 —— 列与交互由共享 `components/ModelTable.tsx` 统一定义,
 *      本页只负责**草稿 → 脏判 → 撤销 / 保存**。
 *
 * ⚠️ 2026-11-08 刷新语义重排(用户定案):
 *   - 本页**不再有**页面级刷新按钮(原来登记到子标题行右端的那颗已删);
 *     额度统一由渠道页顶部常显的「全部刷新」刷,签到由「全部签到」刷;
 *   - 模型目录的刷新是**表格表头那颗「刷新模型列表」**,只拉目录、不碰额度与签到。
 *
 * ⚠️ 2026-11-08 用户定案:**本页不再提供任何「接入/配置账号」的入口**。
 *   「自动发现并接入」按钮、「客户端路径」输入与「检测」按钮已整段移除 ——
 *   账号一律由 Agent 直接写 `credential` 表配置,面板只读展示。理由:这些入口
 *   会扫本机登录态并自动写凭据,与「接入账号必须经 Agent 显式操作」冲突。
 *   后端 RPC(discoverChannelAccounts / adoptChannelAccount / saveClientPath /
 *   detectClientPath)保留,供 Agent 侧脚本使用,但不再从 UI 触发。
 *
 * ⚠️ 2026-10-30 版式统一时**删掉了所有说明文字**(用户明确要求「不写说明文字」):
 *   顶部的 `maintenance.reason`、`page.message`(渠道无额度子系统的长句)、
 *   未登录时逐行 `searched` hint、客户端路径的常驻 hint —— 这些信息原本都是
 *   「解释为什么界面长这样」,现在只保留**出错时**的 `chan-banner err`。
 *   数据没拉到时右侧不摆徽章(而不是摆「未知」),错误原因仍走 warn-line。
 *
 * ⚠️ 已裁定可接受的偏差(不要试图改):
 *   - 「As One · 模型」h1 由壳渲染,本页不渲染 h1。
 *
 * ⚠️ 诚实降级(契约没有的能力,如实说明,不编造数据):
 *   - `credits`:trae / workbuddy 是**真额度**(chQuotaCache,按需拉取 + 冷却闸门),
 *     且 2026-10-30 起**逐账号**各带一份(`ChannelAccount.credits`)—— 多账号时每行
 *     摆自己的数字,不再把第一个账号的额度复制到所有行。`left == null` 时该行右侧
 *     留空,`credits.error` 原样摆 warn-line。
 *   - `checkin.supported=false`:不摆「刷新时顺带签到」徽章。
 *   - 名称 / 视觉 / 上下文 / 最大输出仍是**真落库**(`setChannelModels` 整批提交,
 *     见 save())。
 *
 * ⚠️ 页面拿到的所有时间戳都是 **epoch 毫秒**;`ago()` 入参是本地毫秒表 `nowMs`,
 *   那句「多久之前」才会自己往前走。
 * ⚠️ 「正在刷新 · 已用 N.Ns」也走毫秒表:实测 trae/workbuddy 整轮刷新只要 0.3~0.8 秒,
 *   秒级粒度下用户永远只看到 0 秒(那不是没在刷新,是量不出来)。
 */
import React from "react";
import { rendererApi } from "../../api";
import type { CatalogModel, ChannelAccount, ChannelCredits, ProviderPage } from "../../api";
import ModelTable from "../../components/ModelTable";
import type { ModelTableEdit } from "../../components/ModelTable";
import { AccountRows } from "../../components/AccountRows";
import type { AccountRow, AccountRowRight } from "../../components/AccountRows";
import PluginAccountAccess from "../../components/PluginAccountAccess";
import { ProviderRetryCooldown } from "../../components/ProviderRetryCooldown";
import { usageBadgeOf, usageErrorText } from "../../components/plugin-usage-view";
import type { PluginUsageResult } from "../../api";

export interface ChannelPageProps {
  /** minimax(2026-11-07 渠道合并页):走同一套三段式,但目录是内置名单、
   *  无本机客户端段、凭据走 bridge 导入脚本(见 fetch_minimax_catalog)。
   *
   *
   * astudio(2026-12-12 AStudio 渠道接入):与其它渠道共用同一套三段式,
   * provider 联合类型收紧枚举,不放宽成 string。
   *
   * ⚠️ 插件渠道(2026-12-13 L1):provider id 是**运行期才知道**的(magpie plugin
   * 协议,provider 由插件自己声明),所以这里不能只留字面量枚举 ——
   * 用 `(string & {})` 保留字面量自动补全的同时放行任意插件 id。
   * 插件渠道走的是同一套三段式,只是多一个「接入账号」区(登录是插件的事)。 */
  provider: ChannelProviderId;
}

/** 渠道 provider id:原生渠道是字面量(有自动补全),插件渠道是任意 id。 */
export type ChannelProviderId =
  | "trae"
  | "workbuddy"
  | "minimax"
  | "codearts"
  | "astudio"
  | (string & {});

/**
 * 渠道协议探测结果 → `isPlugin` 判定（2026-12-16 修「minimax 登录没有入口」）。
 *
 * ## 为什么不再用「原生渠道黑名单取反」
 *
 * 旧实现 `isPlugin = !NATIVE_PROVIDERS.has(provider)`：集合里是
 * {trae, workbuddy, minimax, codearts, astudio} —— 但 `c1cc2a1` 之后这五家
 * **全部已插件化**（`protocol=plugin`，真机库核实），集合名与内容完全反义：
 *   - 五渠道被误判成「原生」⇒ 登录入口（PluginAccountAccess）、额度徽章、挂载
 *     自动刷额度、「从插件拉模型列表」按钮、目录空提示文案**全部失效**
 *     （用户报「minimax 登录没有入口」的实锤）；
 *   - 真原生渠道（fortytwo/hyperai 等 `protocol=openai`）反被误判成插件
 *     ⇒ 渠道页渲染 PluginAccountAccess（内部报「插件 X 未加载」）+ 额度卡。
 *
 * ## 现在按「是否绑定插件」的真实信号判定
 *
 * `rendererApi.pluginMethods(provider)` 的返回就是这个信号（与后端
 * `pluginChannelOf`/`pluginBindingOf` 同源语义，面板登录域本来就用它）：
 *   - `ok:true`（哪怕 methods 为空，如 sensenova）= plugin 协议且插件已加载
 *     ⇒ plugin；
 *   - `ok:false`（「插件 X 未加载或没有 auth 钩子」）= 非插件渠道 ⇒ native。
 * 一次内存调用、零上游。probe 抛错/超时 ⇒ **fail-open 按 native**（与
 * `applyDefaultChatModel` 同款姿态：面板不能因为一次探测失败就白屏）。
 *
 * 导出仅为单测（纯函数，不碰组件状态）。
 */
export function pluginKindOf(result: unknown): "plugin" | "native" {
  return (
    result !== null && result !== undefined && (result as { ok?: boolean }).ok === true
      ? "plugin"
      : "native"
  );
}

/** 完整 id(`provider/模型`)→ 裸模型名(表格行键 + 提交用)。
 *
 * ⚠️ 按**第一个** `/` 切(与 `core/config/providers.ts` 的 `splitModelId` 同口径):
 * provider 名本身不含斜杠,第一个斜杠就是 provider 边界;裸模型名**允许含斜杠**
 * (AStudio 实例:完整 id `astudio/zhipu/glm-5.3` → 裸名 `zhipu/glm-5.3`)。
 * 原来用 lastIndexOf 会把显示值错拆成 `glm-5.3`,丢掉 `zhipu/` 前缀 ——
 * 表格行键与「模型」列一起失真。导出仅为单测(纯函数,不碰组件状态)。 */
export function bare(id: string): string {
  const i = id.indexOf("/");
  return i >= 0 ? id.slice(i + 1) : id;
}

/** epoch 毫秒 → 本地时间。入参必须是毫秒(后端投影层已折算)。 */
function fmtTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

/**
 * Trae 签到「多账号独立设备号」开关键名 —— 与 `panel/constants.ts`
 * (SETTING_FIELDS 登记处)及 `core/connectors/trae.ts` 的
 * TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY 一字不差。
 *
 * ⚠️ panel-ui 不 import core(client bundle 不因此膨胀,与本页其它处同纪律),
 * 字面量在此独立维护:三处任何一处改名都要同步,否则开关读写会静默错位。
 */
const TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY = "trae.checkin.derived_device_id";

/**
 * Trae 签到「多账号独立设备号」开关(2026-12-19 用户定案「放到 trae 渠道页」:
 * 从设置页「签到」卡迁来,只对 Trae 渠道渲染 —— 它只影响 trae 签到,跟渠道走)。
 *
 * ⚠️ 数据自取自存(与同页「重试与冷却」卡同款):读 `rendererApi.getSettings()`
 * (setting 表本地库,不打上游)、写 `rendererApi.saveSettings()`。键仍在
 * SETTING_FIELDS 登记(hidden = 设置页不渲染,后端读写照认),键名 / 默认 "0" /
 * help 文案一字不变 —— 纯搬家,不改语义不改默认值。
 *
 * label/help 直接从下发 specs 取(单一真源在 constants.ts),不抄第二份文案。
 * 交互口径同全站:勾选 change 即存(实时保存);保存失败重读回滚,界面不撒谎。
 */
function TraeCheckinDeviceToggle(): React.JSX.Element {
  const [label, setLabel] = React.useState("Trae 签到多账号独立设备号");
  const [help, setHelp] = React.useState("");
  const [on, setOn] = React.useState(false);
  const [error, setError] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  /** 读一次(挂载时):值 + 文案一起取,spec 缺失时保留兜底文案。 */
  async function load(): Promise<void> {
    try {
      const read = await rendererApi.getSettings();
      const spec = read.specs.find((s) => s.key === TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY);
      if (spec) {
        setLabel(spec.label);
        if (spec.help) setHelp(spec.help);
      }
      setOn(read.values[TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY] === "1");
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  React.useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 勾选 change 即存;失败重读回滚(库里没变而界面已变 = 界面撒谎)。 */
  async function save(next: boolean): Promise<void> {
    setSaving(true);
    setError("");
    try {
      const r = await rendererApi.saveSettings({
        [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: next ? "1" : "0",
      });
      if (!r.ok) {
        setError(r.message ?? "保存失败");
        await load();
        return;
      }
      setOn(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      await load();
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="chan-card">
      <header className="chan-head">
        <h3>签到设备号</h3>
        {saving ? <span className="hint">保存中…</span> : null}
      </header>
      {error ? (
        <p className="chan-hint warn-line" role="alert">
          {error}
        </p>
      ) : null}
      <label className="setting-check">
        <input
          type="checkbox"
          className="checkInput"
          checked={on}
          onChange={(ev) => void save(ev.target.checked)}
        />
        {label}
      </label>
      {help ? <p className="field-help">{help}</p> : null}
    </article>
  );
}

/** 数字人话(千分位,最多两位小数);null / undefined → 「—」。 */
function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** 输入框字符串 → 声明值。空 / 0 / 非法一律当「不声明」(与 num 同义)。 */
function num(v: string): number | null {
  const t = v.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** 模型目录草稿行:字段与 ProviderCard.DraftRow / toDraft 逐项对应。
 *
 *  ⚠️ `id` 是**裸模型名**(表格的行键与显示值,也是 `setModelExposure` 的入参),
 *  `fullId` 才是完整对外 id。两者不能合成一个字段:合成之后提交体与表格显示会
 *  互相拖累(与 ProviderCard 同一条教训)。
 */
interface DraftRow {
  /** 裸模型名(`glm-5.3-flash`)。 */
  id: string;
  /** 完整对外 id(`<provider>/<模型>`),表格 title 提示用。 */
  fullId: string;
  name: string;
  exposed: boolean;
  available: boolean;
  vision: boolean;
  /** 输入框里的字符串,空 = 用目录值 / 清空声明。 */
  context: string;
  output: string;
  rate: number | null;
  registered: boolean;
  callable: boolean;
  origin: string | null;
  endpoints: number;
  /** 上游核验表说它是图像模型 → 表格上的绿点。 */
  visionUpstream: boolean;
  defaultContext: number | null;
  defaultOutput: number | null;
}

/** 目录行 → 草稿行(与 ProviderCard.toDraft 逐字段一致)。 */
function toDraft(models: CatalogModel[]): DraftRow[] {
  return models.map((m) => ({
    id: bare(m.id),
    fullId: m.id,
    name: m.name,
    exposed: m.exposed,
    available: m.available,
    vision: m.vision,
    context: m.context_window != null ? String(m.context_window) : "",
    output: m.max_output != null ? String(m.max_output) : "",
    rate: m.rate,
    registered: m.registered,
    callable: m.callable,
    origin: m.origin,
    endpoints: m.endpoints,
    visionUpstream: m.default_vision ?? false,
    defaultContext: m.default_context,
    defaultOutput: m.default_output,
  }));
}

export default function ChannelPage({ provider }: ChannelPageProps): React.JSX.Element {
  const [page, setPage] = React.useState<ProviderPage | null>(null);
  /** 模型目录草稿:保存才生效(与 ProviderCard.draft 同构)。 */
  const [draft, setDraft] = React.useState<DraftRow[]>([]);
  const [error, setError] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  /** 「刷新模型列表」在跑(只拉上游目录并落库;不碰额度、不签到)。 */
  const [catalogBusy, setCatalogBusy] = React.useState(false);
  /**
   * 插件渠道(magpie plugin 协议,2026-12-13 L1):没有 channel 行 —— 开关语义
   * 不适用;账号靠插件的登录流程接入,目录靠插件的 provider.models 钩子,
   * 额度(L2)与签到(2026-12-14)走插件的 auth.usage / auth.checkin 钩子。
   *
   * ⚠️ 2026-12-16 修「minimax 登录没有入口」:判定源不再是「原生渠道黑名单取反」
   * (那五家已全部插件化,集合名反义),而是挂载时探测一次 `pluginMethods`:
   *   - "plugin" = 绑定插件(ok:true,哪怕 methods 为空);
   *   - "native" = 非插件渠道,或探测**失败**(fail-open:面板不能因一次探测
   *     失败就白屏/永久卡 unknown);
   *   - "unknown" = 还没探完 ⇒ 按原生口径(与旧行为一致,确认后翻转)。
   */
  const [pluginKind, setPluginKind] = React.useState<"unknown" | "plugin" | "native">(
    "unknown",
  );
  const isPlugin = pluginKind === "plugin";
  /**
   * 插件额度(L2,2026-12-13):`auth.usage` 的返回。
   *
   * ⚠️ 额度查询要真打插件上游(拿账号登录态问额度接口),所以**挂载时只自动
   * 刷一次**(2026-12-14 用户定案),之后由「刷新额度」按钮手动触发 ——
   * 反复自动打上游会把额度接口当轮询用。
   */
  const [pluginUsage, setPluginUsage] = React.useState<PluginUsageResult | null>(null);
  const [usageBusy, setUsageBusy] = React.useState(false);
  /** 动作按钮(L3)的回执:插件回一句话(可能是文件路径),只显示不自动打开。 */
  const [actionMsg, setActionMsg] = React.useState<string | null>(null);

  /** 读页面。**不打上游**:凭据与模型目录都来自本地库(与 load() 同义:
   *  load() 也是无条件把草稿同步成后端给的状态)。 */
  async function load(): Promise<void> {
    try {
      const p = await rendererApi.getProviderPage(provider);
      setPage(p);
      setDraft(toDraft(p.models));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  // ⚠️ 2026-11-08 用户定案:**内嵌页不再自己打上游**。
  // 额度由渠道页顶部的「全部刷新」统一刷(进入页面时也只刷积分余额),
  // 模型目录由下面模型列表上的「刷新模型列表」按钮刷。挂载只读本地库。
  // ⚠️ 2026-12-14 用户定案(推翻「额度不随展开自动跑」):插件渠道的额度
  // (auth.usage)在**打开页面时自动刷一次** —— 它是只读查询,与「不自动拉
  // 目录」的纪律不冲突(目录是写库动作);原生渠道仍走「全部刷新」的缓存口径。
  React.useEffect(() => {
    let alive = true;
    void (async () => {
      await load();
      if (!alive) return;
      // 探测渠道协议(2026-12-16):一次内存调用、零上游。失败按 native(fail-open)。
      try {
        const methods = await rendererApi.pluginMethods(provider);
        const kind = pluginKindOf(methods);
        if (alive) setPluginKind(kind);
        if (kind === "plugin") void loadUsage();
      } catch {
        if (alive) setPluginKind("native");
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  const signedIn = page?.signed_in === true;
  const credits: ChannelCredits | null = page?.credits ?? null;

  /** 账号行(第一段):一行一个账号,右侧摆**该账号自己的**额度。
   *
   *  ⚠️ 用 `account.credits`(逐账号快照)而不是顶层 `page.credits`:后者只有一个口径
   *  (第一把有密钥的账号),多账号时会把同一个数字抄到每一行 —— 那是在撒谎。
   *  没拉到额度的账号右侧留空(不摆「未知」)。
   *
   *  ⚠️ 插件渠道(L2)的额度挂在**第一行**:插件的 `auth.usage` 是按 provider
   *  问的(拿第一个账号的登录态),不是逐账号 —— 抄到每一行等于把一个数说成多个。 */
  const accountRows: AccountRow[] = React.useMemo(() => {
    const list: ChannelAccount[] = page?.accounts ?? [];
    // 插件额度徽章:「已用 N%」(used 是已用,不是剩余 —— 见 plugin-usage-view)。
    const pluginBadges: AccountRowRight[] = isPlugin
      ? (pluginUsage?.windows ?? []).map(usageBadgeOf)
      : [];
    return list.map((a, i) => {
      const c = a.credits ?? null;
      const hasLeft = c !== null && !c.not_applicable && c.left != null;
      const nativeRight: AccountRowRight | null =
        hasLeft && c
          ? {
              key: "剩余积分",
              value: fmtNum(c.left),
              sub: `最近到期 ${fmtTime(c.expires_at_ms)}`,
              tone: "ok",
            }
          : null;
      return {
        id: a.label,
        label: a.label,
        note: a.region,
        dot: "ok",
        right:
          i === 0 && pluginBadges.length > 0 ? pluginBadges : nativeRight,
      };
    });
  }, [page, isPlugin, pluginUsage]);

  /** 插件额度区的错误/失效原因(null = 没有要显示的原因)。 */
  const usageError = React.useMemo(
    () => (pluginUsage ? usageErrorText(pluginUsage) : null),
    [pluginUsage],
  );

  /** 查一次插件额度（打开页面自动刷一次 + 用户点「刷新额度」）。 */
  const loadUsage = React.useCallback(async () => {
    if (!isPlugin || usageBusy) return;
    setUsageBusy(true);
    setActionMsg(null);
    try {
      setPluginUsage(await rendererApi.pluginUsage(provider));
    } catch (e) {
      setPluginUsage({ ok: false, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setUsageBusy(false);
    }
  }, [isPlugin, provider, usageBusy]);

  /** 执行额度卡上的动作(L3):只把插件回的 message 显示出来,不自动打开/下载。 */
  const runPluginAction = React.useCallback(
    async (actionId: string) => {
      setActionMsg(null);
      try {
        const r = await rendererApi.pluginAction(provider, actionId);
        setActionMsg(r.ok ? (r.message ?? "动作完成") : (r.error ?? "动作失败"));
      } catch (e) {
        setActionMsg(e instanceof Error ? e.message : String(e));
      }
    },
    [provider],
  );

  /** 一行额度都没拉到 → 把原因摆一行 warn-line(只摆一次,不按行重复)。
   *
   *  ⚠️ 判据是「所有账号都没有可用余额」,**不是**「credits 为空」:单账号正常时
   *  `credits` 非空但没有 `left` 也可能是因为上游只给了 error。 */
  const creditsError = React.useMemo(() => {
    if (!page || page.accounts.length === 0) return "";
    const anyLeft = page.accounts.some((a) => {
      const c = a.credits;
      return c !== null && c !== undefined && !c.not_applicable && c.left != null;
    });
    if (anyLeft) return "";
    return page.credits?.error ?? "";
  }, [page]);

  /** 表格单字段变更:按裸名回指行,原地改草稿(组件不持有状态)。
   *
   *  ⚠️ 改草稿**不等于落库**:实时保存由 `commitEdit` 负责(勾选框立刻提交,
   *  文本/数字在 blur / 回车提交)。`draft` 在这里只是「输入框正在显示的值」,
   *  让用户打字时不被后端快照覆盖。 */
  function applyEdit(e: ModelTableEdit): void {
    setDraft((rows) =>
      rows.map((row) => {
        if (row.id !== e.id) return row;
        switch (e.field) {
          case "exposed":
            return { ...row, exposed: Boolean(e.value) };
          case "vision":
            return { ...row, vision: Boolean(e.value) };
          case "name":
            return { ...row, name: String(e.value) };
          case "context":
            return { ...row, context: String(e.value) };
          case "output":
            return { ...row, output: String(e.value) };
        }
        return row;
      }),
    );
  }

  /** 把一次编辑**叠加**到草稿行上,得到「这一格改完后的完整声明」。
   *
   *  ⚠️ 不能直接读 `draft` 里的那一行:勾选框的 `onChange` 会先 `onEdit`(setState 是
   *  异步的)再立刻 `onCommit`,此刻 `draft` 还是**上一帧**的值 —— 直接读会把旧状态
   *  写回库,表现为「点了勾选它自己跳回去」。所以用 `e` 覆盖对应字段。 */
  function withEdit(row: DraftRow, e: ModelTableEdit): DraftRow {
    switch (e.field) {
      case "exposed":
        return { ...row, exposed: Boolean(e.value) };
      case "vision":
        return { ...row, vision: Boolean(e.value) };
      case "name":
        return { ...row, name: String(e.value) };
      case "context":
        return { ...row, context: String(e.value) };
      case "output":
        return { ...row, output: String(e.value) };
    }
    return row;
  }

  /** 实时保存单行 —— 用户 2026-10-31 定案「如果你可以设计成实时保存,则删除所有页面的
   *  保存按钮(统一)」,各渠道同一口径。
   *
   *  ⚠️ 必须用 `setChannelModel`(**单行 upsert**)而不是 `setChannelModels`:
   *  后者是整批替换语义(清单外 = 删行),一次只发一行会把用户没在看的模型全删掉。
   *  ⚠️ 失败要**回滚草稿**:界面上的勾/数字已经变了,而库里没变;不回滚就是
   *  界面在撒谎,用户下次刷新才莫名其妙地跳回去。
   *  ⚠️ 成功不弹绿字横幅(与 2026-10-12 删掉「模型表已更新」同口径)。
   */
  async function commitEdit(e: ModelTableEdit): Promise<void> {
    const base = draft.find((r) => r.id === e.id);
    if (!base) return;
    const row = withEdit(base, e);
    setSaving(true);
    setError("");
    try {
      const r = await rendererApi.setChannelModel(provider, {
        id: row.fullId,
        name: row.name.trim(),
        vision: row.vision,
        // ⚠️ 只提交用户**刚改的那一格**:另一格传 `undefined`,后端保留库里原值。
        //    空输入框经 `num()` 得到 `null`,而 `null` 在后端是「明确不声明」= 清空 ——
        //    于是用户只是没填(或这一格没从目录回填到值),保存一次就把已有的上下文
        //    窗口 / 输出上限冲成 NULL(2026-11-15 用户实测「保存了但库里没有相关数据」)。
        context_window: e.field === "context" ? num(row.context) : undefined,
        max_output: e.field === "output" ? num(row.output) : undefined,
        exposed: row.exposed,
      });
      if (!r.ok) {
        setError(r.message ?? "保存失败");
        await load(); // 回滚成库里的真实状态
        return;
      }
      // 成功:静默重读一次,让草稿变成「库里的事实」(下一个脏判从新基线起算)。
      // 此刻用户已经离开那个输入框(提交发生在 blur / 回车),重读不会打断打字。
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await load();
    } finally {
      setSaving(false);
    }
  }

  /** 「刷新模型列表」—— **只拉上游模型目录并落库**(2026-11-08 用户定案)。
   *
   *  位置:模型目录那张表的表头(与列表在一起),不再是页面级刷新。
   *  额度归渠道页顶部的「全部刷新」,签到归「全部签到」—— 这个按钮两样都不碰。
   *
   *  ⚠️ 装配层对没有目录通路的渠道返回 `ok:false` + 诚实 message(如「该渠道没有
   *  可拉取的上游模型目录」),原样显示在 `chan-banner err` 位置,不假装成功。
   *  ⚠️ `setError` 排在 `await load()` **之后**:load() 会清 error,先设后清会吞掉这句话。
   */
  async function refreshModels(): Promise<void> {
    if (catalogBusy) return;
    setCatalogBusy(true);
    setError("");
    try {
      // 2026-12-16 用户定案：插件渠道与 SenseNova 走**同一条候选态路径**，
      // 不再在 UI 里 `pluginModels → setChannelModels` 整批 INSERT（那会让新模型
      // 一刷新就被自动勾选，消失的旧模型也只在提交清单里才删）。
      // `syncChannelCatalog` 的 `runCatalogSegment` 已放开插件门禁：
      // `chCatalogFetch → pluginCatalogResultOf` 读插件目录（能力字段也在这里
      // 映射进 CatalogEntry）→ `mergeCatalog` 只写 catalogRows 候选 + 删除消失行。
      // 因此这里插件/原生分支合一，页面不重复传 capabilities。
      const r = await rendererApi.syncChannelCatalog(provider, true);
      await load();
      if (!r.ok) setError(r.message ?? "模型目录刷新未成功");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCatalogBusy(false);
    }
  }

  return (
    <section className="chan-page">
      {error ? (
        <p className="chan-banner err" role="alert">
          {error}
        </p>
      ) : null}

      {/* 第一段:账号状态 —— 一个账号一个框。刷新按钮在子标题行右端(2026-10-30
          第二轮定案),这里不再摆刷新条。框内右侧「剩余积分 / 最近到期」;
          说明性信息一律不写。 */}
      <AccountRows
        accounts={accountRows}
        emptyText={signedIn ? "暂无账号" : "未接入账号"}
        footer={creditsError ? <p className="chan-hint warn-line">{creditsError}</p> : null}
      />
      {/* 签到设备号(2026-12-19 用户定案「放到 trae 渠道页」):从设置页「签到」卡
          迁来,只对 Trae 渲染 —— 它只影响 trae 签到(多账号各自领奖励),跟渠道
          走比跟设置页走更贴合;放在账号列表正下方,账号就是被签到的对象。 */}
      {provider === "trae" ? <TraeCheckinDeviceToggle /> : null}
      {/* 插件渠道:账号靠插件的登录流程接入(2026-12-13 L1)。
          ⚠️ 这一段**只对插件渠道渲染** —— 原生渠道的账号一律由 Agent 写库,
          面板只读展示(2026-11-08 用户定案),不该在这里给原生渠道开登录入口。
          ⚠️ 2026-12-16:门控从 `isPlugin || provider === "workbuddy"` 收敛为
          `isPlugin` —— 探测后 workbuddy 自然 isPlugin=true(它已插件化),
          原先的特判是「黑名单取反」时代的补丁,留着反而让「未确认」阶段也渲染
          登录入口、行为不一致。 */}
      {isPlugin ? (
        <PluginAccountAccess providerId={provider} onChanged={() => void load()} />
      ) : null}

      {/* 插件额度与动作（L2/L3,2026-12-13）。
          ⚠️ 额度徽章挂在**账号行**上（第一行,见 accountRows）；这一块只放
          「刷新额度」按钮、动作按钮与回执。
          ⚠️ 额度查询会真打插件上游 —— 打开页面时自动刷一次(2026-12-14 用户
          定案),此后由这个按钮手动触发。 */}
      {isPlugin ? (
        <article className="chan-card">
          <header className="chan-head">
            <h3>额度</h3>
            <button type="button" className="btn btn-sm" disabled={usageBusy} onClick={() => void loadUsage()}>
              {usageBusy ? "查询中…" : "刷新额度"}
            </button>
          </header>
          {usageError ? <p className="chan-hint warn-line">{usageError}</p> : null}
          {/* 还没有账号行时(没接入账号)把窗口列出来,免得读到了额度却看不见。 */}
          {!usageError && (pluginUsage?.windows?.length ?? 0) > 0 && accountRows.length === 0 ? (
            <p className="chan-hint">
              {(pluginUsage?.windows ?? [])
                .map((w) => `${w.name} ${usageBadgeOf(w).value}`)
                .join(" · ")}
            </p>
          ) : null}
          {(pluginUsage?.actions ?? []).length > 0 ? (
            <div className="rowHead">
              {(pluginUsage?.actions ?? []).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="btn btn-sm"
                  title={a.confirm ?? undefined}
                  onClick={() => void runPluginAction(a.id)}
                >
                  {a.label}
                </button>
              ))}
            </div>
          ) : null}
          {actionMsg ? <p className="chan-hint">{actionMsg}</p> : null}
        </article>
      ) : null}

      {!page ? (
        <div className="chan-card">
          <p className="chan-empty">加载中…</p>
        </div>
      ) : (
        <>
          {/* 第三段:模型目录(上游目录 ∪ 已登记;列与交互由 ModelTable 统一定义)。
              ⚠️ 2026-10-31:保存按钮删掉了(用户定案「能实时保存则删除所有页面的保存
              按钮」),勾选/改名/改窗口都在 blur 或回车时直接落库。 */}
          <article className="chan-card">
            {/* 2026-12-07 定案(修正):渠道子组件关闭/未装载时,模型目录按组件状态
                **屏蔽**(库行保留,不是删库)。目录空 = 该渠道被屏蔽,打开子组件
                即恢复 —— 不引导点「刷新模型列表」(拉回来也会被屏蔽,反而误导)。
                ⚠️ 插件渠道没有子组件 —— 目录空就是「还没拉过」,引导点拉模型。 */}
            {page.models.length === 0 ? (
              isPlugin ? (
                <p className="chan-hint warn-line">
                  模型目录为空 —— 点「从插件拉模型列表」把插件的模型登记进来
                </p>
              ) : (
                <p className="chan-hint warn-line">
                  模型目录为空 —— 子组件已关闭/未装载,模型已屏蔽；打开子组件即恢复
                </p>
              )
            ) : null}
            <ModelTable
              rows={draft}
              disabled={saving}
              emptyText={page.message ?? "未查到模型目录"}
              onEdit={applyEdit}
              onCommit={(e) => void commitEdit(e)}
              toolbar={
                <header className="chan-head">
                  <h3>模型目录</h3>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={catalogBusy}
                    onClick={() => void refreshModels()}
                  >
                    {catalogBusy
                      ? "刷新中…"
                      : isPlugin
                        ? "从插件拉模型列表"
                        : "刷新模型列表"}
                  </button>
                </header>
              }
            />
          </article>

          {/* 重试与冷却(2026-12-15 用户定案:逐供应商设置跟供应商走,不放设置页)。
              放在「模型目录」之后 —— 它是运营语义(失败后怎么处置),调完目录再看它;
              数据自取自存,不依赖本页状态。 */}
          <ProviderRetryCooldown provider={provider} />

        </>
      )}
    </section>
  );
}

export { ChannelPage };
