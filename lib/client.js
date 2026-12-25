window.__ModuleLoader__.load({
	id: "@bvbhu/as-one",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client.ts
var client_exports = {};
__export(client_exports, {
  BUNDLE_NAME: () => BUNDLE_NAME,
  PANEL_ID: () => PANEL_ID,
  PANEL_ORDER: () => PANEL_ORDER,
  apply: () => apply,
  inject: () => inject,
  name: () => name
});
module.exports = __toCommonJS(client_exports);

// panel-ui/bridge.ts
var invoker = null;
function setPanelInvoker(fn) {
  invoker = fn;
}
function invokePanel(method, ...args) {
  if (invoker === null) {
    throw new Error("\u9762\u677F\u6570\u636E\u6865\u672A\u6CE8\u5165:\u5BBF\u4E3B\u9700\u5148\u8C03\u7528 setPanelInvoker()");
  }
  return invoker(method, ...args);
}

// panel-ui/api.ts
function createPanelApi() {
  const call = (method, ...args) => invokePanel(method, ...args);
  return {
    // 总览
    async getStatus() {
      return call("getStatus");
    },
    async getRuntime() {
      return call("getRuntime");
    },
    async getSessionCurrentRoute(sessionId, model) {
      return call(
        "getSessionCurrentRoute",
        sessionId,
        ...model === void 0 ? [] : [model]
      );
    },
    // 重启网关:唯一入口是托盘菜单,面板不再提供(用户定案 m03639)
    // 用量
    async getUsageHistory(range, granularity, group, source = "all") {
      return call("getUsageHistory", range, granularity, group, source);
    },
    // 逻辑模型
    async getLogicalModels() {
      return call("getLogicalModels");
    },
    async writeLogicalModel(input) {
      return call("writeLogicalModel", input);
    },
    async removeLogicalModel(name2) {
      return call("removeLogicalModel", name2);
    },
    // 模型总览(部署)
    async getDeployments() {
      return call("getDeployments");
    },
    async setDeploymentExposure(deploymentId, kind, exposed, concurrency) {
      return call("setDeploymentExposure", deploymentId, kind, exposed, concurrency);
    },
    async setDeploymentReasoning(deploymentId, efforts, allowsOff) {
      return call("setDeploymentReasoning", deploymentId, efforts, allowsOff);
    },
    async fetchDeploymentReasoning(deploymentId) {
      return call("fetchDeploymentReasoning", deploymentId);
    },
    // 供应商(其他供应商)
    async getModelProviders() {
      return call("getModelProviders");
    },
    async upsertModelProvider(id, baseUrl, protocol, envPrefix, keys) {
      return call("upsertModelProvider", id, baseUrl, protocol, envPrefix, keys);
    },
    async removeModelProvider(id) {
      return call("removeModelProvider", id);
    },
    async fetchModels(id, force, decl) {
      return call("fetchModels", id, force, decl ?? null);
    },
    async setModelExposure(provider, model, exposed) {
      return call("setModelExposure", provider, model, exposed);
    },
    async getMetrics(days) {
      return call("getMetrics", days);
    },
    async checkModel(provider, model) {
      return call("checkModel", provider, model);
    },
    async getSensenovaAccounts() {
      return call("getSensenovaAccounts");
    },
    async getQuota() {
      return call("getQuota");
    },
    async checkModels(id) {
      return call("checkModels", id);
    },
    // 渠道页(Trae / WorkBuddy)
    async getProviderPage(provider, fresh) {
      return call("getProviderPage", provider, fresh);
    },
    async getChannelAccounts(provider) {
      return call("getChannelAccounts", provider);
    },
    async checkinStatus(provider) {
      return call("checkinStatus", provider);
    },
    async checkinClaim(provider, confirm, index) {
      return call("checkinClaim", provider, confirm, index);
    },
    async checkinOverview() {
      return call("checkinOverview");
    },
    async checkinAll(confirm) {
      return call("checkinAll", confirm);
    },
    async channelOverview() {
      return call("channelOverview");
    },
    async refreshStatus(provider) {
      return call("refreshStatus", provider);
    },
    async refreshRun(provider, confirm, index) {
      return call("refreshRun", provider, confirm, index);
    },
    async syncChannel(provider, force) {
      return call("syncChannel", provider, force);
    },
    /**
     * ⚠️ **只刷新额度(2026-11-07 拆分语义)**:打开渠道页与点「刷新」都走这条 ——
     * 不拉模型目录(只在展开渠道卡片时才拉)、不签到(只有点「全部签到」才签)。
     */
    async syncChannelQuota(provider, force) {
      return call("syncChannelQuota", provider, force);
    },
    /**
     * ⚠️ **只拉模型目录(2026-11-07 拆分语义)**:展开渠道卡片时才调,不刷额度、不签到。
     */
    async syncChannelCatalog(provider, force) {
      return call("syncChannelCatalog", provider, force);
    },
    /**
     * ⚠️ **批量只刷额度(2026-11-07 拆分语义)**:打开渠道页入口,对所有有额度能力的
     * 渠道各跑一次额度段;不拉模型目录、不签到。
     */
    async syncAllQuota(force) {
      return call("syncAllQuota", force);
    },
    async setChannelModels(provider, models) {
      return call("setChannelModels", provider, models);
    },
    /** 调度排序诊断（只读）：看某个逻辑模型「为什么这样排」。 */
    async getSchedulerPlan(logicalName) {
      return call("getSchedulerPlan", logicalName);
    },
    /**
     * 单行实时保存(用户 2026-10-31 定案:四页删掉「撤销/保存」,勾选与改格即落库)。
     *
     * ⚠️ 不要用 `setChannelModels` 代替它:那个是整批替换(清单外 = 删行),
     * 一次只发一行会把其余模型全删掉。取消勾选传 `exposed: false`。
     */
    async setChannelModel(provider, patch) {
      return call("setChannelModel", provider, patch);
    },
    // 客户端路径
    async getClientPaths() {
      return call("getClientPaths");
    },
    async saveClientPath(channel, path) {
      return call("saveClientPath", channel, path);
    },
    async detectClientPath(channel) {
      return call("detectClientPath", channel);
    },
    // 自动发现 / 接入
    async discoverChannelAccounts(provider) {
      return call("discoverChannelAccounts", provider);
    },
    async adoptChannelAccount(provider, username, token, region, extra) {
      return call("adoptChannelAccount", provider, username, token, region, extra);
    },
    // 设置
    async getSettings() {
      return call("getSettings");
    },
    async saveSettings(payload) {
      return call("saveSettings", payload);
    },
    async getBotSettings() {
      return call("getBotSettings");
    },
    async saveBotSettings(payload) {
      return call("saveBotSettings", payload);
    },
    // Bot 绑定表（~/.as-one/bot-bindings.json 唯一真源，面板只做编辑）
    async getBotBindings() {
      return call("getBotBindings");
    },
    async saveBotBindings(bindings) {
      return call("saveBotBindings", bindings);
    },
    /** 刷新昵称（用户 2026-12-02 23:24 定案）：强制回查已知 openid，忽略 TTL；
     *  10 QPS 串行限速，目标多时会慢，前端不加超时放弃。 */
    async refreshBotIdentities() {
      return call("refreshBotIdentities");
    },
    async searchBotSessions(query, limit) {
      return call("searchBotSessions", query, limit);
    },
    async listBotTargets() {
      return call("listBotTargets");
    },
    // Bot 会话创建 + 当前 route 原子绑定 / 文件库（task-14 契约）
    async createAndBindBotSession(a) {
      return call("createAndBindBotSession", a);
    },
    async bindBotSession(a) {
      return call("bindBotSession", a);
    },
    async listBotWorkspaces() {
      return call("listBotWorkspaces");
    },
    async listBotFiles(kind) {
      return call("listBotFiles", kind);
    },
    async importBotFile(kind, name2, contentBase64) {
      return call("importBotFile", kind, name2, contentBase64);
    },
    async renameBotFile(kind, oldName, newName) {
      return call("renameBotFile", kind, oldName, newName);
    },
    async deleteBotFile(kind, name2) {
      return call("deleteBotFile", kind, name2);
    },
    async readBotFileText(name2, kind) {
      return call("readBotFileText", name2, kind);
    },
    /** 自动签到名单（batch5 §C2）：ltuids 真源 + 最近一次结果里的昵称/游戏 UID。 */
    async getBotSigninAccounts() {
      return call("getBotSigninAccounts");
    },
    /** 候选签到账号全量列表（task-37）：带 enabled 标记，供搜索选择器使用。 */
    async getBotSigninCandidateAccounts() {
      return call("getBotSigninCandidateAccounts");
    },
    /** 自动签到名单保存（用户 2026-12-02 定案：写数据文件，sign-all.mjs 直接读）。 */
    async saveSigninLtuids(ltuids) {
      return call("saveSigninLtuids", ltuids);
    },
    /**
     * 删除签到账号（用户 m17546 定案 / task-57）：写 yunzai 库并移出名单，
     * 不可逆；前端二次确认后调用，库异常如实返回 ok:false。
     */
    async deleteSigninAccount(ltuid) {
      return call("deleteSigninAccount", ltuid);
    },
    /**
     * 提示音试听资产（用户 2026-12-02 报「桌面应用里无法试听」修复）：
     * dsh-app:// 协议下根相对路径不转发 webServer 路由，改走 API 取字节，
     * 前端 new Blob 播放。builtin 纯文件名 / external 路径；8 MiB 上限。
     */
    async readChimeAsset(arg) {
      return call("readChimeAsset", arg);
    },
    /**
     * QQ 菜单 / 指令面板只读状态（用户 m21111 定案）：历史开关值与绑定条数，
     * 仅展示。不发任何请求（as-one 已移除写菜单/面板能力）。
     */
    async commandPanelState() {
      return call("commandPanelState");
    },
    /**
     * **读取** QQ 当前自定义菜单与各 scope 指令面板（用户 m21111 / m21115 定案）。
     * 只读：后端只发 GET /v2/menu 与 GET /v2/panels?scope=，绝不写；失败只落进
     * 错误（ok:false + error），前端如实显示。
     * 方法名沿用历史的 `syncCommandPanel`（改名会牵动面板方法集合，属 Ask first）。
     */
    async syncCommandPanel() {
      return call("syncCommandPanel");
    },
    // 请求日志
    async getRequestLog() {
      return call("getRequestLog");
    },
    async setRequestLog(patch) {
      return call("setRequestLog", patch);
    },
    async getRedactStats(limit) {
      return call("getRedactStats", ...limit === void 0 ? [] : [limit]);
    },
    // SenseNova
    async getSensenovaStatus() {
      return call("getSensenovaStatus");
    },
    async getSensenovaModels() {
      return call("getSensenovaModels");
    },
    async setSensenovaExposure(provider, model, exposed) {
      return call("setSensenovaExposure", provider, model, exposed);
    },
    async sensenovaRefresh(force, parts) {
      return call("sensenovaRefresh", force, parts);
    },
    // SenseNova 登录与账号管理(镜像 /sensenova/login 等路由)
    async sensenovaLogin(account, username, password, fetchKey) {
      return call("sensenovaLogin", account, username, password, fetchKey);
    },
    async sensenovaSavePassword(account, username, password) {
      return call("sensenovaSavePassword", account, username, password);
    },
    async sensenovaRefetchKey(account) {
      return call("sensenovaRefetchKey", account);
    },
    async sensenovaAddAccount(username, password, apiKey) {
      return call("sensenovaAddAccount", username, password, apiKey);
    },
    async sensenovaRemoveAccount(account) {
      return call("sensenovaRemoveAccount", account);
    },
    // 数据目录
    async getDataDir() {
      return call("getDataDir");
    },
    // ── 插件渠道（magpie auth.methods，2026-12-13 L1）──────────────────────
    // 方法名即后端 dispatchPanel 的 case 名（panel/panel.ts:1336-1349）。
    async pluginMethods(providerId) {
      return call("pluginMethods", providerId);
    },
    async pluginLogin(providerId, methodIndex, inputs) {
      return call("pluginLogin", providerId, methodIndex, inputs);
    },
    async pluginLoginCallback(sessionId, code) {
      return call(
        "pluginLoginCallback",
        sessionId,
        ...code === void 0 ? [] : [code]
      );
    },
    async pluginLoginCancel(sessionId) {
      return call("pluginLoginCancel", sessionId);
    },
    /** 查询登录会话状态（2026-12-15）：oauth+auto 面板轮询 polling 会话直到终态。 */
    async pluginLoginStatus(sessionId) {
      return call("pluginLoginStatus", sessionId);
    },
    async pluginModels(providerId, account) {
      return call(
        "pluginModels",
        providerId,
        ...account === void 0 ? [] : [account]
      );
    },
    // ── 插件额度与动作（L2/L3）────────────────────────────────────────────
    async pluginUsage(providerId, account) {
      return call(
        "pluginUsage",
        providerId,
        ...account === void 0 ? [] : [account]
      );
    },
    async pluginAction(providerId, actionId, account) {
      return call(
        "pluginAction",
        providerId,
        actionId,
        ...account === void 0 ? [] : [account]
      );
    },
    /** 列账号（task-24）：死号不再隐身；UI 后续做「换用账号」。 */
    async pluginAccounts(providerId) {
      return call("pluginAccounts", providerId);
    }
  };
}
var rendererApi = createPanelApi();

// panel-ui/format.ts
function fmtCount(v) {
  const UNITS = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"]
  ];
  if (v === null || v === void 0) return "N/A";
  for (const [base, suffix] of UNITS) {
    if (Math.abs(v) >= base) {
      const scaled = v / base;
      const s = (Math.abs(scaled) >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)).replace(/\.0$/, "");
      return `${s}${suffix}`;
    }
  }
  return String(v);
}
function fmtSecFromMs(ms) {
  if (ms === null || ms === void 0) return "\u2014";
  return (ms / 1e3).toFixed(1);
}
function fmtInt(v) {
  if (v === null || v === void 0) return "\u2014";
  return String(Math.round(v));
}
function fmtPct(v) {
  if (v === null || v === void 0) return "\u2014";
  return `${(v * 100).toFixed(1)}%`;
}
function fmtDuration(s) {
  if (s === null || s === void 0) return "\u2014";
  const total = Math.floor(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor(total % 3600 / 60);
  const sec = total % 60;
  if (h >= 1) return `${h}h ${m}m`;
  if (m >= 1) return `${m}m ${sec}s`;
  return `${sec}s`;
}
function fmtBytes(v) {
  if (v === null || v === void 0 || !Number.isFinite(v) || v < 0) return "\u2014";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = v;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex === 0 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return `${digits} ${units[unitIndex]}`;
}

// panel-ui/App.tsx
var import_react20 = __toESM(require("react"), 1);

// panel-ui/components/NavTabs.tsx
var import_jsx_runtime = require("react/jsx-runtime");
var DEFAULT_TABS = [
  { key: "overview", label: "\u603B\u89C8" },
  { key: "models", label: "\u6A21\u578B" },
  { key: "usage", label: "\u7528\u91CF\u7EDF\u8BA1" },
  { key: "settings", label: "\u8BBE\u7F6E" }
];
function NavTabs({
  tabs = DEFAULT_TABS,
  active,
  onChange
}) {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("nav", { className: "tabs", children: tabs.map((t) => /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "button",
    {
      type: "button",
      className: `tab${t.key === active ? " on" : ""}`,
      onClick: () => onChange(t.key),
      children: t.label
    },
    t.key
  )) });
}

// panel-ui/pages/OverviewPage.tsx
var import_react = __toESM(require("react"), 1);

// panel-ui/recent-groups.ts
var DIRECT_LABEL = "\u76F4\u8FDE";
function median(values) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function originOf(r) {
  return r;
}
function isCompaction(r) {
  return originOf(r).purpose === "compaction";
}
function compactionCount(rows) {
  return rows.reduce((n2, r) => n2 + (isCompaction(r) ? 1 : 0), 0);
}
var BILL_SESSION_RE = /^free[^:]*:/;
function shortSessionId(sid) {
  const s = sid.trim();
  const prefixed = /^([^:]+):lnx-([0-9a-fA-F]+)$/.exec(s);
  if (prefixed) {
    const hash = prefixed[2];
    return `${prefixed[1]}:${hash.slice(0, 8)}`;
  }
  const bare3 = /(?:^|:)lnx-([0-9a-fA-F]+)/.exec(s);
  if (bare3) return bare3[1].slice(0, 8);
  return s.length <= 8 ? s : s.slice(-8);
}
function leaseOriginLabel(l) {
  const sid = typeof l.session_id === "string" ? l.session_id.trim() : "";
  if (sid !== "" && BILL_SESSION_RE.test(sid)) return "bill \u538B\u7F29";
  const title = typeof l.session_title === "string" ? l.session_title.trim() : "";
  if (title !== "") return prettySessionTitle(title);
  return sid !== "" ? "\u2014" : "";
}
var UNTITLED_GROUP_ID = "untitled";
function isBillCompaction(r) {
  return typeof r.session_id === "string" && BILL_SESSION_RE.test(r.session_id);
}
function repeatCountOf(r) {
  const n2 = r.repeat_count;
  return typeof n2 === "number" && Number.isFinite(n2) && n2 > 1 ? Math.trunc(n2) : 1;
}
function repeatTotal(rows) {
  return rows.reduce((n2, r) => n2 + repeatCountOf(r), 0);
}
function sessionGroupKey(r) {
  if (isBillCompaction(r)) return "bill";
  if (prettyTitleOf(r) === null) return UNTITLED_GROUP_ID;
  const sid = r.session_id;
  if (typeof sid === "string" && sid !== "") return `s:${sid}`;
  const conv = r.conv;
  if (conv !== null && conv !== "0" && conv !== "") return `conv:${conv}`;
  return `rm:${r.real_model_id}`;
}
function recentSessionCount(rows) {
  const ids = /* @__PURE__ */ new Set();
  for (const r of rows) {
    const o = originOf(r);
    const id = o.conversation ? `c:${o.conversation}` : r.conv && r.conv !== "0" ? `v:${r.conv}` : "";
    if (id) ids.add(id);
  }
  return ids.size;
}
function groupKey(mode, r) {
  if (mode === "session") return sessionGroupKey(r);
  if (mode === "real_model") return `rm:${r.real_model_id}`;
  if (mode === "logical_model") return `lm:${r.logical_model ?? DIRECT_LABEL}`;
  const conv = r.conv;
  return conv === null || conv === "0" ? `rm:${r.real_model_id}` : `conv:${conv}`;
}
var TITLE_TEMPLATE_PREFIXES = [
  // 六项交接包：AGENTS.md 规定的派单开场，每个 subagent 会话首行都是它。
  /^六项交接包[：:]\s*/,
  // 任务：/调研任务：
  /^(?:调研)?任务[：:]\s*/,
  // 你的任务：
  /^你的任务[：:]\s*/,
  // 你负责分析：/你负责调研：… 中间夹的动词超过 8 个字就不像话术，按内容保留。
  /^你负责[^：:\n]{0,8}[：:]\s*/,
  // 角色声明整句（声明本身不是任务内容）：剥掉后常跟着「任务：…」由循环继续剥。
  // 已知代价：「你是哪个子代理」这类真标题会被剥空 → 走 sid 回退，可接受。
  /^你是[^，。：:\n]{0,24}?子代理[，,。：:]?\s*/
];
var SESSION_LABEL_MAX_CHARS = 32;
function prettySessionTitle(raw) {
  let s = raw.trim();
  s = s.replace(/[*`]+/g, "");
  for (let i = 0; i < 4; i++) {
    const before = s;
    for (const re of TITLE_TEMPLATE_PREFIXES) s = s.replace(re, "");
    if (s === before) break;
  }
  s = s.replace(/\s+/g, " ").replace(
    /([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]) (?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g,
    "$1"
  );
  const chars = Array.from(s);
  if (chars.length > SESSION_LABEL_MAX_CHARS) {
    return chars.slice(0, SESSION_LABEL_MAX_CHARS - 1).join("").trimEnd() + "\u2026";
  }
  return s;
}
function prettyTitleOf(first) {
  const title = first.session_title;
  if (typeof title !== "string" || title === "") return null;
  const pretty = prettySessionTitle(title);
  return pretty === "" ? null : pretty;
}
function groupLabel(mode, rows) {
  if (mode === "session") {
    const first = rows[0];
    if (first === void 0) return "\u2014";
    if (isBillCompaction(first)) return "bill \u538B\u7F29";
    if (prettyTitleOf(first) === null) return "\u2014";
    const pretty = prettyTitleOf(first);
    if (pretty !== null) return pretty;
    const sid = first.session_id;
    if (typeof sid === "string" && sid !== "") return shortSessionId(sid);
    const conv2 = first.conv;
    if (conv2 !== null && conv2 !== "0" && conv2 !== "") return `#${conv2}`;
    return first.real_model_id;
  }
  if (mode === "real_model") return rows[0]?.real_model_id ?? "\u2014";
  if (mode === "logical_model") return rows[0]?.logical_model || DIRECT_LABEL;
  const conv = rows[0]?.conv;
  if (conv === null || conv === "0") return rows[0]?.real_model_id || "\u65E0\u5BF9\u8BDD";
  return `#${conv}`;
}
function subGroupsByRealModel(rows) {
  const byModel = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const bucket = byModel.get(r.real_model_id);
    if (bucket) bucket.push(r);
    else byModel.set(r.real_model_id, [r]);
  }
  return [...byModel.entries()].map(([realModel, subRows]) => {
    const ttft = subRows.map((r) => r.ttft_ms).filter((v) => v != null);
    return {
      id: `sub:${realModel}`,
      realModel,
      rows: subRows,
      okCount: subRows.filter((r) => r.ok).length,
      failCount: subRows.length - subRows.filter((r) => r.ok).length,
      ttftP50: ttft.length ? median(ttft) : null,
      ttftMax: ttft.length ? Math.max(...ttft) : null
    };
  }).sort((a, b) => b.rows.length - a.rows.length || a.realModel.localeCompare(b.realModel));
}
function disambiguateSessionLabels(groups) {
  const counts = /* @__PURE__ */ new Map();
  for (const g of groups) {
    const first = g.rows[0];
    if (g.id === "bill" || g.id === UNTITLED_GROUP_ID || first === void 0 || prettyTitleOf(first) === null) continue;
    counts.set(g.label, (counts.get(g.label) ?? 0) + 1);
  }
  for (const g of groups) {
    if ((counts.get(g.label) ?? 0) < 2) continue;
    const sid = g.rows[0]?.session_id;
    if (typeof sid === "string" && sid !== "") g.label = `${g.label} \xB7${shortSessionId(sid)}`;
  }
}
function groupRecentRequests(rows, mode) {
  const byKey = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const key = groupKey(mode, r);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(r);
    else byKey.set(key, [r]);
  }
  const groups = [];
  for (const [key, groupRows] of byKey) {
    groupRows.sort((a, b) => b.seq - a.seq);
    const ttft = groupRows.map((r) => r.ttft_ms).filter((v) => v != null);
    const lat = groupRows.map((r) => r.latency_ms).filter((v) => v != null);
    const tps = groupRows.map((r) => r.tps).filter((v) => v != null);
    const fago = groupRows.map((r) => r.finished_s_ago).filter((v) => v != null);
    const failCount = groupRows.length - groupRows.filter((r) => r.ok).length;
    groups.push({
      id: key,
      label: groupLabel(mode, groupRows),
      model: groupRows[0]?.real_model_id ?? "",
      subs: mode === "real_model" ? [] : subGroupsByRealModel(groupRows),
      rows: groupRows,
      okCount: groupRows.length - failCount,
      failCount,
      hasFail: failCount > 0,
      firstError: groupRows.find((r) => !r.ok && r.error)?.error ?? "",
      ttftP50: ttft.length ? median(ttft) : null,
      ttftMax: ttft.length ? Math.max(...ttft) : null,
      latencyP50: lat.length ? median(lat) : null,
      latencyMax: lat.length ? Math.max(...lat) : null,
      tpsAvg: tps.length ? tps.reduce((a, b) => a + b, 0) / tps.length : null,
      promptSum: groupRows.reduce((a, r) => a + (r.prompt_tokens || 0), 0),
      completionSum: groupRows.reduce((a, r) => a + (r.completion_tokens || 0), 0),
      cachedSum: groupRows.reduce((a, r) => a + (r.cached_tokens || 0), 0),
      finishedSago: fago.length ? Math.min(...fago) : 0,
      compactCount: compactionCount(groupRows),
      sessionCount: recentSessionCount(groupRows)
    });
  }
  if (mode === "session") disambiguateSessionLabels(groups);
  return groups;
}
function sortRecentGroups(groups) {
  const bill = groups.filter((g) => g.id === "bill");
  const untitled = groups.filter((g) => g.id === UNTITLED_GROUP_ID);
  const others = groups.filter((g) => g.id !== "bill" && g.id !== UNTITLED_GROUP_ID);
  const noConv = others.filter((g) => g.id.startsWith("rm:"));
  const conv = others.filter((g) => !g.id.startsWith("rm:"));
  const pinned = conv.filter((g) => g.hasFail);
  const rest = conv.filter((g) => !g.hasFail);
  const byActivity = (a, b) => a.finishedSago - b.finishedSago;
  return [...pinned.sort(byActivity), ...rest.sort(byActivity), ...noConv.sort(byActivity), ...untitled, ...bill];
}
function inflightRows(leases) {
  return (leases ?? []).map((l) => ({
    key: `lease:${l.seq}:${l.endpoint_id}`,
    sessionId: l.session_id ?? null,
    time: `${Math.round(l.elapsed_s)}s`,
    logicalModel: l.logical_model || DIRECT_LABEL,
    realModel: l.real_model_id,
    session: l.conv && l.conv !== "0" ? `#${l.conv}` : "\u2014",
    status: "\u8FDB\u884C\u4E2D",
    stream: l.stream,
    elapsedS: l.elapsed_s,
    ttftMs: l.ttft_ms ?? null,
    origin: leaseOriginLabel(l)
  }));
}
var EXPANDED_GROUPS_KEY = "as-one.overview.recentExpandedGroups";
function parseExpandedGroups(raw) {
  try {
    const value = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(value)) return /* @__PURE__ */ new Set();
    return new Set(value.filter((x) => typeof x === "string"));
  } catch {
    return /* @__PURE__ */ new Set();
  }
}

// panel-ui/pages/OverviewPage.tsx
var import_jsx_runtime2 = require("react/jsx-runtime");
var DEFAULT_LIMIT = 50;
var STATUS_REFRESH_MS = 5e3;
var RUNTIME_REFRESH_MS = 1e3;
function fmtMs(ms) {
  if (ms == null) return "\u2014";
  return `${(Math.round(ms) / 1e3).toFixed(1)}s`;
}
function fmtTps(tps) {
  if (tps == null) return "\u2014";
  return `${Number(tps).toFixed(1)} tok/s`;
}
function fmtRate(prompt, cached) {
  if (prompt == null || prompt <= 0) return "\u2014";
  const hit = cached == null ? 0 : cached;
  return `${(hit / prompt * 100).toFixed(1)}%`;
}
function fmtFinishedClock(sAgo) {
  if (sAgo == null || !Number.isFinite(sAgo)) return "\u2014";
  const d = new Date(Date.now() - sAgo * 1e3);
  const p = (n2) => String(n2).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function uptimeFromSnapshot(uptimeS, localElapsedMs) {
  if (uptimeS == null || !Number.isFinite(uptimeS) || uptimeS < 0) return uptimeS;
  const advance = Number.isFinite(localElapsedMs) ? Math.max(0, localElapsedMs) / 1e3 : 0;
  return uptimeS + advance;
}
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
function RealModelCell({ id }) {
  const slash = id.indexOf("/");
  const provider = slash > 0 ? id.slice(0, slash) : "";
  const model = slash > 0 ? id.slice(slash + 1) : id;
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ov-mono ov-logReal", title: id, children: [
    provider ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ov-provider", children: [
      provider,
      "/"
    ] }) : null,
    model
  ] });
}
function OverviewPage() {
  const [status, setStatus] = import_react.default.useState(null);
  const [error, setError] = import_react.default.useState("");
  const [inflight, setInflight] = import_react.default.useState(null);
  const [recentLimit, setRecentLimit] = import_react.default.useState(String(DEFAULT_LIMIT));
  const [recentLimitSaved, setRecentLimitSaved] = import_react.default.useState(DEFAULT_LIMIT);
  const [recentLimitSaving, setRecentLimitSaving] = import_react.default.useState(false);
  const [recentLimitError, setRecentLimitError] = import_react.default.useState("");
  const [copiedKey, setCopiedKey] = import_react.default.useState("");
  const statusInFlight = import_react.default.useRef(false);
  const runtimeInFlight = import_react.default.useRef(false);
  const uptimeBaseRef = import_react.default.useRef(null);
  const [nowMs, setNowMs] = import_react.default.useState(() => Date.now());
  const pollOne = import_react.default.useCallback(
    async (inFlight, loadOne) => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        await loadOne();
      } finally {
        inFlight.current = false;
      }
    },
    []
  );
  const loadStatus = import_react.default.useCallback(async () => {
    try {
      const next = await rendererApi.getStatus();
      setStatus(next);
      if (typeof next.uptime_s === "number" && Number.isFinite(next.uptime_s) && next.uptime_s >= 0) {
        uptimeBaseRef.current = { atMs: Date.now(), valueS: next.uptime_s };
      } else {
        uptimeBaseRef.current = null;
      }
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  const loadRuntime = import_react.default.useCallback(async () => {
    try {
      setInflight(await rendererApi.getRuntime());
    } catch {
      setInflight(null);
    }
  }, []);
  const load = import_react.default.useCallback(async () => {
    const statusTask = pollOne(statusInFlight, loadStatus);
    const runtimeTask = pollOne(runtimeInFlight, loadRuntime);
    await Promise.all([statusTask, runtimeTask]);
  }, [pollOne, loadStatus, loadRuntime]);
  const poll = import_react.default.useCallback(
    (which) => {
      if (which === "status") void pollOne(statusInFlight, loadStatus);
      else void pollOne(runtimeInFlight, loadRuntime);
    },
    [pollOne, loadStatus, loadRuntime]
  );
  const loadRecentLimit = import_react.default.useCallback(async () => {
    try {
      const r = await rendererApi.getSettings();
      const n2 = Number(
        r.sections?.["ui"]?.["ui.recent_limit"] ?? r.sections?.["ui"]?.["recent_limit"]
      );
      if (Number.isFinite(n2) && n2 >= 1) {
        setRecentLimit(String(n2));
        setRecentLimitSaved(n2);
      }
    } catch {
    }
  }, []);
  import_react.default.useEffect(() => {
    void loadRecentLimit();
    poll("status");
    poll("runtime");
    const statusTimer = window.setInterval(() => poll("status"), STATUS_REFRESH_MS);
    const runtimeTimer = window.setInterval(() => poll("runtime"), RUNTIME_REFRESH_MS);
    const clockTimer = window.setInterval(() => setNowMs(Date.now()), RUNTIME_REFRESH_MS);
    return () => {
      window.clearInterval(statusTimer);
      window.clearInterval(runtimeTimer);
      window.clearInterval(clockTimer);
    };
  }, [loadRecentLimit, poll]);
  const saveRecentLimit = import_react.default.useCallback(async () => {
    const raw = recentLimit;
    const n2 = raw.trim() === "" ? NaN : Math.trunc(Number(raw));
    if (!Number.isFinite(n2)) {
      setRecentLimit(String(recentLimitSaved));
      setRecentLimitError("");
      return;
    }
    if (n2 < 1 || n2 > 500) {
      setRecentLimitError("\u6761\u6570\u9700\u4E3A 1\u2013500 \u7684\u6574\u6570");
      return;
    }
    setRecentLimit(String(n2));
    setRecentLimitError("");
    setRecentLimitSaving(true);
    try {
      await rendererApi.saveSettings({ ui: { recent_limit: String(n2) } });
      setRecentLimitSaved(n2);
      await load();
    } catch (e) {
      setRecentLimitError(`\u4FDD\u5B58\u5931\u8D25:${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRecentLimitSaving(false);
    }
  }, [recentLimit, recentLimitSaved, load]);
  const recentRows = import_react.default.useMemo(() => inflight?.recent ?? [], [inflight]);
  const [expanded, setExpanded] = import_react.default.useState(
    () => parseExpandedGroups(typeof localStorage === "undefined" ? null : localStorage.getItem(EXPANDED_GROUPS_KEY))
  );
  const toggleGroup = import_react.default.useCallback((id) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(EXPANDED_GROUPS_KEY, JSON.stringify([...next]));
      } catch {
      }
      return next;
    });
  }, []);
  const recentGroups = import_react.default.useMemo(
    () => sortRecentGroups(groupRecentRequests(recentRows, "session")),
    [recentRows]
  );
  const renderRecentRow = (r) => {
    const repeats = repeatCountOf(r);
    return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("tr", { className: `ov-logDetail${!r.ok ? " fail" : ""}`, children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-num ov-dim", title: "\u7ED3\u675F\u65F6\u95F4", children: fmtFinishedClock(r.finished_s_ago) }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: `ov-mono ov-logLm${!r.logical_model ? " direct" : ""}`, title: r.logical_model || DIRECT_LABEL, children: r.logical_model || DIRECT_LABEL }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(RealModelCell, { id: r.real_model_id }) }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("td", { className: "ov-logStatus", children: [
        !r.ok && r.error ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
          "button",
          {
            type: "button",
            className: "ov-badge bad ov-copyBtn",
            title: `${r.error}

(\u70B9\u51FB\u590D\u5236\u5B8C\u6574\u9519\u8BEF)`,
            onClick: () => copyError(`${r.seq}:${r.endpoint_id}`, r.error ?? ""),
            children: copiedKey === `${r.seq}:${r.endpoint_id}` ? "\u5DF2\u590D\u5236" : copiedKey === `${r.seq}:${r.endpoint_id}:fail` ? "\u590D\u5236\u5931\u8D25" : r.status || "\u5931\u8D25"
          }
        ) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: `ov-badge${r.ok ? " ok" : " bad"}`, title: r.error ?? void 0, children: r.ok ? r.status || "OK" : r.status || "\u5931\u8D25" }),
        repeats > 1 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
          "span",
          {
            className: "ov-repeatBadge",
            title: `\u8FDE\u7EED ${repeats} \u6B21\u76F8\u540C\u9519\u8BEF\uFF0C\u5DF2\u5408\u5E76\u4E3A\u4E00\u884C`,
            children: [
              "\xD7",
              repeats
            ]
          }
        ) : null
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-num", title: "TTFT \u9996\u5B57\u5EF6\u8FDF\uFF08\u9996\u5757\u53E3\u5F84\uFF09", children: fmtMs(r.ttft_ms) }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-num", title: "\u8017\u65F6(\u7AEF\u5230\u7AEF)", children: fmtMs(r.latency_ms) }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-num ov-dim", title: "\u751F\u6210\u9636\u6BB5\u8F93\u51FA\u901F\u7387 tok/s", children: fmtTps(r.tps) }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "td",
        {
          className: "ov-num ov-dim",
          title: `\u8F93\u5165 ${fmtCount(r.prompt_tokens)} / \u8F93\u51FA ${fmtCount(r.completion_tokens)} / \u7F13\u5B58\u547D\u4E2D ${fmtCount(r.cached_tokens)}\uFF08\u547D\u4E2D\u7387 ${fmtRate(r.prompt_tokens, r.cached_tokens)}\uFF09`,
          children: [
            fmtCount(r.prompt_tokens),
            " / ",
            fmtCount(r.completion_tokens),
            " /",
            " ",
            fmtRate(r.prompt_tokens, r.cached_tokens)
          ]
        }
      )
    ] }, `req:${r.seq}:${r.endpoint_id}`);
  };
  const copyError = import_react.default.useCallback((key, text) => {
    void copyText(text).then((ok) => {
      setCopiedKey(ok ? key : `${key}:fail`);
      window.setTimeout(() => {
        setCopiedKey((cur) => cur === key || cur === `${key}:fail` ? "" : cur);
      }, ok ? 1200 : 1800);
    });
  }, []);
  const inflightRowList = inflightRows(inflight?.leases);
  const uptimeBase = uptimeBaseRef.current;
  const uptimeS = uptimeFromSnapshot(
    status?.uptime_s,
    uptimeBase ? nowMs - uptimeBase.atMs : 0
  );
  const summary = status ? {
    ready: status.ready,
    reason: status.reason,
    uptime_s: uptimeS,
    healthy: status.healthy_count,
    cooldown: status.cooldown_count
  } : null;
  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_react.default.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h1", { className: "page-title", children: "As One \u7BA1\u7406\u9762\u677F" }),
    summary ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { children: summary.ready ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
      "\u7F51\u5173\u8FD0\u884C\u4E2D \xB7 \u8FD0\u884C ",
      fmtDuration(summary.uptime_s),
      " \xB7 \u53EF\u7528 ",
      summary.healthy,
      " / \u51B7\u5374",
      " ",
      summary.cooldown
    ] }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_jsx_runtime2.Fragment, { children: [
      "\u7F51\u5173\u672A\u5C31\u7EEA:",
      summary.reason ?? "\u672A\u77E5\u539F\u56E0"
    ] }) }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { className: "na", children: "\u52A0\u8F7D\u4E2D\u2026" }),
    error ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ov-err", children: [
      error,
      error.includes("401") ? /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { children: [
        " ",
        "\u2014\u2014 \u8BF7\u5728\u7F51\u5740\u540E\u8FFD\u52A0 ",
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("code", { children: "?key=<ONE_API_KEY>" })
      ] }) : null
    ] }) : null,
    inflight && inflight.in_flight_total > 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_jsx_runtime2.Fragment, { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ov-inflight", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ov-inflightHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h2", { children: "\u8FD0\u884C\u4E2D" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "count", children: [
          inflight.in_flight_total,
          " \u6761\u5728\u9014"
        ] })
      ] }),
      inflight.in_flight_total === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ov-inflightGrid", children: inflight.by_logical_model.map((lm) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
        "div",
        {
          className: `ov-inflightCard${lm.logical_model === "" ? " ov-inflightDirect" : ""}`,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ov-inflightCardHead", children: [
              lm.logical_model === "" ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ov-inflightLm", title: "\u5BA2\u6237\u7AEF\u76F4\u63A5\u8C03\u7528\u771F\u5B9E\u6A21\u578B(provider/model),\u672A\u7ECF\u8FC7\u903B\u8F91\u6A21\u578B", children: DIRECT_LABEL }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ov-inflightLm", children: lm.logical_model }),
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "count", children: lm.in_flight })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("ul", { className: "ov-inflightMap", children: inflightRows(lm.leases).map((l) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("li", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ov-mono", children: [
                "\u2192 ",
                /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(RealModelCell, { id: l.realModel })
              ] }),
              l.origin ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ov-inflightOrigin", title: `\u6765\u6E90\u4F1A\u8BDD\uFF1A${l.origin}`, children: l.origin }) : null,
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ov-inflightRmN ov-mono", title: "\u5DF2\u8017\u65F6\uFF08\u79D2\uFF09", children: l.time })
            ] }, l.key)) })
          ]
        },
        lm.logical_model
      )) })
    ] }) }) : null,
    inflight ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(import_jsx_runtime2.Fragment, { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ov-recentBlock", children: [
      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { className: "ov-inflightHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("h2", { children: "\u5B9E\u65F6\u65E5\u5FD7" }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "count", children: [
          inflight.recent?.length ?? 0,
          " \u6761"
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(
          "label",
          {
            className: "ov-recentLimit",
            title: "\u5B9E\u65F6\u65E5\u5FD7\u6700\u591A\u663E\u793A\u51E0\u6761;\u540C\u65F6\u51B3\u5B9A\u540E\u7AEF\u4FDD\u7559\u533A\u5BB9\u91CF(ui.recent_limit)",
            children: [
              "\u6700\u591A",
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "input",
                {
                  type: "number",
                  min: 1,
                  max: 500,
                  step: 1,
                  value: recentLimit,
                  disabled: recentLimitSaving,
                  onChange: (e) => setRecentLimit(e.target.value),
                  onBlur: () => void saveRecentLimit(),
                  onKeyDown: (e) => {
                    if (e.key === "Enter") void saveRecentLimit();
                  }
                }
              ),
              "\u6761"
            ]
          }
        ),
        recentLimitError ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ov-recentLimitErr", children: recentLimitError }) : null
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("div", { className: "ov-logTable", children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("table", { className: "ov-logTbl", children: [
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("colgroup", { children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("col", { className: "c-time" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("col", { className: "c-lm" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("col", { className: "c-real" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("col", { className: "c-status" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("col", { className: "c-ttft" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("col", { className: "c-lat" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("col", { className: "c-tps" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("col", { className: "c-tokens" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("tr", { className: "ov-logHead", children: [
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { children: "\u65F6\u95F4" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { children: "\u903B\u8F91\u6A21\u578B" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { children: "\u4F9B\u5E94\u5546/\u771F\u5B9E\u6A21\u578B" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { children: "\u72B6\u6001" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { title: "TTFT \u9996\u5B57\u5EF6\u8FDF\uFF08\u9996\u5757\u53E3\u5F84\uFF1B\u5728\u9014 = \u9996\u5B57\u8282\u540E\u663E\u793A\uFF09", children: "TTFT" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { title: "\u8017\u65F6(\u7AEF\u5230\u7AEF\uFF1B\u5728\u9014 = \u5DF2\u8017\u65F6)", children: "\u8017\u65F6" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { title: "\u8F93\u51FA\u901F\u7387(\u751F\u6210\u9636\u6BB5 tok/s)", children: "TPS" }),
          /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("th", { title: "\u8F93\u5165 / \u8F93\u51FA / \u7F13\u5B58\u547D\u4E2D\u7387\uFF08\u7F13\u5B58\u547D\u4E2D token \xF7 \u8F93\u5165 token\uFF09", children: "token" })
        ] }) }),
        /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("tbody", { children: [
          inflightRowList.map((l) => /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("tr", { className: "ov-logLive", children: [
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-num ov-dim", title: "\u5F00\u59CB\u65F6\u95F4", children: fmtFinishedClock(l.elapsedS) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: `ov-mono ov-logLm${l.logicalModel === DIRECT_LABEL ? " direct" : ""}`, children: l.logicalModel }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(RealModelCell, { id: l.realModel }) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ov-badge live", children: [
              "\u8FDB\u884C\u4E2D",
              l.stream ? " \xB7 \u6D41\u5F0F" : ""
            ] }) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: `ov-num${l.ttftMs == null ? " ov-dim" : ""}`, children: fmtMs(l.ttftMs) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-num", children: fmtMs(l.elapsedS * 1e3) }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-dim", children: "\u2014" }),
            /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-dim", children: "\u2014" })
          ] }, l.key)),
          recentGroups.length === 0 && inflightRowList.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("tr", { children: /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("td", { className: "ov-logEmpty", colSpan: 8, children: "\u6682\u65E0\u8BF7\u6C42" }) }) : null,
          recentGroups.map((g) => {
            const open = expanded.has(g.id);
            const isBill = g.id === "bill";
            const totalRepeats = repeatTotal(g.rows);
            return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)(import_react.default.Fragment, { children: [
              /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
                "tr",
                {
                  className: `ov-logGroup${g.hasFail ? " fail" : ""}${isBill ? " bill" : ""}`,
                  onClick: () => toggleGroup(g.id),
                  title: open ? "\u70B9\u51FB\u6298\u53E0" : "\u70B9\u51FB\u5C55\u5F00",
                  children: /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("td", { colSpan: 8, children: [
                    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ov-logGroupCaret", children: open ? "\u25BE" : "\u25B8" }),
                    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { className: "ov-logGroupName", children: g.label }),
                    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("span", { className: "ov-logGroupMeta", children: [
                      g.rows.length,
                      " \u6761",
                      totalRepeats > g.rows.length ? ` \xB7 \u5171 ${totalRepeats} \u6B21` : "",
                      g.failCount > 0 ? ` \xB7 \u5931\u8D25 ${g.failCount}` : "",
                      ` \xB7 \u6700\u540E ${fmtFinishedClock(g.finishedSago)}`
                    ] })
                  ] })
                }
              ),
              open ? g.rows.map((r) => renderRecentRow(r)) : null
            ] }, `grp:${g.id}`);
          })
        ] })
      ] }) })
    ] }) }) : null
  ] });
}

// panel-ui/pages/models/ModelsPage.tsx
var import_react13 = __toESM(require("react"), 1);

// panel-ui/pages/models/LogicalModelsPage.tsx
var import_react3 = __toESM(require("react"), 1);

// panel-ui/components/LogicalModelEditor.tsx
var import_react2 = __toESM(require("react"), 1);

// panel-ui/components/logical-model-dnd.ts
function moveItemTo(items, from, insertAt) {
  if (!Number.isInteger(from) || from < 0 || from >= items.length) return [...items];
  const next = [...items];
  const item = next.splice(from, 1)[0];
  const at = Math.max(0, Math.min(next.length, insertAt > from ? insertAt - 1 : insertAt));
  next.splice(at, 0, item);
  return next;
}
function insertIndexAt(rows, y) {
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (y < (r.top + r.bottom) / 2) return i;
  }
  return rows.length;
}
function outsideRect(rect, x, y, margin = 0) {
  return x < rect.left - margin || x > rect.right + margin || y < rect.top - margin || y > rect.bottom + margin;
}

// panel-ui/components/sched-rule-dnd.ts
function pointerYInStartViewport(clientY, scrollYNow, scrollY0) {
  return clientY + (scrollYNow - scrollY0);
}
function flatItemDeltas(items, srcTop, slotTop, occupy) {
  const out = /* @__PURE__ */ new Map();
  items.forEach((it, i) => {
    if (Math.abs(it.top - srcTop) <= 0.5) return;
    const close = it.top > srcTop + 0.5 ? occupy : 0;
    const post2 = it.top - close;
    const open = post2 >= slotTop - 0.5 ? occupy : 0;
    const delta = open - close;
    if (delta !== 0) out.set(i, delta);
  });
  return out;
}
function slotTopOf(rows, insertAt, tierStartY, gap, srcTop, occupy) {
  const at = Math.max(0, Math.min(rows.length, insertAt));
  if (at === 0) return tierStartY - (tierStartY > srcTop + 0.5 ? occupy : 0);
  const prev = rows[at - 1];
  const prevPostBottom = prev.top + prev.height - (prev.top > srcTop + 0.5 ? occupy : 0);
  return prevPostBottom + gap;
}

// panel-ui/components/logical-model-selection.ts
function modelsForProvider(provider, catalog) {
  const out = [];
  for (const c of catalog) {
    if (c.provider !== provider) continue;
    if (!out.includes(c.model)) out.push(c.model);
  }
  return out;
}
function nextModelOnProviderChange(provider, catalog) {
  const same = modelsForProvider(provider, catalog);
  return same.length === 1 ? same[0] : "";
}

// panel-ui/components/LogicalModelEditor.tsx
var import_jsx_runtime3 = require("react/jsx-runtime");
var NAME_RE = /^[a-z][a-z0-9._-]*$/;
var STRATEGY_KEYS = [
  "due-first",
  "random",
  "ordered-fallback",
  "least-busy",
  "balanced"
];
var STRATEGY_LABELS = {
  "due-first": "\u6700\u5148\u5230\u671F Due first",
  random: "\u968F\u673A Random",
  "ordered-fallback": "\u6309\u5E8F\u964D\u7EA7\u94FE Ordered fallback",
  "least-busy": "\u6700\u5C11\u5728\u9014 Least busy",
  balanced: "\u5E73\u5747\u4F7F\u7528 Balanced"
};
function labelOf(key) {
  return STRATEGY_LABELS[key] ?? key;
}
var DROP_MARGIN = 8;
function LogicalModelEditor({
  creating,
  catalog,
  busy,
  name: name2,
  displayName = "",
  strategy,
  members,
  tierPosition,
  coolingOf,
  detailLoading = false,
  onChangeName,
  onChangeDisplayName,
  onChangeStrategy,
  onChangeMembers,
  onSave,
  onCancel
}) {
  const trimmedName = name2.trim();
  const nameBad = trimmedName !== "" && !NAME_RE.test(trimmedName);
  const providers = [...new Set(catalog.map((c) => c.provider))];
  const listRef = import_react2.default.useRef(null);
  const dragRef = import_react2.default.useRef(null);
  const [dragActive, setDragActive] = import_react2.default.useState(false);
  const [outside, setOutside] = import_react2.default.useState(false);
  function measureGap(items) {
    for (let i = 0; i + 1 < items.length; i += 1) {
      const gap = items[i + 1].top - (items[i].top + items[i].height);
      if (gap > 0) return gap;
    }
    return 6;
  }
  function onHandlePointerDown(i, e) {
    if (e.button !== 0 || dragRef.current !== null) return;
    const list = listRef.current;
    if (list === null) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
    }
    const els = [...list.children];
    if (els.length === 0) return;
    const items = els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        top: r.top,
        bottom: r.bottom,
        height: r.height,
        rowIndex: el.dataset.index !== void 0 ? Number(el.dataset.index) : void 0
      };
    });
    const srcFlat = items.findIndex((it) => it.rowIndex === i);
    if (srcFlat < 0) return;
    dragRef.current = {
      pointerId: e.pointerId,
      srcIndex: i,
      srcFlat,
      srcTop: items[srcFlat].top,
      srcHeight: items[srcFlat].height,
      started: false,
      startX: e.clientX,
      startY: e.clientY,
      list,
      scrollY0: window.scrollY,
      gap: measureGap(items),
      items,
      els,
      lastDeltas: /* @__PURE__ */ new Map(),
      target: null,
      outside: false
    };
  }
  function startDrag(d) {
    d.started = true;
    d.els[d.srcFlat].classList.add("isDragSource");
    d.list.classList.add("isDragging");
    setDragActive(true);
  }
  function insertAtOf(d, pointerY) {
    const rows = d.items.filter((it) => it.rowIndex !== void 0);
    return insertIndexAt(
      rows.map((it) => ({ top: it.top, bottom: it.top + it.height })),
      pointerY
    );
  }
  function writeFlatDeltas(d) {
    if (d.target === null) return;
    const rowItems = d.items.filter((it) => it.rowIndex !== void 0);
    const rowsExSrc = rowItems.filter((it) => it.rowIndex !== d.srcIndex);
    const occupy = d.srcHeight + d.gap;
    const tierStartY = rowItems[0]?.top ?? 0;
    const insertAtAdj = d.target.insertAt > d.srcIndex ? d.target.insertAt - 1 : d.target.insertAt;
    const slotTop = slotTopOf(rowsExSrc, insertAtAdj, tierStartY, d.gap, d.srcTop, occupy);
    const deltas = flatItemDeltas(d.items, d.srcTop, slotTop, occupy);
    d.items.forEach((_, idx) => {
      if (idx === d.srcFlat) return;
      const delta = deltas.get(idx) ?? 0;
      if (d.lastDeltas.get(idx) === delta) return;
      d.lastDeltas.set(idx, delta);
      d.els[idx].style.transform = delta === 0 ? "" : `translateY(${delta}px)`;
    });
  }
  function onHandlePointerMove(e) {
    const d = dragRef.current;
    if (d === null || d.pointerId !== e.pointerId) return;
    if (!d.started) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
      startDrag(d);
    }
    e.preventDefault();
    if (e.clientY < 80) window.scrollBy(0, -12);
    else if (e.clientY > window.innerHeight - 80) window.scrollBy(0, 12);
    const scrollDelta = window.scrollY - d.scrollY0;
    d.target = { insertAt: insertAtOf(d, pointerYInStartViewport(e.clientY, window.scrollY, d.scrollY0)) };
    writeFlatDeltas(d);
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY + scrollDelta;
    d.els[d.srcFlat].style.transform = `translate(${dx}px, ${dy}px) scale(1.01)`;
    const isOutside = outsideRect(d.list.getBoundingClientRect(), e.clientX, e.clientY, DROP_MARGIN);
    if (isOutside !== d.outside) {
      d.outside = isOutside;
      setOutside(isOutside);
    }
  }
  function cleanupDragDom(d) {
    d.list.classList.remove("isDragging");
    d.els[d.srcFlat]?.classList.remove("isDragSource");
    for (const el of d.els) el.style.transform = "";
    d.lastDeltas.clear();
  }
  function onHandlePointerUp(e) {
    const d = dragRef.current;
    dragRef.current = null;
    if (d === null || !d.started) return;
    const isOutside = outsideRect(d.list.getBoundingClientRect(), e.clientX, e.clientY, DROP_MARGIN);
    cleanupDragDom(d);
    if (isOutside) {
      removeMember(d.srcIndex);
    } else if (d.target !== null) {
      onChangeMembers?.(moveItemTo(members, d.srcIndex, d.target.insertAt));
    }
    setOutside(false);
    setDragActive(false);
  }
  function onHandlePointerCancel(e) {
    const d = dragRef.current;
    dragRef.current = null;
    if (d !== null && d.started) cleanupDragDom(d);
    setOutside(false);
    setDragActive(false);
  }
  import_react2.default.useEffect(() => {
    if (!dragActive) return;
    const cancel = () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (d !== null) cleanupDragDom(d);
      setOutside(false);
      setDragActive(false);
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") cancel();
    };
    const onBlur = () => cancel();
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [dragActive]);
  import_react2.default.useEffect(() => {
    return () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (d !== null) cleanupDragDom(d);
    };
  }, []);
  function modelsOf(provider) {
    return modelsForProvider(provider, catalog);
  }
  function setMember(i, patch) {
    onChangeMembers?.(members.map((m, idx) => idx === i ? { ...m, ...patch } : m));
  }
  function onProviderChange(i, provider) {
    setMember(i, { provider, model: nextModelOnProviderChange(provider, catalog) });
  }
  function addMember() {
    const first = catalog[0];
    onChangeMembers?.([...members, { provider: first?.provider ?? "", model: first?.model ?? "" }]);
  }
  function removeMember(i) {
    onChangeMembers?.(members.filter((_, idx) => idx !== i));
  }
  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "editor", children: [
    creating ? /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("label", { className: "fieldRow", htmlFor: "lm-name", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "fieldLabel", children: "\u903B\u8F91\u6A21\u578B\u540D" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        "input",
        {
          id: "lm-name",
          className: `input${nameBad ? " inputBad" : ""}`,
          type: "text",
          placeholder: "\u5982 deepseek-v4-flash / glm-5.3-flashx",
          title: "\u5C0F\u5199\u5B57\u6BCD\u5F00\u5934,\u53EA\u80FD\u542B\u5C0F\u5199\u5B57\u6BCD / \u6570\u5B57 / \u70B9 / \u77ED\u6A2A\u7EBF / \u5355\u4E0B\u5212\u7EBF",
          value: name2,
          onChange: (e) => onChangeName?.(e.target.value.trim())
        }
      )
    ] }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "fieldRow", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "fieldLabel", children: "\u903B\u8F91\u6A21\u578B\u540D" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "fieldValue", title: `${name2}(\u6539\u540D\u8981\u5220\u4E86\u91CD\u5EFA,\u4F1A\u7834\u574F\u5DF2\u90E8\u7F72\u7684\u5F15\u7528)`, children: name2 })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("label", { className: "fieldRow", htmlFor: "lm-display-name", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "fieldLabel", children: "\u663E\u793A\u540D" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        "input",
        {
          id: "lm-display-name",
          className: "input",
          type: "text",
          placeholder: name2 || "\u7559\u7A7A\u5219\u7528\u903B\u8F91\u6A21\u578B\u540D",
          title: "\u53EA\u5F71\u54CD\u5217\u8868\u4E0E /v1/models \u91CC\u663E\u793A\u7684\u540D\u5B57,\u8C03\u7528\u4E32\u4ECD\u662F\u903B\u8F91\u6A21\u578B\u540D;\u548C\u522B\u7684\u6A21\u578B\u649E\u540D\u65F6\u4F1A\u81EA\u52A8\u8FFD\u52A0\u4F9B\u5E94\u5546\u533A\u5206",
          value: displayName,
          onChange: (e) => onChangeDisplayName?.(e.target.value.trim())
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "fieldRow", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "fieldLabel", children: "\u8C03\u5EA6\u7B56\u7565" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
        "select",
        {
          className: "input selectInput",
          value: strategy,
          onChange: (e) => onChangeStrategy?.(e.target.value),
          children: STRATEGY_KEYS.map((s) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: s, children: labelOf(s) }, s))
        }
      )
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "chainHead", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "fieldLabel", children: "\u6863\u94FE" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: `chainHint${outside ? " chainHintDanger" : ""}`, children: outside ? "\u677E\u624B\u5373\u5220\u9664\u8BE5\u6863" : detailLoading ? "\u6B63\u5728\u8BFB\u53D6\u6392\u5E8F\u4E0E\u51B7\u5374\u72B6\u6001\u2026" : "\u62D6\u52A8 \u283F \u8C03\u6574\u4F18\u5148\u7EA7 \xB7 \u62D6\u51FA\u5217\u8868\u5373\u5220\u9664" })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
      "div",
      {
        ref: listRef,
        className: `nodeList${outside ? " nodeListOutside" : ""}`,
        children: [
          members.map((m, i) => /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
            "div",
            {
              className: "nodeRow",
              "data-index": i,
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
                  "span",
                  {
                    className: "dragHandle",
                    title: "\u62D6\u52A8\u6392\u5E8F \xB7 \u62D6\u51FA\u6863\u94FE\u533A\u57DF\u5373\u5220\u9664",
                    "aria-label": `\u7B2C ${i + 1} \u6863\u7684\u62D6\u52A8\u624B\u67C4`,
                    onPointerDown: (e) => onHandlePointerDown(i, e),
                    onPointerMove: onHandlePointerMove,
                    onPointerUp: onHandlePointerUp,
                    onPointerCancel: onHandlePointerCancel,
                    children: "\u283F"
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
                  "select",
                  {
                    className: "input nodeProvider",
                    value: m.provider,
                    "aria-label": `\u7B2C ${i + 1} \u6863\u7684\u4F9B\u5E94\u5546`,
                    onChange: (e) => onProviderChange(i, e.target.value),
                    children: [
                      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: "", children: "\u2014 \u9009\u4F9B\u5E94\u5546 \u2014" }),
                      providers.map((p) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: p, children: p }, p))
                    ]
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)(
                  "select",
                  {
                    className: "input nodeSelect",
                    value: m.model,
                    disabled: !m.provider,
                    "aria-label": `\u7B2C ${i + 1} \u6863\u7684\u6A21\u578B`,
                    onChange: (e) => setMember(i, { model: e.target.value }),
                    children: [
                      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: "", children: "\u2014 \u9009\u6A21\u578B \u2014" }),
                      modelsOf(m.provider).map((model) => /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("option", { value: model, children: model }, model))
                    ]
                  }
                ),
                tierPosition?.(m) ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "pill info", title: "\u8C03\u5EA6\u8FD0\u884C\u987A\u5E8F\u4E2D\u7684\u6863\u4F4D\u53CA\u6863\u5185\u4F4D\u6B21", children: tierPosition(m) }) : null,
                coolingOf?.(m) ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { className: "pill alert", title: coolingOf(m)?.title, children: coolingOf(m)?.text }) : null
              ]
            },
            i
          )),
          /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
            "button",
            {
              type: "button",
              className: "addModelButton",
              disabled: catalog.length === 0,
              onClick: addMember,
              children: "\uFF0B \u6DFB\u52A0\u6863\u4F4D"
            }
          )
        ]
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { className: "editorActions", children: [
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("button", { type: "button", className: "primaryButton", disabled: busy, onClick: () => onSave?.(), children: busy ? "\u4FDD\u5B58\u4E2D\u2026" : creating ? "\u521B\u5EFA" : "\u4FDD\u5B58" }),
      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("button", { type: "button", className: "secondaryButton", disabled: busy, onClick: () => onCancel?.(), children: "\u53D6\u6D88" })
    ] })
  ] });
}

// panel-ui/pages/models/LogicalModelsPage.tsx
var import_jsx_runtime4 = require("react/jsx-runtime");
function labelOf2(key) {
  return STRATEGY_LABELS[key] ?? key;
}
function splitMember(s) {
  const i = s.indexOf("/");
  return i < 0 ? { provider: s, model: "" } : { provider: s.slice(0, i), model: s.slice(i + 1) };
}
function tierOfReason(reason) {
  if (reason.startsWith("T1 \u514D\u8D39\u6863(\u540D\u5355\u7B2C ")) return "P1";
  if (reason.startsWith("T2 \u5230\u671F\u6863 ")) return "P2";
  if (reason.startsWith("T3 \u65E0\u5230\u671F\u6863 ")) return "P3";
  if (reason === "\u547D\u4E2D\u964D\u7EA7\u89C4\u5219(P4 \u6216\u65F6\u6BB5),\u964D\u81F3\u6700\u672B") return "P4";
  return null;
}
function buildTierPositions(logicalName, members) {
  const positions = /* @__PURE__ */ new Map();
  const tierCounts = /* @__PURE__ */ new Map();
  for (const member of members) {
    const tier = tierOfReason(member.reason);
    if (!tier) continue;
    const rank = (tierCounts.get(tier) ?? 0) + 1;
    tierCounts.set(tier, rank);
    positions.set(`${logicalName}\0${member.provider}/${member.model}`, `${tier} ${rank}`);
  }
  return positions;
}
function msg(e) {
  return e instanceof Error ? e.message : String(e);
}
function LogicalModelsPage() {
  const [groups, setGroups] = import_react3.default.useState([]);
  const [tierPositions, setTierPositions] = import_react3.default.useState(/* @__PURE__ */ new Map());
  const [catalog, setCatalog] = import_react3.default.useState([]);
  const [error, setError] = import_react3.default.useState("");
  const [notice, setNotice] = import_react3.default.useState("");
  const [busy, setBusy] = import_react3.default.useState(false);
  const [editingName, setEditingName] = import_react3.default.useState("");
  const [creating, setCreating] = import_react3.default.useState(false);
  const [formStrategy, setFormStrategy] = import_react3.default.useState("due-first");
  const [formDisplayName, setFormDisplayName] = import_react3.default.useState("");
  const [formMembers, setFormMembers] = import_react3.default.useState([]);
  const detailRequest = import_react3.default.useRef(0);
  const [detailLoading, setDetailLoading] = import_react3.default.useState(false);
  async function load() {
    try {
      const [lm, dep] = await Promise.all([rendererApi.getLogicalModels(), rendererApi.getDeployments()]);
      setGroups(lm);
      setCatalog(
        (dep.deployments ?? []).map((d) => ({ provider: d.provider, model: d.model }))
      );
      setError("");
    } catch (e) {
      setError(msg(e));
    }
  }
  import_react3.default.useEffect(() => {
    void load();
  }, []);
  function visionOf(g) {
    const ds = g.deployments ?? [];
    if (!ds.length || !ds.some((d) => d.supports_vision)) return null;
    return { all: ds.every((d) => d.supports_vision) };
  }
  function startCreate() {
    setCreating(true);
    setEditingName("");
    setFormDisplayName("");
    setFormStrategy("due-first");
    setFormMembers([]);
    setError("");
    setNotice("");
  }
  async function startEdit(g) {
    if (editingName === g.model && !creating) {
      closeCard();
      return;
    }
    setCreating(false);
    const requestId = ++detailRequest.current;
    setDetailLoading(true);
    setEditingName(g.model);
    setFormDisplayName(g.display_name ?? "");
    setFormStrategy(g.routing_strategy ?? "random");
    const rawMembers = g.members;
    const members = rawMembers != null ? rawMembers.map(splitMember) : (g.deployments ?? []).map((d) => ({ provider: d.provider, model: d.model }));
    setFormMembers(members);
    setTierPositions(/* @__PURE__ */ new Map());
    setError("");
    setNotice("");
    const requestedName = g.model;
    const [freshGroups2, plan] = await Promise.all([
      rendererApi.getLogicalModels().catch(() => null),
      rendererApi.getSchedulerPlan(g.model).catch(() => null)
    ]);
    if (detailRequest.current !== requestId) return;
    if (freshGroups2) {
      const fresh = freshGroups2.find((item) => item.model === requestedName);
      if (fresh) setGroups((current) => current.map((item) => item.model === requestedName ? fresh : item));
    }
    setTierPositions(plan ? buildTierPositions(requestedName, plan.members) : /* @__PURE__ */ new Map());
    setDetailLoading(false);
  }
  function closeCard() {
    detailRequest.current += 1;
    setDetailLoading(false);
    setEditingName("");
    setCreating(false);
  }
  function validateForm() {
    if (creating) {
      const name2 = editingName.trim();
      if (!NAME_RE.test(name2)) return "\u903B\u8F91\u6A21\u578B\u540D\u9700\u4EE5\u5C0F\u5199\u5B57\u6BCD\u5F00\u5934,\u53EA\u80FD\u542B\u5C0F\u5199\u5B57\u6BCD/\u6570\u5B57/\u70B9/\u77ED\u6A2A\u7EBF/\u5355\u4E0B\u5212\u7EBF";
      if (groups.some((g) => g.model === name2)) return "\u5DF2\u6709\u903B\u8F91\u6A21\u578B\u4F7F\u7528\u4E86\u8FD9\u4E2A\u540D\u5B57\u3002";
    }
    if (!STRATEGY_KEYS.includes(formStrategy)) return "\u8C03\u5EA6\u7B56\u7565\u4E0D\u5408\u6CD5";
    const picked = formMembers.filter((m) => m.provider && m.model);
    if (!picked.length) return "\u81F3\u5C11\u8981\u9009\u4E00\u4E2A\u771F\u5B9E\u6A21\u578B";
    if (picked.length !== formMembers.length) return "\u6709\u672A\u9009\u5B8C\u7684\u8282\u70B9:\u5148\u9009\u4F9B\u5E94\u5546,\u518D\u9009\u6A21\u578B";
    const seen = new Set(picked.map((m) => `${m.provider}/${m.model}`));
    if (seen.size !== picked.length) return "\u6863\u94FE\u91CC\u6709\u91CD\u590D\u7684\u771F\u5B9E\u6A21\u578B";
    return null;
  }
  async function save() {
    const bad = validateForm();
    if (bad) {
      setError(bad);
      return;
    }
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const oldMembers = groups.find((g) => g.model === editingName.trim())?.members ?? [];
      const newMembers = formMembers.filter((m) => m.provider && m.model).map((m) => `${m.provider}/${m.model}`);
      const r = await rendererApi.writeLogicalModel({
        model_name: editingName.trim(),
        // 显示名:空串 = 后端清成 NULL(回退用 model_name)。这里总是带上表单值,
        // 因为表单是从 g.display_name 回填的,不会把用户没看过的列误清。
        display_name: formDisplayName.trim(),
        routing_strategy: formStrategy,
        // ⚠️ 数组顺序就是 priority:原样提交,不做任何排序
        members: newMembers
      });
      if (!r.ok) {
        setError(r.message || "\u4FDD\u5B58\u5931\u8D25");
        return;
      }
      setNotice(r.message ?? "\u5DF2\u4FDD\u5B58");
      closeCard();
      await load();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }
  async function removeModel(g) {
    const n2 = g.count ?? 0;
    const tail = n2 > 0 ? `(\u542B ${n2} \u6863)` : "";
    if (!window.confirm(`\u786E\u5B9A\u5220\u9664\u903B\u8F91\u6A21\u578B ${g.model}?${tail}`)) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const r = await rendererApi.removeLogicalModel(g.model);
      if (!r.ok) {
        setError(r.message || "\u5220\u9664\u5931\u8D25");
        return;
      }
      setNotice(r.message ?? "\u5DF2\u5220\u9664");
      if (editingName === g.model) closeCard();
      await load();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("section", { className: "section lm-section", children: [
    error ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("div", { className: "err", role: "alert", children: error }) : null,
    notice ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { className: "savedNotice", role: "status", children: notice }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("ul", { className: "rows", children: [
      groups.map((g) => {
        const vision = visionOf(g);
        return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("li", { className: "rowCard", children: [
          /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { className: "rowHead", children: [
            /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rowIdentity", children: [
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rowName", title: g.display_name ? `\u8C03\u7528\u4E32:${g.model}` : void 0, children: g.display_name || g.model }),
              g.display_name ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rowTag", children: g.model }) : null,
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rowTag", children: labelOf2(g.routing_strategy ?? "random") })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rowRuntime", children: vision ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
              "span",
              {
                className: "pill info",
                title: vision.all ? "\u6863\u94FE\u91CC\u6BCF\u4E00\u6863\u90FD\u662F\u89C6\u89C9\u6A21\u578B(\u5168\u90E8 supports_vision)" : "\u6863\u94FE\u91CC\u6709\u89C6\u89C9\u6A21\u578B(\u4EFB\u4E00\u6863 supports_vision),\u5E26\u56FE\u8BF7\u6C42\u4F18\u5148\u6295\u7ED9\u5B83",
                children: vision.all ? "\u5168\u89C6\u89C9" : "\u6709\u89C6\u89C9"
              }
            ) : null }),
            /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("span", { className: "rowActions", children: [
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
                "button",
                {
                  type: "button",
                  className: "rowBtn",
                  disabled: busy,
                  onClick: () => startEdit(g),
                  children: editingName === g.model && !creating ? "\u6536\u8D77" : "\u7F16\u8F91"
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
                "button",
                {
                  type: "button",
                  className: "rowBtn danger",
                  disabled: busy,
                  onClick: () => removeModel(g),
                  children: "\u5220\u9664"
                }
              )
            ] })
          ] }),
          editingName === g.model && !creating ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
            LogicalModelEditor,
            {
              creating: false,
              catalog,
              busy,
              name: editingName,
              displayName: formDisplayName,
              strategy: formStrategy,
              members: formMembers,
              detailLoading,
              tierPosition: formStrategy === "due-first" ? (m) => tierPositions.get(`${g.model}\0${m.provider}/${m.model}`) : void 0,
              coolingOf: (m) => {
                const deployment = g.deployments?.find((d) => d.provider === m.provider && d.model === m.model);
                const accounts = deployment?.accounts ?? [];
                const coolingAccounts = accounts.filter((a) => a.in_cooldown);
                if (!coolingAccounts.length) return void 0;
                const seconds = Math.max(...coolingAccounts.map((a) => a.cooldown_remaining_s ?? 0));
                const state = coolingAccounts.length === accounts.length ? "\u5168\u8D26\u53F7\u51B7\u5374" : "\u90E8\u5206\u8D26\u53F7\u51B7\u5374";
                return { text: `${state} ${fmtDuration(seconds)}`, title: coolingAccounts.map((a) => `${a.username}: ${fmtDuration(a.cooldown_remaining_s ?? 0)}`).join("\uFF1B") };
              },
              onChangeName: setEditingName,
              onChangeDisplayName: setFormDisplayName,
              onChangeStrategy: (s) => setFormStrategy(s),
              onChangeMembers: setFormMembers,
              onSave: () => void save(),
              onCancel: closeCard
            }
          ) : null
        ] }, g.model);
      }),
      creating ? /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("li", { className: "rowCard", children: [
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("div", { className: "rowHead", children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rowIdentity", children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { className: "rowName", children: "\u6DFB\u52A0\u903B\u8F91\u6A21\u578B" }) }) }),
        /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(
          LogicalModelEditor,
          {
            creating: true,
            catalog,
            busy,
            name: editingName,
            displayName: formDisplayName,
            strategy: formStrategy,
            members: formMembers,
            tierPosition: void 0,
            onChangeName: setEditingName,
            onChangeDisplayName: setFormDisplayName,
            onChangeStrategy: (s) => setFormStrategy(s),
            onChangeMembers: setFormMembers,
            onSave: () => void save(),
            onCancel: closeCard
          }
        )
      ] }) : null
    ] }),
    !creating ? /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("button", { type: "button", className: "addButton", disabled: busy, onClick: startCreate, children: "\uFF0B \u6DFB\u52A0\u903B\u8F91\u6A21\u578B" }) : null
  ] });
}
var LogicalModelsPage_default = LogicalModelsPage;

// panel-ui/pages/models/DeploymentsPage.tsx
var import_react4 = __toESM(require("react"), 1);
var import_jsx_runtime5 = require("react/jsx-runtime");
function msg2(e) {
  return e instanceof Error ? e.message : String(e);
}
function effortRawText(d) {
  const raw = d.supported_reasoning_efforts_raw;
  if (raw === null || raw === void 0) return "";
  return String(raw).trim();
}
function effortDisplayText(d) {
  return effortRawText(d) || "\u9ED8\u8BA4";
}
function effortSelectValue(d) {
  const raw = effortRawText(d);
  return raw ? EFFORT_RAW_PREFIX + raw : EFFORT_DEFAULT_VALUE;
}
var EFFORT_ACTIONS = [
  { id: "default", label: "\u9ED8\u8BA4" },
  { id: "upstream", label: "\u5C1D\u8BD5\u4ECE\u4E0A\u6E38\u83B7\u53D6" }
];
var EFFORT_DEFAULT_VALUE = "__effort_default__";
var EFFORT_UPSTREAM_VALUE = "__effort_upstream__";
var EFFORT_RAW_PREFIX = "__effort_raw__";
function anomalyOf(d) {
  if ((d.usable_endpoint_count ?? 0) === 0) {
    return `${d.provider} \u540D\u4E0B\u6CA1\u6709\u53EF\u7528\u5BC6\u94A5(\u7F3A\u914D\u7F6E),\u8BE5\u6A21\u578B\u6CA1\u6709\u53EF\u7528\u7684\u7AEF\u70B9\u3002`;
  }
  return "";
}
function fmtCooldown(d) {
  if (!d.in_cooldown || d.cooldown_remaining_s == null) return "\u2014";
  return fmtDuration(d.cooldown_remaining_s);
}
function fmtLatency(d) {
  const v = d.avg_ttft_ms;
  if (v === null || v === void 0 || !Number.isFinite(v)) return "\u2014";
  return `${fmtSecFromMs(v)} s`;
}
function fmtTps2(d) {
  const v = d.avg_tps;
  if (v === null || v === void 0 || !Number.isFinite(v)) return "\u2014";
  return fmtInt(v);
}
function hasTtft(d) {
  const v = d.avg_ttft_ms;
  return v !== null && v !== void 0 && Number.isFinite(v);
}
function hasTps(d) {
  const v = d.avg_tps;
  return v !== null && v !== void 0 && Number.isFinite(v);
}
function hasCache(d) {
  const v = d.cache_hit_rate;
  return v !== null && v !== void 0 && Number.isFinite(v);
}
function latencyTitle(d) {
  const parts = [];
  if (d.latency_day) parts.push(`${d.latency_day} \u8BB0\u5F55`);
  if (d.avg_ttft_ms != null) parts.push(`\u5E73\u5747 TTFT ${d.avg_ttft_ms} ms\uFF08\u73B0\u6709\u9996\u5757\u53E3\u5F84\uFF1B\u9996\u4E2A\u6B63\u6587\u589E\u91CF\u5747\u503C = first_content_ms\uFF09`);
  if (d.avg_tps != null) parts.push(`\u5E73\u5747 TPS ${d.avg_tps}`);
  if (d.cache_hit_rate != null) parts.push(`\u7F13\u5B58\u547D\u4E2D ${fmtPct(d.cache_hit_rate)}(cached \xF7 prompt)`);
  return parts.join(" \xB7 ");
}
function exposeTitle(d) {
  if (d.listed)
    return "\u5DF2\u7EB3\u5165:\u5916\u90E8\u80FD\u5728\u6A21\u578B\u5217\u8868\u91CC\u770B\u5230\u5E76\u76F4\u63A5\u4EE5 \u4F9B\u5E94\u5546/\u6A21\u578Bid \u8C03\u7528\u3002\u70B9\u300C\u672A\u7EB3\u5165\u300D\u628A\u5B83\u4ECE\u5217\u8868\u91CC\u79FB\u9664 \u2014\u2014 \u26A0\uFE0F \u79FB\u9664\u540E\u4ECD\u7136\u53EF\u4EE5\u76F4\u63A5\u8BF7\u6C42,\u4E5F\u53EF\u4EE5\u88AB\u903B\u8F91\u6A21\u578B\u5F15\u7528\u3002";
  return "\u672A\u7EB3\u5165:\u6A21\u578B\u5217\u8868\u91CC\u770B\u4E0D\u5230\u5B83\u3002\u26A0\uFE0F \u4F46\u5B83\u4ECD\u7136\u53EF\u4EE5\u88AB\u76F4\u63A5\u8BF7\u6C42\u3001\u4E5F\u53EF\u4EE5\u88AB\u903B\u8F91\u6A21\u578B\u5F15\u7528 \u2014\u2014 \u8FD9\u91CC\u53EA\u63A7\u5236\u300C\u662F\u5426\u7EB3\u5165\u300D\u3002";
}
var ALL_PROVIDERS = "__all_providers__";
function providerKey(d) {
  return (d.provider ?? "").trim();
}
function providerLabel(key) {
  return key || "\u672A\u5206\u7EC4";
}
function DeploymentsPage(_props) {
  const [deployments, setDeployments] = import_react4.default.useState([]);
  const [error, setError] = import_react4.default.useState("");
  const [notice, setNotice] = import_react4.default.useState("");
  const [directBusy, setDirectBusy] = import_react4.default.useState("");
  const [effortBusy, setEffortBusy] = import_react4.default.useState("");
  const [providerFilter, setProviderFilter] = import_react4.default.useState(ALL_PROVIDERS);
  async function load() {
    try {
      const dep = await rendererApi.getDeployments();
      setDeployments(dep.deployments);
      setError("");
    } catch (e) {
      setError(msg2(e));
    }
  }
  import_react4.default.useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 1e4);
    return () => window.clearInterval(timer);
  }, []);
  const exposedCount = deployments.reduce((n2, d) => n2 + (d.listed ? 1 : 0), 0);
  const sorted = import_react4.default.useMemo(
    () => [...deployments].sort((a, b) => {
      const dt = (b.total_tokens ?? 0) - (a.total_tokens ?? 0);
      if (dt !== 0) return dt;
      const dr = (b.requests ?? 0) - (a.requests ?? 0);
      if (dr !== 0) return dr;
      return a.model.localeCompare(b.model);
    }),
    [deployments]
  );
  const providerOptions = import_react4.default.useMemo(() => {
    const set = /* @__PURE__ */ new Set();
    for (const d of deployments) set.add(providerKey(d));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [deployments]);
  const visible = import_react4.default.useMemo(
    () => providerFilter === ALL_PROVIDERS ? sorted : sorted.filter((d) => providerKey(d) === providerFilter),
    [sorted, providerFilter]
  );
  import_react4.default.useEffect(() => {
    if (providerFilter !== ALL_PROVIDERS && !providerOptions.includes(providerFilter)) {
      setProviderFilter(ALL_PROVIDERS);
    }
  }, [providerFilter, providerOptions]);
  async function toggleDirect(d) {
    if (directBusy) return;
    setDirectBusy(d.deployment_id);
    setError("");
    setNotice("");
    try {
      const r = await rendererApi.setDeploymentExposure(d.deployment_id, "direct", !d.listed);
      if (!r.ok) {
        setError(r.message || "\u64CD\u4F5C\u5931\u8D25");
        return;
      }
      setNotice(r.message ?? (d.listed ? "\u5DF2\u4ECE\u6A21\u578B\u5217\u8868\u79FB\u9664" : "\u5DF2\u7EB3\u5165\u6A21\u578B\u5217\u8868"));
      await load();
    } catch (e) {
      setError(msg2(e));
    } finally {
      setDirectBusy("");
    }
  }
  async function saveConcurrency(d, raw) {
    const n2 = Number(raw);
    if (!Number.isFinite(n2) || n2 < 1) return;
    const capped = Math.min(1 << 20, Math.max(1, Math.trunc(n2)));
    if (capped === (d.concurrency ?? 1)) return;
    setDirectBusy(d.deployment_id);
    setError("");
    setNotice("");
    try {
      const r = await rendererApi.setDeploymentExposure(d.deployment_id, "direct", d.listed, capped);
      if (!r.ok) {
        setError(r.message || "\u64CD\u4F5C\u5931\u8D25");
        return;
      }
      setNotice(`\u5E76\u53D1\u4E0A\u9650\u5DF2\u6539\u4E3A ${capped}(${r.message ?? ""})`);
      setDeployments(
        (prev) => prev.map(
          (it) => it.deployment_id === d.deployment_id ? { ...it, concurrency: capped } : it
        )
      );
    } catch (e) {
      setError(msg2(e));
    } finally {
      setDirectBusy("");
    }
  }
  async function saveReasoning(d, actionValue) {
    if (effortBusy) return;
    let action = null;
    if (actionValue === EFFORT_DEFAULT_VALUE) action = "default";
    else if (actionValue === EFFORT_UPSTREAM_VALUE) action = "upstream";
    if (!action) return;
    if (action === "default" && !effortRawText(d)) return;
    setEffortBusy(d.deployment_id);
    setError("");
    setNotice("");
    try {
      const r = action === "upstream" ? await rendererApi.fetchDeploymentReasoning(d.deployment_id) : await rendererApi.setDeploymentReasoning(d.deployment_id, null, null);
      if (!r.ok) {
        setError(r.message || "\u64CD\u4F5C\u5931\u8D25");
        return;
      }
      setNotice(r.message ?? "\u601D\u8003\u5F3A\u5EA6\u5DF2\u4FDD\u5B58");
      await load();
    } catch (e) {
      setError(msg2(e));
    } finally {
      setEffortBusy("");
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("section", { className: "section dep-section", children: [
    error ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { className: "err", role: "alert", children: error }) : null,
    notice ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "savedNotice", role: "status", children: notice }) : null,
    deployments.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "hint na", children: "\u5C1A\u65E0\u771F\u5B9E\u6A21\u578B \u2014\u2014 \u5148\u5230\u300C\u517C\u5BB9\u4F9B\u5E94\u5546\u300D\u6216\u5BF9\u5E94\u6E20\u9053\u9875\u767B\u8BB0\u6A21\u578B\u3002 \u767B\u8BB0\u540E\u7AEF\u70B9\u81EA\u52A8\u6210\u7ACB(\u7AEF\u70B9 = \u771F\u5B9E\u6A21\u578B \xD7 \u8BE5\u4F9B\u5E94\u5546\u540D\u4E0B\u7684\u51ED\u636E\u884C)\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(import_jsx_runtime5.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "dep-toolbar", children: [
        /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("span", { className: "dep-summary", children: [
          deployments.length,
          " \u4E2A\u771F\u5B9E\u6A21\u578B",
          exposedCount > 0 ? ` \xB7 ${exposedCount} \u4E2A\u5DF2\u7EB3\u5165\u6A21\u578B\u5217\u8868` : "",
          providerFilter === ALL_PROVIDERS ? "" : ` \xB7 \u5F53\u524D\u7B5B\u51FA ${visible.length} \u4E2A`
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
          "label",
          {
            className: "depChipEdit",
            title: "\u6309\u4F9B\u5E94\u5546\u7B5B\u9009\u672C\u9875\u6A21\u578B(\u53EA\u5F71\u54CD\u663E\u793A,\u4E0D\u6539\u4EFB\u4F55\u6570\u636E)",
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "chipLabel", children: "\u4F9B\u5E94\u5546" }),
              /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
                "select",
                {
                  className: "chipSelect",
                  value: providerFilter,
                  onChange: (e) => setProviderFilter(e.currentTarget.value),
                  "aria-label": "\u6309\u4F9B\u5E94\u5546\u7B5B\u9009",
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("option", { value: ALL_PROVIDERS, children: "\u5168\u90E8" }),
                    providerOptions.map((p) => /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("option", { value: p, children: providerLabel(p) }, p))
                  ]
                }
              )
            ]
          }
        )
      ] }),
      visible.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { className: "hint na", children: "\u8BE5\u4F9B\u5E94\u5546\u4E0B\u6682\u65E0\u771F\u5B9E\u6A21\u578B \u2014\u2014 \u4E0B\u62C9\u5207\u56DE\u300C\u5168\u90E8\u300D\u53EF\u770B\u5168\u90E8\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { className: "dep-grid", children: visible.map((d) => /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "depCard", children: [
        /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { className: "depCardHead", children: [
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "depProvider", title: "\u4F9B\u5E94\u5546", children: d.provider || "\u672A\u5206\u7EC4" }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("code", { className: "depCode", title: `\u771F\u5B9E\u6A21\u578B:${d.deployment_id}`, children: d.model }),
          /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("label", { className: "depCheck", title: exposeTitle(d), children: [
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
              "input",
              {
                className: "checkInput",
                type: "checkbox",
                checked: d.listed,
                disabled: directBusy === d.deployment_id,
                onChange: () => void toggleDirect(d)
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { children: "\u7EB3\u5165\u6A21\u578B\u5217\u8868" })
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("div", { className: "depCardBody", children: /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("span", { className: "depChips", children: [
          anomalyOf(d) ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "pill alert", title: anomalyOf(d), children: "\u5F02\u5E38" }) : null,
          d.in_cooldown ? /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("span", { className: "pill bad", children: [
            "\u51B7\u5374 ",
            fmtCooldown(d)
          ] }) : null,
          d.supports_vision ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "pill info", children: "\u89C6\u89C9" }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("label", { className: "depChipEdit", children: [
            /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "chipLabel", children: "\u601D\u8003\u5F3A\u5EA6" }),
            /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
              "select",
              {
                className: "chipSelect",
                value: effortSelectValue(d),
                disabled: effortBusy === d.deployment_id,
                onChange: (e) => void saveReasoning(d, e.currentTarget.value),
                children: [
                  effortRawText(d) ? /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("option", { value: effortSelectValue(d), hidden: true, children: effortDisplayText(d) }) : null,
                  EFFORT_ACTIONS.map((p) => /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("option", { value: p.id === "default" ? EFFORT_DEFAULT_VALUE : EFFORT_UPSTREAM_VALUE, children: p.label }, p.id))
                ]
              }
            )
          ] }),
          hasTtft(d) ? /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("span", { className: "pill metric", title: latencyTitle(d), children: [
            "TTFT ",
            fmtLatency(d)
          ] }) : null,
          hasTps(d) ? /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("span", { className: "pill metric", title: latencyTitle(d), children: [
            "TPS ",
            fmtTps2(d)
          ] }) : null,
          hasCache(d) ? /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("span", { className: "pill metric", title: latencyTitle(d), children: [
            "\u7F13\u5B58 ",
            fmtPct(d.cache_hit_rate)
          ] }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
            "label",
            {
              className: "depChipEdit",
              title: `\u6BCF\u51ED\u636E\u5E76\u53D1\u4E0A\u9650(\u540C\u4E00\u771F\u5B9E\u6A21\u578B N \u4E2A\u51ED\u636E = N \xD7 \u8BE5\u503C)\u3002\u6539\u5B8C\u56DE\u8F66/\u5931\u7126\u5373\u5B58,\u5F53\u524D ${d.concurrency ?? 1}`,
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { className: "chipLabel", children: "\u5E76\u53D1" }),
                /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
                  "input",
                  {
                    className: "chipNum",
                    type: "number",
                    min: 1,
                    max: 1048576,
                    step: 1,
                    defaultValue: d.concurrency ?? 1,
                    disabled: directBusy === d.deployment_id,
                    onChange: (e) => void saveConcurrency(d, e.currentTarget.value)
                  },
                  `${d.deployment_id}:${d.concurrency ?? 1}`
                )
              ]
            }
          )
        ] }) })
      ] }, d.deployment_id)) })
    ] })
  ] });
}
var DeploymentsPage_default = DeploymentsPage;

// panel-ui/pages/models/ChannelsPage.tsx
var import_react10 = __toESM(require("react"), 1);

// panel-ui/pages/models/channel-card-error-label.ts
function shortChannelErrorLabel(error) {
  const text = String(error ?? "").trim();
  if (text === "") return "\u8BFB\u53D6\u5931\u8D25";
  if (/(401|403|鉴权失败|凭据可能已过期|refresh ?token|自动续期失败|重新授权)/i.test(text)) {
    return "\u767B\u5F55\u5931\u6548";
  }
  if (/(超时|timeout|abort)/i.test(text)) return "\u8D85\u65F6";
  if (/(未加载|钩子|not.*function)/i.test(text)) return "\u672A\u52A0\u8F7D";
  const body = text.replace(/^[^:：]*[:：]\s*/, "");
  const head = body.slice(0, 8);
  return head.length > 0 ? head : "\u8BFB\u53D6\u5931\u8D25";
}
function channelBalanceTextOf(account) {
  if (account.frozenLogin) return "-";
  if (account.error !== null && account.left === null) {
    return shortChannelErrorLabel(account.error);
  }
  if (account.left === null) return "-";
  return Math.round(account.left).toLocaleString("en-US");
}

// panel/checkin-chip-format.ts
function n(value) {
  if (value === null || value === void 0) return "\u2014";
  return Math.round(value).toLocaleString("en-US");
}
function formatCheckinCredit(c) {
  if (!(typeof c.dailyCredit === "number" && c.dailyCredit > 0)) return "";
  const perAccount = c.countExact && c.accounts > 1 && c.perAccountCredit != null && c.perAccountCredit > 0;
  if (perAccount) {
    return ` \xB7 \u4ECA\u65E5 ${n(c.perAccountCredit)}\xD7${c.accounts}`;
  }
  return ` \xB7 \u4ECA\u65E5 ${n(c.dailyCredit)}`;
}
function checkinChipText(c) {
  const points = formatCheckinCredit(c);
  return `${checkinSignedText(c)}${points}`;
}
function checkinDone(c) {
  return c.checkedIn !== null && c.checkedIn > 0;
}
function checkinSignedText(c) {
  if (c.checkedIn === null) return "\u7B7E\u5230\u672A\u77E5";
  const word = checkinDone(c) ? "\u5DF2\u7B7E" : "\u672A\u7B7E";
  if (c.countExact && c.accounts > 1) return `${c.checkedIn}/${c.accounts} ${word}`;
  return word;
}

// panel-ui/pages/models/ChannelPage.tsx
var import_react8 = __toESM(require("react"), 1);

// panel-ui/components/ModelTable.tsx
var import_jsx_runtime6 = require("react/jsx-runtime");
function ph(v) {
  return v == null ? "" : String(v);
}
function ModelTable({
  rows,
  showRate = true,
  disabled = false,
  emptyText = "\u672A\u67E5\u5230\u6A21\u578B\u76EE\u5F55(\u70B9\u300C\u5237\u65B0\u300D\u4ECE\u4E0A\u6E38\u62C9\u4E00\u6B21)",
  onEdit,
  onCommit,
  plainColumns = false,
  toolbar,
  actions
}) {
  function editOnChange(e) {
    onEdit(e);
  }
  function commitOnBlur(e) {
    if (onCommit !== void 0) onCommit(e);
  }
  if (rows.length === 0) {
    return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "models-block", children: [
      toolbar ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("div", { className: "models-toolbar", children: toolbar }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("p", { className: "empty", children: emptyText })
    ] });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "models-block", children: [
    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { className: "models-toolbar", children: [
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("div", { className: "models-toolbar-left", children: toolbar }),
      actions ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("div", { className: "models-toolbar-right", children: actions }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("table", { className: "models-table", children: [
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("tr", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("th", { className: "models-col-enable", children: "\u542F\u7528" }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("th", { children: "\u6A21\u578B" }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("th", { children: "\u540D\u79F0" }),
        showRate ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("th", { children: "\u500D\u7387" }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("th", { children: "\u4E0A\u4E0B\u6587\u7A97\u53E3" }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("th", { children: "\u6700\u5927\u8F93\u51FA" }),
        /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("th", { children: "\u89C6\u89C9" })
      ] }) }),
      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("tbody", { children: rows.map((row, i) => {
        const locked = disabled || !row.exposed;
        const cls = [
          row.exposed ? "on" : "",
          row.available === false ? "off" : "",
          row.callable === false ? "nocall" : ""
        ].filter(Boolean).join(" ");
        return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("tr", { className: cls, children: [
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
            "input",
            {
              type: "checkbox",
              "aria-label": `\u542F\u7528:${row.id}`,
              checked: row.exposed,
              disabled: disabled || row.available === false && !row.exposed,
              onChange: (ev) => {
                const e = { id: row.id, field: "exposed", value: ev.target.checked };
                editOnChange(e);
                commitOnBlur(e);
              }
            }
          ) }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("td", { children: [
            /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("code", { title: row.fullId || row.id, children: row.id }),
            row.callable === false ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "tag-warn", title: "\u4E0A\u6E38\u76EE\u5F55\u5217\u4E86\u5B83,\u4F46\u4E0D\u5728 chat \u7AEF\u70B9\u8BA4\u7684\u540D\u5355\u91CC,\u53EF\u80FD\u8C03\u4E0D\u901A", children: "\u53EF\u80FD\u4E0D\u53EF\u7528" }) : null
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("td", { children: plainColumns ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "plain-cell", children: row.name || "\u2014" }) : /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
            "input",
            {
              className: "input name",
              type: "text",
              value: row.name,
              placeholder: row.id,
              disabled: locked,
              onChange: (ev) => editOnChange({ id: row.id, field: "name", value: ev.target.value }),
              onBlur: () => commitOnBlur({ id: row.id, field: "name", value: row.name }),
              onKeyDown: (ev) => {
                if (ev.key === "Enter") ev.currentTarget.blur();
              }
            }
          ) }),
          showRate ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("td", { className: "rate-cell", children: row.rate != null ? /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("span", { className: "mono", children: [
            "x",
            row.rate
          ] }) : /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "na", children: "\u2014" }) }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("td", { children: plainColumns ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "plain-cell", children: ph(row.defaultContext) || "\u2014" }) : /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
            "input",
            {
              className: "input num",
              type: "number",
              min: 0,
              value: row.context,
              placeholder: ph(row.defaultContext) || "\u2014",
              disabled: locked,
              onChange: (ev) => editOnChange({ id: row.id, field: "context", value: ev.target.value }),
              onBlur: () => commitOnBlur({ id: row.id, field: "context", value: row.context }),
              onKeyDown: (ev) => {
                if (ev.key === "Enter") ev.currentTarget.blur();
              }
            }
          ) }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("td", { children: plainColumns ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "plain-cell", children: ph(row.defaultOutput) || "\u2014" }) : /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
            "input",
            {
              className: "input num",
              type: "number",
              min: 0,
              value: row.output,
              placeholder: ph(row.defaultOutput) || "\u2014",
              disabled: locked,
              onChange: (ev) => editOnChange({ id: row.id, field: "output", value: ev.target.value }),
              onBlur: () => commitOnBlur({ id: row.id, field: "output", value: row.output }),
              onKeyDown: (ev) => {
                if (ev.key === "Enter") ev.currentTarget.blur();
              }
            }
          ) }),
          /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("td", { children: /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("span", { className: "vision-cell", children: [
            /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
              "input",
              {
                type: "checkbox",
                "aria-label": `\u89C6\u89C9:${row.id}`,
                checked: row.vision,
                disabled: locked || plainColumns,
                onChange: (ev) => {
                  const e = { id: row.id, field: "vision", value: ev.target.checked };
                  editOnChange(e);
                  commitOnBlur(e);
                }
              }
            ),
            row.visionUpstream ? /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { className: "dot", title: "\u4E0A\u6E38\u539F\u751F\u89C6\u89C9\u6A21\u578B", children: "\u25CF" }) : null
          ] }) })
        ] }, row.id ?? i);
      }) })
    ] })
  ] });
}
var ModelTable_default = ModelTable;

// panel-ui/components/AccountRows.tsx
var import_react5 = __toESM(require("react"), 1);
var import_jsx_runtime7 = require("react/jsx-runtime");
function AccountRows({
  accounts,
  emptyText = "\u6682\u65E0\u8D26\u53F7",
  footer = null
}) {
  if (accounts.length === 0) {
    return /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: "acct-cards", children: /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "chan-card", children: [
      /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("p", { className: "chan-empty", children: emptyText }),
      footer
    ] }) });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: "acct-cards", children: accounts.map((a) => {
    const rights = a.right == null ? [] : Array.isArray(a.right) ? a.right : [a.right];
    return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "chan-card acct-card", children: [
      /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "acct-row", children: [
        /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { className: "acct-row-left", children: [
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
            "span",
            {
              className: a.dot && a.dot !== "off" ? `dot ${a.dot}` : "dot off",
              "aria-hidden": "true"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "acct-name", children: a.label }),
          a.note ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: "chan-sub", children: a.note }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { className: "acct-row-right", children: rights.map((r, i) => /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(import_react5.default.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("span", { className: r.tone ? `chan-badge ${r.tone}` : "chan-badge", children: [
            r.key,
            " ",
            /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("b", { children: r.value })
          ] }),
          r.sub ? /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("span", { className: r.subPlain ? "chan-sub acct-inline" : "chan-badge", children: r.sub }) : null
        ] }, `${r.key}-${i}`)) })
      ] }),
      footer
    ] }, a.id);
  }) });
}

// panel-ui/components/PluginAccountAccess.tsx
var import_react6 = __toESM(require("react"), 1);

// panel-ui/components/plugin-login-view.ts
function pluginSessionUi(session, error) {
  const outer = error && error.trim() !== "" ? error.trim() : null;
  if (!session) {
    return {
      title: outer ?? "",
      detail: outer,
      needCode: false,
      canCallback: false,
      canCancel: false,
      hasUrl: false,
      urlHint: null,
      done: outer !== null
    };
  }
  const inner = session.error && session.error.trim() !== "" ? session.error.trim() : null;
  const detail = inner ?? outer;
  switch (session.state) {
    case "success":
      return {
        title: session.username ? `\u5DF2\u63A5\u5165\uFF1A${session.username}` : "\u5DF2\u63A5\u5165",
        detail,
        needCode: false,
        canCallback: false,
        canCancel: false,
        hasUrl: false,
        urlHint: null,
        done: true
      };
    case "failed":
      return {
        title: "\u63A5\u5165\u5931\u8D25",
        detail: detail ?? "\u63D2\u4EF6\u6CA1\u6709\u7ED9\u51FA\u539F\u56E0",
        needCode: false,
        canCallback: false,
        canCancel: false,
        hasUrl: false,
        urlHint: null,
        done: true
      };
    case "awaiting_code":
      return {
        title: "\u7B49\u5F85\u6388\u6743\u7801",
        detail: detail ?? session.instructions ?? null,
        needCode: true,
        canCallback: true,
        canCancel: true,
        hasUrl: session.url !== void 0,
        urlHint: session.url !== void 0 ? "\u8BF7\u5728\u6388\u6743\u9875\u5B8C\u6210\u6388\u6743\u540E\uFF0C\u70B9\u4E0B\u9762\u94FE\u63A5\uFF08\u82E5\u672A\u81EA\u52A8\u6253\u5F00\uFF09\uFF1A" : null,
        done: false
      };
    case "polling":
      return {
        title: "\u8FDB\u884C\u4E2D\u2026",
        detail: detail ?? session.instructions ?? null,
        needCode: false,
        canCallback: false,
        canCancel: true,
        hasUrl: session.url !== void 0,
        urlHint: session.url !== void 0 ? "\u82E5\u6D4F\u89C8\u5668\u6CA1\u6709\u81EA\u52A8\u5F39\u51FA\u6388\u6743\u9875\uFF0C\u8BF7\u70B9\u8FD9\u91CC\u6253\u5F00\u5E76\u5728\u9875\u9762\u91CC\u786E\u8BA4\u767B\u5F55\uFF1A" : null,
        done: false
      };
    case "awaiting_input":
    default:
      return {
        title: "\u8BF7\u586B\u5199\u767B\u5F55\u4FE1\u606F",
        detail: detail ?? session.instructions ?? null,
        needCode: false,
        canCallback: false,
        canCancel: true,
        hasUrl: session.url !== void 0,
        urlHint: session.url !== void 0 ? "\u8BF7\u70B9\u4E0B\u9762\u94FE\u63A5\u6253\u5F00\u6388\u6743\u9875\uFF1A" : null,
        done: false
      };
  }
}
function pluginLoginInputs(method, values) {
  const out = {};
  for (const p of method?.prompts ?? []) {
    out[p.key] = values[p.key] ?? "";
  }
  return out;
}
function pluginMethodLabel(method) {
  const kind = method.type === "api" ? "API Key" : "\u6D4F\u89C8\u5668\u6388\u6743";
  return `${method.label}\uFF08${kind}\uFF09`;
}

// panel-ui/components/PluginAccountAccess.tsx
var import_jsx_runtime8 = require("react/jsx-runtime");
function PluginAccountAccess({
  providerId,
  onChanged
}) {
  const [methods, setMethods] = import_react6.default.useState([]);
  const [loading, setLoading] = import_react6.default.useState(true);
  const [loadError, setLoadError] = import_react6.default.useState("");
  const [formIndex, setFormIndex] = import_react6.default.useState(null);
  const [values, setValues] = import_react6.default.useState({});
  const [session, setSession] = import_react6.default.useState(null);
  const [busy, setBusy] = import_react6.default.useState(false);
  const [error, setError] = import_react6.default.useState("");
  const [code, setCode] = import_react6.default.useState("");
  const loadMethods = import_react6.default.useCallback(async () => {
    setLoading(true);
    try {
      const r = await rendererApi.pluginMethods(providerId);
      if (r.ok) {
        setMethods(r.methods ?? []);
        setLoadError("");
      } else {
        setMethods([]);
        setLoadError(r.error ?? "\u8BFB\u4E0D\u5230\u63D2\u4EF6\u7684\u767B\u5F55\u65B9\u5F0F");
      }
    } catch (e) {
      setMethods([]);
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [providerId]);
  import_react6.default.useEffect(() => {
    void loadMethods();
  }, [loadMethods]);
  const refreshQuotaThenNotify = import_react6.default.useCallback(async () => {
    try {
      await rendererApi.syncChannelQuota(providerId, true);
    } catch {
    }
    onChanged?.();
  }, [providerId, onChanged]);
  const begin = import_react6.default.useCallback(
    async (method) => {
      setBusy(true);
      setError("");
      try {
        const r = await rendererApi.pluginLogin(
          providerId,
          method.index,
          pluginLoginInputs(method, values)
        );
        if (!r.ok) {
          setError(r.error ?? "\u53D1\u8D77\u767B\u5F55\u5931\u8D25");
          return;
        }
        setSession(r.session ?? null);
        setCode("");
        if (r.session?.state === "success") void refreshQuotaThenNotify();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [providerId, values, onChanged, refreshQuotaThenNotify]
  );
  const submitCode = import_react6.default.useCallback(async () => {
    if (!session) return;
    setBusy(true);
    setError("");
    try {
      const r = await rendererApi.pluginLoginCallback(session.sessionId, code);
      if (!r.ok) {
        setError(r.error ?? "\u63D0\u4EA4\u6388\u6743\u7801\u5931\u8D25");
        return;
      }
      setSession(r.session ?? null);
      if (r.session?.state === "success") void refreshQuotaThenNotify();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [session, code, onChanged, refreshQuotaThenNotify]);
  const cancel = import_react6.default.useCallback(async () => {
    if (!session) return;
    setBusy(true);
    try {
      await rendererApi.pluginLoginCancel(session.sessionId);
    } catch {
    } finally {
      setSession(null);
      setFormIndex(null);
      setValues({});
      setCode("");
      setBusy(false);
    }
  }, [session]);
  const ui = pluginSessionUi(session, error || loadError || null);
  const formMethod = methods.find((m) => m.index === formIndex);
  import_react6.default.useEffect(() => {
    const sessionId = session?.sessionId;
    const state = session?.state;
    if (!sessionId || state !== "polling") return;
    let stop = false;
    let failures = 0;
    const timer = setInterval(() => {
      void (async () => {
        if (stop) return;
        try {
          const r = await rendererApi.pluginLoginStatus(sessionId);
          if (stop) return;
          failures = 0;
          if (r.session && r.session.state !== "polling") {
            setSession(r.session);
            if (r.session.state === "success") void refreshQuotaThenNotify();
            return;
          }
          if (!r.session && !r.ok) {
            stop = true;
            setError(r.error ?? "\u767B\u5F55\u4F1A\u8BDD\u5DF2\u7ED3\u675F");
          }
        } catch (e) {
          failures += 1;
          if (failures >= 3) {
            stop = true;
            setError(e instanceof Error ? e.message : String(e));
          }
        }
      })();
    }, 2e3);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [session?.sessionId, session?.state, onChanged, refreshQuotaThenNotify]);
  const openedSessionId = import_react6.default.useRef(null);
  import_react6.default.useEffect(() => {
    const s = session;
    if (!s || !s.url || s.opened === true) return;
    if (s.state !== "polling" && s.state !== "awaiting_code") return;
    if (openedSessionId.current === s.sessionId) return;
    openedSessionId.current = s.sessionId;
    try {
      const target = new URL(s.url);
      if (target.protocol === "http:" || target.protocol === "https:") {
        window.open(s.url, "_blank", "noopener,noreferrer");
      }
    } catch {
    }
  }, [session]);
  return /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("article", { className: "chan-card", children: [
    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("header", { className: "chan-head", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("h3", { children: "\u63A5\u5165\u8D26\u53F7" }) }),
    loading ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { className: "chan-empty", children: "\u8BFB\u53D6\u767B\u5F55\u65B9\u5F0F\u2026" }) : methods.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { className: "chan-empty", children: loadError || "\u8BE5\u63D2\u4EF6\u6CA1\u6709\u53EF\u7528\u7684\u767B\u5F55\u65B9\u5F0F" }) : /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)(import_jsx_runtime8.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("ul", { className: "rows", children: methods.map((m) => /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("li", { className: "rowCard", children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "rowHead", children: [
          /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "rowName", children: pluginMethodLabel(m) }),
          /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
            "button",
            {
              type: "button",
              className: "btn btn-sm",
              disabled: busy,
              onClick: () => {
                if (formIndex === m.index) {
                  setFormIndex(null);
                  setValues({});
                  return;
                }
                setFormIndex(m.index);
                setValues({});
                setSession(null);
                setError("");
              },
              children: formIndex === m.index ? "\u6536\u8D77" : "\u63A5\u5165"
            }
          )
        ] }),
        formIndex === m.index ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
          LoginForm,
          {
            method: m,
            values,
            busy,
            onChange: (key, v) => setValues((prev) => ({ ...prev, [key]: v })),
            onSubmit: () => void begin(m)
          }
        ) : null
      ] }, m.index)) }),
      session ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "rowCard", style: { marginTop: 10 }, children: [
        /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("div", { className: "rowHead", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "rowName", children: ui.title }) }),
        ui.detail ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { className: "chan-hint", children: ui.detail }) : null,
        ui.hasUrl && session.url ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("p", { className: "chan-hint", children: [
          ui.urlHint ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("strong", { children: [
            ui.urlHint,
            " "
          ] }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("a", { href: session.url, target: "_blank", rel: "noreferrer", children: "\u6253\u5F00\u6388\u6743\u9875\u9762" })
        ] }) : null,
        ui.needCode ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("label", { className: "rowHead", children: [
          /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "chipLabel", children: "\u6388\u6743\u7801" }),
          /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
            "input",
            {
              className: "input",
              value: code,
              onChange: (e) => setCode(e.target.value),
              placeholder: "\u6388\u6743\u5B8C\u6210\u540E\u628A\u7801\u7C98\u56DE\u6765"
            }
          )
        ] }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { className: "rowHead", children: [
          ui.canCallback ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
            "button",
            {
              type: "button",
              className: "btn btn-sm primary",
              disabled: busy,
              onClick: () => void submitCode(),
              children: busy ? "\u63D0\u4EA4\u4E2D\u2026" : "\u5DF2\u5B8C\u6210\u6388\u6743"
            }
          ) : null,
          ui.canCancel ? /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { type: "button", className: "btn btn-sm", disabled: busy, onClick: () => void cancel(), children: "\u53D6\u6D88" }) : null
        ] })
      ] }) : null
    ] })
  ] });
}
function LoginForm({
  method,
  values,
  busy,
  onChange,
  onSubmit
}) {
  return /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)(import_jsx_runtime8.Fragment, { children: [
    method.prompts.length > 0 ? method.prompts.map((p) => /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("label", { className: "rowHead", children: [
      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { className: "chipLabel", children: p.message }),
      p.type === "select" ? /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)(
        "select",
        {
          className: "chipSelect",
          value: values[p.key] ?? "",
          onChange: (e) => onChange(p.key, e.target.value),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("option", { value: "", children: "\u2014 \u8BF7\u9009\u62E9 \u2014" }),
            (p.options ?? []).map((o) => /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("option", { value: o, children: o }, o))
          ]
        }
      ) : /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
        "input",
        {
          className: "input",
          type: p.type === "password" ? "password" : "text",
          value: values[p.key] ?? "",
          placeholder: p.placeholder ?? method.placeholder ?? "",
          onChange: (e) => onChange(p.key, e.target.value)
        }
      )
    ] }, p.key)) : /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { className: "chan-hint", children: "\u8BE5\u65B9\u5F0F\u4E0D\u9700\u8981\u586B\u5199\u4FE1\u606F\uFF0C\u76F4\u63A5\u767B\u5F55\u3002" }),
    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("div", { className: "rowHead", children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("button", { type: "button", className: "btn btn-sm primary", disabled: busy, onClick: onSubmit, children: busy ? "\u767B\u5F55\u4E2D\u2026" : "\u786E\u8BA4\u767B\u5F55" }) })
  ] });
}

// panel-ui/components/ProviderRetryCooldown.tsx
var import_react7 = __toESM(require("react"), 1);
var import_jsx_runtime9 = require("react/jsx-runtime");
var MAX_MESSAGE_REGEX_LENGTH = 512;
var KIND_OPTIONS = [
  "rate_limit",
  "auth",
  "upstream",
  "bad_request",
  "timeout",
  "connection",
  "quota_exhausted"
];
function isUnconditionalRuleJson(rule) {
  if (rule === null || typeof rule !== "object" || Array.isArray(rule)) return false;
  const match = rule["match"];
  if (match === null || typeof match !== "object" || Array.isArray(match)) return false;
  return Object.keys(match).length === 0;
}
function blankRule() {
  return {
    kind: "",
    status: "",
    code: "",
    message: "",
    retry: "",
    cooldown: "",
    cooldownSeconds: "",
    cooldownMinutes: "",
    cooldownTime: "",
    cooldownFromMessage: false,
    refreshCredential: ""
  };
}
function parseHHMM(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (m === null) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}
function padHHMM(minuteOfDay) {
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, "0");
  const mm = String(minuteOfDay % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}
function parseTimepointCooldown(value) {
  const text = value.trim();
  if (text === "") return null;
  const prefixed = /^(beijing|utc)\s+(.+)$/i.exec(text);
  const tz = prefixed !== null && prefixed[1].toLowerCase() === "utc" ? "utc" : "beijing";
  const at = prefixed === null ? text : prefixed[2].trim();
  if (parseHHMM(at) === null) return null;
  return { tz, at };
}
function ruleFromJson(rule) {
  const d = blankRule();
  if (rule === null || typeof rule !== "object" || Array.isArray(rule)) return d;
  const match = rule["match"];
  const action = rule["action"];
  if (match !== null && typeof match === "object" && !Array.isArray(match)) {
    const m = match;
    if (typeof m["kind"] === "string") d.kind = m["kind"];
    if (typeof m["status"] === "number") d.status = String(m["status"]);
    if (typeof m["code"] === "string") d.code = m["code"];
    if (typeof m["message"] === "string") d.message = m["message"];
  }
  if (action !== null && typeof action === "object" && !Array.isArray(action)) {
    const a = action;
    if (a["retry"] === true) d.retry = "yes";
    else if (a["retry"] === false) d.retry = "no";
    const cd = a["cooldown"];
    if (typeof cd === "number") {
      if (cd > 0 && Number.isInteger(cd) && cd % 60 === 0) {
        d.cooldown = "minutes";
        d.cooldownMinutes = String(cd / 60);
      } else {
        d.cooldown = "seconds";
        d.cooldownSeconds = String(cd);
      }
    } else if (cd === "none" || cd === "short" || cd === "long") {
      d.cooldown = cd;
    } else if (typeof cd === "string") {
      const tp = parseTimepointCooldown(cd);
      if (tp !== null) {
        d.cooldown = tp.tz === "utc" ? "time-utc" : "time-beijing";
        d.cooldownTime = tp.at;
      }
    }
    d.cooldownFromMessage = a["cooldownFromMessage"] === true;
    if (a["refreshCredential"] === true) d.refreshCredential = "yes";
    else if (a["refreshCredential"] === false) d.refreshCredential = "no";
  }
  return d;
}
function ruleToJson(d) {
  const match = {};
  if (d.kind !== "") match.kind = d.kind;
  if (d.status.trim() !== "") match.status = Number(d.status.trim());
  if (d.code.trim() !== "") match.code = d.code.trim();
  if (d.message.trim() !== "") match.message = d.message.trim();
  const action = {};
  if (d.retry === "yes") action.retry = true;
  else if (d.retry === "no") action.retry = false;
  if (d.cooldown === "seconds") action.cooldown = Number(d.cooldownSeconds.trim());
  else if (d.cooldown === "minutes") {
    action.cooldown = Number(d.cooldownMinutes.trim()) * 60;
  } else if (d.cooldown === "time-utc" || d.cooldown === "time-beijing") {
    const minuteOfDay = parseHHMM(d.cooldownTime);
    action.cooldown = d.cooldown === "time-utc" ? `utc ${padHHMM(minuteOfDay)}` : padHHMM(minuteOfDay);
  } else if (d.cooldown !== "") action.cooldown = d.cooldown;
  if (d.cooldownFromMessage) action.cooldownFromMessage = true;
  if (d.refreshCredential === "yes") action.refreshCredential = true;
  else if (d.refreshCredential === "no") action.refreshCredential = false;
  return { match, action };
}
function ruleProblem(r) {
  if (r.kind === "" && r.status.trim() === "" && r.code.trim() === "" && r.message.trim() === "") {
    return "\u81F3\u5C11\u586B\u4E00\u4E2A\u5339\u914D\u6761\u4EF6(\u8981\u5339\u914D\u8BE5\u4F9B\u5E94\u5546\u7684\u4E00\u5207\u9519\u8BEF,\u624B\u5199 match:{} \u7684 JSON)";
  }
  if (r.status.trim() !== "" && !/^\d+$/.test(r.status.trim())) {
    return "\u72B6\u6001\u7801\u5FC5\u987B\u662F\u6574\u6570(\u5982 429),\u7559\u7A7A = \u4E0D\u9650";
  }
  if (r.message.trim() !== "") {
    if (r.message.length > MAX_MESSAGE_REGEX_LENGTH) {
      return `\u6D88\u606F\u6B63\u5219\u8D85\u8FC7 ${MAX_MESSAGE_REGEX_LENGTH} \u5B57\u7B26(\u5B9E\u9645 ${r.message.length})`;
    }
    try {
      void new RegExp(r.message.trim());
    } catch (e) {
      return `\u6D88\u606F\u6B63\u5219\u65E0\u6CD5\u7F16\u8BD1:${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (cooldownProblem(r) !== null) return cooldownProblem(r);
  return null;
}
function cooldownProblem(r) {
  if (r.cooldown === "seconds") {
    const n2 = Number(r.cooldownSeconds.trim());
    if (r.cooldownSeconds.trim() === "" || !Number.isInteger(n2) || n2 < 0) {
      return "\u6307\u5B9A\u65F6\u957F\uFF08\u79D2\uFF09\u5FC5\u987B\u662F\u975E\u8D1F\u6574\u6570";
    }
  }
  if (r.cooldown === "minutes") {
    const n2 = Number(r.cooldownMinutes.trim());
    if (r.cooldownMinutes.trim() === "" || !Number.isInteger(n2) || n2 < 1) {
      return "\u6307\u5B9A\u65F6\u957F\uFF08\u5206\u949F\uFF09\u5FC5\u987B\u662F \u22651 \u7684\u6574\u6570(\u8981 0 \u5C31\u7528\u79D2)";
    }
  }
  if ((r.cooldown === "time-utc" || r.cooldown === "time-beijing") && parseHHMM(r.cooldownTime) === null) {
    return "\u65F6\u523B\u5FC5\u987B\u662F HH:MM(00:00\u201323:59,\u5982 00:00 / 08:30)";
  }
  return null;
}
function parsePolicies(text) {
  const t = (text ?? "").trim();
  if (t === "") return [];
  try {
    const parsed = JSON.parse(t);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
function ProviderRetryCooldown(props) {
  const { provider } = props;
  const [loaded, setLoaded] = import_react7.default.useState(false);
  const [error, setError] = import_react7.default.useState("");
  const [saving, setSaving] = import_react7.default.useState(false);
  const [rules, setRules] = import_react7.default.useState([]);
  const [globalCooldownMin, setGlobalCooldownMin] = import_react7.default.useState("15");
  const baseRef = import_react7.default.useRef({ policies: [], entryIndex: null });
  const pendingRef = import_react7.default.useRef(null);
  const busyRef = import_react7.default.useRef(false);
  async function load() {
    try {
      const read = await rendererApi.getSettings();
      const policies = parsePolicies(read.values["retry.provider_policies"]);
      setGlobalCooldownMin((read.values["retry.logical_cooldown"] ?? "").trim() || "15");
      const entryIndex = policies.findIndex((e) => e["provider"] === provider);
      baseRef.current = { policies, entryIndex: entryIndex >= 0 ? entryIndex : null };
      const entryRules = entryIndex >= 0 ? policies[entryIndex]["rules"] : void 0;
      const list = Array.isArray(entryRules) ? entryRules : [];
      const normal = list.filter((r) => !isUnconditionalRuleJson(r));
      setRules(normal.map((r) => ruleFromJson(r)));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoaded(true);
    }
  }
  import_react7.default.useEffect(() => {
    void load();
  }, [provider]);
  async function flush() {
    if (busyRef.current) return;
    busyRef.current = true;
    setSaving(true);
    try {
      while (pendingRef.current !== null) {
        const next = pendingRef.current;
        pendingRef.current = null;
        const payload = {};
        if (next.policies !== void 0) payload["retry.provider_policies"] = next.policies;
        try {
          const r = await rendererApi.saveSettings(payload);
          if (!r.ok) {
            setError(r.message ?? "\u4FDD\u5B58\u5931\u8D25");
            await load();
            return;
          }
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
          await load();
          return;
        }
      }
      setError("");
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  }
  function writeRules(nextRules) {
    const base = baseRef.current;
    const jsonRules = nextRules.map(ruleToJson);
    let nextPolicies;
    if (base.entryIndex !== null) {
      nextPolicies = [...base.policies];
      nextPolicies[base.entryIndex] = { ...base.policies[base.entryIndex], rules: jsonRules };
    } else {
      nextPolicies = [...base.policies, { provider, rules: jsonRules }];
      baseRef.current = { ...base, policies: nextPolicies, entryIndex: nextPolicies.length - 1 };
    }
    baseRef.current = { ...baseRef.current, policies: nextPolicies };
    pendingRef.current = { ...pendingRef.current, policies: JSON.stringify(nextPolicies) };
    void flush();
  }
  function commitRules(nextRules) {
    setRules(nextRules);
    if (nextRules.some((r) => ruleProblem(r) !== null)) return;
    writeRules(nextRules);
  }
  function patchRule(i, patch) {
    setRules((rows) => rows.map((r, idx) => idx === i ? { ...r, ...patch } : r));
  }
  function commitRuleText(i) {
    if (rules[i] === void 0) return;
    commitRules(rules);
  }
  function onRuleKeyDown(ev) {
    if (ev.key !== "Enter") return;
    ev.target?.blur?.();
  }
  function commitPatch(i, patch) {
    commitRules(rules.map((r, idx) => idx === i ? { ...r, ...patch } : r));
  }
  function removeRule(i) {
    commitRules(rules.filter((_r, idx) => idx !== i));
  }
  function addRule() {
    setRules((rows) => [...rows, blankRule()]);
  }
  return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("article", { className: "chan-card", children: [
    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("header", { className: "chan-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("h3", { children: "\u91CD\u8BD5\u4E0E\u51B7\u5374" }),
      /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("span", { className: "pill", title: "\u8BE5\u4F9B\u5E94\u5546\u7684\u6D88\u606F\u7EA7\u89C4\u5219\u6761\u6570(\u6309\u5E8F\u9996\u4E2A\u547D\u4E2D\u751F\u6548)", children: [
        rules.length,
        " \u6761\u89C4\u5219"
      ] }),
      saving ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "hint", children: "\u4FDD\u5B58\u4E2D\u2026" }) : null
    ] }),
    error ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("p", { className: "chan-hint warn-line", role: "alert", children: error }) : null,
    !loaded ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("p", { className: "chan-hint", children: "\u52A0\u8F7D\u4E2D\u2026" }) : /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(import_jsx_runtime9.Fragment, { children: [
      rules.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("ul", { className: "rows", children: rules.map((r, i) => {
        const problem = ruleProblem(r);
        return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("li", { className: "rowCard ruleRowCard" + (problem ? " hasError" : ""), children: [
          /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ruleRowLine", children: [
            /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(
              "select",
              {
                className: "input selectInput ruleField ruleProvider",
                title: "\u9519\u8BEF\u65CF(kind),\u4E0E\u72B6\u6001\u7801/\u4E1A\u52A1\u7801/\u6D88\u606F\u540C\u65F6\u6EE1\u8DB3\u624D\u547D\u4E2D;\u4E0D\u9650 = \u4EFB\u4F55\u65CF",
                value: r.kind,
                onChange: (ev) => commitPatch(i, { kind: ev.target.value }),
                children: [
                  /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "", children: "\u65CF:\u4E0D\u9650" }),
                  KIND_OPTIONS.map((k) => /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: k, children: k }, k))
                ]
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
              "input",
              {
                type: "number",
                className: "input ruleField ruleNum",
                title: "HTTP \u72B6\u6001\u7801(\u5982 429 / 402);\u7559\u7A7A = \u4E0D\u9650",
                placeholder: "\u72B6\u6001\u7801",
                value: r.status,
                onChange: (ev) => patchRule(i, { status: ev.target.value }),
                onBlur: () => commitRuleText(i),
                onKeyDown: onRuleKeyDown
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
              "input",
              {
                type: "text",
                className: "input ruleField ruleExpiry",
                title: "\u4E0A\u6E38\u4E1A\u52A1\u7801(\u5982 11140 / 6004 / TM.00001050);\u7559\u7A7A = \u4E0D\u9650",
                placeholder: "\u4E1A\u52A1\u7801",
                value: r.code,
                onChange: (ev) => patchRule(i, { code: ev.target.value }),
                onBlur: () => commitRuleText(i),
                onKeyDown: onRuleKeyDown
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
              "input",
              {
                type: "text",
                className: "input ruleField ruleModel",
                title: "\u6D88\u606F\u6B63\u5219(\u5339\u914D\u9519\u8BEF detail + \u4E0A\u6E38\u539F\u6587,\u6362\u884C\u62FC\u63A5);\u7559\u7A7A = \u4E0D\u9650\u3002\u4F8B:\u5C06\u5728.*\u91CD\u7F6E",
                placeholder: "\u6D88\u606F\u6B63\u5219,\u5982 \u5C06\u5728.*\u91CD\u7F6E",
                value: r.message,
                onChange: (ev) => patchRule(i, { message: ev.target.value }),
                onBlur: () => commitRuleText(i),
                onKeyDown: onRuleKeyDown
              }
            )
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "ruleRowLine", children: [
            (() => {
              const retryShown = r.retry === "" ? "yes" : r.retry;
              const cdShown = r.cooldownFromMessage ? "from-message" : r.cooldown;
              return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(import_jsx_runtime9.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(
                  "select",
                  {
                    className: "input selectInput ruleField",
                    title: "\u662F\u5426\u91CD\u8BD5/\u6362\u6863\u3002\u65E7\u89C4\u5219\u6CA1\u5199 retry \u7684\u6309\u53EF\u91CD\u8BD5\u9519\u8BEF\u7801\u767D\u540D\u5355\u5224\u5B9A \u2014\u2014 \u6B64\u5904\u663E\u793A\u4E3A\u300C\u91CD\u8BD5\u300D;\u4E0D\u52A8\u5B83\u4FDD\u5B58\u65F6\u4E0D\u4F1A\u6539\u5199\u8BE5\u5B57\u6BB5",
                    value: retryShown,
                    onChange: (ev) => commitPatch(i, { retry: ev.target.value }),
                    children: [
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "yes", children: "\u91CD\u8BD5" }),
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "no", children: "\u4E0D\u91CD\u8BD5" })
                    ]
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)(
                  "select",
                  {
                    className: "input selectInput ruleField",
                    title: "\u9ED8\u8BA4 = \u4EA4\u5168\u5C40\u51B7\u5374;\u6307\u5B9A\u65F6\u957F(\u5206\u949F\u6309 \xD760 \u8F6C\u79D2\u5B58);\u6307\u5B9A\u65F6\u95F4 = \u51B7\u5230\u4E0B\u4E00\u4E2A\u8BE5\u65F6\u523B(\u4ECA\u5929\u5DF2\u8FC7\u5C31\u662F\u660E\u5929);\u4E0D\u51B7\u5374 = \u53EA\u8BB0\u8D26\u4E0D\u7194\u65AD;\u4ECE\u6D88\u606F\u4E2D\u8BFB\u53D6 = \u89E3\u6790\u9519\u8BEF\u6587\u6848\u91CC\u7684\u91CD\u7F6E\u65F6\u523B(\u5F15\u64CE\u91CC\u4F18\u5148\u7EA7\u6700\u9AD8)",
                    value: cdShown,
                    onChange: (ev) => {
                      const v = ev.target.value;
                      if (v === "from-message") {
                        commitPatch(i, { cooldownFromMessage: true });
                      } else {
                        commitPatch(i, { cooldown: v, cooldownFromMessage: false });
                      }
                    },
                    children: [
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("option", { value: "", children: [
                        "\u9ED8\u8BA4\uFF08\u5168\u5C40",
                        globalCooldownMin,
                        "\u5206\u949F\uFF09"
                      ] }),
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "seconds", children: "\u6307\u5B9A\u65F6\u957F\uFF08\u79D2\uFF09" }),
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "minutes", children: "\u6307\u5B9A\u65F6\u957F\uFF08\u5206\u949F\uFF09" }),
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "time-utc", children: "\u6307\u5B9A\u65F6\u95F4\uFF08UTC\uFF09" }),
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "time-beijing", children: "\u6307\u5B9A\u65F6\u95F4\uFF08\u5317\u4EAC\uFF09" }),
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "none", children: "\u4E0D\u51B7\u5374\uFF08\u4E0D\u7194\u65AD\uFF09" }),
                      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "from-message", children: "\u4ECE\u6D88\u606F\u4E2D\u8BFB\u53D6" }),
                      r.cooldown === "short" ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "short", children: "\u77ED\u51B7\u5374\uFF08\u65E7\u6863\uFF09" }) : null,
                      r.cooldown === "long" ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("option", { value: "long", children: "\u957F\u51B7\u5374\uFF08\u65E7\u6863,\u5230\u65E5\u754C\uFF09" }) : null
                    ]
                  }
                ),
                !r.cooldownFromMessage && r.cooldown === "seconds" ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                  "input",
                  {
                    type: "number",
                    min: 0,
                    className: "input ruleField ruleNum",
                    title: "\u51B7\u5374\u79D2\u6570(429 \u7684\u91CD\u8BD5\u7B49\u5F85\u4E5F\u7528\u5B83)",
                    placeholder: "\u79D2",
                    value: r.cooldownSeconds,
                    onChange: (ev) => patchRule(i, { cooldownSeconds: ev.target.value }),
                    onBlur: () => commitRuleText(i),
                    onKeyDown: onRuleKeyDown
                  }
                ) : null,
                !r.cooldownFromMessage && r.cooldown === "minutes" ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                  "input",
                  {
                    type: "number",
                    min: 1,
                    className: "input ruleField ruleNum",
                    title: "\u51B7\u5374\u5206\u949F\u6570;\u4FDD\u5B58\u65F6 \xD760 \u8F6C\u79D2\u5B58(\u5F15\u64CE\u7684\u6570\u5B57\u8BED\u4E49\u662F\u79D2)",
                    placeholder: "\u5206\u949F",
                    value: r.cooldownMinutes,
                    onChange: (ev) => patchRule(i, { cooldownMinutes: ev.target.value }),
                    onBlur: () => commitRuleText(i),
                    onKeyDown: onRuleKeyDown
                  }
                ) : null,
                !r.cooldownFromMessage && (r.cooldown === "time-utc" || r.cooldown === "time-beijing") ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
                  "input",
                  {
                    type: "text",
                    className: "input ruleField ruleNum",
                    title: r.cooldown === "time-utc" ? "UTC \u65F6\u523B(HH:MM,24 \u5C0F\u65F6\u5236)\u3002\u8BED\u4E49\u662F\u300C\u51B7\u5230\u4E0B\u4E00\u4E2A\u8BE5 UTC \u65F6\u523B\u300D:\u4ECA\u5929\u5DF2\u8FC7\u5C31\u662F\u660E\u5929 \u2014\u2014 UTC \u91CD\u7F6E\u7684\u65E5\u754C\u989D\u5EA6(\u5982 openrouter)\u7528\u5B83;\u843D\u5E93\u6210 utc HH:MM" : "\u5317\u4EAC\u65F6\u523B(HH:MM,24 \u5C0F\u65F6\u5236)\u3002\u8BED\u4E49\u662F\u300C\u51B7\u5230\u4E0B\u4E00\u4E2A\u8BE5\u5317\u4EAC\u65F6\u523B\u300D:\u4ECA\u5929\u5DF2\u8FC7\u5C31\u662F\u660E\u5929 \u2014\u2014 \u5317\u4EAC\u91CD\u7F6E\u7684\u65E5\u754C\u989D\u5EA6\u7528\u5B83;\u843D\u5E93\u6210\u88F8 HH:MM",
                    placeholder: "00:00",
                    value: r.cooldownTime,
                    onChange: (ev) => patchRule(i, { cooldownTime: ev.target.value }),
                    onBlur: () => commitRuleText(i),
                    onKeyDown: onRuleKeyDown
                  }
                ) : null
              ] });
            })(),
            /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
              "button",
              {
                type: "button",
                className: "rowBtn danger ruleDel",
                title: "\u5220\u9664\u8FD9\u6761\u89C4\u5219",
                onClick: () => removeRule(i),
                children: "\u5220\u9664"
              }
            )
          ] }),
          problem ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("p", { className: "rule-err", children: problem }) : null
        ] }, i);
      }) }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { className: "rowHead", children: [
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("button", { type: "button", className: "btn btn-sm", onClick: addRule, children: "\uFF0B \u65B0\u589E\u89C4\u5219" }),
        /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { className: "chan-hint", children: "\u89C4\u5219\u6309\u987A\u5E8F\u9996\u4E2A\u547D\u4E2D\uFF1B\u5C01\u53F7\u7B49\u5185\u7F6E\u89C4\u5219\u4F18\u5148\u4E14\u4E0D\u53EF\u8986\u76D6\u3002" })
      ] })
    ] })
  ] });
}

// panel-ui/components/plugin-usage-view.ts
function usageBadgeOf(window2) {
  const key = window2.name.trim();
  const value = usageValueOf(window2);
  const reset = resetTextOf(window2.resetsAt);
  const used = window2.used;
  const tone = used === null ? void 0 : used >= 90 ? "bad" : used >= 60 ? "warn" : "ok";
  return {
    key,
    value,
    sub: reset,
    subPlain: true,
    tone
  };
}
function usageValueOf(window2) {
  if (window2.used !== null && Number.isFinite(window2.used)) {
    return `\u5DF2\u7528 ${Math.round(window2.used)}%`;
  }
  if (typeof window2.amount === "number" && Number.isFinite(window2.amount)) {
    const unit = window2.unit ? ` ${window2.unit}` : "";
    const limit = typeof window2.limit === "number" && Number.isFinite(window2.limit) ? `/${window2.limit}` : "";
    return `\u5DF2\u7528 ${window2.amount}${limit}${unit}`;
  }
  return "\u5DF2\u7528 \u2014";
}
function resetTextOf(resetsAt) {
  if (resetsAt === void 0 || resetsAt === null) return null;
  const d = typeof resetsAt === "number" ? new Date(resetsAt) : new Date(typeof resetsAt === "string" && resetsAt.trim() !== "" ? resetsAt : NaN);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n2) => String(n2).padStart(2, "0");
  const within24h = d.getTime() - Date.now() <= 24 * 3600 * 1e3 && d.getTime() >= Date.now();
  return within24h ? `\u91CD\u7F6E ${pad(d.getHours())}:${pad(d.getMinutes())}` : `\u91CD\u7F6E ${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function usageErrorText(result) {
  if (result.signIn === "expired") return result.error ?? "\u767B\u5F55\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u63A5\u5165\u8D26\u53F7";
  if (!result.ok) return result.error ?? "\u989D\u5EA6\u8BFB\u53D6\u5931\u8D25";
  if (result.error) return result.error;
  return null;
}

// panel-ui/pages/models/channel-account-rows.ts
var EXPIRY_PLACEHOLDER = "-";
function fmtExpiryMs(ms) {
  if (!ms) return EXPIRY_PLACEHOLDER;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return EXPIRY_PLACEHOLDER;
  return d.toLocaleString();
}
function fmtCreditsNumber(v) {
  if (v === null || v === void 0) return "\u2014";
  return Number(v).toLocaleString(void 0, { maximumFractionDigits: 2 });
}
function accountRowCreditsRight(credits) {
  if (credits === null || credits === void 0 || credits.not_applicable) return null;
  return {
    key: "\u5269\u4F59\u79EF\u5206",
    value: fmtCreditsNumber(credits.left),
    // 没到期时间也显式写 `最近到期 -`（用户 2026-12-21 定案）。
    sub: `\u6700\u8FD1\u5230\u671F ${fmtExpiryMs(credits.expires_at_ms)}`,
    tone: credits.left !== null && credits.left !== void 0 ? "ok" : "warn"
  };
}
function pickAccountRowRight(args) {
  const own = accountRowCreditsRight(args.credits);
  if (own !== null) return own;
  if (args.index !== 0) return null;
  return args.providerBadges[0] ?? null;
}

// panel-ui/pages/models/ChannelPage.tsx
var import_jsx_runtime10 = require("react/jsx-runtime");
function pluginKindOf(result) {
  return result !== null && result !== void 0 && result.ok === true ? "plugin" : "native";
}
function bare(id) {
  const i = id.indexOf("/");
  return i >= 0 ? id.slice(i + 1) : id;
}
function num(v) {
  const t = v.trim();
  if (!t) return null;
  const n2 = Number(t);
  return Number.isFinite(n2) && n2 > 0 ? Math.round(n2) : null;
}
function toDraft(models) {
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
    defaultOutput: m.default_output
  }));
}
function ChannelPage({ provider }) {
  const [page, setPage] = import_react8.default.useState(null);
  const [draft, setDraft] = import_react8.default.useState([]);
  const [error, setError] = import_react8.default.useState("");
  const [saving, setSaving] = import_react8.default.useState(false);
  const [catalogBusy, setCatalogBusy] = import_react8.default.useState(false);
  const [pluginKind, setPluginKind] = import_react8.default.useState(
    "unknown"
  );
  const isPlugin = pluginKind === "plugin";
  const [pluginUsage, setPluginUsage] = import_react8.default.useState(null);
  const [usageBusy, setUsageBusy] = import_react8.default.useState(false);
  const [actionMsg, setActionMsg] = import_react8.default.useState(null);
  async function load() {
    try {
      const p = await rendererApi.getProviderPage(provider);
      setPage(p);
      setDraft(toDraft(p.models));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  import_react8.default.useEffect(() => {
    let alive = true;
    void (async () => {
      await load();
      if (!alive) return;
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
  }, [provider]);
  const signedIn = page?.signed_in === true;
  const credits = page?.credits ?? null;
  const accountRows = import_react8.default.useMemo(() => {
    const list = page?.accounts ?? [];
    const pluginBadges = isPlugin ? (pluginUsage?.windows ?? []).map(usageBadgeOf) : [];
    return list.map((a, i) => ({
      id: a.label,
      label: a.label,
      note: a.region,
      dot: "ok",
      right: pickAccountRowRight({
        credits: a.credits ?? null,
        index: i,
        providerBadges: pluginBadges
      })
    }));
  }, [page, isPlugin, pluginUsage]);
  const usageError = import_react8.default.useMemo(
    () => pluginUsage ? usageErrorText(pluginUsage) : null,
    [pluginUsage]
  );
  const loadUsage = import_react8.default.useCallback(async () => {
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
  const runPluginAction = import_react8.default.useCallback(
    async (actionId) => {
      setActionMsg(null);
      try {
        const r = await rendererApi.pluginAction(provider, actionId);
        setActionMsg(r.ok ? r.message ?? "\u52A8\u4F5C\u5B8C\u6210" : r.error ?? "\u52A8\u4F5C\u5931\u8D25");
      } catch (e) {
        setActionMsg(e instanceof Error ? e.message : String(e));
      }
    },
    [provider]
  );
  const creditsError = import_react8.default.useMemo(() => {
    if (!page || page.accounts.length === 0) return "";
    const anyLeft = page.accounts.some((a) => {
      const c = a.credits;
      return c !== null && c !== void 0 && !c.not_applicable && c.left != null;
    });
    if (anyLeft) return "";
    return page.credits?.error ?? "";
  }, [page]);
  function applyEdit(e) {
    setDraft(
      (rows) => rows.map((row) => {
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
      })
    );
  }
  function withEdit(row, e) {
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
  async function commitEdit(e) {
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
        context_window: e.field === "context" ? num(row.context) : void 0,
        max_output: e.field === "output" ? num(row.output) : void 0,
        exposed: row.exposed
      });
      if (!r.ok) {
        setError(r.message ?? "\u4FDD\u5B58\u5931\u8D25");
        await load();
        return;
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await load();
    } finally {
      setSaving(false);
    }
  }
  async function refreshModels() {
    if (catalogBusy) return;
    setCatalogBusy(true);
    setError("");
    try {
      const r = await rendererApi.syncChannelCatalog(provider, true);
      await load();
      if (!r.ok) setError(r.message ?? "\u6A21\u578B\u76EE\u5F55\u5237\u65B0\u672A\u6210\u529F");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCatalogBusy(false);
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("section", { className: "chan-page", children: [
    error ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "chan-banner err", role: "alert", children: error }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
      AccountRows,
      {
        accounts: accountRows,
        emptyText: signedIn ? "\u6682\u65E0\u8D26\u53F7" : "\u672A\u63A5\u5165\u8D26\u53F7",
        footer: creditsError || usageError ? /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
          creditsError ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "chan-hint warn-line", children: creditsError }) : null,
          usageError ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "chan-hint warn-line", children: usageError }) : null
        ] }) : null
      }
    ),
    (isPlugin ? (pluginUsage?.actions ?? []).length > 0 : false) ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "rowHead", children: (pluginUsage?.actions ?? []).map((a) => /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
      "button",
      {
        type: "button",
        className: "btn btn-sm",
        title: a.confirm ?? void 0,
        onClick: () => void runPluginAction(a.id),
        children: a.label
      },
      a.id
    )) }) : null,
    actionMsg ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "chan-hint", children: actionMsg }) : null,
    !page ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { className: "chan-card", children: /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "chan-empty", children: "\u52A0\u8F7D\u4E2D\u2026" }) }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(import_jsx_runtime10.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("article", { className: "chan-card", children: [
        page.models.length === 0 ? isPlugin ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "chan-hint warn-line", children: "\u6A21\u578B\u76EE\u5F55\u4E3A\u7A7A \u2014\u2014 \u70B9\u300C\u4ECE\u63D2\u4EF6\u62C9\u6A21\u578B\u5217\u8868\u300D\u628A\u63D2\u4EF6\u7684\u6A21\u578B\u767B\u8BB0\u8FDB\u6765" }) : /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { className: "chan-hint warn-line", children: "\u6A21\u578B\u76EE\u5F55\u4E3A\u7A7A \u2014\u2014 \u5B50\u7EC4\u4EF6\u5DF2\u5173\u95ED/\u672A\u88C5\u8F7D,\u6A21\u578B\u5DF2\u5C4F\u853D\uFF1B\u6253\u5F00\u5B50\u7EC4\u4EF6\u5373\u6062\u590D" }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
          ModelTable_default,
          {
            rows: draft,
            disabled: saving,
            emptyText: page.message ?? "\u672A\u67E5\u5230\u6A21\u578B\u76EE\u5F55",
            onEdit: applyEdit,
            onCommit: (e) => void commitEdit(e),
            toolbar: /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("header", { className: "chan-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { children: "\u6A21\u578B\u76EE\u5F55" }),
              /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
                "button",
                {
                  type: "button",
                  className: "btn btn-sm",
                  disabled: catalogBusy,
                  onClick: () => void refreshModels(),
                  children: catalogBusy ? "\u5237\u65B0\u4E2D\u2026" : isPlugin ? "\u4ECE\u63D2\u4EF6\u62C9\u6A21\u578B\u5217\u8868" : "\u5237\u65B0\u6A21\u578B\u5217\u8868"
                }
              )
            ] })
          }
        )
      ] }),
      isPlugin ? /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(PluginAccountAccess, { providerId: provider, onChanged: () => void load() }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(ProviderRetryCooldown, { provider })
    ] })
  ] });
}

// panel-ui/pages/models/channel-card-visibility.ts
function isChannelCardVisible(card) {
  if (card === void 0) return false;
  if (card.enabled === false) return false;
  return card.accounts.length > 0;
}

// panel-ui/pages/models/channel-checkin-chips.ts
function checkinChipProvidersOf(cards, checkinById, loading) {
  return cards.filter((spec) => checkinById.get(spec.provider) !== void 0).filter((spec) => {
    const c = checkinById.get(spec.provider);
    if (c === void 0) return loading;
    return c.accounts > 0;
  }).map((spec) => spec.provider);
}

// panel-ui/pages/models/SenseNovaPage.tsx
var import_react9 = __toESM(require("react"), 1);

// panel/sensenova-pool.ts
function generalPoolOf(pools) {
  if (!pools) return null;
  for (const p of pools) {
    if (p && p.pool_type !== "dedicated") return p;
  }
  return null;
}
function numOrNull(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function generalPoolSummary(pools) {
  const p = generalPoolOf(pools);
  if (p === null) return null;
  const w5Remain = numOrNull(p.w5_remaining);
  const w7Remain = numOrNull(p.w7_remaining);
  const pick = pickBindingWindow(w5Remain, w7Remain);
  return {
    remaining: pick.remaining,
    limit: pick.window === "w5" ? numOrNull(p.w5_limit) : pick.window === "w7" ? numOrNull(p.w7_limit) : null,
    weekRemaining: w7Remain,
    weekLimit: numOrNull(p.w7_limit),
    w5ResetAt: numOrNull(p.w5_reset_at),
    w7ResetAt: numOrNull(p.w7_reset_at),
    bindingWindow: pick.window
  };
}
function pickBindingWindow(w5Remain, w7Remain) {
  if (w5Remain === null && w7Remain === null) return { window: null, remaining: null };
  if (w7Remain === null) return { window: "w5", remaining: w5Remain };
  if (w5Remain === null) return { window: "w7", remaining: w7Remain };
  return w5Remain <= w7Remain ? { window: "w5", remaining: w5Remain } : { window: "w7", remaining: w7Remain };
}

// panel-ui/pages/models/sensenova-account-rows.ts
var SENSENOVA_EXPIRY_PLACEHOLDER = "-";
function numText(value) {
  if (value === null || value === void 0) return "\u2014";
  return Math.round(value).toLocaleString("en-US");
}
function tsTime(value) {
  if (!value) return SENSENOVA_EXPIRY_PLACEHOLDER;
  const d = new Date(value * 1e3);
  const p = (x) => String(x).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}
function tsDate(value) {
  if (!value) return SENSENOVA_EXPIRY_PLACEHOLDER;
  const d = new Date(value * 1e3);
  const p = (x) => String(x).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function sensenovaExpiryText(resetAtSec, nowMs = Date.now()) {
  if (!resetAtSec || !Number.isFinite(resetAtSec)) {
    return SENSENOVA_EXPIRY_PLACEHOLDER;
  }
  const ms = resetAtSec * 1e3;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return SENSENOVA_EXPIRY_PLACEHOLDER;
  const p = (x) => String(x).padStart(2, "0");
  const within24h = ms - nowMs <= 24 * 3600 * 1e3 && ms >= nowMs;
  return within24h ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function sensenovaExpiryAt(pool) {
  if (pool === null) return null;
  if (pool.bindingWindow === "w5") return pool.w5ResetAt;
  if (pool.bindingWindow === "w7") return pool.w7ResetAt;
  return null;
}
function sensenovaAccountRights(pool, nowMs = Date.now()) {
  const rights = [];
  if (pool !== null && pool.remaining !== null) {
    rights.push({
      key: "5h\u53EF\u7528",
      value: numText(pool.remaining),
      sub: pool.w5ResetAt ? `\u91CD\u7F6E ${tsTime(pool.w5ResetAt)}` : null,
      subPlain: true,
      // 卡头那个「较小值」来自 5h 窗口时，这枚就是主数字 → 用 ok 色调强调它。
      tone: pool.bindingWindow === "w5" ? "ok" : "warn"
    });
  }
  if (pool !== null && pool.weekRemaining !== null) {
    rights.push({
      key: "\u5468\u53EF\u7528",
      value: numText(pool.weekRemaining),
      sub: pool.w7ResetAt ? `\u91CD\u7F6E ${tsDate(pool.w7ResetAt)}` : null,
      subPlain: true,
      tone: pool.bindingWindow === "w7" ? "ok" : "warn"
    });
  }
  if (rights.length === 0) {
    rights.push({ key: "\u5269\u4F59\u989D\u5EA6", value: numText(null) });
  }
  rights.push({
    key: "\u6700\u8FD1\u5230\u671F",
    value: sensenovaExpiryText(sensenovaExpiryAt(pool), nowMs)
  });
  return rights;
}

// panel-ui/pages/models/SenseNovaPage.tsx
var import_jsx_runtime11 = require("react/jsx-runtime");
function fmtDuration2(v) {
  if (v === null || v === void 0 || !Number.isFinite(Number(v))) return "\u2014";
  const s = Math.max(0, Math.floor(Number(v)));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s % 3600 / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}
function bare2(id) {
  const i = id.indexOf("/");
  return i >= 0 ? id.slice(i + 1) : id;
}
function numOf(v) {
  const t = (v ?? "").trim();
  if (!t) return null;
  const n2 = Number(t);
  return Number.isFinite(n2) && n2 > 0 ? Math.round(n2) : null;
}
function refreshNoteOf(refresh, elapsedSecText, busy, localResult) {
  if (busy) return `\u6B63\u5728\u5237\u65B0 \xB7 \u5DF2\u7528 ${elapsedSecText}s`;
  if (localResult !== null) {
    const verdict = localResult.ok ? "\u6210\u529F" : "\u5931\u8D25";
    const body = localResult.text === "" ? verdict : `${verdict}:${localResult.text}`;
    return `${body} \xB7 \u7528\u65F6 ${(localResult.elapsedMs / 1e3).toFixed(1)}s`;
  }
  return refresh?.result ?? "";
}
function SenseNovaPage() {
  const [status, setStatus] = import_react9.default.useState(null);
  const [catalog, setCatalog] = import_react9.default.useState([]);
  const [error, setError] = import_react9.default.useState("");
  const [refreshMsg, setRefreshMsg] = import_react9.default.useState("");
  const [refreshingLocal, setRefreshingLocal] = import_react9.default.useState(false);
  const [localResult, setLocalResult] = import_react9.default.useState(null);
  const [nowMs, setNowMs] = import_react9.default.useState(() => Date.now());
  const localStartMsRef = import_react9.default.useRef(null);
  const [draft, setDraft] = import_react9.default.useState({});
  const [saving, setSaving] = import_react9.default.useState(false);
  const dirtyRef = import_react9.default.useRef(false);
  function markDirty(v) {
    dirtyRef.current = v;
  }
  async function load() {
    try {
      const [s, m] = await Promise.all([rendererApi.getSensenovaStatus(), rendererApi.getSensenovaModels()]);
      setStatus(s);
      setCatalog(m);
      if (!dirtyRef.current) setDraft({});
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  const runningRef = import_react9.default.useRef(false);
  const fastRef = import_react9.default.useRef(null);
  const slowRef = import_react9.default.useRef(null);
  function stopFast() {
    if (fastRef.current !== null) {
      window.clearInterval(fastRef.current);
      fastRef.current = null;
    }
  }
  function startSlow() {
    if (slowRef.current === null) {
      slowRef.current = window.setInterval(() => void load(), 1e4);
    }
  }
  function startFast() {
    stopFast();
    if (slowRef.current !== null) {
      window.clearInterval(slowRef.current);
      slowRef.current = null;
    }
    fastRef.current = window.setInterval(() => {
      void load();
      if (runningRef.current) return;
      stopFast();
      startSlow();
    }, 2e3);
  }
  import_react9.default.useEffect(() => {
    runningRef.current = Boolean(status?.refresh?.running);
  }, [status]);
  import_react9.default.useEffect(() => {
    void (async () => {
      await load();
      startSlow();
    })();
    return () => {
      stopFast();
      if (slowRef.current !== null) {
        window.clearInterval(slowRef.current);
        slowRef.current = null;
      }
    };
  }, []);
  const refreshing = Boolean(status?.refresh?.running) || refreshingLocal;
  import_react9.default.useEffect(() => {
    const iv = window.setInterval(() => setNowMs(Date.now()), refreshing ? 200 : 2e4);
    return () => window.clearInterval(iv);
  }, [refreshing]);
  const accounts = status?.accounts ?? [];
  const refresh = status?.refresh ?? null;
  const elapsedMs = (() => {
    const started = refreshingLocal && localStartMsRef.current !== null && localStartMsRef.current !== void 0 ? localStartMsRef.current : refresh?.started_at_ms ?? refresh?.last_run_at_ms;
    if (!started) return 0;
    return Math.max(0, nowMs - started);
  })();
  const elapsedSecText = (elapsedMs / 1e3).toFixed(1);
  const refreshNote = refreshNoteOf(refresh, elapsedSecText, refreshing, localResult);
  const accountRows = import_react9.default.useMemo(() => {
    return accounts.map((acc) => {
      const pool = generalPoolSummary(acc.quota?.pools ?? null);
      const rights = sensenovaAccountRights(pool);
      const dot = acc.cooling ? "bad" : acc.has_key ? "ok" : "off";
      const flags = [];
      if (acc.key_hint) flags.push(`key ${acc.key_hint}`);
      if (!acc.has_key) flags.push("\u65E0\u5BC6\u94A5");
      if (!acc.has_password) flags.push("\u65E0\u5BC6\u7801");
      if (acc.cooling) flags.push(`\u51B7\u5374 ${fmtDuration2(acc.cooldown_remaining_s)}`);
      return {
        id: acc.account || acc.username,
        label: acc.account || acc.username,
        note: flags.join(" \xB7 "),
        dot,
        right: rights
      };
    });
  }, [accounts]);
  async function refreshCatalog(force = true) {
    if (refreshing) return;
    const startedMs = Date.now();
    setError("");
    setRefreshMsg("");
    setNowMs(startedMs);
    localStartMsRef.current = startedMs;
    setRefreshingLocal(true);
    try {
      const r = await rendererApi.sensenovaRefresh(force, { quota: false });
      setLocalResult({
        ok: r.ok,
        text: r.message ?? "",
        elapsedMs: Date.now() - startedMs
      });
      await load();
      if (!r.ok) setError(r.message ?? "\u5237\u65B0\u5931\u8D25");
      else setRefreshMsg(r.message ?? "\u5DF2\u5237\u65B0");
    } catch (e) {
      const msg4 = e instanceof Error ? e.message : String(e);
      setLocalResult({ ok: false, text: msg4, elapsedMs: Date.now() - startedMs });
      setError(msg4);
    } finally {
      setRefreshingLocal(false);
    }
    const s = await rendererApi.getSensenovaStatus().catch(() => null);
    if (s?.refresh?.running) startFast();
  }
  function rowsOf(models) {
    return models.map((m) => {
      const id = bare2(m.id);
      const d = draft[id] ?? {};
      return {
        id,
        fullId: m.id,
        name: typeof d.name === "string" ? d.name : m.name ?? id,
        context: typeof d.context === "string" ? d.context : m.context_window != null ? String(m.context_window) : "",
        output: typeof d.output === "string" ? d.output : m.max_output != null ? String(m.max_output) : "",
        vision: typeof d.vision === "boolean" ? d.vision : m.vision,
        exposed: typeof d.exposed === "boolean" ? d.exposed : m.registered,
        // ⚠️ 2026-10-23 修复:这里原来写 `m.available === false` —— 布尔被反转了。
        // ModelTable 用 `row.available === false` 来禁用 checkbox(L108)并加 "off" 类,
        // 反转后**所有可用模型**的行都 available=false → checkbox 全被禁用 →
        // 「sensenova页面不能配置模型」(不可用模型反而能勾选)。与 ChannelPage 对齐,
        // 且 null(未知可用性)不当禁用看。
        available: m.available ?? true,
        defaultContext: m.context_window,
        defaultOutput: m.max_output,
        visionUpstream: m.vision_upstream
      };
    });
  }
  const modelRows = rowsOf(catalog);
  function handleCatalogEdit(e) {
    setDraft((d) => ({ ...d, [e.id]: { ...d[e.id] ?? {}, [e.field]: e.value } }));
    markDirty(true);
  }
  function withEdit(row, e) {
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
  async function commitCatalogEdit(e) {
    const base = modelRows.find((r) => r.id === e.id);
    if (!base) return;
    const row = withEdit(base, e);
    setSaving(true);
    setError("");
    try {
      const r = await rendererApi.setChannelModel("sensenova", {
        id: row.fullId ?? `sensenova/${row.id}`,
        name: String(row.name ?? "").trim(),
        vision: Boolean(row.vision),
        // ⚠️ 只提交用户**刚改的那一格**:另一格传 `undefined`,后端保留库里原值。
        //    空输入框经 `numOf()` 得到 `null`,而 `null` 在后端是「明确不声明」= 清空 ——
        //    用户只是没填(或这一格没回填到值),保存一次就把已有的窗口/输出上限冲成 NULL。
        context_window: e.field === "context" ? numOf(row.context) : void 0,
        max_output: e.field === "output" ? numOf(row.output) : void 0,
        exposed: row.exposed
      });
      if (!r.ok) {
        setError(r.message ?? "\u4FDD\u5B58\u767B\u8BB0\u5931\u8D25");
        markDirty(false);
        await load();
        return;
      }
      markDirty(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      markDirty(false);
      await load();
    } finally {
      setSaving(false);
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("section", { className: "chan-page", children: [
    error ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("p", { className: "chan-banner err", role: "alert", children: error }) : null,
    refreshMsg ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("p", { className: "chan-banner ok", role: "status", children: refreshMsg }) : null,
    /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(AccountRows, { accounts: accountRows, emptyText: "\u6682\u65E0\u8D26\u53F7" }),
    /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("article", { className: "chan-card", children: /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(
      ModelTable_default,
      {
        rows: modelRows,
        showRate: false,
        disabled: saving,
        emptyText: "\u6682\u65E0\u6A21\u578B",
        onEdit: handleCatalogEdit,
        onCommit: (e) => void commitCatalogEdit(e),
        toolbar: /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("header", { className: "chan-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("h3", { children: "\u6A21\u578B\u76EE\u5F55" }),
          /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(
            "button",
            {
              type: "button",
              className: "btn btn-sm",
              disabled: refreshing,
              onClick: () => void refreshCatalog(true),
              children: refreshing ? "\u5237\u65B0\u4E2D\u2026" : "\u5237\u65B0\u6A21\u578B\u5217\u8868"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { className: `act-note${refreshing ? " busy" : ""}`, title: refreshNote, children: refreshNote })
        ] })
      }
    ) })
  ] });
}

// panel-ui/pages/models/ChannelsPage.tsx
var import_jsx_runtime12 = require("react/jsx-runtime");
var CARDS = [
  { provider: "trae", label: "Trae" },
  { provider: "workbuddy", label: "WorkBuddy" },
  { provider: "minimax", label: "MiniMax" },
  { provider: "sensenova", label: "SenseNova" },
  { provider: "codearts", label: "CodeArts" },
  // ⚠️ 2026-12-12:尾部追加 AStudio,沿用新渠道不打乱老渠道肌肉记忆的惯例。
  { provider: "astudio", label: "AStudio" }
];
var NATIVE_PROVIDER_IDS = new Set(CARDS.map((c) => c.provider));
function fmtExpiry(ms) {
  if (!ms) return "-";
  const d = new Date(ms);
  const pad = (n2) => String(n2).padStart(2, "0");
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  const hh = pad(d.getHours());
  const mi = pad(d.getMinutes());
  const within24h = ms - Date.now() <= 24 * 3600 * 1e3 && ms >= Date.now();
  return within24h ? `${hh}:${mi}` : `${mm}-${dd}`;
}
function checkinChip(c, loading = false) {
  if (!c) return { text: loading ? "\u2026" : "\u7B7E\u5230\u672A\u77E5", tone: "na" };
  if (!c.supported) return { text: "\u4E0D\u652F\u6301\u7B7E\u5230", tone: "na" };
  if (c.error) return { text: "\u7B7E\u5230\u67E5\u8BE2\u5931\u8D25", tone: "warn" };
  if (c.accounts === 0) return { text: "\u65E0\u8D26\u53F7", tone: "na" };
  if (c.checkedIn === null || c.pending === null) return { text: "\u7B7E\u5230\u672A\u77E5", tone: "na" };
  if (c.pending > 0) {
    if (c.countExact && c.accounts > 1) {
      const points = formatCheckinCredit(c);
      return { text: `${checkinSignedText(c)}${points}`, tone: "warn" };
    }
    if (c.checkedIn > 0) {
      return { text: checkinChipText(c), tone: "ok" };
    }
    return { text: `\u5F85\u7B7E ${c.pending}`, tone: "warn" };
  }
  return { text: checkinChipText(c), tone: "ok" };
}
function BalanceSummary({ card }) {
  if (!card || card.accounts.length === 0) {
    return /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "chx-balance none", children: "\u672A\u63A5\u5165\u8D26\u53F7" });
  }
  const collected = card.accounts.some((a) => a.left !== null || (a.error ?? null) !== null);
  return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("span", { className: "chx-balance", children: [
    card.accounts.map((a) => {
      const err = a.error ?? null;
      const frozenLogin = /登录已冻结/.test(err ?? "");
      return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(
        "span",
        {
          className: "chx-acct",
          title: err ? err : a.expiresAtMs ? `${card.provider === "sensenova" ? "5h \u7A97\u53E3\u91CD\u7F6E" : "\u5230\u671F"} ${new Date(a.expiresAtMs).toLocaleString()}${a.expiresEstimated ? "(\u4F30\u7B97)" : ""}` : void 0,
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("b", { children: a.label }),
            " ",
            (() => {
              const text = channelBalanceTextOf({ left: a.left, error: err, frozenLogin });
              const isError = !frozenLogin && err !== null && a.left === null;
              return isError ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "chx-error", children: text }) : a.left === null ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "chx-none", children: text }) : /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(import_jsx_runtime12.Fragment, { children: [
                text,
                /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("em", { className: "chx-expiry", children: fmtExpiry(a.expiresAtMs) })
              ] });
            })()
          ]
        },
        a.label
      );
    }),
    !collected && !card.quota_unavailable ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "chx-hint", children: "\u5C55\u5F00\u5237\u65B0\u540E\u663E\u793A" }) : null
  ] });
}
function SensenovaLoginToggle({
  checked,
  busy,
  onToggle
}) {
  return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(
    "label",
    {
      className: "signin-toggle",
      title: "\u6253\u5F00\uFF1A\u5141\u8BB8 SenseNova \u767B\u5F55/\u7EED\u671F\uFF08\u4F1A\u5411\u4E0A\u6E38\u53D1\u767B\u5F55\u8BF7\u6C42\uFF09\uFF1B\u5173\u95ED\uFF1A\u4FDD\u6301\u51BB\u7ED3\uFF0C\u4E0D\u53D1\u4EFB\u4F55\u767B\u5F55\u8BF7\u6C42",
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(
          "input",
          {
            type: "checkbox",
            checked: checked === true,
            disabled: busy || checked === null,
            onChange: (e) => onToggle(e.target.checked)
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { children: "\u662F\u5426\u767B\u5F55" })
      ]
    }
  );
}
function ChannelsPage() {
  const [ov, setOv] = import_react10.default.useState(null);
  const [checkin, setCheckin] = import_react10.default.useState(null);
  const [checkinLoading, setCheckinLoading] = import_react10.default.useState(true);
  const [openId, setOpenId] = import_react10.default.useState("");
  const [busy, setBusy] = import_react10.default.useState(false);
  const [refreshing, setRefreshing] = import_react10.default.useState(false);
  const [note, setNote] = import_react10.default.useState("");
  const [quotaTick, setQuotaTick] = import_react10.default.useState(0);
  const [loginEnabled, setLoginEnabled] = import_react10.default.useState(null);
  const [loginBusy, setLoginBusy] = import_react10.default.useState(false);
  const loadHead = import_react10.default.useCallback(async () => {
    try {
      setOv(await rendererApi.channelOverview());
    } catch {
    }
  }, []);
  const loadCheckin = import_react10.default.useCallback(async () => {
    setCheckinLoading(true);
    try {
      setCheckin(await rendererApi.checkinOverview());
    } catch {
    } finally {
      setCheckinLoading(false);
    }
  }, []);
  const loadLoginToggle = import_react10.default.useCallback(async () => {
    try {
      const s = await rendererApi.getSettings();
      setLoginEnabled(s.values["sensenova.login_enabled"] === "1");
    } catch {
    }
  }, []);
  import_react10.default.useEffect(() => {
    void loadHead();
    void loadCheckin();
    void loadLoginToggle();
    void refreshAllRef.current(false);
  }, [loadHead, loadCheckin, loadLoginToggle]);
  const refreshAll = import_react10.default.useCallback(async (force) => {
    if (refreshing) return;
    setRefreshing(true);
    setNote("");
    const failed = [];
    try {
      const calls = [
        rendererApi.syncAllQuota(force),
        rendererApi.sensenovaRefresh(force, { catalog: false })
      ];
      const labels = ["\u989D\u5EA6", "SenseNova \u79EF\u5206\u6C60"];
      const results = await Promise.allSettled(calls);
      results.forEach((r, i) => {
        if (r.status === "rejected") {
          failed.push(`${labels[i]}:${String(r.reason)}`);
          return;
        }
        const v = r.value;
        if (v !== null && !Array.isArray(v) && v.ok === false) {
          failed.push(`${labels[i]}:${v.message ?? "\u672A\u5237\u65B0"}`);
        }
      });
      if (failed.length > 0 && force) setNote(`\u90E8\u5206\u672A\u5237\u65B0 \u2014\u2014 ${failed.join(";")}`);
      await loadHead();
      setQuotaTick((n2) => n2 + 1);
    } finally {
      setRefreshing(false);
    }
  }, [loadHead, refreshing]);
  const refreshAllRef = import_react10.default.useRef(refreshAll);
  refreshAllRef.current = refreshAll;
  const claimAll = import_react10.default.useCallback(async () => {
    setBusy(true);
    setNote("");
    try {
      const r = await rendererApi.checkinAll(true);
      setNote(r.message);
      if (r.channels?.length) setCheckin({ channels: r.channels });
      await loadHead();
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [loadHead]);
  const toggle = import_react10.default.useCallback(
    (provider) => {
      const opening = openId !== provider;
      setOpenId((cur) => cur === provider ? "" : provider);
      void loadHead();
      if (opening) {
        void (async () => {
          try {
            await rendererApi.syncChannelQuota(provider, false);
          } catch {
          }
          await loadHead();
          setQuotaTick((n2) => n2 + 1);
        })();
      }
    },
    [loadHead, openId]
  );
  const toggleSensenovaLogin = import_react10.default.useCallback(
    async (next) => {
      setLoginBusy(true);
      setNote("");
      try {
        const r = await rendererApi.saveSettings({ "sensenova.login_enabled": next });
        if (!r.ok) {
          setNote(`SenseNova \u767B\u5F55\u5F00\u5173\u4FDD\u5B58\u5931\u8D25 \u2014\u2014 ${r.message ?? "\u672A\u77E5\u539F\u56E0"}`);
          return;
        }
        setLoginEnabled(next);
        await loadHead();
      } catch (e) {
        setNote(`SenseNova \u767B\u5F55\u5F00\u5173\u4FDD\u5B58\u5931\u8D25 \u2014\u2014 ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setLoginBusy(false);
      }
    },
    [loadHead]
  );
  const checkinById = import_react10.default.useMemo(
    () => new Map((checkin?.channels ?? []).map((c) => [c.provider, c])),
    [checkin]
  );
  const cardById = import_react10.default.useMemo(
    () => new Map((ov?.cards ?? []).map((c) => [c.provider, c])),
    [ov]
  );
  const visibleCards = import_react10.default.useMemo(
    () => ov === null ? [] : CARDS.filter((spec) => isChannelCardVisible(cardById.get(spec.provider))),
    [ov, cardById]
  );
  const pluginCards = import_react10.default.useMemo(() => {
    if (ov === null) return [];
    return (ov.cards ?? []).filter((c) => !NATIVE_PROVIDER_IDS.has(c.provider)).map((c) => ({ provider: c.provider, label: c.label }));
  }, [ov]);
  const allCards = import_react10.default.useMemo(
    () => [
      ...visibleCards.map((spec) => ({ provider: spec.provider, label: spec.label, plugin: false })),
      ...pluginCards.map((spec) => ({ provider: spec.provider, label: spec.label, plugin: true }))
    ],
    [visibleCards, pluginCards]
  );
  return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("section", { className: "channels-page", children: [
    /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { className: "channels-checkin", children: [
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { className: "channels-checkin-chips", children: checkinChipProvidersOf(allCards, checkinById, checkinLoading).map((provider) => {
        const status = checkinById.get(provider);
        const chip = checkinChip(status, checkinLoading);
        return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(
          "span",
          {
            className: `chx-chip is-${chip.tone}`,
            title: `${status?.label ?? provider} \u4ECA\u65E5\u7B7E\u5230`,
            children: [
              status?.label ?? provider,
              " ",
              chip.text
            ]
          },
          provider
        );
      }) }),
      /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { className: "channels-checkin-actions", children: [
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("button", { type: "button", className: "btn", disabled: refreshing, onClick: () => void refreshAll(true), children: refreshing ? "\u5237\u65B0\u4E2D\u2026" : "\u5168\u90E8\u5237\u65B0" }),
        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("button", { type: "button", className: "btn primary", disabled: busy, onClick: () => void claimAll(), children: busy ? "\u7B7E\u5230\u4E2D\u2026" : "\u5168\u90E8\u7B7E\u5230" })
      ] })
    ] }),
    note ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("p", { className: "chx-note", children: note }) : null,
    ov !== null && allCards.length === 0 ? (
      // 全部渠道都没凭据:如实说明「没有渠道」而不是摆一堆空卡。
      // 凭据由 Agent 写入数据库、渠道开关由 DSH 子组件行承载,两句话都是可执行的指引。
      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("p", { className: "chx-empty hint na", children: "\u8FD8\u6CA1\u6709\u4EFB\u4F55\u5F00\u542F\u7684\u6E20\u9053 \u2014\u2014 \u51ED\u636E\u7531 Agent \u76F4\u63A5\u5199\u5165\u6570\u636E\u5E93;\u6E20\u9053\u672C\u8EAB\u7531\u5BF9\u5E94\u7684 DSH \u5B50\u7EC4\u4EF6(\u63D2\u4EF6\u5217\u8868\u91CC\u7684\u300C\u6E20\u9053\u300D\u884C)\u5F00\u7740\u624D\u4F1A\u663E\u793A\u3002\u914D\u7F6E/\u5F00\u542F\u540E\u8FD9\u91CC\u4F1A\u81EA\u52A8\u51FA\u73B0\u3002" })
    ) : null,
    allCards.map((spec) => {
      const open = openId === spec.provider;
      const card = cardById.get(spec.provider);
      return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("article", { className: `chx-card${open ? " open" : ""}`, children: [
        /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("header", { className: "chx-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(
            "button",
            {
              type: "button",
              className: "chx-toggle",
              onClick: () => toggle(spec.provider),
              "aria-expanded": open,
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: `chx-caret${open ? " open" : ""}`, "aria-hidden": "true" }),
                /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("span", { className: "chx-name", children: spec.label })
              ]
            }
          ),
          spec.provider === "sensenova" ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(
            SensenovaLoginToggle,
            {
              checked: loginEnabled,
              busy: loginBusy,
              onToggle: (next) => void toggleSensenovaLogin(next)
            }
          ) : null,
          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(BalanceSummary, { card })
        ] }),
        open ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { className: "chx-body", children: spec.provider === "sensenova" ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(SenseNovaPage, {}, `sensenova:${quotaTick}`) : (
          // `key` 里带 `quotaTick`:点过「全部刷新」后重挂一次,
          // 让内嵌页重新读本地库(它读的是落库后的积分,不重读就还是旧数)。
          // 与其它渠道一样走 ChannelPage。
          // 2026-12-13 L1:插件渠道也走 ChannelPage(它自己判断要不要显示
          // 「接入账号」区),不为插件单开页面。
          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(ChannelPage, { provider: spec.provider }, `${spec.provider}:${quotaTick}`)
        ) }) : null
      ] }, spec.provider);
    })
  ] });
}

// panel-ui/pages/models/ProvidersPage.tsx
var import_react11 = __toESM(require("react"), 1);
var import_jsx_runtime13 = require("react/jsx-runtime");
var FormError = class extends Error {
};
function msg3(e) {
  return e instanceof Error ? e.message : String(e);
}
function bareModelId(providerId, modelId) {
  const prefix = `${providerId}/`;
  return modelId.startsWith(prefix) ? modelId.slice(prefix.length) : modelId;
}
function rowOf(pid, m) {
  return {
    id: bareModelId(pid, m.id),
    name: m.name,
    context_window: m.context_window,
    max_output: m.max_output,
    input: m.vision ? ["text", "image"] : ["text"]
  };
}
var CAPACITY_RE = /^(\d+(?:\.\d+)?)([km])?$/i;
function parseCapacity(text) {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return void 0;
  const match = CAPACITY_RE.exec(trimmed);
  if (!match) return Number.NaN;
  const suffix = match[2]?.toLowerCase();
  const scale = suffix === "m" ? 1e6 : suffix === "k" ? 1e3 : 1;
  const scaled = Number(match[1]) * scale;
  const rounded = Math.round(scaled);
  return Math.abs(scaled - rounded) < 1e-6 ? rounded : scaled;
}
function numOrNull2(v) {
  const parsed = parseCapacity(v);
  if (parsed === void 0 || Number.isNaN(parsed) || parsed <= 0) return null;
  return Math.round(parsed);
}
function blankForm() {
  return { id: "", base_url: "", protocol: "openai", apiKey: "", models: [] };
}
function ProvidersPage() {
  const [providers, setProviders] = import_react11.default.useState([]);
  const [error, setError] = import_react11.default.useState("");
  const [notice, setNotice] = import_react11.default.useState("");
  const [busy, setBusy] = import_react11.default.useState(false);
  const [openId, setOpenId] = import_react11.default.useState("");
  const [creating, setCreating] = import_react11.default.useState(false);
  const [overridden, setOverridden] = import_react11.default.useState({});
  const [invalidIds, setInvalidIds] = import_react11.default.useState({});
  const [createInvalid, setCreateInvalid] = import_react11.default.useState(false);
  const [form, setForm] = import_react11.default.useState(() => blankForm());
  const [rowOpen, setRowOpen] = import_react11.default.useState({});
  const [catalogOpen, setCatalogOpen] = import_react11.default.useState(true);
  const [ctxDraft, setCtxDraft] = import_react11.default.useState({});
  const [outDraft, setOutDraft] = import_react11.default.useState({});
  const [ctxTouched, setCtxTouched] = import_react11.default.useState({});
  const [outTouched, setOutTouched] = import_react11.default.useState({});
  const [inputChecked, setInputChecked] = import_react11.default.useState({});
  const [fetching, setFetching] = import_react11.default.useState(false);
  const [pickerOpen, setPickerOpen] = import_react11.default.useState(false);
  const [candidates, setCandidates] = import_react11.default.useState([]);
  const [picked, setPicked] = import_react11.default.useState(() => /* @__PURE__ */ new Set());
  const [pickQuery, setPickQuery] = import_react11.default.useState("");
  const [fetchedCatalog, setFetchedCatalog] = import_react11.default.useState([]);
  async function load() {
    try {
      const r = await rendererApi.getModelProviders();
      setProviders(r);
      setError("");
    } catch (e) {
      setError(msg3(e));
    }
  }
  import_react11.default.useEffect(() => {
    void load();
  }, []);
  function draftOf(p) {
    const byId = /* @__PURE__ */ new Map();
    for (const m of p.models) {
      const row = rowOf(p.id, m);
      byId.set(row.id, row);
    }
    return [...byId.values()];
  }
  function isOverridden(m) {
    return Boolean(
      m.name?.trim() || m.context_window != null || m.max_output != null || m.input && m.input.length > 0
    );
  }
  function seedRows(rows) {
    const open = {};
    const over = {};
    const ctx = {};
    const out = {};
    const inp = {};
    rows.forEach((m, i) => {
      open[i] = false;
      over[i] = isOverridden(m);
      ctx[i] = m.context_window != null ? String(m.context_window) : "";
      out[i] = m.max_output != null ? String(m.max_output) : "";
      const kinds = m.input ?? ["text"];
      inp[i] = { text: kinds.includes("text"), image: kinds.includes("image") };
    });
    setRowOpen(open);
    setOverridden(over);
    setCtxDraft(ctx);
    setOutDraft(out);
    setInputChecked(inp);
    setCtxTouched({});
    setOutTouched({});
  }
  function startEdit(p) {
    if (openId === p.id && !creating) {
      closeCard();
      return;
    }
    setCreating(false);
    setOpenId(p.id);
    const models = draftOf(p);
    setForm({
      id: p.id,
      base_url: p.base_url ?? "",
      protocol: p.protocol || "openai",
      // ⚠️ **不回显明文**:输入框留空 = 沿用库里那把,只凭绿点/红点看有没有配。
      apiKey: "",
      models
    });
    seedRows(models);
    setCatalogOpen(true);
    setError("");
    setNotice("");
  }
  function startCreate() {
    setCreating(true);
    setOpenId("");
    setForm(blankForm());
    seedRows([]);
    setCatalogOpen(true);
    setCreateInvalid(false);
    setError("");
    setNotice("");
  }
  function closeCard() {
    setOpenId("");
    setCreating(false);
  }
  function keyPlaceholder(p) {
    return p.accounts_with_key > 0 ? "\u5DF2\u914D\u7F6E\u2014\u2014\u8F93\u5165\u65B0\u503C\u53EF\u66FF\u6362" : "\u8F93\u5165 API \u5BC6\u94A5";
  }
  function patchModel(i, patch) {
    setForm((f) => ({ ...f, models: f.models.map((m, at) => at === i ? { ...m, ...patch } : m) }));
  }
  function addModel() {
    const i = form.models.length;
    setForm((f) => ({ ...f, models: [...f.models, { id: "" }] }));
    setRowOpen((v) => ({ ...v, [i]: true }));
    setOverridden((v) => ({ ...v, [i]: false }));
    setCtxDraft((v) => ({ ...v, [i]: "" }));
    setOutDraft((v) => ({ ...v, [i]: "" }));
    setInputChecked((v) => ({ ...v, [i]: { text: true, image: false } }));
  }
  function removeModel(i) {
    setForm((f) => ({ ...f, models: f.models.filter((_, at) => at !== i) }));
    const shift = (map) => {
      const next = {};
      Object.entries(map).forEach(([k, v]) => {
        const at = Number(k);
        if (at < i) next[at] = v;
        else if (at > i) next[at - 1] = v;
      });
      return next;
    };
    setRowOpen((v) => shift(v));
    setOverridden((v) => shift(v));
    setCtxDraft((v) => shift(v));
    setOutDraft((v) => shift(v));
    setCtxTouched((v) => shift(v));
    setOutTouched((v) => shift(v));
    setInputChecked((v) => shift(v));
  }
  function toggleRow(i) {
    setRowOpen((v) => ({ ...v, [i]: !v[i] }));
  }
  function toggleInput(i, kind, on) {
    setInputChecked((v) => {
      const cur = v[i] ?? { text: true, image: false };
      const next = { ...cur, [kind]: on };
      if (!next.text && !next.image) {
        if (kind === "image") next.image = true;
        else next.text = true;
      }
      return { ...v, [i]: next };
    });
  }
  const anyOverridden = Object.values(overridden).some(Boolean);
  function validateRows() {
    const seen = /* @__PURE__ */ new Set();
    form.models.forEach((m, i) => {
      const id = (m.id ?? "").trim();
      if (!id) return;
      if (seen.has(id)) throw new FormError(`\u6A21\u578B ID \u91CD\u590D:${id}`);
      seen.add(id);
      for (const [map, label] of [
        [ctxDraft, "\u4E0A\u4E0B\u6587\u7A97\u53E3"],
        [outDraft, "\u6700\u5927\u8F93\u51FA token \u6570"]
      ]) {
        if (Number.isNaN(parseCapacity(map[i] ?? ""))) {
          throw new FormError(`${label}\u5FC5\u987B\u662F\u6B63\u6570,\u4F8B\u5982 131072\u3001256K \u6216 1M\u3002`);
        }
      }
    });
  }
  function validateForm() {
    if (creating) {
      const id = form.id.trim();
      if (!id) throw new FormError("Provider ID \u5FC5\u586B\u3002");
      if (!/^[a-z][a-z0-9_-]*$/.test(id)) {
        throw new FormError(
          "Provider ID \u9700\u4EE5\u5C0F\u5199\u5B57\u6BCD\u5F00\u5934,\u53EA\u80FD\u542B\u5C0F\u5199\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u4E0B\u5212\u7EBF\u4E0E\u8FDE\u5B57\u7B26\u3002"
        );
      }
      if (providers.some((p) => p.id === id)) {
        throw new FormError("\u5DF2\u6709\u63D0\u4F9B\u5546\u4F7F\u7528\u4E86\u8FD9\u4E2A ID\u3002");
      }
    }
    const url = form.base_url.trim();
    if (url && !/^https?:\/\//i.test(url)) {
      throw new FormError("API \u5730\u5740\u5FC5\u987B\u662F http(s) \u5730\u5740\u3002");
    }
    validateRows();
  }
  async function saveCard() {
    const pid = form.id.trim();
    try {
      validateForm();
    } catch (e) {
      if (creating) setCreateInvalid(true);
      else if (pid) setInvalidIds((v) => ({ ...v, [pid]: true }));
      setError(msg3(e));
      return;
    }
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const proto = form.protocol.trim() || "openai";
      const keyText = form.apiKey.trim();
      const r = await rendererApi.upsertModelProvider(
        pid,
        form.base_url.trim(),
        proto,
        // `env_prefix` 在原页面上是**只读回显**,没有输入框 → 不提交(undefined
        // = 不改),后端保留原值 / 落 `ONE_<ID>` 默认。
        void 0,
        keyText === "" ? void 0 : [keyText]
      );
      if (!r.ok) throw new FormError(r.message ?? "\u4FDD\u5B58\u5931\u8D25");
      const exposure = [];
      form.models.forEach((m, i) => {
        const id = (m.id ?? "").trim();
        if (!id) return;
        const kinds = inputChecked[i] ?? { text: true, image: false };
        exposure.push({
          id: `${pid}/${id}`,
          ...m.name?.trim() ? { name: m.name.trim() } : {},
          vision: kinds.image,
          context_window: ctxTouched[i] ? numOrNull2(ctxDraft[i] ?? "") : void 0,
          max_output: outTouched[i] ? numOrNull2(outDraft[i] ?? "") : void 0
        });
      });
      const e2 = await rendererApi.setChannelModels(pid, exposure);
      if (!e2.ok) throw new FormError(e2.message ?? "\u8BBE\u7F6E\u6A21\u578B\u66B4\u9732\u5931\u8D25");
      let text = e2.message ?? r.message ?? "\u5DF2\u4FDD\u5B58";
      setNotice(text);
      if (creating) setCreateInvalid(false);
      if (pid) {
        setInvalidIds((v) => {
          const next = { ...v };
          delete next[pid];
          return next;
        });
      }
      closeCard();
      await load();
    } catch (e) {
      if (creating) setCreateInvalid(true);
      else if (pid) setInvalidIds((v) => ({ ...v, [pid]: true }));
      setError(msg3(e));
    } finally {
      setBusy(false);
    }
  }
  async function removeProvider(p) {
    if (!window.confirm(`\u786E\u5B9A\u5220\u9664\u4F9B\u5E94\u5546 ${p.id}?(\u5176\u767B\u8BB0\u7684\u771F\u5B9E\u6A21\u578B\u4E0E\u51ED\u636E\u4F1A\u4E00\u5E76\u79FB\u9664)`)) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const r = await rendererApi.removeModelProvider(p.id);
      if (!r.ok) {
        setError(r.message ?? "\u5220\u9664\u5931\u8D25");
        return;
      }
      setNotice(r.message ?? "\u5DF2\u5220\u9664");
      if (openId === p.id) closeCard();
      await load();
    } catch (e) {
      setError(msg3(e));
    } finally {
      setBusy(false);
    }
  }
  function fetchedIndex() {
    const pid = form.id.trim();
    return new Map(
      fetchedCatalog.map((m) => {
        const row = rowOf(pid, m);
        return [row.id, row];
      })
    );
  }
  function visibleCandidates() {
    const q = pickQuery.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((id) => id.toLowerCase().includes(q));
  }
  function allVisiblePicked() {
    const list = visibleCandidates();
    return list.length > 0 && list.every((id) => picked.has(id));
  }
  async function fetchModels() {
    if (!form.base_url.trim()) {
      setError("\u8BF7\u5148\u586B\u5199 API \u5730\u5740,\u518D\u83B7\u53D6\u3002");
      return;
    }
    setFetching(true);
    setError("");
    try {
      const pid = form.id.trim();
      const r = await rendererApi.fetchModels(pid, false, {
        baseUrl: form.base_url.trim(),
        protocol: form.protocol.trim() || "openai"
      });
      if (!r.ok) {
        setError(r.message ?? "\u8BE5\u63D0\u4F9B\u5546\u6CA1\u6709\u5217\u51FA\u4EFB\u4F55\u6A21\u578B,\u8BF7\u624B\u52A8\u6DFB\u52A0\u3002");
        await load();
        return;
      }
      const found = (r.models ?? []).map((m) => bareModelId(pid, m.id)).filter(Boolean);
      if (!found.length) {
        setError(r.message ?? "\u8BE5\u63D0\u4F9B\u5546\u6CA1\u6709\u5217\u51FA\u4EFB\u4F55\u6A21\u578B,\u8BF7\u624B\u52A8\u6DFB\u52A0\u3002");
        await load();
        return;
      }
      const fetched = r.models ?? [];
      setFetchedCatalog(fetched);
      const byId = new Map(
        fetched.map((m) => {
          const row = rowOf(pid, m);
          return [row.id, row];
        })
      );
      const nextCtx = { ...ctxDraft };
      const nextOut = { ...outDraft };
      const nextInp = { ...inputChecked };
      form.models.forEach((m, i) => {
        const entry = byId.get(m.id.trim());
        if (!entry) return;
        if (!(nextCtx[i] ?? "").trim() && entry.context_window != null) {
          nextCtx[i] = String(entry.context_window);
        }
        if (!(nextOut[i] ?? "").trim() && entry.max_output != null) {
          nextOut[i] = String(entry.max_output);
        }
        if (entry.input?.includes("image")) {
          const cur = nextInp[i] ?? { text: true, image: false };
          if (!cur.image) nextInp[i] = { ...cur, image: true };
        }
      });
      setCtxDraft(nextCtx);
      setOutDraft(nextOut);
      setInputChecked(nextInp);
      const known = new Set(form.models.map((m) => m.id.trim()).filter(Boolean));
      setCandidates(found);
      setPickQuery("");
      setPicked(/* @__PURE__ */ new Set());
      setPickerOpen(true);
    } catch (e) {
      setError(msg3(e));
    } finally {
      setFetching(false);
    }
  }
  function togglePick(id) {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  }
  function toggleAllVisible() {
    if (allVisiblePicked()) {
      setPicked(/* @__PURE__ */ new Set());
      return;
    }
    const next = new Set(picked);
    for (const id of visibleCandidates()) next.add(id);
    setPicked(next);
  }
  function closePicker() {
    setPickerOpen(false);
    setCandidates([]);
    setPicked(/* @__PURE__ */ new Set());
    setPickQuery("");
  }
  function adoptPicked() {
    const known = new Set(form.models.map((m) => m.id.trim()));
    const byId = fetchedIndex();
    const rows = [...form.models];
    const nextOpen = { ...rowOpen };
    const nextOver = { ...overridden };
    const nextCtx = { ...ctxDraft };
    const nextOut = { ...outDraft };
    const nextInp = { ...inputChecked };
    for (const id of picked) {
      if (known.has(id)) continue;
      known.add(id);
      rows.push({ id });
      const i = rows.length - 1;
      const entry = byId.get(id);
      nextOpen[i] = false;
      nextOver[i] = entry ? isOverridden(entry) : false;
      nextCtx[i] = entry?.context_window != null ? String(entry.context_window) : "";
      nextOut[i] = entry?.max_output != null ? String(entry.max_output) : "";
      const kinds = entry?.input?.length ? { text: entry.input.includes("text"), image: entry.input.includes("image") } : { text: true, image: false };
      if (!kinds.text && !kinds.image) kinds.text = true;
      nextInp[i] = kinds;
    }
    setForm((f) => ({ ...f, models: rows }));
    setRowOpen(nextOpen);
    setOverridden(nextOver);
    setCtxDraft(nextCtx);
    setOutDraft(nextOut);
    setInputChecked(nextInp);
    setCatalogOpen(true);
    closePicker();
  }
  function dotState(p) {
    if (invalidIds[p.id]) return "missing";
    return (p.base_url?.trim() ?? "") && p.accounts_with_key > 0 ? "ok" : "missing";
  }
  function dotTitle(p) {
    if (invalidIds[p.id]) return "\u4E0A\u6B21\u4FDD\u5B58\u6CA1\u901A\u8FC7\u6821\u9A8C,\u8BF7\u5C55\u5F00\u5361\u7247\u68C0\u67E5";
    const lacks = [];
    if (!(p.base_url?.trim() ?? "")) lacks.push("API \u5730\u5740");
    if (p.accounts_with_key === 0) lacks.push("API \u5BC6\u94A5");
    return lacks.length ? `\u8FD8\u7F3A:${lacks.join(" / ")}(\u53EF\u7A0D\u540E\u8865)` : "\u914D\u7F6E\u9F50\u6D3B";
  }
  function catalogSection() {
    const hasBase = form.base_url.trim().length > 0;
    return /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-catalogSection", children: [
      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("span", { className: "pv-catalogTitle", children: "\u6A21\u578B\u76EE\u5F55" }),
      /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-panel", children: [
        /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-modelListHead", children: [
          /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("span", { className: "pv-modelCatalogMeta", children: anyOverridden ? "\u5DF2\u81EA\u5B9A\u4E49\u6A21\u578B\u76EE\u5F55" : "\u6B63\u5728\u4F7F\u7528\u63D0\u4F9B\u5546\u9ED8\u8BA4\u6A21\u578B" }),
          /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("span", { className: "pv-headActions", children: [
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
              "button",
              {
                type: "button",
                className: "pv-linkButton",
                disabled: busy || fetching || !hasBase || form.protocol === "anthropic",
                title: form.protocol === "anthropic" ? "Anthropic Messages \u6E20\u9053\u6CA1\u6709\u7EDF\u4E00\u7684\u6A21\u578B\u5217\u8868\u63A5\u53E3,\u8BF7\u7528\u300C\uFF0B \u6DFB\u52A0\u6A21\u578B\u300D\u624B\u52A8\u767B\u8BB0" : hasBase ? "\u8FDE\u4E0A\u6E38 GET /models,\u5E76\u628A\u4E0A\u6E38\u7ED9\u7684\u4E0A\u4E0B\u6587\u7A97\u53E3 / \u6700\u5927\u8F93\u51FA / \u8F93\u5165\u7C7B\u578B\u5E26\u56DE\u76EE\u5F55(\u53EA\u8865\u6CA1\u586B\u8FC7\u7684)" : "\u8BF7\u5148\u586B\u5199 API \u5730\u5740,\u518D\u83B7\u53D6",
                onClick: () => void fetchModels(),
                children: fetching ? "\u6B63\u5728\u8BE2\u95EE\u63D0\u4F9B\u5546\u2026" : "\u83B7\u53D6\u53EF\u7528\u6A21\u578B"
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
              "button",
              {
                type: "button",
                className: "pv-iconButton",
                "aria-expanded": catalogOpen,
                title: "\u5C55\u5F00 / \u6536\u8D77\u6A21\u578B\u76EE\u5F55",
                onClick: () => setCatalogOpen((v) => !v),
                children: catalogOpen ? "\u25BE" : "\u25B8"
              }
            )
          ] })
        ] }),
        catalogOpen ? /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)(import_jsx_runtime13.Fragment, { children: [
          form.models.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("p", { className: "pv-modelEmpty", children: "\u8FD8\u6CA1\u6709\u767B\u8BB0\u6A21\u578B;\u70B9\u300C\u83B7\u53D6\u53EF\u7528\u6A21\u578B\u300D\u6216\u300C\uFF0B \u6DFB\u52A0\u6A21\u578B\u300D\u8865\u4E0A\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("div", { className: "pv-modelList", children: form.models.map((_m, i) => {
            const kinds = inputChecked[i] ?? { text: true, image: false };
            return /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-modelEntry", children: [
              /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-modelRow", children: [
                /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                  "input",
                  {
                    className: "pv-input",
                    type: "text",
                    placeholder: "\u6A21\u578B ID",
                    "aria-label": `\u6A21\u578B ID ${i + 1}`,
                    value: form.models[i].id ?? "",
                    onChange: (ev) => patchModel(i, { id: ev.target.value })
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                  "input",
                  {
                    className: "pv-input",
                    type: "text",
                    placeholder: "\u663E\u793A\u540D\u79F0",
                    "aria-label": `\u663E\u793A\u540D\u79F0 ${i + 1}`,
                    value: form.models[i].name ?? "",
                    onChange: (ev) => patchModel(i, { name: ev.target.value })
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "pv-iconButton",
                    "aria-expanded": !!rowOpen[i],
                    "aria-label": `\u6A21\u578B\u9009\u9879 ${i + 1}`,
                    title: "\u6A21\u578B\u9009\u9879",
                    onClick: () => toggleRow(i),
                    children: rowOpen[i] ? "\u25BE" : "\u25B8"
                  }
                ),
                /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "pv-iconButton pv-iconButtonDanger",
                    "aria-label": `\u5220\u9664\u6A21\u578B ${i + 1}`,
                    title: "\u4ECE\u76EE\u5F55\u79FB\u9664\u5E76\u5220\u9664(\u4FDD\u5B58\u540E\u4ECE\u6A21\u578B\u8868\u5220\u6389\u8FD9\u4E00\u884C)",
                    disabled: busy,
                    onClick: () => removeModel(i),
                    children: "\u{1F5D1}"
                  }
                )
              ] }),
              rowOpen[i] ? /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-modelAdvanced", children: [
                /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("label", { className: "pv-modelField", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("span", { className: "pv-modelFieldLabel", children: "\u4E0A\u4E0B\u6587\u7A97\u53E3" }),
                  /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                    "input",
                    {
                      className: "pv-input",
                      type: "text",
                      inputMode: "numeric",
                      placeholder: "\u7559\u7A7A = \u6CBF\u7528\u5E93\u91CC\u539F\u503C",
                      value: ctxDraft[i] ?? "",
                      onChange: (ev) => {
                        setCtxDraft((v) => ({ ...v, [i]: ev.target.value }));
                        setCtxTouched((v) => ({ ...v, [i]: true }));
                      }
                    }
                  )
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("label", { className: "pv-modelField", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("span", { className: "pv-modelFieldLabel", children: "\u6700\u5927\u8F93\u51FA token \u6570" }),
                  /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                    "input",
                    {
                      className: "pv-input",
                      type: "text",
                      inputMode: "numeric",
                      placeholder: "\u4F7F\u7528\u63D0\u4F9B\u5546\u9ED8\u8BA4\u503C",
                      value: outDraft[i] ?? "",
                      onChange: (ev) => {
                        setOutDraft((v) => ({ ...v, [i]: ev.target.value }));
                        setOutTouched((v) => ({ ...v, [i]: true }));
                      }
                    }
                  )
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("fieldset", { className: "pv-modelInputTypes", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("legend", { className: "pv-modelFieldLabel", children: "\u8F93\u5165\u7C7B\u578B" }),
                  /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-modelInputChoices", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("label", { className: "pv-choice", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                        "input",
                        {
                          type: "checkbox",
                          checked: kinds.text,
                          onChange: (ev) => toggleInput(i, "text", ev.target.checked)
                        }
                      ),
                      "\u6587\u672C"
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("label", { className: "pv-choice", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                        "input",
                        {
                          type: "checkbox",
                          checked: kinds.image,
                          onChange: (ev) => toggleInput(i, "image", ev.target.checked)
                        }
                      ),
                      "\u56FE\u7247"
                    ] })
                  ] })
                ] })
              ] }) : null
            ] }, i);
          }) }),
          /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("button", { type: "button", className: "pv-addModelButton", disabled: busy, onClick: addModel, children: "\uFF0B \u6DFB\u52A0\u6A21\u578B" })
        ] }) : null
      ] })
    ] });
  }
  function providerFields(withId, p) {
    const uid = withId ? "new-provider" : p?.id ?? form.id;
    return /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-panel", children: [
      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("div", { className: "pv-panelTitle", children: withId ? "\u81EA\u5B9A\u4E49\u6A21\u578B API" : p?.id }),
      withId ? /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)(import_jsx_runtime13.Fragment, { children: [
        /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("label", { className: "pv-fieldLabel", htmlFor: "new-provider-id", children: "Provider ID" }),
        /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
          "input",
          {
            id: "new-provider-id",
            className: "pv-input",
            type: "text",
            placeholder: "\u5982 acme_gateway",
            value: form.id,
            onChange: (ev) => setForm((f) => ({ ...f, id: ev.target.value }))
          }
        )
      ] }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("label", { className: "pv-fieldLabel", htmlFor: `key-${uid}`, children: "API \u5BC6\u94A5" }),
      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
        "input",
        {
          id: `key-${uid}`,
          className: "pv-input",
          type: "password",
          autoComplete: "new-password",
          spellCheck: false,
          placeholder: withId || !p ? "\u8F93\u5165 API \u5BC6\u94A5" : keyPlaceholder(p),
          value: form.apiKey,
          onChange: (ev) => setForm((f) => ({ ...f, apiKey: ev.target.value }))
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("label", { className: "pv-fieldLabel", htmlFor: `url-${uid}`, children: "API \u5730\u5740" }),
      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
        "input",
        {
          id: `url-${uid}`,
          className: "pv-input",
          type: "text",
          placeholder: "https://gateway.example/v1",
          value: form.base_url,
          onChange: (ev) => setForm((f) => ({ ...f, base_url: ev.target.value }))
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("label", { className: "pv-fieldLabel", htmlFor: `proto-${uid}`, children: "API \u534F\u8BAE" }),
      /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)(
        "select",
        {
          id: `proto-${uid}`,
          className: "pv-input pv-selectInput",
          value: form.protocol,
          onChange: (ev) => setForm((f) => ({ ...f, protocol: ev.target.value })),
          children: [
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("option", { value: "openai", children: "OpenAI Chat Completions" }),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("option", { value: "anthropic", children: "Anthropic Messages" }),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("option", { value: "responses", children: "OpenAI Responses" })
          ]
        }
      ),
      form.protocol === "anthropic" ? /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("p", { className: "pv-hint", children: [
        "\u5730\u5740\u5199\u5230 ",
        /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("code", { children: "/v1" }),
        " \u6216\u4E0D\u5199\u90FD\u53EF\u4EE5\uFF08\u4F1A\u81EA\u52A8\u8865 ",
        /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("code", { children: "/v1/messages" }),
        "\uFF09\u3002 \u601D\u8003\u53C2\u6570\u9ED8\u8BA4\u4E0D\u4E3B\u52A8\u53D1\u9001\u3001\u5386\u53F2\u601D\u8003\u4E0D\u56DE\u653E\uFF1B\u9700\u8981 MiniMax \u90A3\u79CD\u884C\u4E3A\u65F6\uFF0C\u5728\u51ED\u636E\u91CC\u52A0",
        " ",
        /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("code", { children: "quirks" }),
        "\u3002"
      ] }) : null
    ] });
  }
  return /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)(import_jsx_runtime13.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("section", { className: "pv-section", children: [
      error ? /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("div", { className: "pv-err", role: "alert", children: error }) : null,
      notice ? /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("p", { className: "pv-savedNotice", role: "status", children: notice }) : null,
      /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("ul", { className: "pv-rows", children: [
        providers.map((p) => /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("li", { className: "pv-rowCard", children: [
          /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-rowHead", children: [
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("span", { className: "pv-rowName", children: p.id }),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
              "span",
              {
                className: "pv-credentialDot " + (dotState(p) === "ok" ? "pv-dotOk" : "pv-dotMissing"),
                title: dotTitle(p)
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("span", { className: "pv-rowActions", children: [
              /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("button", { type: "button", className: "pv-rowBtn", disabled: busy, onClick: () => startEdit(p), children: openId === p.id && !creating ? "\u6536\u8D77" : "\u7F16\u8F91" }),
              /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                "button",
                {
                  type: "button",
                  className: "pv-rowBtn pv-rowBtnDanger",
                  disabled: busy,
                  onClick: () => void removeProvider(p),
                  children: "\u5220\u9664"
                }
              )
            ] })
          ] }),
          openId === p.id && !creating ? /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)(import_jsx_runtime13.Fragment, { children: [
            providerFields(false, p),
            catalogSection(),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(ProviderRetryCooldown, { provider: p.id }),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-rowActions pv-cardFooter", children: [
              /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("button", { type: "button", className: "pv-secondaryButton", disabled: busy, onClick: closeCard, children: "\u53D6\u6D88" }),
              /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
                "button",
                {
                  type: "button",
                  className: "pv-primaryButton",
                  disabled: busy,
                  onClick: () => void saveCard(),
                  children: busy ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58"
                }
              )
            ] })
          ] }) : null
        ] }, p.id)),
        creating ? /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("li", { className: "pv-rowCard", children: [
          /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-rowHead", children: [
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("span", { className: "pv-rowName", children: "\u6DFB\u52A0\u6A21\u578B\u63D0\u4F9B\u5546" }),
            createInvalid ? /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("span", { className: "pv-credentialDot pv-dotMissing", title: "\u521A\u624D\u4FDD\u5B58\u6CA1\u901A\u8FC7\u6821\u9A8C,\u8BF7\u68C0\u67E5\u4E0B\u9762\u7684\u5B57\u6BB5" }) : null
          ] }),
          providerFields(true),
          catalogSection(),
          /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-rowActions pv-cardFooter", children: [
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("button", { type: "button", className: "pv-secondaryButton", disabled: busy, onClick: closeCard, children: "\u53D6\u6D88" }),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
              "button",
              {
                type: "button",
                className: "pv-primaryButton",
                disabled: busy,
                onClick: () => void saveCard(),
                children: busy ? "\u4FDD\u5B58\u4E2D\u2026" : "\u521B\u5EFA\u63D0\u4F9B\u5546"
              }
            )
          ] })
        ] }) : null
      ] }),
      !creating ? /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("button", { type: "button", className: "pv-addButton", disabled: busy, onClick: startCreate, children: "\uFF0B \u6DFB\u52A0\u6A21\u578B\u63D0\u4F9B\u5546" }) : null
    ] }),
    pickerOpen ? /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
      "div",
      {
        className: "pv-mask",
        onClick: (ev) => {
          if (ev.target === ev.currentTarget) closePicker();
        },
        children: /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-dialog", role: "dialog", "aria-modal": "true", "aria-label": "\u9009\u62E9\u8981\u6DFB\u52A0\u7684\u6A21\u578B", children: [
          /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("h3", { className: "pv-dialogTitle", children: "\u9009\u62E9\u8981\u6DFB\u52A0\u7684\u6A21\u578B" }),
          /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("p", { className: "pv-dialogDesc", children: "\u4EE5\u4E0B\u662F\u6A21\u578B\u63D0\u4F9B\u5546\u7684\u53EF\u7528\u6A21\u578B,\u52FE\u9009\u8981\u6DFB\u52A0\u7684\u6A21\u578B\u3002" }),
          /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-candidateToolbar", children: [
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
              "input",
              {
                className: "pv-input pv-candidateSearch",
                type: "search",
                placeholder: "\u641C\u7D22\u6A21\u578B",
                "aria-label": "\u641C\u7D22\u6A21\u578B",
                value: pickQuery,
                onChange: (ev) => setPickQuery(ev.target.value)
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
              "button",
              {
                type: "button",
                className: "pv-linkButton",
                disabled: visibleCandidates().length === 0,
                onClick: toggleAllVisible,
                children: allVisiblePicked() ? "\u53D6\u6D88\u5168\u9009" : "\u5168\u9009"
              }
            )
          ] }),
          visibleCandidates().length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("p", { className: "pv-candidateEmpty", role: "status", children: "\u6CA1\u6709\u5339\u914D\u7684\u6A21\u578B\u3002" }) : /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("ul", { className: "pv-candidateList", children: visibleCandidates().map((c) => /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("li", { className: "pv-candidate", children: /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("label", { className: "pv-candidateLabel", children: [
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("input", { type: "checkbox", checked: picked.has(c), onChange: () => togglePick(c) }),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("span", { className: "pv-candidateId", title: c, children: c })
          ] }) }, c)) }),
          /* @__PURE__ */ (0, import_jsx_runtime13.jsxs)("div", { className: "pv-dialogFooter", children: [
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("button", { type: "button", className: "pv-secondaryButton", onClick: closePicker, children: "\u53D6\u6D88" }),
            /* @__PURE__ */ (0, import_jsx_runtime13.jsx)("button", { type: "button", className: "pv-secondaryButton", onClick: adoptPicked, children: "\u6DFB\u52A0\u6240\u9009" })
          ] })
        ] })
      }
    ) : null
  ] });
}

// panel-ui/pages/models/models-action.ts
var import_react12 = __toESM(require("react"), 1);
var ModelsActionContext = import_react12.default.createContext(() => {
});
var ModelsActionProvider = ModelsActionContext.Provider;

// panel-ui/pages/models/ModelsPage.tsx
var import_jsx_runtime14 = require("react/jsx-runtime");
var SUBS = [
  { key: "logical", label: "\u903B\u8F91\u6A21\u578B" },
  { key: "overview", label: "\u6A21\u578B\u603B\u89C8" },
  { key: "channels", label: "\u6E20\u9053" },
  { key: "suppliers", label: "\u517C\u5BB9\u4F9B\u5E94\u5546" }
];
function ModelsPage({ initialSub = "logical", action = null }) {
  const [sub, setSub] = import_react13.default.useState(initialSub);
  const [subAction, setSubAction] = import_react13.default.useState(null);
  const on = SUBS.some((s) => s.key === sub) ? sub : SUBS[0].key;
  const publish = import_react13.default.useCallback((spec) => {
    setSubAction(spec);
  }, []);
  const select = import_react13.default.useCallback((key) => {
    setSubAction(null);
    setSub(key);
  }, []);
  const shown = subAction ?? action;
  return /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("div", { className: "page", children: [
    /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("h1", { className: "page-title", children: "As One \xB7 \u6A21\u578B" }),
    /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("nav", { className: "subtabs", children: [
      SUBS.map((s) => /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
        "button",
        {
          type: "button",
          className: `subtab${s.key === on ? " on" : ""}`,
          onClick: () => select(s.key),
          children: s.label
        },
        s.key
      )),
      shown ? /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("div", { className: "subtabs-action", children: [
        shown.note ? /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("span", { className: `act-note${shown.noteBusy ? " busy" : ""}`, title: shown.note, children: shown.note }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("button", { type: "button", className: "act-btn", disabled: shown.disabled, onClick: () => shown.run(), children: shown.label })
      ] }) : null
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)(ModelsActionProvider, { value: publish, children: [
      on === "logical" ? /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(LogicalModelsPage_default, {}) : null,
      on === "overview" ? /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(DeploymentsPage_default, {}) : null,
      on === "channels" ? /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(ChannelsPage, {}) : null,
      on === "suppliers" ? /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(ProvidersPage, {}) : null
    ] })
  ] });
}
var ModelsPage_default = ModelsPage;

// panel-ui/pages/UsageStatsPage.tsx
var import_react14 = __toESM(require("react"), 1);
var import_jsx_runtime15 = require("react/jsx-runtime");
var RANGES = [
  { key: "all", label: "\u5168\u90E8" },
  { key: "today", label: "\u4ECA\u5929" },
  { key: "yesterday", label: "\u6628\u5929" },
  { key: "7", label: "\u6700\u8FD1 7 \u5929" },
  { key: "30", label: "\u6700\u8FD1 30 \u5929" },
  { key: "90", label: "\u6700\u8FD1 90 \u5929" },
  { key: "365", label: "\u6700\u8FD1 365 \u5929" }
];
var SOURCES = [
  { key: "all", label: "\u6240\u6709" },
  { key: "gateway", label: "\u4EC5\u7F51\u5173" },
  { key: "external", label: "\u4EC5\u7F51\u5173\u5916" }
];
var SOURCE_EMPTY = {
  all: "\u7F51\u5173\u4E0E\u7F51\u5173\u5916\u90FD",
  gateway: "\u7F51\u5173\u4FA7",
  external: "\u7F51\u5173\u5916"
};
var MODEL_COLORS = [
  "#0576ff",
  "#2f6f37",
  "#c46212",
  "#975bf1",
  "#d34591",
  "#0d8a8a",
  "#b3341f",
  "#7a9018",
  "#4b3fd0",
  "#d4a017"
];
var PROVIDER_COLORS = ["#1f7a8c", "#6a8e3a", "#a15c2f", "#7b5ea7", "#b03a5b"];
var OTHER_COLOR = "#576270";
var LINE_COLOR = "#4d6bfe";
var GEO = { w: 720, h: 220, padL: 46, padR: 65, padB: 26, padT: 10 };
var PLOT_H = GEO.h - GEO.padT - GEO.padB;
var MIN_PITCH = 4;
function full(v) {
  return v == null ? "N/A" : Math.round(v).toLocaleString("en-US");
}
function rateText(r) {
  return r == null ? "\u2014" : fmtPct(r);
}
function fmtAvgLatency(ms) {
  if (ms == null) return "\u2014";
  return ms < 1e3 ? `${Math.round(ms)}ms` : `${(ms / 1e3).toFixed(1)}s`;
}
function seriesLabel(s, group) {
  return group === "logical" || !s.provider ? s.name : `${s.provider}/${s.name}`;
}
function seriesColor(s, list) {
  if (s.is_other) return OTHER_COLOR;
  const i = list.findIndex((x) => x.key === s.key);
  return MODEL_COLORS[Math.max(0, i) % MODEL_COLORS.length];
}
function providerColor(p, i) {
  return p.is_other ? OTHER_COLOR : PROVIDER_COLORS[i % PROVIDER_COLORS.length];
}
function rowMain(s) {
  return s.name;
}
function niceTicks(max, count = 4) {
  if (!(max > 0)) return [];
  const raw = max / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const out = [];
  for (let v = step; v <= max * 1.0000001; v += step) out.push(v);
  return out;
}
function smoothPath(pts) {
  if (!pts.length) return "";
  if (pts.length === 1) return `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const dx = p2.x - p1.x;
    const c1x = Math.min(Math.max(p1.x + (p2.x - p0.x) / 6, p1.x), p1.x + dx / 3);
    const c2x = Math.min(Math.max(p2.x - (p3.x - p1.x) / 6, p2.x - dx / 3), p2.x);
    const lo = Math.min(p1.y, p2.y);
    const hi = Math.max(p1.y, p2.y);
    const c1y = Math.min(Math.max(p1.y + (p2.y - p0.y) / 6, lo), hi);
    const c2y = Math.min(Math.max(p2.y - (p3.y - p1.y) / 6, lo), hi);
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}
function hitRateSegments(points) {
  const seg = [];
  const dots = [];
  for (const p of points) {
    if (p == null) {
      continue;
    }
    seg.push(p);
    dots.push(p);
  }
  return { paths: seg.length > 0 ? [smoothPath(seg)] : [], dots };
}
function segments(rows, colorOf, circ) {
  let acc = 0;
  return rows.map((row, i) => {
    const p = row.percent ?? 0;
    const len = Math.max(0, Math.min(1, p)) * circ;
    const seg = { key: row.key, color: colorOf(row, i), len, off: acc * circ };
    acc += p;
    return seg;
  });
}
function UsageStatsPage() {
  const [range, setRange] = import_react14.default.useState("all");
  const [granularity, setGranularity] = import_react14.default.useState("day");
  const [group, setGroup] = import_react14.default.useState("model");
  const [source, setSource] = import_react14.default.useState("all");
  const [data, setData] = import_react14.default.useState(null);
  const [error, setError] = import_react14.default.useState("");
  const [loading, setLoading] = import_react14.default.useState(false);
  const [expanded, setExpanded] = import_react14.default.useState({});
  const [chartW, setChartW] = import_react14.default.useState(GEO.w);
  const [donutW, setDonutW] = import_react14.default.useState(760);
  const [hoverIdx, setHoverIdx] = import_react14.default.useState(null);
  const [tipW, setTipW] = import_react14.default.useState(0);
  const chartEl = import_react14.default.useRef(null);
  const donutEl = import_react14.default.useRef(null);
  const tipEl = import_react14.default.useRef(null);
  const load = import_react14.default.useCallback(async () => {
    setLoading(true);
    try {
      const r = await rendererApi.getUsageHistory(range, granularity, group, source);
      setData(r);
      setExpanded({});
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [range, granularity, group, source]);
  import_react14.default.useEffect(() => {
    void load();
  }, [load]);
  const toggle = import_react14.default.useCallback((key) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);
  const singleDayRange = range === "today" || range === "yesterday";
  const totals = data?.totals ?? null;
  const top = data?.top ?? null;
  const totalTokens = totals?.tokens ?? 0;
  const hasData = totalTokens > 0;
  const trendTitle = granularity === "month" ? "\u6309\u6708 Token \u8D8B\u52BF" : "\u6309\u5929 Token \u8D8B\u52BF";
  const rangeText = data ? data.from === data.to ? `${data.from}` : `${data.from} \u2192 ${data.to}` : "";
  const rowSub = (s) => {
    if (s.provider) return s.provider;
    return group === "logical" && !s.is_other ? "\u903B\u8F91\u6A21\u578B" : "";
  };
  const chart = import_react14.default.useMemo(() => {
    const all = data?.buckets ?? [];
    const series = data?.series ?? [];
    const inner = Math.max(40, chartW - GEO.padL - GEO.padR);
    const maxBars = Math.max(1, Math.floor(inner / MIN_PITCH) + 1);
    const hidden = Math.max(0, all.length - maxBars);
    const bs = hidden ? all.slice(hidden) : all;
    const n2 = bs.length;
    const pitch = n2 > 1 ? inner / (n2 - 1) : inner;
    const barW = Math.max(3, Math.min(30, pitch * 0.62));
    const xOf = (i) => n2 > 1 ? GEO.padL + i * pitch : GEO.padL + inner / 2;
    const bottom = GEO.padT + PLOT_H;
    const maxTotal = bs.reduce((m, b) => Math.max(m, b.tokens), 0);
    const bars = [];
    bs.forEach((b, i) => {
      const by = new Map(b.by_series.map((e) => [e.key, e.tokens]));
      let yb = bottom;
      for (const s of series) {
        const t = by.get(s.key) ?? 0;
        if (t <= 0) continue;
        const h = maxTotal > 0 ? t / maxTotal * PLOT_H : 0;
        yb -= h;
        bars.push({
          key: `${b.key}|${s.key}`,
          x: xOf(i) - barW / 2,
          y: yb,
          w: barW,
          h,
          color: seriesColor(s, series)
        });
      }
    });
    const pts = bs.map((b, i) => b.cache_hit_rate == null ? null : { x: xOf(i), y: bottom - b.cache_hit_rate * PLOT_H });
    const hit = hitRateSegments(pts);
    const labels = [];
    const want = Math.min(8, n2);
    const seen = /* @__PURE__ */ new Set();
    for (let k = 0; k < want; k++) {
      const i = want > 1 ? Math.round((n2 - 1) * k / (want - 1)) : Math.max(0, n2 - 1);
      if (seen.has(i) || !bs[i]) continue;
      seen.add(i);
      labels.push({
        x: xOf(i),
        text: granularity === "month" ? bs[i].key : bs[i].key.slice(5)
      });
    }
    return {
      bs,
      n: n2,
      pitch,
      barW,
      xOf,
      bottom,
      maxTotal,
      bars,
      linePath: hit.paths.join(" "),
      dots: hit.dots,
      labels,
      ticksLeft: maxTotal > 0 ? niceTicks(maxTotal, 4).map((v) => ({ v, y: bottom - v / maxTotal * PLOT_H, text: fmtCount(v) })) : [],
      // 右轴固定 0/25/50/75/100,只写百分比,不画网线。
      ticksRight: [0, 25, 50, 75, 100].map((p) => ({
        p,
        y: bottom - p / 100 * PLOT_H,
        text: `${p}%`
      })),
      hidden
    };
  }, [data, chartW, granularity]);
  const hover = import_react14.default.useMemo(() => {
    const i = hoverIdx;
    if (i == null || !data) return null;
    const b = chart.bs[i];
    if (!b) return null;
    const by = new Map(b.by_series.map((e) => [e.key, e.tokens]));
    const rows = data.series.map((s) => ({
      key: s.key,
      name: seriesLabel(s, group),
      color: seriesColor(s, data.series),
      tokens: by.get(s.key) ?? 0
    })).filter((r) => r.tokens > 0).sort((a, c) => c.tokens - a.tokens);
    const x = chart.xOf(i);
    const half = Math.max(85, (tipW || 170) / 2);
    return {
      key: b.key,
      tokens: b.tokens,
      requests: b.requests,
      rate: rateText(b.cache_hit_rate),
      rows: rows.slice(0, 6),
      more: Math.max(0, rows.length - 6),
      left: Math.min(Math.max(half, x), Math.max(half, chartW - half))
    };
  }, [hoverIdx, data, chart, group, tipW, chartW]);
  import_react14.default.useEffect(() => {
    if (hoverIdx == null) {
      setTipW(0);
      return;
    }
    const el = tipEl.current;
    if (el) setTipW(el.offsetWidth);
  }, [hoverIdx]);
  const showCharts = data !== null && hasData;
  import_react14.default.useEffect(() => {
    if (!showCharts) return;
    const ros = [];
    if (typeof ResizeObserver !== "undefined") {
      const bind = (el, out) => {
        if (!el) return;
        const ro = new ResizeObserver((entries) => {
          const w = entries[0]?.contentRect.width ?? 0;
          if (w > 0) out(Math.max(320, Math.round(w)));
        });
        ro.observe(el);
        ros.push(ro);
      };
      bind(chartEl.current, setChartW);
      bind(donutEl.current, setDonutW);
    }
    return () => {
      for (const ro of ros) ro.disconnect();
    };
  }, [showCharts]);
  const donutSize = import_react14.default.useMemo(() => Math.max(200, Math.min(280, donutW - 16 - 260)), [donutW]);
  const ring = import_react14.default.useMemo(() => {
    const s = donutSize;
    const sw = s * 0.15;
    const outer = s * 0.475;
    const r = outer - sw / 2;
    return { s, sw, r, c: s / 2, circ: 2 * Math.PI * r };
  }, [donutSize]);
  const modelSegs = import_react14.default.useMemo(
    () => segments(data?.series ?? [], (s, i) => seriesColor(s, data?.series ?? []), ring.circ),
    [data, ring.circ]
  );
  const providerSegs = import_react14.default.useMemo(() => {
    const list = data?.providers ?? [];
    const rows = list.map((p, i) => ({ key: p.provider, percent: p.percent, idx: i }));
    return segments(rows, (r) => providerColor(list[r.idx], r.idx), ring.circ);
  }, [data, ring.circ]);
  const modelRingTotal = totalTokens;
  const providerRingTotal = import_react14.default.useMemo(
    () => (data?.providers ?? []).reduce((m, p) => m + p.tokens, 0),
    [data]
  );
  return /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)(import_react14.default.Fragment, { children: [
    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("h1", { className: "page-title", children: "\u7528\u91CF\u7EDF\u8BA1" }),
    /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-ctl", children: [
      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-seg", role: "group", "aria-label": "\u65F6\u95F4\u8303\u56F4", children: RANGES.map((r) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
        "button",
        {
          type: "button",
          className: range === r.key ? "on" : "",
          "aria-pressed": range === r.key,
          onClick: () => {
            setRange(r.key);
            if ((r.key === "today" || r.key === "yesterday") && granularity === "month") {
              setGranularity("day");
            }
          },
          children: r.label
        },
        r.key
      )) }),
      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-seg", role: "group", "aria-label": "\u6570\u636E\u6765\u6E90", children: SOURCES.map((s) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
        "button",
        {
          type: "button",
          className: source === s.key ? "on" : "",
          "aria-pressed": source === s.key,
          onClick: () => setSource(s.key),
          children: s.label
        },
        s.key
      )) }),
      /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-seg", role: "group", "aria-label": "\u805A\u5408", children: [
        /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
          "button",
          {
            type: "button",
            className: granularity === "day" ? "on" : "",
            "aria-pressed": granularity === "day",
            onClick: () => setGranularity("day"),
            children: "\u6309\u5929"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
          "button",
          {
            type: "button",
            className: granularity === "month" ? "on" : "",
            "aria-pressed": granularity === "month",
            disabled: singleDayRange,
            onClick: () => setGranularity("month"),
            children: "\u6309\u6708"
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-seg", role: "group", "aria-label": "\u7EDF\u8BA1\u7EF4\u5EA6", children: [
        /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
          "button",
          {
            type: "button",
            className: group === "model" ? "on" : "",
            "aria-pressed": group === "model",
            onClick: () => setGroup("model"),
            children: "\u6309\u771F\u5B9E\u6A21\u578B"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
          "button",
          {
            type: "button",
            className: group === "logical" ? "on" : "",
            "aria-pressed": group === "logical",
            onClick: () => setGroup("logical"),
            children: "\u6309\u903B\u8F91\u6A21\u578B"
          }
        )
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("button", { type: "button", className: "usage-refresh", disabled: loading, onClick: () => void load(), children: loading ? "\u52A0\u8F7D\u4E2D\u2026" : "\u5237\u65B0" }),
      data ? /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "hint usage-ctl-info", children: [
        rangeText,
        " \xB7 ",
        data.axis.length,
        " ",
        granularity === "month" ? "\u4E2A\u6708" : "\u5929"
      ] }) : null
    ] }),
    error ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("p", { className: "err", children: error }) : null,
    data && hasData ? /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)(import_jsx_runtime15.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-cards", children: [
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-k", children: "Tokens \u7528\u91CF" }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-v", children: full(totals?.tokens) }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-card-s", children: [
            "\u8F93\u5165 ",
            full(totals?.prompt_tokens),
            " \xB7 \u8F93\u51FA ",
            full(totals?.completion_tokens)
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-k", children: "\u8BF7\u6C42\u6570\u91CF" }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-v", children: full(totals?.requests) }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-s", children: "\u4EC5\u7EDF\u8BA1\u6210\u529F\u8BF7\u6C42" })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-k", children: "\u5E73\u5747\u7F13\u5B58\u547D\u4E2D" }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-v", children: rateText(totals?.cache_hit_rate) }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-card-s", children: [
            fmtCount(totals?.cached_tokens ?? 0),
            " \u7F13\u5B58\u547D\u4E2D"
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-k", children: "\u6D3B\u8DC3\u5929\u6570" }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-v", children: totals?.active_days ?? 0 }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-card-s", children: [
            "\u533A\u95F4 ",
            data.axis.length,
            " ",
            granularity === "month" ? "\u4E2A\u6708" : "\u5929"
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-card", children: [
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-k", children: group === "logical" ? "\u6700\u5E38\u7528\u903B\u8F91\u6A21\u578B" : "\u6700\u5E38\u7528\u6A21\u578B" }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-v usage-card-v-sm", children: top?.name ?? "\u2014" }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-card-s", children: top ? top.provider ?? (group === "logical" ? "\u903B\u8F91\u6A21\u578B" : "") : "\u5168\u90E8\u5F52\u300C\u5176\u4ED6\u300D" })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("section", { className: "usage-sec", children: [
        /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("h2", { children: trendTitle }),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { ref: chartEl, className: "usage-chart-wrap", children: [
          /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)(
            "svg",
            {
              width: "100%",
              height: GEO.h,
              viewBox: `0 0 ${chartW} ${GEO.h}`,
              className: "usage-chart",
              onMouseLeave: () => setHoverIdx(null),
              children: [
                chart.ticksLeft.map((t) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("text", { className: "axis-text", x: GEO.padL - 6, y: t.y + 3.5, textAnchor: "end", children: t.text }, `lt${t.v}`)),
                chart.ticksRight.map((t) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
                  "text",
                  {
                    className: "axis-text axis-text-r",
                    x: GEO.padL + (chartW - GEO.padL - GEO.padR) + 6,
                    y: t.y + 3.5,
                    children: t.text
                  },
                  `rt${t.p}`
                )),
                chart.labels.map((l) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("text", { className: "axis-text", x: l.x, y: GEO.padT + PLOT_H + 16, textAnchor: "middle", children: l.text }, `lb${l.x}`)),
                chart.bars.map((b) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("rect", { x: b.x, y: b.y, width: b.w, height: Math.max(0, b.h), fill: b.color, className: "usage-bar" }, b.key)),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("defs", { children: /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("clipPath", { id: "usage-hitrate-clip", children: /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
                  "rect",
                  {
                    x: GEO.padL - 4,
                    y: GEO.padT - 4,
                    width: chartW - GEO.padL - GEO.padR + 8,
                    height: PLOT_H + 8
                  }
                ) }) }),
                chart.linePath ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
                  "path",
                  {
                    d: chart.linePath,
                    fill: "none",
                    stroke: LINE_COLOR,
                    strokeWidth: 2,
                    className: "usage-line",
                    clipPath: "url(#usage-hitrate-clip)"
                  }
                ) : null,
                chart.dots.map((p, i) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
                  "circle",
                  {
                    cx: p.x,
                    cy: p.y,
                    r: 2.5,
                    fill: LINE_COLOR,
                    clipPath: "url(#usage-hitrate-clip)"
                  },
                  `dot${i}`
                )),
                chart.bs.map((b, i) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
                  "rect",
                  {
                    className: "bar-hit",
                    x: chart.xOf(i) - Math.max(chart.barW, chart.pitch) / 2,
                    y: GEO.padT,
                    width: Math.max(chart.barW, chart.pitch),
                    height: PLOT_H,
                    onMouseEnter: () => setHoverIdx(i)
                  },
                  `hit${b.key}`
                )),
                hoverIdx != null && chart.bs[hoverIdx] && chart.bs[hoverIdx].cache_hit_rate != null ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
                  "circle",
                  {
                    cx: chart.xOf(hoverIdx),
                    cy: chart.bottom - (chart.bs[hoverIdx].cache_hit_rate ?? 0) * PLOT_H,
                    r: 4,
                    fill: LINE_COLOR
                  }
                ) : null
              ]
            }
          ),
          hover ? /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { ref: tipEl, className: "usage-tip", style: { left: `${hover.left}px` }, children: [
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-tip-head", children: hover.key }),
            /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-tip-line", children: [
              /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { children: "\u603B Token" }),
              /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("b", { children: full(hover.tokens) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-tip-line", children: [
              /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { children: "\u8BF7\u6C42" }),
              /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("b", { children: full(hover.requests) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-tip-line", children: [
              /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { children: "\u7F13\u5B58\u547D\u4E2D\u7387" }),
              /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("b", { children: hover.rate })
            ] }),
            hover.rows.length ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-tip-sep" }) : null,
            hover.rows.map((r) => /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-tip-line", children: [
              /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "usage-tip-nm", children: [
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("i", { className: "usage-dot sm", style: { background: r.color } }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-tip-nm-t", title: r.name, children: r.name })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("b", { children: fmtCount(r.tokens) })
            ] }, r.key)),
            hover.more ? /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-tip-more", children: [
              "\u2026\u53E6\u6709 ",
              hover.more,
              " \u4E2A\u5E8F\u5217"
            ] }) : null
          ] }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-legend", children: [
          data.series.map((s) => /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "usage-legend-i", children: [
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("i", { className: "usage-dot", style: { background: seriesColor(s, data.series) } }),
            seriesLabel(s, group)
          ] }, s.key)),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "usage-legend-i", children: [
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("i", { className: "usage-line-sw", style: { background: LINE_COLOR } }),
            "\u7F13\u5B58\u547D\u4E2D\u7387"
          ] })
        ] }),
        chart.hidden ? /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("p", { className: "hint", children: [
          "\u6876\u592A\u5BC6,\u53EA\u753B\u6700\u8FD1 ",
          chart.bs.length,
          " \u4E2A(\u66F4\u65E9 ",
          chart.hidden,
          " \u4E2A\u6CA1\u753B\u5165\u67F1\u72B6\u56FE),\u53EF\u5207\u300C\u6309\u6708\u300D\u770B\u66F4\u957F\u7684\u8DE8\u5EA6\u3002"
        ] }) : null
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("section", { className: "usage-sec", children: [
        /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("h2", { children: "\u6A21\u578B\u7528\u91CF" }),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { ref: donutEl, className: "usage-split", children: [
          /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("svg", { className: "usage-donut", width: ring.s, height: ring.s, viewBox: `0 0 ${ring.s} ${ring.s}`, children: [
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("circle", { cx: ring.c, cy: ring.c, r: ring.r, fill: "none", stroke: "#22262e", strokeWidth: ring.sw }),
            modelSegs.map((g) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
              "circle",
              {
                cx: ring.c,
                cy: ring.c,
                r: ring.r,
                fill: "none",
                stroke: g.color,
                strokeWidth: ring.sw,
                strokeDasharray: `${g.len} ${ring.circ - g.len}`,
                strokeDashoffset: -g.off,
                transform: `rotate(-90 ${ring.c} ${ring.c})`
              },
              g.key
            )),
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("text", { x: ring.c, y: ring.c + ring.s * 0.04, className: "usage-donut-v", textAnchor: "middle", children: fmtCount(modelRingTotal) }),
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("text", { x: ring.c, y: ring.c + ring.s * 0.13, className: "usage-donut-k", textAnchor: "middle", children: "Tokens \u7528\u91CF" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("ol", { className: "usage-rank", children: data.series.map((s, i) => {
            const kids = s.is_other ? s.folded ?? [] : s.models;
            const kidKey = (m, j) => m.key ?? `${m.provider ?? ""}/${m.name}:${j}`;
            return /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("li", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)(
                "div",
                {
                  className: `usage-row${kids.length > 0 ? " clickable" : ""}`,
                  onClick: kids.length ? () => toggle(`m:${s.key}`) : void 0,
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-rank-i", children: i + 1 }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: `usage-caret${expanded[`m:${s.key}`] ? " open" : ""}`, children: kids.length ? "\u203A" : "" }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("i", { className: "usage-dot", style: { background: seriesColor(s, data.series) } }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "usage-name", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-m", children: s.is_other ? "\u5176\u4ED6" : rowMain(s) }),
                      rowSub(s) ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-s", children: rowSub(s) }) : null
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-val", children: full(s.tokens) }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-pct", children: fmtPct(s.percent) }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-lat", title: "\u6BCF\u8BF7\u6C42\u5E73\u5747\u8017\u65F6", children: fmtAvgLatency(s.avg_latency_ms) })
                  ]
                }
              ),
              expanded[`m:${s.key}`] ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-fold", children: kids.map((m, j) => /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-subrow", children: [
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("i", { className: "usage-dot sm", style: { background: OTHER_COLOR } }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "usage-name", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-m", children: m.name }),
                  m.provider ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-s", children: m.provider }) : null
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-val", children: full(m.tokens) }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-pct", children: fmtPct(m.percent) }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-lat", title: "\u6BCF\u8BF7\u6C42\u5E73\u5747\u8017\u65F6", children: fmtAvgLatency(m.avg_latency_ms) })
              ] }, kidKey(m, j))) }) : null
            ] }, s.key);
          }) })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("section", { className: "usage-sec", children: [
        /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("h2", { children: "\u5404\u4F9B\u5E94\u5546\u7528\u91CF" }),
        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-split", children: [
          /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("svg", { className: "usage-donut", width: ring.s, height: ring.s, viewBox: `0 0 ${ring.s} ${ring.s}`, children: [
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("circle", { cx: ring.c, cy: ring.c, r: ring.r, fill: "none", stroke: "#22262e", strokeWidth: ring.sw }),
            providerSegs.map((g) => /* @__PURE__ */ (0, import_jsx_runtime15.jsx)(
              "circle",
              {
                cx: ring.c,
                cy: ring.c,
                r: ring.r,
                fill: "none",
                stroke: g.color,
                strokeWidth: ring.sw,
                strokeDasharray: `${g.len} ${ring.circ - g.len}`,
                strokeDashoffset: -g.off,
                transform: `rotate(-90 ${ring.c} ${ring.c})`
              },
              g.key
            )),
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("text", { x: ring.c, y: ring.c + ring.s * 0.04, className: "usage-donut-v", textAnchor: "middle", children: fmtCount(providerRingTotal) }),
            /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("text", { x: ring.c, y: ring.c + ring.s * 0.13, className: "usage-donut-k", textAnchor: "middle", children: "Tokens \u7528\u91CF" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("ol", { className: "usage-rank", children: data.providers.map((p, i) => (
            //: As One 契约的 UsageProvider 无 key/name,用 provider 当键;「其他」行
            //: 的显示名固定为「其他」(对应 p.name),机器键为哨兵
            //: "\u0000pother"。folded 为对齐 is_other 行新增(见
            //: panel-types.ts),assembly 在排名尾部确有被聚合供应商时产出。
            /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("li", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)(
                "div",
                {
                  className: `usage-row${(p.is_other ? (p.folded?.length ?? 0) > 0 : p.models.length > 0) ? " clickable" : ""}`,
                  onClick: (p.is_other ? (p.folded?.length ?? 0) > 0 : p.models.length > 0) ? () => toggle(`p:${p.provider}`) : void 0,
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-rank-i", children: i + 1 }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: `usage-caret${expanded[`p:${p.provider}`] ? " open" : ""}`, children: p.is_other ? p.folded?.length ?? 0 ? "\u203A" : "" : p.models.length ? "\u203A" : "" }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("i", { className: "usage-dot", style: { background: providerColor(p, i) } }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "usage-name", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-m", children: p.is_other ? "\u5176\u4ED6" : p.provider }),
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-s", children: p.is_other ? `${p.folded?.length ?? 0} \u4E2A\u4F9B\u5E94\u5546` : `${p.models.length} \u4E2A\u6A21\u578B` })
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-val", children: full(p.tokens) }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-pct", children: fmtPct(p.percent) }),
                    /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-lat", title: "\u6BCF\u8BF7\u6C42\u5E73\u5747\u8017\u65F6", children: fmtAvgLatency(p.avg_latency_ms) })
                  ]
                }
              ),
              expanded[`p:${p.provider}`] ? p.is_other ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-fold", children: (p.folded ?? []).map((f) => /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { children: [
                /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)(
                  "div",
                  {
                    className: `usage-subrow${f.models.length > 0 ? " clickable" : ""}`,
                    onClick: f.models.length ? () => toggle(`pf:${f.key}`) : void 0,
                    children: [
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: `usage-caret fold${expanded[`pf:${f.key}`] ? " open" : ""}`, children: f.models.length ? "\u203A" : "" }),
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("i", { className: "usage-dot sm", style: { background: OTHER_COLOR } }),
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "usage-name", children: [
                        /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-m", children: f.name }),
                        /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("span", { className: "usage-name-s", children: [
                          f.models.length,
                          " \u4E2A\u6A21\u578B"
                        ] })
                      ] }),
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-val", children: full(f.tokens) }),
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-pct", children: fmtPct(f.percent) }),
                      /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-lat", title: "\u6BCF\u8BF7\u6C42\u5E73\u5747\u8017\u65F6", children: fmtAvgLatency(f.avg_latency_ms) })
                    ]
                  }
                ),
                expanded[`pf:${f.key}`] ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-fold deep", children: f.models.map((m) => /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-subrow", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name", children: /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-m", children: m.name }) }),
                  /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-val", children: full(m.tokens) }),
                  /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-pct", children: fmtPct(m.percent) })
                ] }, `${m.provider ?? ""}/${m.name}`)) }) : null
              ] }, f.key)) }) : /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("div", { className: "usage-fold", children: p.models.map((m) => /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("div", { className: "usage-subrow", children: [
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("i", { className: "usage-dot sm", style: { background: OTHER_COLOR } }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name", children: /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-name-m", children: m.name }) }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-val", children: full(m.tokens) }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-pct", children: fmtPct(m.percent) }),
                /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("span", { className: "usage-lat", title: "\u6BCF\u8BF7\u6C42\u5E73\u5747\u8017\u65F6", children: fmtAvgLatency(m.avg_latency_ms) })
              ] }, `${m.provider ?? ""}/${m.name}`)) }) : null
            ] }, p.provider)
          )) })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("p", { className: "hint usage-foot", children: [
        "\u7EDF\u8BA1\u622A\u81F3 ",
        data.last_day ?? "\u2014",
        " \xB7 \u533A\u95F4 ",
        rangeText
      ] })
    ] }) : null,
    data && !hasData ? /* @__PURE__ */ (0, import_jsx_runtime15.jsxs)("p", { className: "hint", children: [
      SOURCE_EMPTY[source],
      "\u8FD9\u4E2A\u533A\u95F4\u6CA1\u6709\u8BB0\u5F55",
      singleDayRange ? `\uFF08${data.from ?? "\u2014"} \u6CA1\u6709\u7528\u91CF\uFF09\u3002` : `(\u5E93\u91CC\u6709\u6570\u636E\u7684\u8303\u56F4\u662F ${data.from} \u2192 ${data.last_day ?? data.to},\u6362\u4E00\u4E2A\u65F6\u95F4\u8303\u56F4\u770B\u770B)\u3002`
    ] }) : null,
    !data && !loading ? /* @__PURE__ */ (0, import_jsx_runtime15.jsx)("p", { className: "hint", children: "\u6682\u65E0\u7559\u5B58\u6570\u636E\u3002" }) : null
  ] });
}

// panel-ui/pages/SettingsPanel.tsx
var import_react19 = __toESM(require("react"), 1);

// panel-ui/pages/settings-rules.tsx
var import_jsx_runtime16 = require("react/jsx-runtime");
var WEEKDAYS = Array.from({ length: 7 }, (_, i) => ({
  k: i + 1,
  // 1=周一 .. 7=周日(后端口径)
  label: "\u4E00\u4E8C\u4E09\u56DB\u4E94\u516D\u65E5"[i]
}));
function freshGroups() {
  return { free: [], expiry: [], consume: [], degrade: [], disabled: [], profiles: [], other: [] };
}
var RULES_PRIORITY_KEYS = ["scheduler.rules_p1", "scheduler.rules_p2", "scheduler.rules_p3", "scheduler.rules_p4", "scheduler.rules_p0"];
function pushTier(groups, key, tr) {
  switch (key) {
    case "scheduler.rules_p1":
      groups.free.push(tr);
      break;
    case "scheduler.rules_p2":
      groups.expiry.push(tr);
      break;
    case "scheduler.rules_p3":
      groups.consume.push(tr);
      break;
    case "scheduler.rules_p4":
      groups.degrade.push(tr);
      break;
    case "scheduler.rules_p0":
      groups.disabled.push(tr);
      break;
    default:
      groups.other.push(tr);
  }
}
function parseRules(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `JSON \u89E3\u6790\u5931\u8D25:${e instanceof Error ? e.message : String(e)}` };
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return { ok: false, error: "\u9876\u5C42\u5FC5\u987B\u662F\u5BF9\u8C61(5 \u4E2A\u6863\u4F4D\u952E:scheduler.rules_p1..p0)" };
  }
  const groups = freshGroups();
  const seen = /* @__PURE__ */ new Set();
  for (const [key, value] of Object.entries(obj)) {
    if (!RULES_PRIORITY_KEYS.includes(key)) {
      return {
        ok: false,
        error: `\u672A\u77E5\u6863\u4F4D\u952E:${key}(\u9876\u5C42\u53EA\u8BA4 5 \u4E2A\u6863\u4F4D\u952E:scheduler.rules_p1..p0;\u65E7\u5355\u952E {"rules": [...]} \u5DF2\u9000\u5F79,\u7531\u5F15\u64CE\u8FC1\u79FB)`
      };
    }
    seen.add(key);
    if (!Array.isArray(value)) {
      return { ok: false, error: `${key} \u5FC5\u987B\u662F\u6570\u7EC4,\u6536\u5230 ${typeof value}` };
    }
    for (const item of value) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        groups.other.push(item);
        continue;
      }
      const r = item;
      if ("priority" in r && r["priority"] !== void 0 && r["priority"] !== null) {
        groups.other.push(item);
        continue;
      }
      const provider = typeof r.provider === "string" ? r.provider : "";
      const model = typeof r.model === "string" ? r.model : "";
      const expires_at = typeof r.expires_at === "string" ? r.expires_at : "";
      const winSrc = typeof r.window === "object" && r.window !== null && !Array.isArray(r.window) ? r.window : r;
      const profile = typeof winSrc.profile === "string" ? winSrc.profile.trim() : "";
      const hasTimes = profile === "" && Array.isArray(winSrc.times);
      const hasCooldown = r.cooldown !== void 0 && r.cooldown !== null;
      if (hasTimes && hasCooldown) {
        groups.other.push(item);
        continue;
      }
      if (profile !== "") {
        if (hasCooldown) {
          groups.other.push(item);
          continue;
        }
        pushTier(groups, key, { provider, model, expires_at, profile });
        continue;
      }
      if (hasTimes) {
        const spans = winSrc.times.map(
          (s) => Array.isArray(s) && s.length === 2 && typeof s[0] === "string" && typeof s[1] === "string" ? { start: s[0], end: s[1] } : null
        );
        if (spans.some((s) => s === null)) {
          groups.other.push(item);
          continue;
        }
        pushTier(groups, key, { provider, model, expires_at, profile: "" });
        continue;
      }
      if (hasCooldown) {
        continue;
      }
      pushTier(groups, key, { provider, model, expires_at, profile: "" });
    }
  }
  for (const key of RULES_PRIORITY_KEYS) {
    if (!seen.has(key)) groups.other.push({ __missing: key });
  }
  return { ok: true, groups };
}
function serializeGroups(g) {
  const winOf = (r) => {
    if (r.profile) return { profile: r.profile };
    return void 0;
  };
  const ruleOf = (r) => ({
    provider: r.provider,
    ...r.model ? { model: r.model } : {},
    ...r.expires_at ? { expires_at: r.expires_at } : {},
    ...winOf(r) ? { window: winOf(r) } : {}
  });
  const obj = {
    "scheduler.rules_p1": g.free.map(ruleOf),
    "scheduler.rules_p2": g.expiry.map(ruleOf),
    "scheduler.rules_p3": g.consume.map(ruleOf),
    "scheduler.rules_p4": g.degrade.map(ruleOf),
    "scheduler.rules_p0": g.disabled.map(ruleOf)
  };
  for (const o of g.other) {
    if (o && typeof o === "object" && "__key" in o && "__value" in o) {
      const rec = o;
      if (!(rec.__key in obj)) obj[rec.__key] = [];
      obj[rec.__key].push(rec.__value);
      continue;
    }
    if (o && typeof o === "object" && "__missing" in o) {
      continue;
    }
    obj["scheduler.rules_p3"].push(o);
  }
  for (const key of RULES_PRIORITY_KEYS) {
    if (!(key in obj)) obj[key] = [];
  }
  return JSON.stringify(obj, null, 2);
}
function serializeProfiles(g) {
  const out = [];
  for (const p of g.profiles) {
    const id = p.id.trim();
    if (id === "") continue;
    const segs = [];
    for (const seg of p.segments) {
      const row = {};
      if (seg.weekdays.length > 0) row.weekdays = [...seg.weekdays];
      if (seg.times.length > 0) row.times = seg.times.map((t) => [t.start, t.end]);
      if (Object.keys(row).length > 0) segs.push(row);
    }
    out.push({ id, name: p.name.trim() || id, segments: segs });
  }
  return JSON.stringify(out, null, 2);
}
function parseProfiles(raw) {
  if (raw === void 0 || raw.trim() === "") return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const spansOf = (raw2) => {
    if (!Array.isArray(raw2)) return [];
    const spans = raw2.map(
      (s) => Array.isArray(s) && s.length === 2 && typeof s[0] === "string" && typeof s[1] === "string" ? { start: s[0], end: s[1] } : null
    );
    return spans.some((s) => s === null) ? null : spans;
  };
  for (const item of parsed) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const r = item;
    const id = typeof r.id === "string" ? r.id.trim() : "";
    if (id === "" || seen.has(id)) continue;
    const name2 = typeof r.name === "string" && r.name.trim() !== "" ? r.name.trim() : id;
    const rawSegs = Array.isArray(r.segments) ? r.segments : [{ weekdays: r.weekdays, times: r.times }];
    const segments2 = [];
    let broken = false;
    for (const seg of rawSegs) {
      if (typeof seg !== "object" || seg === null || Array.isArray(seg)) continue;
      const s = seg;
      const weekdays = Array.isArray(s.weekdays) ? s.weekdays.filter(
        (d) => typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= 7
      ) : [];
      const times = spansOf(s.times);
      if (times === null) {
        broken = true;
        break;
      }
      if (weekdays.length === 0 && times.length === 0) continue;
      segments2.push({ weekdays, times });
    }
    if (broken) continue;
    seen.add(id);
    out.push({ id, name: name2, segments: segments2 });
  }
  return out;
}
function serializeRulesByKey(g) {
  const obj = JSON.parse(serializeGroups(g));
  const out = {};
  for (const key of RULES_PRIORITY_KEYS) {
    out[key] = JSON.stringify(obj[key] ?? [], null, 2);
  }
  return out;
}
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
function tierErr(r) {
  if (!r.provider.trim()) return "provider \u5FC5\u586B";
  if (r.profile !== "" && !r.model.trim()) return "\u5E26\u751F\u6548\u65F6\u6BB5\u7684\u89C4\u5219\u5FC5\u987B\u586B model";
  if (r.expires_at && !validDate(r.expires_at)) return "\u5230\u671F\u65E5\u987B\u4E3A YYYY-MM-DD";
  return null;
}
function rulesProblem(g) {
  for (const [group, name2] of [
    [g.free, "P1 \u8C03\u5EA6\u4F18\u5148\u7EA7"],
    [g.expiry, "P2 \u8C03\u5EA6\u4F18\u5148\u7EA7"],
    [g.consume, "P3 \u8C03\u5EA6\u4F18\u5148\u7EA7"],
    [g.degrade, "P4 \u8C03\u5EA6\u4F18\u5148\u7EA7"],
    [g.disabled, "\u7981\u7528"]
  ]) {
    for (const r of group) {
      const e = tierErr(r);
      if (e) return `${name2}:${e}`;
    }
  }
  return null;
}
function withCurrent(options, current) {
  return current && !options.includes(current) ? [...options, current] : options;
}
function profileSummary(p) {
  const dayName = (k) => `\u5468${WEEKDAYS.find((w) => w.k === k)?.label ?? "?"}`;
  const segText = (seg) => {
    const wd = [...seg.weekdays].sort((a, b) => a - b);
    let days = "";
    if (wd.length > 0) {
      const contiguous = wd.every((d, i) => i === 0 || d === wd[i - 1] + 1);
      days = contiguous && wd.length > 1 ? `${dayName(wd[0])}~${dayName(wd[wd.length - 1])}` : wd.map(dayName).join("\u3001");
    }
    const times = seg.times.map((t) => `${t.start}-${t.end}`).join("\u3001");
    if (days === "" && times === "") return "\u5168\u5929\u4E0D\u9650";
    return [days, times].filter((s) => s !== "").join(" ");
  };
  if (p.segments.length === 0) return "\u5168\u5929\u4E0D\u9650";
  return p.segments.map(segText).join(" + ");
}
function RuleRow(props) {
  const r = props.rule;
  const prof = props.profiles.find((p) => p.id === r.profile);
  const err = tierErr(r);
  return (
    // ⚠️ 必须是 div 而不是 li:外层 <li className="schedRowOuter"> 已经占用了列表项,
    // li 嵌 li 是非法 HTML,浏览器会把内层 li 拆出去,导致拖动落点/ref 全面错位。
    // 落点不再画插入蓝线(2026-12-24 改为占位让位),行卡内不再需要 dropMarker;
    // 拖动走 pointer 事件(见 SettingsPanel 的指针版实现),把手不再用 HTML5 draggable。
    /* @__PURE__ */ (0, import_jsx_runtime16.jsxs)("div", { className: "rowCard ruleRowCard", children: [
      /* @__PURE__ */ (0, import_jsx_runtime16.jsxs)("div", { className: "ruleRowLine", children: [
        /* @__PURE__ */ (0, import_jsx_runtime16.jsx)(
          "span",
          {
            className: "dragHandle",
            title: "\u62D6\u52A8\u6392\u5E8F \xB7 \u62D6\u5230\u522B\u7684\u6BB5\u5373\u6539\u4F18\u5148\u7EA7 \xB7 \u62D6\u51FA\u5217\u8868\u5373\u5220\u9664",
            "aria-label": "\u62D6\u52A8\u8FD9\u6761\u89C4\u5219",
            onPointerDown: props.onHandlePointerDown,
            onPointerMove: props.onHandlePointerMove,
            onPointerUp: props.onHandlePointerUp,
            onPointerCancel: props.onHandlePointerCancel,
            children: "\u283F"
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime16.jsxs)(
          "select",
          {
            className: "input selectInput ruleField ruleProvider",
            value: r.provider,
            title: "\u4F9B\u5E94\u5546(\u5FC5\u586B);\u6362\u4F9B\u5E94\u5546\u4F1A\u91CD\u7F6E\u6A21\u578B",
            onChange: (ev) => props.onPatch({ provider: ev.target.value, model: "" }),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime16.jsx)("option", { value: "", children: "\u2014 \u9009\u4F9B\u5E94\u5546 \u2014" }),
              withCurrent(props.providerOptions, r.provider).map((p) => /* @__PURE__ */ (0, import_jsx_runtime16.jsx)("option", { value: p, children: p }, p))
            ]
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime16.jsxs)(
          "select",
          {
            className: "input selectInput ruleField ruleModel",
            value: r.model,
            disabled: !r.provider,
            title: "\u7559\u7A7A = \u8BE5\u4F9B\u5E94\u5546\u7684\u5168\u90E8\u6A21\u578B",
            onChange: (ev) => props.onPatch({ model: ev.target.value }),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime16.jsx)("option", { value: "", children: "\u2014 \u5168\u90E8\u6A21\u578B \u2014" }),
              withCurrent(props.modelOptions, r.model).map((m) => /* @__PURE__ */ (0, import_jsx_runtime16.jsx)("option", { value: m, children: m }, m))
            ]
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime16.jsx)(
          "input",
          {
            type: "date",
            className: `input ruleField ruleExpiry${r.expires_at ? "" : " is-empty"}`,
            value: r.expires_at,
            title: "\u5230\u671F\u65E5(\u53EF\u7559\u7A7A)",
            onChange: (ev) => props.onPatch({ expires_at: ev.target.value })
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime16.jsxs)(
          "select",
          {
            className: "input selectInput ruleField ruleProfile",
            value: r.profile,
            title: prof ? `\u65F6\u6BB5:${profileSummary(prof)}` : "\u5F15\u7528\u7684\u547D\u540D\u65F6\u6BB5(\u5728\u300C\u65F6\u6BB5\u914D\u7F6E\u300D\u91CC\u7EF4\u62A4);\u4E0D\u9009 = \u5168\u5929\u4E0D\u9650",
            onChange: (ev) => props.onPatch({ profile: ev.target.value }),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime16.jsx)("option", { value: "", children: "\u5168\u5929/\u4E0D\u9650" }),
              withCurrent(props.profiles.map((p) => p.id), r.profile).map((id) => {
                const p = props.profiles.find((x) => x.id === id);
                return /* @__PURE__ */ (0, import_jsx_runtime16.jsx)("option", { value: id, title: p ? profileSummary(p) : void 0, children: p ? p.name : id }, id);
              })
            ]
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime16.jsx)("button", { type: "button", className: "rowBtn danger ruleDel", title: "\u5220\u9664\u8FD9\u6761\u89C4\u5219", onClick: props.onRemove, children: "\u5220\u9664" })
      ] }),
      err ? /* @__PURE__ */ (0, import_jsx_runtime16.jsx)("p", { className: "rule-err", children: err }) : null
    ] })
  );
}

// panel/constants.ts
var LDRIVE = typeof process !== "undefined" && process.env && process.env.AS_ONE_CLIENT_DRIVE ? process.env.AS_ONE_CLIENT_DRIVE : "L:";
var CLIENT_INSTALL_ROOTS = [
  { dir: "%LOCALAPPDATA%\\Programs", source: "candidates", label: "%LOCALAPPDATA%\\Programs" },
  { dir: "%PROGRAMFILES%", source: "program-files", label: "C:\\Program Files" },
  { dir: "%PROGRAMFILES(X86)%", source: "program-files-x86", label: "C:\\Program Files (x86)" },
  { dir: "%LOCALAPPDATA%", source: "localappdata", label: "%LOCALAPPDATA%" },
  { dir: LDRIVE + "\\", source: "ldrive", label: LDRIVE + " \u76D8\u7EA6\u5B9A" }
];
function sanitizeBoundedInt(raw, def, min, max) {
  const n2 = Number(raw);
  if (raw.trim() === "" || !Number.isInteger(n2) || n2 < min || n2 > max) return def;
  return String(n2);
}
var BOT_SETTING_FIELDS = [
  // SnowLuma（OneBot v11）托管配置已彻底移除（用户 m11099/m11110 定案，
  // 2026-12-01）：bot.channel.snowLuma.* 四个字段连同 bot-channel 行的托管逻辑
  // 一起下线，表里不再登记；QQ 通道改走官方机器人（bot.channel.qqbot.*）。
  // Yunzai 托管(src/bot-mhy-row.ts)。
  // 2026-12-05 修正：默认值原指向 `D:\projects\bot\yunzai-qqbot\app`（2026-11-30 目录
  // 迁移**之前**的老位置）。迁移后统一在 `~/.as-one/runtimes/yunzai/app`，与
  // `src/bot-mhy-row.ts` 的 `defaultYunzaiDir()` 同口径。
  // 说明：这里只是「缺键时的播种值」，既有安装态的库里早已存着真实路径，不受影响。
  {
    key: "bot.mhy.yunzai.dir",
    def: "C:\\Users\\Administrator\\.as-one\\runtimes\\yunzai\\app",
    kind: "str",
    label: "\u76EE\u5F55"
  },
  {
    key: "bot.mhy.yunzai.port",
    def: "2536",
    kind: "int",
    label: "\u7AEF\u53E3",
    min: 1,
    max: 65535
  },
  {
    key: "bot.mhy.yunzai.autoStart",
    def: "1",
    kind: "bool",
    label: "\u81EA\u542F\u52A8"
  },
  {
    key: "bot.mhy.yunzai.heartbeatMs",
    def: "60000",
    kind: "int",
    label: "\u5FC3\u8DF3\u95F4\u9694\uFF08\u6BEB\u79D2\uFF09",
    min: 5e3,
    max: 36e5
  },
  {
    key: "bot.mhy.signin.enabled",
    def: "1",
    kind: "bool",
    label: "\u7B7E\u5230 \xB7 \u542F\u7528"
  },
  {
    key: "bot.mhy.signin.time",
    def: "00:02",
    kind: "str",
    label: "\u7B7E\u5230 \xB7 \u65F6\u523B\uFF08HH:MM\uFF09"
  },
  // 自动签到按 ck / ltuid 识别（用户 2026-12-01 定案 batch5 §C2）：JSON 数组字符串
  // （形如 `["309046837","470965129"]`），空数组 = 不签到。旧白名单 signQQList 只作兼容回退。
  {
    key: "bot.mhy.signin.ltuids",
    def: "[]",
    kind: "json",
    label: "\u81EA\u52A8\u7B7E\u5230\u8D26\u53F7\uFF08ltuid\uFF09"
  },
  // yunzai supervisor 的只读诊断（compact-fix 在 G 项写入）：页面只展示，不提供编辑入口。
  // 形如「未运行（启动失败：Cannot find package 'log4js'）」，空 = 还没诊断站结果。
  {
    key: "bot.mhy.yunzai.status",
    def: "",
    kind: "str",
    label: "\u8FDB\u7A0B\u72B6\u6001"
  },
  // ── Bot 设置页改造（docs/bot-settings-page-impl.md「一」，2026-12-01）──
  // Yunzai 卡：主人 / 独立通知目标 / 聊天人设 / 聊天工作区。后端 resolveConfig
  // 读这四键；notify.targets 空数组=尊重删空，缺键=回退全局 bot.notify.targets。
  {
    key: "bot.mhy.master",
    def: "",
    kind: "str",
    label: "\u4E3B\u4EBA QQ"
  },
  // 主人 openid（batch5 §F 主人绑定卡的数据源；认主时由 QQ 私聊 `#绑定` 写入，
  // 设置页只做「解除绑定」这一个写口 —— 写空字符串即解除，下次认主重新写入）。
  {
    key: "bot.owner.openid",
    def: "",
    kind: "str",
    label: "\u4E3B\u4EBA openid"
  },
  {
    // Yunzai 独立通知目标（历史键）。用户 2026-12-04 定案：通知只发私聊 —— QQ 官方
    // 机器人没有「群主动消息」权限，往群里主动推消息会被平台拒（2026-12-04 实测
    // 40034105），所以群不能作为通知目标；本键已不在设置页投影（SettingsPanel 过滤），
    // 且签到通知只发主人私聊（src/bot-mhy-row.ts:655），历史群条目不再有投递效果。
    // ⚠️ 只约束「通知目标」，**与群聊绑定无关**：群里仍可 /绑定、仍能 @ 机器人提问。
    key: "bot.mhy.notify.targets",
    def: "[]",
    kind: "json",
    label: "\u901A\u77E5\u63A5\u6536\u76EE\u6807\uFF08\u4EC5\u79C1\u804A\uFF09"
  },
  {
    key: "bot.mhy.persona",
    def: "",
    kind: "str",
    label: "\u804A\u5929\u4EBA\u8BBE\u6587\u4EF6\uFF08\u7A7A=\u4E0D\u6CE8\u5165\uFF09"
  },
  {
    key: "bot.mhy.workspace",
    def: "",
    kind: "str",
    label: "\u804A\u5929\u5DE5\u4F5C\u533A\uFF08\u7A7A=\u4E0D\u81EA\u52A8\u5EFA\u4F1A\u8BDD\uFF09"
  },
  // 聊天会话工作区（用户 2026-12-01 定案 batch5 §D1）：原 `bot.mhy.workspace` 是
  // yunzai 专用，新键改成**所有机器人**的聊天会话工作区（自动建会话按 <根>/dsh、
  // <根>/yunzai 分子目录）。旧键保留在后端兼容读（新键非空优先），设置页不再投影它。
  {
    key: "bot.chat.workspace",
    def: "",
    kind: "str",
    label: "\u804A\u5929\u4F1A\u8BDD\u5DE5\u4F5C\u533A"
  },
  {
    // 聊天会话默认模型（用户 2026-12-08 定案）：聊天模式自动建会话成功后设的模型，
    // 值为 `provider/model`，留空 = 跟随
    // DSH 默认模型。应用逻辑在 src/bot-chat-default-model.ts（compact-fix），
    // 键名与语义不动；设置页只投影本键，不引入第二真源。
    key: "bot.chat.default_model",
    def: "",
    kind: "str",
    label: "\u804A\u5929\u4F1A\u8BDD\u9ED8\u8BA4\u6A21\u578B"
  },
  // 图片留存（用户 2026-12-02 定案）：机器人收到图片下载到 ~/.as-one/media，
  // 两个维度各自独立、超站即删最早的：`bot.media.keep.count` 最多保留多少张
  // （0 = 不限），`bot.media.keep.days` 最多保留多少天（0 = 不限）。
  // 清理在下一次下载成功后执行一次；页面校验用 sanitizeBoundedInt：
  // 非法/越界回落默认值，不拒绝提交。
  {
    key: "bot.media.keep.count",
    def: "200",
    kind: "int",
    label: "\u56FE\u7247\u6700\u5927\u5F20\u6570",
    min: 0,
    max: 1e5
  },
  {
    key: "bot.media.keep.days",
    def: "0",
    kind: "int",
    label: "\u56FE\u7247\u6700\u957F\u4FDD\u7559\u5929\u6570",
    min: 0,
    max: 3650
  },
  // ── 双机器人并存（docs/bot-settings-batch2-task.md「一」，2026-12-01）──
  // dsh 机器人（原 SL，1906587396）凭据 + 聊天人设；yunzai 机器人（1905667918）
  // 凭据。凭据只存 bot_setting / UI，绝不写死代码或测试。
  {
    // 行标签去重（用户 2026-12-01 EditHere 第 1 张标注 2/3）：机器人账号卡的 H3 已写明
    // dsh / yunzai，标签再带通道前缀会挤压控件，这里只留字段名。
    key: "bot.channel.qqbot.appId",
    def: "",
    kind: "str",
    label: "AppID"
  },
  {
    key: "bot.channel.qqbot.secret",
    def: "",
    kind: "str",
    label: "ClientSecret"
  },
  {
    key: "bot.channel.qqbot.persona",
    def: "deepseek-qq.md",
    kind: "str",
    label: "dsh \u804A\u5929\u4EBA\u8BBE\uFF08default: deepseek-qq.md\uFF09"
  },
  // 群号 → group_openid 映射已改为**自动维护**（用户 2026-12-01 第三批定案）：
  // 通道行从收到的群帧里自动登记 group_openid 并持久化到
  // `bot.channel.qqbot.groups`，设置页不再提供人工填写入口，这里也不再投影
  // `bot.channel.qqbot.groupMap`（DB 里的旧值只作一次性迁移来源）。
  // Markdown 回复（用户 2026-12-01 定案）：关闭后一律纯文本；开启时上游拒绝
  // Markdown 会自动降级为纯文本，不需要页面额外处理。
  {
    key: "bot.channel.qqbot.markdown",
    def: "1",
    kind: "bool",
    label: "Markdown \u56DE\u590D"
  },
  // QQ 菜单 / 指令面板 **只读**开关（用户 m21111 / m21115 定案）。
  // as-one 已**移除写菜单/面板的能力**：菜单与指令面板改由用户在 QQ 开发后台网页手动
  // 配置，设置页只读取展示（照配的做）。**键名沿用 bot.commandpanel.enabled**（改名会
  // 让既有安装态的值丢失）；该值现在只作展示，不再触发任何 PUT /v2/menu 或
  // DELETE /v2/panels，也不影响下方的读取。
  {
    key: "bot.commandpanel.enabled",
    def: "1",
    kind: "bool",
    label: "\u8BFB\u53D6 QQ \u83DC\u5355/\u9762\u677F"
  },
  {
    key: "bot.mhy.qqbot.appId",
    def: "",
    kind: "str",
    label: "AppID"
  },
  {
    key: "bot.mhy.qqbot.secret",
    def: "",
    kind: "str",
    label: "ClientSecret"
  },
  // Markdown 回复（yunzai 机器人，批 4 曾复制自 dsh 通道口径）：用户 2026-12-01 定案：
  // yunzai 通道当前无 markdown 发送能力（一一站站路径是 bot-signin-push.ts 的
  // { msg_type: 0, content } 纯文本，无 markdown 载荷分支），UI 暂不投影，键留作预留。
  // 留着开关但点了没反应比没有更误导；接线需后端另开任务（可复用 sendMarkdownBody）。
  {
    key: "bot.mhy.qqbot.markdown",
    def: "1",
    kind: "bool",
    label: "Markdown \u56DE\u590D"
  },
  // 本地聊天接口令牌（用户 2026-12-01 定案）：yunzai 侧调 POST /as-one/api/bot/chat
  // 时带请求头 x-as-one-bot-token；留空则只允许 127.0.0.1 回环调用。
  {
    key: "bot.api.token",
    def: "",
    kind: "str",
    // 标签只留「令牌」：完整名「本地聊天接口令牌（空=仅回环地址放行）」长于 172px
    // 标签列会压到输入框；回环语义写在页面 hint 里（用户 2026-12-01 标注 5）。
    label: "\u4EE4\u724C"
  },
  // 通知目标改由 bot.notify.targets（**仅私聊**多目标，JSON 字符串）提供；
  // 旧 bot.owner.qq 与 bot.mhy.signin.ownerQQ 只做后端兼容，不在设置页再暴露（m08493）。
  // 用户 2026-12-04 定案：通知只发私聊 —— QQ 官方机器人没有「群主动消息」权限，
  // 往群里主动推消息会被平台拒（2026-12-04 实测 40034105），所以群不能作为通知目标，
  // 后端与面板都只保留私聊条目（历史配置里的群条目展示时过滤掉）。
  // ⚠️ 这条只约束「通知目标」，**与群聊绑定无关**：群里仍可 /绑定、仍能 @ 机器人提问。
  {
    key: "bot.notify.targets",
    def: "[]",
    kind: "json",
    label: "Notification Targets"
  },
  // 人设：`bot.persona.path` 不再投影到设置页（用户 2026-12-01 第三批定案，
  // 截图要求移除旧「人设」卡）。**后端仍读该键作为历史兜底**（键存在→注入，
  // 缺失→不注入，见 src/bot-dsh-persona.ts），所以只在 UI 面下线，不删后端读取。
  // 人设能力现由两处承担：bot.channel.qqbot.persona（dsh 聊天）、
  // bot.mhy.persona（yunzai 聊天）；用户 2026-12-04 m25000 定案删档位后，
  // 助理/超级助理的按模式人设与注入开关设置项也一并移除（档位概念已不存在）。
  // 提示音（用户 m07165 定案：音源改为**外部文件路径可配置**，参考 dsh-turn-music
  // 模式；用户 m06946 补充：默认挑生态里用得多的 = dsh-chime 沿用的 opencode
  // 官方三音 done/question/error）。bot-notify 行入队前解析：值 = 内置音名
  // (assets/sounds/)或任意音频文件绝对路径/~ 路径；none = 静音；留空 = 事件同名
  // 内置音（历史行为）。
  {
    key: "bot.chime.enabled",
    def: "1",
    kind: "bool",
    label: "\u63D0\u793A\u97F3 \xB7 \u603B\u5F00\u5173"
  },
  {
    key: "bot.chime.sound.done",
    def: "done",
    kind: "str",
    label: "\u63D0\u793A\u97F3 \xB7 \u4F1A\u8BDD\u5B8C\u6210\uFF08\u5185\u7F6E\u540D\u6216\u97F3\u9891\u6587\u4EF6\u8DEF\u5F84\uFF09",
    suggestions: [
      { value: "none", label: "\u9759\u97F3" },
      { value: "done", label: "\u5B8C\u6210\u97F3\uFF08opencode bip-bop\uFF09" },
      { value: "question", label: "\u6CE8\u610F\u97F3\uFF08opencode yup\uFF09" },
      { value: "error", label: "\u9519\u8BEF\u97F3\uFF08opencode nope\uFF09" },
      { value: "bubble", label: "\u6C14\u6CE1\u97F3" },
      { value: "ringtone", label: "\u53EE\u94C3\u94C3\uFF08dsh-turn-music\uFF09" },
      { value: "notify-turn", label: "\u56DE\u5408\u901A\u77E5" },
      { value: "notify-intervention", label: "\u5E72\u9884\u901A\u77E5" }
    ]
  },
  {
    key: "bot.chime.sound.question",
    def: "question",
    kind: "str",
    label: "\u63D0\u793A\u97F3 \xB7 \u63D0\u95EE/\u6388\u6743\uFF08\u5185\u7F6E\u540D\u6216\u97F3\u9891\u6587\u4EF6\u8DEF\u5F84\uFF09",
    suggestions: [
      { value: "none", label: "\u9759\u97F3" },
      { value: "done", label: "\u5B8C\u6210\u97F3\uFF08opencode bip-bop\uFF09" },
      { value: "question", label: "\u6CE8\u610F\u97F3\uFF08opencode yup\uFF09" },
      { value: "error", label: "\u9519\u8BEF\u97F3\uFF08opencode nope\uFF09" },
      { value: "bubble", label: "\u6C14\u6CE1\u97F3" },
      { value: "ringtone", label: "\u53EE\u94C3\u94C3\uFF08dsh-turn-music\uFF09" },
      { value: "notify-turn", label: "\u56DE\u5408\u901A\u77E5" },
      { value: "notify-intervention", label: "\u5E72\u9884\u901A\u77E5" }
    ]
  },
  {
    key: "bot.chime.sound.error",
    def: "error",
    kind: "str",
    label: "\u63D0\u793A\u97F3 \xB7 \u7AD9\u9519\u8F6E\u7ED3\u675F\uFF08\u5185\u7F6E\u540D\u6216\u97F3\u9891\u6587\u4EF6\u8DEF\u5F84\uFF09",
    suggestions: [
      { value: "none", label: "\u9759\u97F3" },
      { value: "done", label: "\u5B8C\u6210\u97F3\uFF08opencode bip-bop\uFF09" },
      { value: "question", label: "\u6CE8\u610F\u97F3\uFF08opencode yup\uFF09" },
      { value: "error", label: "\u9519\u8BEF\u97F3\uFF08opencode nope\uFF09" },
      { value: "bubble", label: "\u6C14\u6CE1\u97F3" },
      { value: "ringtone", label: "\u53EE\u94C3\u94C3\uFF08dsh-turn-music\uFF09" },
      { value: "notify-turn", label: "\u56DE\u5408\u901A\u77E5" },
      { value: "notify-intervention", label: "\u5E72\u9884\u901A\u77E5" }
    ]
  },
  //
  // ── Markdown 长图字体路径（用户 2026-12-06 m25767 定案：「字体放数据目录，
  // 然后字体路径也做设置项，c2落地」）────────────────────────────────
  // 键：bot.md.font.regular / bot.md.font.bold（bot_setting 表，段名 bot.md）。
  // **默认空串 = 自动**：沿用 runtime 现有查找顺序（src/md-image.ts 的
  // userFontPathOf → systemFontPathOf：用户字体目录第一个可用字体 → 系统字体），
  // **不改既有语义**；只有用户显式填路径时才固定到该文件（粗体留空则跟随常规）。
  // 值允许 `~` 开头（与提示音音源同一口径）：**面板写入前会展开成绝对路径**
  // （panel/md-font.ts 的 normalizeFontSettingValue），入库即可直接用；
  // 字体文件不随包分发（OFL），用户自行放进 ~/.as-one/fonts/。
  {
    key: "bot.md.font.regular",
    def: "",
    kind: "str",
    label: "\u5E38\u89C4\u5B57\u4F53\u8DEF\u5F84"
  },
  {
    key: "bot.md.font.bold",
    def: "",
    kind: "str",
    label: "\u7C97\u4F53\u5B57\u4F53\u8DEF\u5F84"
  }
];

// panel-ui/components/SettingsSelect.tsx
var import_react16 = __toESM(require("react"), 1);

// panel-ui/components/PopoverField.tsx
var import_react15 = __toESM(require("react"), 1);
var import_react_dom = require("react-dom");
var import_jsx_runtime17 = require("react/jsx-runtime");
function reposition(anchor, panel, gap, viewportPadding, minWidth, maxHeight) {
  const rect = anchor.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const width = Math.min(
    Math.max(rect.width, minWidth),
    Math.max(viewportPadding * 2, viewportWidth - viewportPadding * 2)
  );
  const left = Math.max(viewportPadding, Math.min(rect.left, viewportWidth - width - viewportPadding));
  const availableBelow = Math.max(0, viewportHeight - rect.bottom - gap - viewportPadding);
  const availableAbove = Math.max(0, rect.top - gap - viewportPadding);
  const side = availableAbove > 160 && availableAbove > availableBelow + 48 ? "top" : "bottom";
  const height = Math.max(120, Math.min(maxHeight, side === "bottom" ? availableBelow : availableAbove) - 8);
  if (height <= 8) return null;
  const top = side === "bottom" ? rect.bottom + gap : rect.top - gap - Math.min(height, panel.scrollHeight || height);
  return { side, left, width, maxHeight: height, top };
}
function PopoverField(props) {
  const panelRef = import_react15.default.useRef(null);
  const [position, setPosition] = import_react15.default.useState(null);
  const {
    anchorRef,
    anchorContainerRef,
    className,
    labelId,
    labelledBy,
    ariaLabel,
    role = "listbox",
    closeOnTab = true,
    initialFocusRef,
    minWidth = 260,
    maxHeight = 320,
    onClose,
    open
  } = props;
  import_react15.default.useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    let disposed = false;
    const update = () => {
      if (disposed) return;
      const anchor = anchorRef.current;
      const panel2 = panelRef.current;
      if (anchor === null || panel2 === null) return;
      const next = reposition(anchor, panel2, 6, 12, minWidth, maxHeight);
      if (next === null) {
        onClose();
        return;
      }
      setPosition(next);
    };
    update();
    const panel = panelRef.current;
    if (panel === null) return;
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    if (anchorRef.current !== null) observer.observe(anchorRef.current);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorRef, maxHeight, minWidth, onClose, open]);
  import_react15.default.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        anchorRef.current?.focus();
      } else if (event.key === "Tab" && closeOnTab) {
        onClose();
      }
    };
    const onPointerDown = (event) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) === true || anchorRef.current?.contains(target) === true || anchorContainerRef?.current?.contains(target) === true) return;
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [anchorContainerRef, anchorRef, onClose, open]);
  import_react15.default.useEffect(() => {
    if (!open || initialFocusRef?.current === void 0) return;
    initialFocusRef.current?.focus();
  }, [initialFocusRef, open]);
  if (!open || typeof document === "undefined") return null;
  return (0, import_react_dom.createPortal)(
    /* @__PURE__ */ (0, import_jsx_runtime17.jsx)(
      "div",
      {
        ref: panelRef,
        id: props.presentation === true ? void 0 : labelId,
        className: `settings-popover${className ? ` ${className}` : ""}`,
        "data-side": position?.side ?? "bottom",
        role: props.presentation === true ? "presentation" : role,
        "aria-label": props.presentation === true ? void 0 : ariaLabel,
        "aria-labelledby": props.presentation === true || ariaLabel !== void 0 || role === "dialog" ? void 0 : labelledBy ?? labelId,
        style: position === null ? { left: -1e4, top: -1e4, width: minWidth, maxHeight: 0 } : {
          left: position.left,
          top: position.top,
          width: position.width,
          maxHeight: position.maxHeight
        },
        children: props.children
      }
    ),
    document.body
  );
}

// panel-ui/components/SettingsSelect.tsx
var import_jsx_runtime18 = require("react/jsx-runtime");
function SettingsSelect(props) {
  const [open, setOpen] = import_react16.default.useState(false);
  const [activeIndex, setActiveIndex] = import_react16.default.useState(-1);
  const anchorRef = import_react16.default.useRef(null);
  const anchorContainerRef = import_react16.default.useRef(null);
  const id = import_react16.default.useId();
  const optionsId = `${id}-options`;
  const disabled = props.disabled === true || props.busy === true;
  const selectedIndex = props.options.findIndex((option) => option.value === props.value);
  const selected = props.options[selectedIndex];
  const display = selected === void 0 ? props.value || props.emptyLabel || props.label : selected.shortLabel ?? selected.label;
  const listOptionId = (index) => `${optionsId}-option-${index}`;
  const close = import_react16.default.useCallback(() => setOpen(false), []);
  const openAt = (index) => {
    setActiveIndex(index);
    setOpen(true);
  };
  const commit = (option) => {
    if (option === void 0 || option.disabled === true || disabled) return;
    props.onChange(option.value);
    setOpen(false);
    anchorRef.current?.focus();
  };
  const moveActive = (key) => {
    const count = props.options.length;
    if (count === 0) return;
    setActiveIndex((index) => {
      if (key === "Home") return 0;
      if (key === "End") return count - 1;
      if (key === "ArrowDown") return index < 0 ? 0 : (index + 1) % count;
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    });
  };
  return /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)("span", { ref: anchorContainerRef, className: `settings-select${props.className ? ` ${props.className}` : ""}`, children: [
    /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)(
      "select",
      {
        className: "input selectInput settings-select-native",
        "aria-label": props.label,
        value: props.value,
        disabled,
        onChange: (event) => props.onChange(event.target.value),
        tabIndex: -1,
        "aria-hidden": "true",
        children: [
          props.emptyLabel !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("option", { value: "", children: props.emptyLabel }) : null,
          props.options.map((option) => /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("option", { value: option.value, disabled: option.disabled, children: option.label }, option.value))
        ]
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)(
      "button",
      {
        ref: anchorRef,
        type: "button",
        className: "input selectInput settings-select-trigger",
        role: "combobox",
        "aria-label": props.label,
        "aria-haspopup": "listbox",
        "aria-expanded": open,
        "aria-controls": open ? optionsId : void 0,
        "aria-activedescendant": open && activeIndex >= 0 ? listOptionId(activeIndex) : void 0,
        disabled,
        title: selected?.label ?? display,
        onClick: () => open ? close() : openAt(selectedIndex >= 0 ? selectedIndex : 0),
        onKeyDown: (event) => {
          if (disabled) return;
          if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            if (!open) {
              const index = event.key === "End" ? props.options.length - 1 : event.key === "Home" ? 0 : selectedIndex >= 0 ? selectedIndex : 0;
              openAt(index);
            } else {
              moveActive(event.key);
            }
          } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!open) openAt(selectedIndex >= 0 ? selectedIndex : 0);
            else commit(props.options[activeIndex] ?? selected);
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            close();
          }
        },
        children: [
          /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("span", { className: "settings-select-value", children: display }),
          /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("svg", { className: "settings-select-caret", width: "14", height: "14", viewBox: "0 0 16 16", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("path", { d: "m4 6 4 4 4-4", fill: "none", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round" }) })
        ]
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime18.jsx)(
      PopoverField,
      {
        open,
        anchorRef,
        anchorContainerRef,
        labelId: optionsId,
        ariaLabel: props.label,
        onClose: close,
        className: `settings-select-popover${props.popoverClassName ? ` ${props.popoverClassName}` : ""}`,
        presentation: true,
        children: /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("div", { id: optionsId, role: "listbox", "aria-label": props.label, children: props.options.map((option, index) => /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)(
          "div",
          {
            id: listOptionId(index),
            role: "option",
            "aria-selected": option.value === props.value,
            "aria-disabled": option.disabled === true,
            className: `settings-select-option${option.value === props.value ? " is-selected" : ""}${index === activeIndex ? " is-active" : ""}`,
            onPointerMove: () => setActiveIndex(index),
            onClick: () => commit(option),
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)("span", { className: "settings-select-option-main", children: [
                /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("span", { className: "settings-select-option-label", children: option.label }),
                option.description !== void 0 ? /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("span", { className: "settings-select-option-desc", children: option.description }) : null
              ] }),
              option.value === props.value ? /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("svg", { width: "14", height: "14", viewBox: "0 0 16 16", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("path", { d: "m3.5 8 3 3 6-6", fill: "none", stroke: "currentColor", strokeWidth: "1.7", strokeLinecap: "round", strokeLinejoin: "round" }) }) : null
            ]
          },
          option.value
        )) })
      }
    )
  ] });
}
var BUILTIN_PREVIEW_SOUNDS = {
  done: "chime-done.mp3",
  question: "chime-question.mp3",
  error: "chime-error.mp3",
  bubble: "bubble-chime.wav",
  ringtone: "turn-music-ringtone.mp3",
  "notify-turn": "sound-notify-turn.wav",
  "notify-intervention": "sound-notify-intervention.wav"
};
function canPreviewSound(value) {
  const raw = value.trim();
  if (raw === "" || raw.toLowerCase() === "none") return false;
  if (/^https?:\/\//i.test(raw)) return true;
  if (BUILTIN_PREVIEW_SOUNDS[raw.toLowerCase()] !== void 0) return true;
  return raw.startsWith("/") || raw.startsWith("~") || /^[a-zA-Z]:[\\/]/.test(raw);
}
function shouldShowPreviewButton(soundPreview, value) {
  return soundPreview === true && canPreviewSound(value);
}
function base64ToBytes(base64) {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const view = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) view[i] = binary.charCodeAt(i);
  return view;
}
async function fetchPreviewSource(value) {
  const raw = value.trim();
  if (raw === "") return { ok: false, message: "\u97F3\u6E90\u4E3A\u7A7A" };
  if (/^https?:\/\//i.test(raw)) return { ok: true, url: raw, revoke: false };
  const builtin = BUILTIN_PREVIEW_SOUNDS[raw.toLowerCase()];
  if (builtin !== void 0) {
    const r = await rendererApi.readChimeAsset({ kind: "builtin", value: builtin });
    if (!r.ok) return { ok: false, message: r.message };
    const bytes = base64ToBytes(r.base64);
    return { ok: true, url: URL.createObjectURL(new Blob([bytes], { type: r.mime })), revoke: true };
  }
  if (raw.startsWith("/") || raw.startsWith("~") || /^[a-zA-Z]:[\\/]/.test(raw)) {
    const r = await rendererApi.readChimeAsset({ kind: "external", value: raw });
    if (!r.ok) return { ok: false, message: r.message };
    const bytes = base64ToBytes(r.base64);
    return { ok: true, url: URL.createObjectURL(new Blob([bytes], { type: r.mime })), revoke: true };
  }
  return { ok: false, message: "\u97F3\u6E90\u4E0D\u53EF\u8BC6\u522B" };
}
function SuggestionInput(props) {
  const [open, setOpen] = import_react16.default.useState(false);
  const [editing, setEditing] = import_react16.default.useState(false);
  const [draft, setDraft] = import_react16.default.useState("");
  const [query, setQuery] = import_react16.default.useState("");
  const [activeIndex, setActiveIndex] = import_react16.default.useState(0);
  const anchorRef = import_react16.default.useRef(null);
  const anchorContainerRef = import_react16.default.useRef(null);
  const searchRef = import_react16.default.useRef(null);
  const optionsRef = import_react16.default.useRef(null);
  const popoverId = import_react16.default.useId();
  const optionsId = `${popoverId}-options`;
  const disabled = props.disabled === true || props.busy === true;
  const close = import_react16.default.useCallback(() => setOpen(false), []);
  const [playingValue, setPlayingValue] = import_react16.default.useState(null);
  const [previewError, setPreviewError] = import_react16.default.useState(null);
  const previewAudioRef = import_react16.default.useRef(null);
  const previewUrlRef = import_react16.default.useRef(null);
  const stopPreview = import_react16.default.useCallback(() => {
    const audio = previewAudioRef.current;
    if (audio !== null) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    previewAudioRef.current = null;
    if (previewUrlRef.current !== null) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPlayingValue(null);
  }, []);
  const togglePreview = import_react16.default.useCallback(async (option) => {
    stopPreview();
    setPreviewError(null);
    const source = await fetchPreviewSource(option.value);
    if (source.ok !== true) {
      setPreviewError(`\u65E0\u6CD5\u8BD5\u542C: ${source.message}`);
      return;
    }
    if (source.revoke) previewUrlRef.current = source.url;
    const audio = new Audio(source.url);
    previewAudioRef.current = audio;
    setPlayingValue(option.value);
    const settle = () => {
      if (previewAudioRef.current === audio) previewAudioRef.current = null;
      setPlayingValue((current) => current === option.value ? null : current);
    };
    audio.addEventListener("ended", settle);
    audio.addEventListener("error", () => {
      settle();
      setPreviewError(source.revoke ? "\u65E0\u6CD5\u8BD5\u542C: \u97F3\u9891\u89E3\u7801\u5931\u8D25" : `\u65E0\u6CD5\u8BD5\u542C: ${option.label}`);
    });
    void audio.play().catch((error) => {
      settle();
      setPreviewError(`\u65E0\u6CD5\u8BD5\u542C: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, [stopPreview]);
  import_react16.default.useEffect(() => {
    if (!open) stopPreview();
  }, [open, stopPreview]);
  import_react16.default.useEffect(() => () => stopPreview(), [stopPreview]);
  const selectedOption = props.suggestions.find((option) => option.value === props.value);
  const selectedIndex = props.suggestions.findIndex((option) => option.value === props.value);
  const display = selectedOption?.label ?? props.value;
  const filtered = import_react16.default.useMemo(() => {
    const term = query.trim().toLowerCase();
    if (term === "") return props.suggestions;
    const options = props.suggestions.filter((option) => `${option.value} ${option.label}`.toLowerCase().includes(term));
    const selected = props.suggestions[selectedIndex];
    if (selected !== void 0 && !options.some((option) => option.value === selected.value)) options.push(selected);
    return options;
  }, [props.suggestions, props.value, query, selectedIndex]);
  const listOptionId = (index) => `${optionsId}-option-${index}`;
  const activeOption = filtered[activeIndex];
  import_react16.default.useEffect(() => {
    setActiveIndex(0);
  }, [query]);
  import_react16.default.useLayoutEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  import_react16.default.useEffect(() => {
    if (!open || activeIndex < 0) return;
    const container = optionsRef.current;
    const option = document.getElementById(listOptionId(activeIndex));
    if (container === null || option === null) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < container.scrollTop) container.scrollTop = top;
    else if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight;
  }, [activeIndex, open]);
  const beginEdit = () => {
    if (disabled) return;
    setDraft(display);
    setEditing(true);
    window.requestAnimationFrame(() => anchorRef.current?.select());
  };
  const choose = (option) => {
    if (option.value === "") return;
    props.onChange(option.value);
    setDraft(option.label);
    setEditing(false);
    setOpen(false);
    anchorRef.current?.focus();
  };
  const moveActive = (key) => {
    const count = filtered.length;
    if (count === 0) return;
    setActiveIndex((index) => {
      if (key === "Home") return 0;
      if (key === "End") return count - 1;
      if (key === "ArrowDown") return index < 0 ? 0 : (index + 1) % count;
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    });
  };
  return /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)("span", { ref: anchorContainerRef, className: `settings-suggestion${open ? " is-open" : ""}${editing ? " is-editing" : ""}${disabled ? " is-disabled" : ""}`, children: [
    /* @__PURE__ */ (0, import_jsx_runtime18.jsx)(
      "input",
      {
        ref: anchorRef,
        className: "input",
        role: "combobox",
        "aria-label": props.label,
        "aria-haspopup": "listbox",
        "aria-expanded": open,
        "aria-controls": open ? optionsId : void 0,
        "aria-autocomplete": "list",
        "aria-readonly": false,
        placeholder: props.placeholder,
        title: display,
        value: editing ? draft : display,
        disabled,
        onClick: beginEdit,
        onFocus: () => setEditing(false),
        onChange: (event) => {
          setDraft(event.target.value);
          props.onChange(event.target.value);
        },
        onKeyDown: (event) => {
          if (disabled) return;
          if (event.key === "Enter" && editing) {
            event.preventDefault();
            setEditing(false);
            setOpen(false);
          } else if (!editing && (event.key === "Enter" || event.key === "F2")) {
            event.preventDefault();
            beginEdit();
          } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            if (!open) {
              setQuery("");
              openAtSuggestion(event.key === "End" ? filtered.length - 1 : event.key === "Home" ? 0 : 0);
            } else {
              moveActive(event.key);
            }
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            close();
          }
        }
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("span", { className: "settings-suggestion-value", "aria-hidden": "true", children: display }),
    /* @__PURE__ */ (0, import_jsx_runtime18.jsx)(
      "button",
      {
        type: "button",
        className: "settings-suggestion-trigger settings-suggestion-chevron",
        "aria-label": open ? "\u6536\u8D77\u5019\u9009\u5217\u8868" : "\u6D4F\u89C8\u5019\u9009\u5217\u8868",
        "aria-haspopup": "listbox",
        "aria-expanded": open,
        disabled,
        tabIndex: -1,
        onClick: () => {
          if (open) close();
          else {
            setQuery("");
            setActiveIndex(0);
            setOpen(true);
          }
        },
        children: /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("svg", { width: "14", height: "14", viewBox: "0 0 16 16", "aria-hidden": "true", children: /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("path", { d: "m4 6 4 4 4-4", fill: "none", stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round", strokeLinejoin: "round" }) })
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)(
      PopoverField,
      {
        open,
        anchorRef,
        anchorContainerRef,
        labelId: optionsId,
        ariaLabel: props.label,
        onClose: close,
        className: `settings-suggestion-popover${props.popoverClassName ? ` ${props.popoverClassName}` : ""}`,
        minWidth: 340,
        maxHeight: 360,
        presentation: true,
        children: [
          /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)("div", { className: "target-popover-search", children: [
            /* @__PURE__ */ (0, import_jsx_runtime18.jsx)(
              "input",
              {
                ref: searchRef,
                className: "input settings-suggestion-search",
                role: "combobox",
                "aria-label": `\u641C\u7D22${props.label}`,
                "aria-autocomplete": "list",
                "aria-expanded": "true",
                "aria-controls": optionsId,
                "aria-activedescendant": activeOption === void 0 ? void 0 : listOptionId(activeIndex),
                placeholder: "\u641C\u7D22\u540D\u79F0 / \u5185\u5BB9 / \u8DEF\u5F84",
                value: query,
                onChange: (event) => setQuery(event.target.value),
                onKeyDown: (event) => {
                  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                    event.preventDefault();
                    moveActive(event.key);
                  } else if (event.key === "Enter" && activeOption !== void 0) {
                    event.preventDefault();
                    choose(activeOption);
                  }
                }
              }
            ),
            /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)("span", { className: "target-popover-count", children: [
              filtered.length,
              " \u9879"
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("div", { ref: optionsRef, id: optionsId, className: "settings-picker-options", role: "listbox", "aria-label": props.label, children: filtered.map((option, index) => {
            const prevGroup = index === 0 ? void 0 : filtered[index - 1].group;
            return /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)(import_react16.default.Fragment, { children: [
              option.group !== void 0 && option.group !== prevGroup ? /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("div", { className: "settings-suggestion-group", role: "presentation", children: option.group }) : null,
              /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)(
                "div",
                {
                  id: listOptionId(index),
                  role: "option",
                  "aria-selected": option.value === props.value,
                  className: `settings-select-option settings-suggestion-option${index === activeIndex ? " is-active" : ""}${option.value === props.value ? " is-selected" : ""}`,
                  onPointerMove: () => setActiveIndex(index),
                  onClick: () => choose(option),
                  children: [
                    /* @__PURE__ */ (0, import_jsx_runtime18.jsxs)("span", { className: "settings-select-option-main", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("span", { className: "settings-select-option-label", children: option.label }),
                      option.label !== option.value ? /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("span", { className: "settings-select-option-desc", children: option.value }) : null
                    ] }),
                    option.value === props.value ? /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("span", { className: "settings-suggestion-current", children: "\u5F53\u524D" }) : null,
                    shouldShowPreviewButton(props.soundPreview === true, option.value) ? /* @__PURE__ */ (0, import_jsx_runtime18.jsx)(
                      "button",
                      {
                        type: "button",
                        className: `settings-suggestion-preview${playingValue === option.value ? " is-playing" : ""}`,
                        "aria-label": `\u8BD5\u542C ${option.label}`,
                        "aria-pressed": playingValue === option.value,
                        title: playingValue === option.value ? "\u505C\u6B62\u8BD5\u542C" : "\u8BD5\u542C",
                        onClick: (event) => {
                          event.stopPropagation();
                          void togglePreview(option);
                        },
                        onKeyDown: (event) => {
                          if (event.key === " ") {
                            event.preventDefault();
                            event.stopPropagation();
                            void togglePreview(option);
                          }
                        },
                        children: playingValue === option.value ? "\u23F8" : "\u25B6"
                      }
                    ) : null
                  ]
                }
              )
            ] }, option.value || `group-${index}`);
          }) }),
          filtered.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("div", { className: "picker-status", children: "\u6CA1\u6709\u5339\u914D\u9879\uFF1B\u5173\u95ED\u5F39\u5C42\u540E\u70B9\u51FB\u8F93\u5165\u6846\u5373\u53EF\u8F93\u5165\u6216\u7C98\u8D34\u4EFB\u610F\u8DEF\u5F84\u3002" }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("div", { className: "picker-status", children: "\u2191\u2193 \u9009\u62E9 \xB7 Enter \u586B\u5165 \xB7 Esc \u5173\u95ED\uFF1B\u70B9\u51FB\u5B57\u6BB5\u53EF\u7F16\u8F91\u4EFB\u610F\u8DEF\u5F84" }),
          previewError === null ? null : /* @__PURE__ */ (0, import_jsx_runtime18.jsx)("div", { className: "picker-status is-error", children: previewError })
        ]
      }
    )
  ] });
  function openAtSuggestion(index) {
    setActiveIndex(index);
    setOpen(true);
  }
}

// panel-ui/components/MultiValueInput.tsx
var import_react17 = __toESM(require("react"), 1);
var import_jsx_runtime19 = require("react/jsx-runtime");
var SEPARATOR_RE = /[,，、\s]+/;
function parseCodes(text) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const part of String(text ?? "").split(SEPARATOR_RE)) {
    const v = part.trim();
    if (v === "" || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}
function serializeCodes(values) {
  return values.join(",");
}
function addCode(values, raw) {
  const v = String(raw ?? "").trim();
  if (v === "" || values.includes(v)) return [...values];
  return [...values, v];
}
function removeCode(values, index) {
  return values.filter((_v, i) => i !== index);
}
function MultiValueInput(props) {
  const disabled = props.disabled === true || props.busy === true;
  const values = import_react17.default.useMemo(() => parseCodes(props.value), [props.value]);
  const [draft, setDraft] = import_react17.default.useState("");
  const [open, setOpen] = import_react17.default.useState(false);
  const [query, setQuery] = import_react17.default.useState("");
  const [activeIndex, setActiveIndex] = import_react17.default.useState(0);
  const boxRef = import_react17.default.useRef(null);
  const inputRef = import_react17.default.useRef(null);
  const optionsRef = import_react17.default.useRef(null);
  const id = import_react17.default.useId();
  const optionsId = `${id}-options`;
  const commit = (raw) => {
    const next = addCode(values, raw);
    setDraft("");
    setQuery("");
    setOpen(false);
    if (next.length !== values.length) {
      props.onChange(serializeCodes(next));
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  };
  const remove = (index) => {
    if (disabled) return;
    props.onChange(serializeCodes(removeCode(values, index)));
  };
  const filtered = import_react17.default.useMemo(() => {
    const term = query.trim().toLowerCase();
    return props.suggestions.filter(
      (s) => !values.includes(s.value) && (term === "" || `${s.value} ${s.label}`.toLowerCase().includes(term))
    );
  }, [props.suggestions, values, query]);
  import_react17.default.useEffect(() => {
    if (!open || activeIndex < 0) return;
    const container = optionsRef.current;
    const option = document.getElementById(`${optionsId}-option-${activeIndex}`);
    if (container === null || option === null) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < container.scrollTop) container.scrollTop = top;
    else if (bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = bottom - container.clientHeight;
    }
  }, [activeIndex, open, optionsId]);
  const close = import_react17.default.useCallback(() => setOpen(false), []);
  return /* @__PURE__ */ (0, import_jsx_runtime19.jsxs)(
    "span",
    {
      ref: boxRef,
      className: `mv-input${open ? " is-open" : ""}${disabled ? " is-disabled" : ""}`,
      onClick: () => inputRef.current?.focus(),
      children: [
        values.map((v, i) => /* @__PURE__ */ (0, import_jsx_runtime19.jsxs)("span", { className: "mv-chip", title: v, children: [
          /* @__PURE__ */ (0, import_jsx_runtime19.jsx)("span", { className: "mv-chip-text", children: v }),
          /* @__PURE__ */ (0, import_jsx_runtime19.jsx)(
            "button",
            {
              type: "button",
              className: "mv-chip-del",
              "aria-label": `\u5220\u9664 ${v}`,
              disabled,
              onClick: (ev) => {
                ev.stopPropagation();
                remove(i);
              },
              children: "\xD7"
            }
          )
        ] }, v)),
        /* @__PURE__ */ (0, import_jsx_runtime19.jsx)(
          "input",
          {
            ref: inputRef,
            className: "mv-field",
            role: "combobox",
            "aria-label": props.label,
            "aria-haspopup": "listbox",
            "aria-expanded": open,
            "aria-controls": open ? optionsId : void 0,
            "aria-activedescendant": open && activeIndex >= 0 ? `${optionsId}-option-${activeIndex}` : void 0,
            "aria-autocomplete": "list",
            placeholder: values.length === 0 ? props.placeholder ?? "\u8F93\u5165\u540E\u56DE\u8F66" : "",
            value: draft,
            disabled,
            onChange: (ev) => {
              const text = ev.target.value;
              if (SEPARATOR_RE.test(text)) {
                const parts = parseCodes(text);
                let next = values;
                for (const p of parts) next = addCode(next, p);
                setDraft("");
                setQuery("");
                setOpen(false);
                if (next.length !== values.length) props.onChange(serializeCodes(next));
                return;
              }
              setDraft(text);
              setQuery(text);
              setOpen(true);
              setActiveIndex(0);
            },
            onFocus: () => {
              if (!disabled) {
                setQuery("");
                setOpen(true);
                setActiveIndex(0);
              }
            },
            onKeyDown: (ev) => {
              if (disabled) return;
              if (ev.key === "Enter") {
                ev.preventDefault();
                const active = filtered[activeIndex];
                if (open && active !== void 0) commit(active.value);
                else commit(draft);
              } else if (ev.key === "," || ev.key === "\uFF0C" || ev.key === "\u3001") {
                ev.preventDefault();
                commit(draft);
              } else if (ev.key === "Backspace" && draft === "") {
                if (values.length > 0) remove(values.length - 1);
              } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
                ev.preventDefault();
                if (!open) {
                  setOpen(true);
                  setActiveIndex(0);
                  return;
                }
                const count = filtered.length;
                if (count === 0) return;
                setActiveIndex(
                  (i) => ev.key === "ArrowDown" ? (i + 1) % count : (i - 1 + count) % count
                );
              } else if (ev.key === "Escape" && open) {
                ev.preventDefault();
                close();
              }
            }
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime19.jsx)(
          PopoverField,
          {
            open: open && filtered.length > 0,
            anchorRef: inputRef,
            anchorContainerRef: boxRef,
            labelId: optionsId,
            ariaLabel: props.label,
            onClose: close,
            className: "settings-suggestion-popover mv-popover",
            minWidth: 340,
            maxHeight: 360,
            presentation: true,
            children: /* @__PURE__ */ (0, import_jsx_runtime19.jsx)("div", { ref: optionsRef, id: optionsId, className: "settings-picker-options", role: "listbox", "aria-label": props.label, children: filtered.map((option, index) => /* @__PURE__ */ (0, import_jsx_runtime19.jsx)(
              "div",
              {
                id: `${optionsId}-option-${index}`,
                role: "option",
                "aria-selected": false,
                className: `settings-select-option${index === activeIndex ? " is-active" : ""}`,
                onPointerMove: () => setActiveIndex(index),
                onMouseDown: (ev) => {
                  ev.preventDefault();
                  commit(option.value);
                },
                children: /* @__PURE__ */ (0, import_jsx_runtime19.jsx)("span", { className: "settings-select-option-main", children: /* @__PURE__ */ (0, import_jsx_runtime19.jsx)("span", { className: "settings-select-option-label", children: option.label }) })
              },
              option.value
            )) })
          }
        )
      ]
    }
  );
}

// panel-ui/components/BotBindingTools.tsx
var import_react18 = __toESM(require("react"), 1);
var import_jsx_runtime20 = require("react/jsx-runtime");
var BOT_FILE_GROUPS = [
  { kind: "persona", title: "\u4EBA\u8BBE\u5361", accept: ".md,.markdown,.txt", uploadLabel: "\u4E0A\u4F20\u4EBA\u8BBE" },
  { kind: "audio", title: "\u63D0\u793A\u97F3", accept: ".mp3,.wav,.ogg,.m4a,.flac", uploadLabel: "\u4E0A\u4F20\u97F3\u9891" }
];
function BotFileLibraryCard(props) {
  const [renameFor, setRenameFor] = import_react18.default.useState(null);
  const [renameValue, setRenameValue] = import_react18.default.useState("");
  function startRename(kind, name2) {
    setRenameFor({ kind, name: name2 });
    setRenameValue(name2);
  }
  function confirmRename() {
    if (renameFor === null) return;
    const next = renameValue.trim();
    if (next && next !== renameFor.name) props.onRename(renameFor.kind, renameFor.name, next);
    setRenameFor(null);
    setRenameValue("");
  }
  return /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("section", { className: "card setting-card", id: "bot-file-library", children: [
    /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("h2", { children: "\u4EBA\u8BBE\u5361 / \u63D0\u793A\u97F3" }) }),
    /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("p", { className: "setting-card-intro", children: [
      "\u5E93\u76EE\u5F55\uFF1A",
      /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("code", { children: "~/.as-one/personas" }),
      " \xB7 ",
      /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("code", { children: "~/.as-one/audio" }),
      "\u3002 \u4EBA\u8BBE\u5728\u6A21\u5F0F\u5361/\u673A\u5668\u4EBA\u8D26\u53F7\u5361\u91CC\u9009\u300C\u5E93\u6587\u4EF6\u300D\u5F15\u7528\uFF1B\u5E93\u91CC\u5B58\u7684\u662F\u76F8\u5BF9\u540D\uFF0C\u91CD\u547D\u540D\u4F1A\u540C\u6B65\u66F4\u65B0\u5F15\u7528\u3002"
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("div", { className: "bot-file-groups", children: BOT_FILE_GROUPS.map((group) => /* @__PURE__ */ (0, import_jsx_runtime20.jsx)(
      BotFileGroupColumn,
      {
        group,
        files: props.files[group.kind],
        busy: props.busy,
        onUpload: props.onUpload,
        onStartRename: startRename,
        onDelete: props.onDelete
      },
      group.kind
    )) }),
    renameFor !== null ? /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("div", { className: "bot-file-rename", children: [
      /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("span", { className: "k", children: "\u91CD\u547D\u540D" }),
      /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("span", { className: "v", children: [
        /* @__PURE__ */ (0, import_jsx_runtime20.jsx)(
          "input",
          {
            className: "input",
            autoFocus: true,
            value: renameValue,
            disabled: props.busy,
            placeholder: renameFor.name,
            title: renameValue || renameFor.name,
            onChange: (e) => setRenameValue(e.target.value)
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("button", { type: "button", className: "primaryButton", disabled: props.busy || renameValue.trim() === "", onClick: confirmRename, children: "\u786E\u8BA4" }),
        /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("button", { type: "button", className: "secondaryButton", disabled: props.busy, onClick: () => setRenameFor(null), children: "\u53D6\u6D88" })
      ] })
    ] }) : null,
    props.message ? /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("div", { className: "ui-err", title: props.message, children: props.message }) : null
  ] });
}
function BotFileGroupColumn(props) {
  const uploadRef = import_react18.default.useRef(null);
  return /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("div", { className: "bot-file-group", "data-kind": props.group.kind, children: [
    /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("div", { className: "bot-file-group-head", children: [
      /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("h3", { children: props.group.title }),
      /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("span", { className: "bot-file-group-count", children: [
        props.files.length,
        " \u4E2A"
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime20.jsx)(
      "input",
      {
        ref: uploadRef,
        type: "file",
        className: "visually-hidden",
        accept: props.group.accept,
        onChange: (e) => {
          const file = e.target.files?.[0];
          if (file) props.onUpload(props.group.kind, file);
          e.target.value = "";
        }
      }
    ),
    /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("div", { className: "bot-file-library-toolbar", children: /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("button", { type: "button", className: "primaryButton", disabled: props.busy, onClick: () => uploadRef.current?.click(), children: props.group.uploadLabel }) }),
    /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("div", { className: "bot-file-library-list", children: [
      props.files.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("div", { className: "hint", children: "\u6682\u65E0\u6587\u4EF6\u3002" }) : null,
      props.files.map((file) => /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("div", { className: "bot-file-row", children: [
        /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("div", { className: "bot-file-name", title: file.name, children: [
          /* @__PURE__ */ (0, import_jsx_runtime20.jsx)("span", { className: "bot-file-title", children: file.name }),
          /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("span", { className: "bot-file-meta", children: [
            fmtBytes(file.sizeBytes),
            " \xB7 ",
            new Date(file.mtimeMs).toLocaleString()
          ] })
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime20.jsxs)("div", { className: "bot-file-actions", children: [
          /* @__PURE__ */ (0, import_jsx_runtime20.jsx)(
            "button",
            {
              type: "button",
              className: "rowBtn",
              disabled: props.busy,
              onClick: () => props.onStartRename(props.group.kind, file.name),
              children: "\u91CD\u547D\u540D"
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime20.jsx)(
            "button",
            {
              type: "button",
              className: "rowBtn danger",
              disabled: props.busy,
              onClick: () => props.onDelete(props.group.kind, file.name),
              children: "\u5220\u9664"
            }
          )
        ] })
      ] }, file.name))
    ] })
  ] });
}

// panel-ui/pages/SettingsPanel.tsx
var import_jsx_runtime21 = require("react/jsx-runtime");
var SECTION_TITLES = {
  // ⚠️ 这些 key 必须与后端 sections 的段名一字不差。
  gateway: {
    title: "\u7F51\u5173"
  },
  external_refresh: {
    title: "\u5916\u90E8\u6570\u636E\u5237\u65B0"
  },
  // 「调度规则」不再是总卡:五档 + 冷却各自拆成平级面板(见 TIER_PANELS)。
  retry: {
    title: "\u91CD\u8BD5\u7B56\u7565"
  },
  // (「签到」段已于 2026-12-19 整体移除;trae.checkin.derived_device_id 开关
  //  又在 2026-12-20 随设备号派生机制一并移除 —— 设备号改为登录时确定。)
  // (首字优先 fast-due-first 的「fast」设置卡已随策略于 2026-12-12 整体移除。)
  ui: {
    title: "\u754C\u9762"
  }
  // (出站图片压缩的「image」设置卡已随三项开关于 2026-12-13 移除;
  //  2026-12-25 压缩功能整体移除，全渠道原图直出 + image-offload 省略旧图。)
};
var SETTINGS_TABS = [
  { key: "scheduler", label: "\u8C03\u5EA6" },
  { key: "policy", label: "\u7B56\u7565" },
  { key: "misc", label: "\u5176\u4ED6" },
  { key: "bot", label: "Bot" },
  { key: "yunzai", label: "Yunzai" }
];
function niceCeil(v) {
  if (!(v > 0)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const norm = v / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return step * mag;
}
function backoffChart(draft) {
  const retry = draft.retry ?? {};
  const read = (key, fb) => {
    const v = retry[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    const n2 = typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(n2) ? n2 : fb;
  };
  const base = Math.max(1e-3, read("retry.base_backoff_s", 1));
  const cap = Math.max(base, read("retry.max_backoff_s", 15));
  const jit = Math.min(1, Math.max(0, read("retry.jitter_ratio", 0.2)));
  const realMax = Math.trunc(read("retry.real_max", 10));
  const logicalMax = Math.max(1, Math.trunc(read("retry.logical_max", 1)));
  const unlimited = realMax <= 0;
  const N = unlimited ? 12 : Math.min(Math.max(realMax, 1), 12);
  const raw = (n2) => Math.min(cap, base * Math.pow(2, n2 - 1));
  const seq = [];
  for (let n2 = 1; n2 <= N; n2++) seq.push(raw(n2));
  const maxV = Math.max(...seq, 1e-3);
  const sumUpTo = (k) => {
    let s = 0;
    for (let n2 = 1; n2 <= k; n2++) s += raw(n2);
    return s;
  };
  const W = 560;
  const H = 150;
  const padL = 46;
  const padR = 10;
  const padT = 16;
  const padB = 24;
  const x = (i) => padL + (N === 1 ? (W - padL - padR) / 2 : i * (W - padL - padR) / (N - 1));
  const yTop = niceCeil(maxV);
  const y = (v) => padT + (H - padT - padB) * (1 - v / yTop);
  const fmtAxis = (v) => {
    if (v === 0) return "0s";
    if (v >= 10) return `${Math.round(v)}s`;
    return `${v.toFixed(2).replace(/\.?0+$/, "")}s`;
  };
  const yTicks = [0, yTop / 2, yTop].map((v) => ({ v, y: y(v) }));
  const bandW = Math.max(6, Math.min(18, (W - padL - padR) / N * 0.7));
  const dashX = x(Math.min(Math.max(logicalMax, 1), N) - 1);
  const truncated = unlimited || realMax > 12;
  const fmt1 = (n2) => {
    if (!Number.isFinite(n2)) return "0";
    if (Math.abs(n2) >= 1e4) return n2.toLocaleString("en-US", { maximumFractionDigits: 1 });
    return n2.toFixed(1);
  };
  const seqText = `\u5E8F\u5217\uFF1A${seq.map((v) => `${fmt1(v)}s`).join(" \u2192 ")}${truncated ? " \u2026" : ""}\uFF08\u5171 ${N} \u6863${truncated ? "\uFF0C\u663E\u793A\u524D 12 \u6863" : ""}\uFF09`;
  const sumK = sumUpTo(logicalMax);
  const budgetKText = `\u9884\u7B97\uFF08\u903B\u8F91\u6A21\u578B\u6210\u5458\uFF0C${logicalMax} \u6863\uFF09\uFF1A\u7D2F\u8BA1 ${fmt1(sumK * (1 - jit))}s~${fmt1(sumK)}s\uFF08\u542B\u6296\u52A8\u533A\u95F4\uFF09`;
  let budgetMText;
  if (unlimited) {
    const s = sumUpTo(12);
    budgetMText = `\u9884\u7B97\uFF08\u76F4\u8FDE\uFF0C\u6863\u6570\u4E0D\u9650\u5236\uFF09\uFF1A\u6309\u524D 12 \u6863\u4F30\u7B97\u7D2F\u8BA1 ${fmt1(s * (1 - jit))}s~${fmt1(s)}s\uFF08\u542B\u6296\u52A8\u533A\u95F4\uFF09`;
  } else {
    const s = sumUpTo(realMax);
    budgetMText = `\u9884\u7B97\uFF08\u76F4\u8FDE\uFF0C${realMax} \u6863\uFF09\uFF1A\u7D2F\u8BA1 ${fmt1(s * (1 - jit))}s~${fmt1(s)}s\uFF08\u542B\u6296\u52A8\u533A\u95F4\uFF09`;
  }
  return {
    W,
    H,
    padL,
    padR,
    padT,
    padB,
    N,
    seq,
    jit,
    bandW,
    dashX,
    x,
    y,
    seqText,
    budgetKText,
    budgetMText,
    yTop,
    yTicks,
    fmtAxis
  };
}
function cloneSections(s) {
  const out = {};
  for (const k of Object.keys(s)) out[k] = { ...s[k] };
  return out;
}
function errText(e) {
  return e instanceof Error ? e.message : String(e);
}
var WEEKDAY_LABELS = ["\u4E00", "\u4E8C", "\u4E09", "\u56DB", "\u4E94", "\u516D", "\u65E5"];
function ProfileCard(props) {
  const p = props.profile;
  const setSegs = (segs) => props.onPatch({ segments: segs });
  const patchSeg = (i, patch) => setSegs(p.segments.map((s, at) => at === i ? { ...s, ...patch } : s));
  const toggleDay = (i, d) => {
    const cur = p.segments[i].weekdays;
    patchSeg(i, { weekdays: cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort() });
  };
  const patchTime = (i, ti, patch) => patchSeg(i, { times: p.segments[i].times.map((t, at) => at === ti ? { ...t, ...patch } : t) });
  return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("li", { className: "profileRow", children: [
    /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "profileTop", children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        "input",
        {
          className: "input profileName",
          value: p.name,
          "aria-label": "\u65F6\u6BB5\u540D\u79F0",
          title: "\u65F6\u6BB5\u540D\u79F0(\u89C4\u5219\u4E0B\u62C9\u91CC\u663E\u793A\u8FD9\u4E2A\u540D\u5B57)",
          onChange: (ev) => props.onPatch({ name: ev.target.value })
        }
      ),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "rowBtn danger profileDel", onClick: props.onRemove, children: "\u5220\u9664" })
    ] }),
    p.segments.map((seg, i) => /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "profileSeg", children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "profileSegDays", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "rr-day-set", role: "group", "aria-label": "\u751F\u6548\u661F\u671F", children: WEEKDAY_LABELS.map((label, di) => {
          const d = di + 1;
          const on = seg.weekdays.includes(d);
          return /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
            "button",
            {
              type: "button",
              className: "rr-day" + (on ? " on" : ""),
              "aria-pressed": on,
              "aria-label": `\u5468${label}`,
              onClick: () => toggleDay(i, d),
              children: label
            },
            d
          );
        }) }),
        seg.weekdays.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "profileNote", children: "\u6BCF\u5929" }) : null
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "profileSegTimes", children: [
        seg.times.map((t, ti) => /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "profileTime", children: [
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
            "input",
            {
              type: "time",
              className: "input",
              value: t.start,
              "aria-label": "\u5F00\u59CB\u65F6\u95F4",
              onChange: (ev) => patchTime(i, ti, { start: ev.target.value })
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "profileNote", children: "\u2013" }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
            "input",
            {
              type: "time",
              className: "input",
              value: t.end,
              "aria-label": "\u7ED3\u675F\u65F6\u95F4",
              onChange: (ev) => patchTime(i, ti, { end: ev.target.value })
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
            "button",
            {
              type: "button",
              className: "rowBtn danger",
              "aria-label": "\u5220\u9664\u8BE5\u65F6\u95F4\u6BB5",
              onClick: () => patchSeg(i, { times: seg.times.filter((_, at) => at !== ti) }),
              children: "\xD7"
            }
          )
        ] }, ti)),
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
          "button",
          {
            type: "button",
            className: "rowBtn",
            onClick: () => patchSeg(i, { times: [...seg.times, { start: "09:00", end: "18:00" }] }),
            children: "\uFF0B \u65F6\u95F4\u6BB5"
          }
        )
      ] })
    ] }, i)),
    /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "profileActions", children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        "button",
        {
          type: "button",
          className: "rowBtn",
          onClick: () => setSegs([...p.segments, { weekdays: [], times: [] }]),
          children: "\uFF0B \u6DFB\u52A0\u5B50\u89C4\u5219"
        }
      ),
      p.segments.length > 1 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        "button",
        {
          type: "button",
          className: "rowBtn danger",
          onClick: () => setSegs(p.segments.slice(0, -1)),
          children: "\u5220\u9664\u6700\u540E\u4E00\u6BB5"
        }
      ) : null
    ] })
  ] });
}
function SecretInput(props) {
  return /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
    "input",
    {
      className: "input",
      type: "password",
      autoComplete: "off",
      spellCheck: false,
      value: props.value,
      disabled: props.busy,
      placeholder: props.placeholder,
      onChange: (ev) => props.onChange(ev.target.value)
    }
  );
}
function BindingRow(props) {
  const row = props.row;
  const rawTargetLabel = (row.target_label ?? "").trim();
  const targetLabel = rawTargetLabel !== "" ? rawTargetLabel : "\u2014";
  const session = row.session.trim();
  const shortSession = session === "" ? "" : session.length > 8 ? `${session.slice(0, 8)}\u2026` : session;
  const title = session === "" ? "" : props.sessionTitle ?? "";
  return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("li", { className: "binding-row binding-row-readonly", children: [
    /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-readonly-grid", children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-readonly-cell", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "binding-readonly-label", children: "\u76EE\u6807" }),
        /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-readonly-value-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "binding-readonly-value", title: row.route, children: targetLabel }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(CopyButton, { value: row.route, onError: props.onCopyError })
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-readonly-cell", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "binding-readonly-label", children: "\u4F1A\u8BDD" }),
        /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-readonly-value-row", children: [
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "binding-readonly-value", title: row.session, children: session === "" ? "\uFF08\u9759\u9ED8\uFF0C\u4E0D\u8DEF\u7531\uFF09" : title !== "" ? title : shortSession }),
          session !== "" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(CopyButton, { value: session, onError: props.onCopyError }) : null,
          title !== "" && session !== "" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "binding-readonly-secondary", title: row.session, children: shortSession }) : null
        ] })
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-readonly-cell", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "binding-readonly-label", children: "\u4EBA\u8BBE\u524D\u7F00" }),
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "binding-readonly-value-row", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "binding-readonly-value", title: row.personaPath ?? "", children: row.personaPath === void 0 ? "\u5185\u7F6E\u9ED8\u8BA4" : row.personaPath === "" ? "\u4E0D\u6CE8\u5165" : row.personaPath }) })
      ] })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "rowBtn danger binding-unbind", onClick: () => props.onUnbind(row), children: "\u89E3\u9664\u7ED1\u5B9A" })
  ] });
}
function CopyButton(props) {
  const [copied, setCopied] = import_react19.default.useState(false);
  const timerRef = import_react19.default.useRef(void 0);
  async function copy() {
    const value = props.value;
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = value;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        ok = document.execCommand("copy");
        document.body.removeChild(area);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      if (timerRef.current !== void 0) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1200);
    } else {
      props.onError?.("\u590D\u5236\u5931\u8D25\uFF1A\u6D4F\u89C8\u5668\u62D2\u7EDD\u4E86\u526A\u8D34\u677F\u8BBF\u95EE");
    }
  }
  import_react19.default.useEffect(
    () => () => {
      if (timerRef.current !== void 0) window.clearTimeout(timerRef.current);
    },
    []
  );
  return /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
    "button",
    {
      type: "button",
      className: copied ? "copy-btn is-copied" : "copy-btn",
      title: "\u590D\u5236\u5B8C\u6574 id",
      onClick: () => void copy(),
      children: copied ? "\u5DF2\u590D\u5236" : "\u590D\u5236id"
    }
  );
}
function parseNotifyTargetsDisplay(raw) {
  const text = String(raw ?? "").trim();
  if (text === "") return [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item;
    if (rec.kind !== "private") continue;
    const id = typeof rec.id === "string" ? rec.id.trim() : typeof rec.id === "number" ? String(rec.id) : "";
    if (id === "") continue;
    out.push({ id });
  }
  return out;
}
function SettingsPanel({ filter } = {}) {
  const [data, setData] = import_react19.default.useState(null);
  const [draft, setDraft] = import_react19.default.useState({});
  const [botData, setBotData] = import_react19.default.useState(null);
  const [botDraft, setBotDraft] = import_react19.default.useState({});
  const [busy, setBusy] = import_react19.default.useState(false);
  const [msg4, setMsg] = import_react19.default.useState("");
  const [err, setErr] = import_react19.default.useState("");
  const [activeTab, setActiveTab] = import_react19.default.useState(filter?.tab ?? "scheduler");
  const [ruleGroups, setRuleGroups] = import_react19.default.useState(freshGroups());
  const [deployments, setDeployments] = import_react19.default.useState([]);
  const [logicalModels, setLogicalModels] = import_react19.default.useState([]);
  const [reqLog, setReqLog] = import_react19.default.useState(null);
  const [reqLogDraft, setReqLogDraft] = import_react19.default.useState({ retention_days: "5", max_total_mb: "16" });
  const [logMsg, setLogMsg] = import_react19.default.useState("");
  const [bindings, setBindings] = import_react19.default.useState(null);
  const [bindingsDraft, setBindingsDraft] = import_react19.default.useState([]);
  const [bindingsMsg, setBindingsMsg] = import_react19.default.useState("");
  const [newBindingOpen, setAddBindingOpen] = import_react19.default.useState(false);
  const [targetList, setTargetList] = import_react19.default.useState(null);
  const [targetsLoading, setTargetsLoading] = import_react19.default.useState(false);
  const [addTargetKind, setAddTargetKind] = import_react19.default.useState("private");
  const [addTargetId, setAddTargetId] = import_react19.default.useState("");
  const [addTargetManual, setAddTargetManual] = import_react19.default.useState(false);
  const [addSessionSource, setAddSessionSource] = import_react19.default.useState("existing");
  const [existingSessions, setExistingSessions] = import_react19.default.useState([]);
  const [existingQuery, setExistingQuery] = import_react19.default.useState("");
  const [existingSessionId, setExistingSessionId] = import_react19.default.useState("");
  const [newTitle, setNewTitle] = import_react19.default.useState("");
  const [newLocationKind, setNewLocationKind] = import_react19.default.useState("cwd");
  const [newPath, setNewPath] = import_react19.default.useState("");
  const [workspaces, setWorkspaces] = import_react19.default.useState([]);
  const [creating, setCreating] = import_react19.default.useState(false);
  const [newBindingMsg, setAddBindingMsg] = import_react19.default.useState("");
  const [identityRefreshing, setIdentityRefreshing] = import_react19.default.useState(false);
  const [identityMsg, setIdentityMsg] = import_react19.default.useState("");
  const [sessionTitles, setSessionTitles] = import_react19.default.useState({});
  const [signinCandidates, setSigninCandidates] = import_react19.default.useState(null);
  const [signinEnabledDraft, setSigninEnabledDraft] = import_react19.default.useState({});
  const [signinManualRows, setSigninManualRows] = import_react19.default.useState([]);
  const [signinMsg, setSigninMsg] = import_react19.default.useState("");
  const [signinDraft, setSigninDraft] = import_react19.default.useState("");
  const [botFiles, setBotFiles] = import_react19.default.useState({
    persona: [],
    audio: [],
    prompt: []
  });
  const [botFilesMsg, setBotFilesMsg] = import_react19.default.useState("");
  async function load() {
    setBusy(true);
    setErr("");
    try {
      const r = await rendererApi.getSettings();
      const s = cloneSections(r.sections);
      setData(r);
      setDraft(s);
      parseDraftRules(s);
    } catch (e) {
      setErr(`\u8BFB\u53D6\u5931\u8D25:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }
  async function loadBot() {
    try {
      const r = await rendererApi.getBotSettings();
      setBotData(r);
      const next = cloneSections(r.sections);
      setBotDraft(next);
    } catch (e) {
      setErr(`\u8BFB\u53D6 Bot \u914D\u7F6E\u5931\u8D25:${errText(e)}`);
    }
  }
  function personaOptions() {
    return botFiles.persona.map((file) => ({ value: file.name, label: file.name }));
  }
  function chatDefaultModelOptions() {
    const seen = /* @__PURE__ */ new Set();
    const options = [];
    for (const group of logicalModels) {
      if (group.model.trim() === "" || seen.has(group.model)) continue;
      seen.add(group.model);
      options.push({
        value: `as-one/${group.model}`,
        label: `${group.display_name ?? group.model}\uFF08\u903B\u8F91\u6A21\u578B\uFF09`
      });
    }
    options.sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
    return options;
  }
  function botSelectRow(section, key, label, emptyLabel, options) {
    const value = botDraft[section]?.[key] ?? "";
    const opts = value !== "" && !options.some((option) => option.value === value) ? [{ value, label: value }, ...options] : options;
    return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_react19.default.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: label }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "v", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        SettingsSelect,
        {
          label,
          value,
          busy,
          emptyLabel,
          popoverClassName: "bot-popover",
          options: opts,
          onChange: (next) => setBotValue(section, { key, kind: "str", label }, next)
        }
      ) })
    ] }, key);
  }
  function signinTimeDisplay(d) {
    const enabled = d["bot.mhy"]?.["bot.mhy.signin.enabled"];
    const time = d["bot.mhy"]?.["bot.mhy.signin.time"] ?? "";
    return enabled === "true" || enabled === "1" ? time : "";
  }
  function botSecretField(section, key, placeholder, showStatus = true) {
    const spec = botSpec(key);
    if (!spec) return null;
    const value = botDraft[section]?.[key] ?? "";
    const configured = value.trim() !== "";
    return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_react19.default.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "k", children: [
        spec.label,
        showStatus ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: `pill${configured ? " ok" : ""}`, children: configured ? "\u5DF2\u914D\u7F6E" : "\u672A\u914D\u7F6E" }) : null
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "v", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        SecretInput,
        {
          value,
          busy,
          placeholder,
          onChange: (next) => setBotValue(section, spec, next)
        }
      ) })
    ] }, key);
  }
  function botSpec(key) {
    return botData?.specs.find((spec) => !spec.hidden && spec.key === key);
  }
  async function loadSessionTitles(rows) {
    const ids = Array.from(new Set(rows.map((r) => r.session.trim()).filter((s) => s !== "")));
    if (ids.length === 0) {
      setSessionTitles({});
      return;
    }
    const lists = await Promise.all(
      ids.map((id) => rendererApi.searchBotSessions(id).catch(() => []))
    );
    const next = {};
    ids.forEach((id, i) => {
      const hit = lists[i]?.find((s) => s.id === id);
      if (hit && hit.title.trim() !== "") next[id] = hit.title.trim();
    });
    setSessionTitles(next);
  }
  async function loadBindings() {
    try {
      const r = await rendererApi.getBotBindings();
      setBindings(r);
      if (r.bindings.length > 0) {
        const realRows = r.bindings.map((b) => ({ ...b, wakeWords: [...b.wakeWords] }));
        setBindingsDraft(realRows);
        setBindingsMsg("");
        void loadSessionTitles(realRows);
        return;
      }
      setBindingsDraft([]);
      setBindingsMsg("");
    } catch (e) {
      setBindingsMsg(`\u8BFB\u53D6\u7ED1\u5B9A\u8868\u5931\u8D25:${errText(e)}`);
    }
  }
  async function unbindBinding(row) {
    if (!window.confirm(`\u89E3\u9664\u7ED1\u5B9A\u300C${row.route}\u300D\uFF1F
\u8BE5\u8DEF\u7531\u5C06\u4E0D\u518D\u8DEF\u7531\u4EFB\u4F55\u6D88\u606F\uFF08\u4F1A\u8BDD\u672C\u8EAB\u4E0D\u4F1A\u88AB\u5220\u9664\uFF09\u3002`)) return;
    const next = bindingsDraft.filter((b) => b.route !== row.route);
    setBindingsDraft(next);
    try {
      const r = await rendererApi.saveBotBindings(next);
      if (!r.ok) throw new Error(r.message || "\u89E3\u9664\u5931\u8D25");
      await loadBindings();
      setBindingsMsg(`\u5DF2\u89E3\u9664\u300C${row.route}\u300D`);
    } catch (e) {
      await loadBindings();
      setBindingsMsg(`\u89E3\u9664\u5931\u8D25:${errText(e)}`);
    }
  }
  async function loadNewBindingData() {
    setTargetsLoading(true);
    try {
      const [targets, ws] = await Promise.all([rendererApi.listBotTargets(), rendererApi.listBotWorkspaces()]);
      setTargetList(targets);
      setWorkspaces(ws);
    } catch (e) {
      setTargetList(null);
      setAddBindingMsg(`\u8BFB\u53D6 SL \u5217\u8868\u5931\u8D25:${errText(e)}\uFF08\u76EE\u6807\u53EF\u624B\u5DE5\u586B\u5199 openid\uFF09`);
    } finally {
      setTargetsLoading(false);
    }
  }
  function openNewBinding() {
    setAddBindingOpen(true);
    setAddBindingMsg("");
    setAddTargetId("");
    setAddTargetManual(false);
    setAddSessionSource("existing");
    setExistingSessions([]);
    setExistingQuery("");
    setExistingSessionId("");
    setNewTitle("");
    setNewPath("");
    void loadNewBindingData();
  }
  function closeAddBinding() {
    setAddBindingOpen(false);
    setAddBindingMsg("");
  }
  async function searchExistingSessions() {
    const q = existingQuery.trim();
    if (q === "") {
      setExistingSessions([]);
      setExistingSessionId("");
      setAddBindingMsg("\u8BF7\u5148\u8F93\u5165\u4F1A\u8BDD\u6807\u9898\u6216 ID \u5173\u952E\u8BCD");
      return;
    }
    try {
      const rows = await rendererApi.searchBotSessions(q);
      setExistingSessions(rows);
      setExistingSessionId("");
      if (rows.length === 0) setAddBindingMsg("\u6CA1\u6709\u5339\u914D\u7684\u4F1A\u8BDD\uFF08\u6807\u9898/ID \u5B50\u4E32\uFF09");
    } catch (e) {
      setExistingSessions([]);
      setAddBindingMsg(`\u641C\u7D22\u4F1A\u8BDD\u5931\u8D25:${errText(e)}`);
    }
  }
  async function submitNewBinding() {
    const id = addTargetId.trim();
    const route = addTargetKind === "private" ? `private:${id}` : `group:${id}`;
    if (!/^(private|group):.+$/.test(route)) {
      setAddBindingMsg("\u8BF7\u9009\u62E9\u6216\u586B\u5199\u76EE\u6807 openid\uFF08\u597D\u53CB/\u7FA4\uFF09");
      return;
    }
    if (addSessionSource === "existing" && existingSessionId.trim() === "") {
      setAddBindingMsg("\u8BF7\u9009\u62E9\u5DF2\u6709\u4F1A\u8BDD");
      return;
    }
    if (addSessionSource === "new" && newPath.trim() === "") {
      setAddBindingMsg("\u8BF7\u586B\u5199\u4F1A\u8BDD\u4F4D\u7F6E\uFF08\u5DF2\u6709\u76EE\u5F55\uFF09");
      return;
    }
    setCreating(true);
    setAddBindingMsg("");
    try {
      const binding = { route };
      let r;
      if (addSessionSource === "existing") {
        r = await rendererApi.bindBotSession({ sessionId: existingSessionId.trim(), binding, route });
      } else {
        r = await rendererApi.createAndBindBotSession({
          title: newTitle.trim() || void 0,
          location: { kind: newLocationKind, path: newPath.trim() },
          binding,
          route
        });
      }
      if (!r.ok) {
        const detail = ("error" in r ? r.error : void 0) || ("message" in r ? r.message : void 0) || "\u65B0\u589E\u7ED1\u5B9A\u5931\u8D25";
        throw new Error(String(detail));
      }
      setAddBindingMsg(
        r.warning ? `\u5DF2\u521B\u5EFA\u4F1A\u8BDD\uFF08\u6807\u9898\u672A\u751F\u6548\uFF09:${r.warning}\uFF1B\u7ED1\u5B9A\u300C${route}\u300D` : `\u5DF2\u65B0\u589E\u7ED1\u5B9A\u300C${route}\u300D`
      );
      await loadBindings();
      closeAddBinding();
    } catch (e) {
      setAddBindingMsg(`\u65B0\u589E\u7ED1\u5B9A\u5931\u8D25:${errText(e)}`);
    } finally {
      setCreating(false);
    }
  }
  async function refreshBotFiles(kind) {
    try {
      const files = await rendererApi.listBotFiles(kind);
      setBotFiles((prev) => ({ ...prev, [kind]: files }));
    } catch (e) {
      setBotFilesMsg(`\u8BFB\u53D6${kind === "persona" ? "\u4EBA\u8BBE" : kind === "audio" ? "\u97F3\u9891" : "\u6A21\u5F0F\u8BF4\u660E"}\u6587\u4EF6\u5E93\u5931\u8D25:${errText(e)}`);
    }
  }
  async function refreshAllBotFiles() {
    await Promise.all([
      refreshBotFiles("persona"),
      refreshBotFiles("audio"),
      refreshBotFiles("prompt")
    ]);
  }
  async function loadSigninCandidates() {
    try {
      const r = await rendererApi.getBotSigninCandidateAccounts();
      setSigninCandidates(r);
      const draft2 = {};
      for (const a of r.accounts) draft2[a.ltuid] = a.enabled;
      setSigninEnabledDraft(draft2);
      if (r.error) setSigninMsg(r.error);
    } catch (e) {
      setSigninCandidates(null);
      setSigninMsg(`\u8BFB\u53D6\u7B7E\u5230\u8D26\u53F7\u5217\u8868\u5931\u8D25:${errText(e)}`);
    }
  }
  async function saveSigninLtuids() {
    const all = signinCandidates?.accounts.map((a) => a.ltuid) ?? [];
    const ltuids = Array.from(/* @__PURE__ */ new Set([...all, ...signinManualRows])).filter((l) => signinEnabledDraft[l] === true).sort();
    try {
      const r = await rendererApi.saveSigninLtuids(ltuids);
      if (!r.ok) throw new Error(r.message || "\u4FDD\u5B58\u5931\u8D25");
      setSigninMsg(r.message ?? "");
      await loadSigninCandidates();
    } catch (e) {
      setSigninMsg(`\u4FDD\u5B58\u81EA\u52A8\u7B7E\u5230\u540D\u5355\u5931\u8D25:${errText(e)}`);
    }
  }
  function switchSigninEnabled(ltuid) {
    setSigninEnabledDraft((d) => ({ ...d, [ltuid]: d[ltuid] === void 0 ? true : !d[ltuid] }));
  }
  async function deleteSigninAccountRow(ltuid) {
    if (!window.confirm(
      `\u5220\u9664\u8D26\u53F7\u300C${ltuid}\u300D\uFF1F
\u5C06\u4ECE Yunzai \u6570\u636E\u5E93\u5F7B\u5E95\u5220\u9664\u8BE5\u8D26\u53F7\u53CA\u5176\u767B\u5F55 CK\uFF0C\u4E0D\u53EF\u6062\u590D\u3002`
    )) {
      return;
    }
    try {
      const r = await rendererApi.deleteSigninAccount(ltuid);
      if (!r.ok) throw new Error(r.message || "\u5220\u9664\u5931\u8D25");
      setSigninMsg(r.message ?? "");
      await loadSigninCandidates();
    } catch (e) {
      setSigninMsg(`\u5220\u9664\u8D26\u53F7\u5931\u8D25:${errText(e)}`);
    }
  }
  function addSigninLtuids() {
    const next = String(signinDraft || "").split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    if (next.length === 0) return;
    const known = new Set((signinCandidates?.accounts ?? []).map((a) => a.ltuid));
    const fresh = next.filter((l) => !known.has(l));
    setSigninManualRows((rows) => Array.from(/* @__PURE__ */ new Set([...rows, ...fresh])));
    setSigninEnabledDraft((d) => {
      const nd = { ...d };
      for (const l of next) nd[l] = true;
      return nd;
    });
    setSigninDraft("");
  }
  async function unbindOwner() {
    if (!window.confirm(
      "\u89E3\u9664\u4E3B\u4EBA\u7ED1\u5B9A\uFF1F\n\u89E3\u9664\u540E\uFF0C\u4E0B\u4E00\u4F4D\u5728\u79C1\u804A\u53D1\u300C/\u7ED1\u5B9A <one_api_key>\u300D\u7684\u4EBA\u5C06\u6210\u4E3A\u65B0\u4E3B\u4EBA\uFF1B\u6B64\u64CD\u4F5C\u4E0D\u53EF\u64A4\u9500\u3002"
    )) {
      return;
    }
    try {
      const r = await rendererApi.saveBotSettings({ "bot.owner.openid": "" });
      if (!r.ok) throw new Error(r.message || "\u89E3\u9664\u5931\u8D25");
      await loadBot();
      setMsg("\u5DF2\u89E3\u9664\u4E3B\u4EBA\u7ED1\u5B9A");
    } catch (e) {
      setErr(`\u89E3\u9664\u4E3B\u4EBA\u7ED1\u5B9A\u5931\u8D25:${errText(e)}`);
    }
  }
  async function refreshIdentities() {
    if (identityRefreshing) return;
    setIdentityRefreshing(true);
    setIdentityMsg("");
    let refreshedCount;
    let failedCount;
    try {
      const r = await rendererApi.refreshBotIdentities();
      if (!r.ok) {
        const detail = r.error?.trim();
        setIdentityMsg(detail !== void 0 && detail !== "" ? detail : "\u540E\u7AEF\u672A\u63A5\u5165\u6635\u79F0\u5237\u65B0\uFF08botIdentityRefresh \u672A\u6CE8\u5165\uFF09\uFF0C\u672C\u6B21\u672A\u5237\u65B0\u4EFB\u4F55\u6635\u79F0");
        setIdentityRefreshing(false);
        return;
      }
      refreshedCount = r.refreshed;
      failedCount = r.failed;
    } catch (e) {
      setIdentityMsg(`\u540E\u7AEF\u672A\u54CD\u5E94:${errText(e)}`);
      setIdentityRefreshing(false);
      return;
    }
    if (failedCount > 0) {
      setIdentityMsg(`\u5237\u65B0 ${refreshedCount} \u4E2A\uFF0C\u5931\u8D25 ${failedCount} \u4E2A`);
    } else {
      setIdentityMsg(refreshedCount > 0 ? `\u5DF2\u5237\u65B0 ${refreshedCount} \u4E2A\u6635\u79F0` : "\u5DF2\u5237\u65B0 0 \u4E2A\u6635\u79F0\uFF08\u540D\u5355\u4E3A\u7A7A\u6216\u5747\u5DF2\u662F\u6700\u65B0\uFF09");
    }
    try {
      await loadBot();
      await loadBindings();
    } catch (e) {
      setIdentityMsg(`\u6635\u79F0\u5DF2\u5237\u65B0\uFF0C\u4F46\u91CD\u62C9\u8BBE\u7F6E/\u7ED1\u5B9A\u5931\u8D25:${errText(e)}`);
    } finally {
      setIdentityRefreshing(false);
    }
  }
  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
  async function handleBotFileUpload(kind, file) {
    try {
      const base64 = await readFileAsBase64(file);
      const r = await rendererApi.importBotFile(kind, file.name, base64);
      if (!r.ok) {
        setBotFilesMsg(r.message || "\u5BFC\u5165\u5931\u8D25");
        return { ok: false, message: r.message || "\u5BFC\u5165\u5931\u8D25" };
      }
      setBotFilesMsg("");
      await refreshBotFiles(kind);
      return { ok: true };
    } catch (e) {
      const message = `\u5BFC\u5165\u5931\u8D25:${errText(e)}`;
      setBotFilesMsg(message);
      return { ok: false, message };
    }
  }
  async function handleBotFileRename(kind, oldName, newName) {
    try {
      const r = await rendererApi.renameBotFile(kind, oldName, newName);
      if (!r.ok) {
        setBotFilesMsg(r.message || "\u91CD\u547D\u540D\u5931\u8D25");
        return;
      }
      setBotFilesMsg("");
      await refreshBotFiles(kind);
      setBindingsDraft((rows) => rows.map((row) => {
        if (kind === "persona" && row.personaPath === oldName) return { ...row, personaPath: newName };
        if (kind === "prompt" && row.modePromptPath === oldName) return { ...row, modePromptPath: newName };
        return row;
      }));
    } catch (e) {
      setBotFilesMsg(`\u91CD\u547D\u540D\u5931\u8D25:${errText(e)}`);
    }
  }
  async function handleBotFileDelete(kind, name2) {
    const referenced = bindingsDraft.some(
      (row) => kind === "persona" && row.personaPath === name2 || kind === "prompt" && row.modePromptPath === name2
    );
    if (referenced && !window.confirm(`\u5F53\u524D\u7ED1\u5B9A\u8349\u7A3F\u4ECD\u5F15\u7528\u300C${name2}\u300D\uFF0C\u5220\u9664\u540E\u8BE5\u5F15\u7528\u5C06\u5931\u6548\u3002\u4ECD\u8981\u5220\u9664\u5417\uFF1F`)) return;
    try {
      const r = await rendererApi.deleteBotFile(kind, name2);
      if (!r.ok) {
        setBotFilesMsg(r.message || "\u5220\u9664\u5931\u8D25");
        return;
      }
      setBotFilesMsg("");
      await refreshBotFiles(kind);
      setBindingsDraft((rows) => rows.map((row) => {
        if (kind === "persona" && row.personaPath === name2) return { ...row, personaPath: "" };
        if (kind === "prompt" && row.modePromptPath === name2) return { ...row, modePromptPath: "" };
        return row;
      }));
    } catch (e) {
      setBotFilesMsg(`\u5220\u9664\u5931\u8D25:${errText(e)}`);
    }
  }
  async function loadReqLog() {
    try {
      const r = await rendererApi.getRequestLog();
      setReqLog(r);
      setReqLogDraft({
        retention_days: String(r.retention_days),
        max_total_mb: String(r.max_total_mb)
      });
    } catch (e) {
      setLogMsg(`\u8BFB\u53D6\u8BF7\u6C42\u65E5\u5FD7\u72B6\u6001\u5931\u8D25:${errText(e)}`);
      if (reqLog) {
        setReqLogDraft({
          retention_days: String(reqLog.retention_days),
          max_total_mb: String(reqLog.max_total_mb)
        });
      }
    }
  }
  async function loadDeployments() {
    try {
      const r = await rendererApi.getDeployments();
      setDeployments(r.deployments);
    } catch {
    }
  }
  async function loadLogicalModels() {
    try {
      setLogicalModels(await rendererApi.getLogicalModels());
    } catch {
    }
  }
  import_react19.default.useEffect(() => {
    void load();
    void loadBot();
  }, []);
  const tabLoadedRef = import_react19.default.useRef({});
  import_react19.default.useEffect(() => {
    if (activeTab === "scheduler") {
      void loadDeployments();
      void loadLogicalModels();
    } else if (activeTab === "misc") {
      if (!tabLoadedRef.current.misc) {
        tabLoadedRef.current.misc = true;
        void loadReqLog();
      }
      void loadLogicalModels();
    } else if (activeTab === "bot") {
      if (!tabLoadedRef.current.bot) {
        tabLoadedRef.current.bot = true;
        void loadBindings();
        void refreshAllBotFiles();
        void loadSigninCandidates();
      }
    } else if (activeTab === "yunzai") {
      if (!tabLoadedRef.current.yunzai) {
        tabLoadedRef.current.yunzai = true;
        void loadSigninCandidates();
      }
    }
  }, [activeTab]);
  function setValue(section, spec, raw) {
    const val = spec.kind === "bool" ? raw ? "true" : "false" : String(raw);
    setDraft((d) => ({ ...d, [section]: { ...d[section] ?? {}, [spec.key]: val } }));
  }
  function setBotValue(section, spec, raw) {
    const val = spec.kind === "bool" ? raw ? "true" : "false" : String(raw);
    setBotDraft((d) => ({ ...d, [section]: { ...d[section] ?? {}, [spec.key]: val } }));
  }
  function botChangedPayload() {
    const out = {};
    if (!botData) return out;
    for (const section of Object.keys(botDraft)) {
      const orig = botData.sections[section] ?? {};
      for (const key of Object.keys(botDraft[section])) {
        if (JSON.stringify(botDraft[section][key]) !== JSON.stringify(orig[key])) {
          (out[section] ??= {})[key] = botDraft[section][key];
        }
      }
    }
    const mhyOrig = botData.sections["bot.mhy"] ?? {};
    const origEnabled = mhyOrig["bot.mhy.signin.enabled"] ?? "1";
    const origDisplay = origEnabled === "true" || origEnabled === "1" ? mhyOrig["bot.mhy.signin.time"] ?? "" : "";
    const display = signinTimeDisplay(botDraft);
    if (display !== origDisplay) {
      out["bot.mhy"] ??= {};
      if (display === "") {
        out["bot.mhy"]["bot.mhy.signin.enabled"] = "0";
      } else {
        out["bot.mhy"]["bot.mhy.signin.time"] = display;
        out["bot.mhy"]["bot.mhy.signin.enabled"] = "1";
      }
    }
    const mediaOrig = botData.sections["bot.media"] ?? {};
    const mediaCountDef = BOT_SETTING_FIELDS.find((s) => s.key === "bot.media.keep.count")?.def ?? "200";
    const mediaDaysDef = BOT_SETTING_FIELDS.find((s) => s.key === "bot.media.keep.days")?.def ?? "0";
    const mediaCount = sanitizeBoundedInt(
      botDraft["bot.media"]?.["bot.media.keep.count"] ?? "",
      mediaCountDef,
      0,
      1e5
    );
    const mediaDays = sanitizeBoundedInt(
      botDraft["bot.media"]?.["bot.media.keep.days"] ?? "",
      mediaDaysDef,
      0,
      3650
    );
    if (mediaCount !== (mediaOrig["bot.media.keep.count"] ?? "200")) {
      (out["bot.media"] ??= {})["bot.media.keep.count"] = mediaCount;
    }
    if (mediaDays !== (mediaOrig["bot.media.keep.days"] ?? "0")) {
      (out["bot.media"] ??= {})["bot.media.keep.days"] = mediaDays;
    }
    return out;
  }
  function botTotalChanged() {
    if (!botData) return 0;
    let n2 = 0;
    for (const section of Object.keys(botDraft)) {
      const orig = botData.sections[section] ?? {};
      for (const key of Object.keys(botDraft[section])) {
        if (JSON.stringify(botDraft[section][key]) !== JSON.stringify(orig[key])) n2++;
      }
    }
    return n2;
  }
  async function saveBot() {
    const signinDisplay = signinTimeDisplay(botDraft);
    if (signinDisplay !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(signinDisplay)) {
      setErr("\u81EA\u52A8\u7B7E\u5230\u65F6\u95F4\u5FC5\u987B\u662F HH:MM\uFF0824 \u5C0F\u65F6\u5236\uFF0C00:00\u201323:59\uFF09");
      return;
    }
    const payload = botChangedPayload();
    if (Object.keys(payload).length === 0) {
      setMsg("\u6CA1\u6709 Bot \u914D\u7F6E\u6539\u52A8");
      return;
    }
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const r = await rendererApi.saveBotSettings(payload);
      setMsg(r.message || "\u5DF2\u4FDD\u5B58");
      await loadBot();
    } catch (e) {
      setErr(`\u4FDD\u5B58 Bot \u914D\u7F6E\u5931\u8D25:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }
  function changedPayload() {
    const out = {};
    if (!data) return out;
    for (const section of Object.keys(draft)) {
      const orig = data.sections[section] ?? {};
      for (const key of Object.keys(draft[section])) {
        if (JSON.stringify(draft[section][key]) !== JSON.stringify(orig[key])) {
          (out[section] ??= {})[key] = draft[section][key];
        }
      }
    }
    return out;
  }
  function totalChanged() {
    if (!data) return 0;
    let n2 = 0;
    for (const section of Object.keys(draft)) {
      const orig = data.sections[section] ?? {};
      for (const key of Object.keys(draft[section])) {
        if (JSON.stringify(draft[section][key]) !== JSON.stringify(orig[key])) n2++;
      }
    }
    return n2;
  }
  async function save() {
    let groups = ruleGroups;
    const problem = rulesProblem(groups);
    if (problem) {
      setErr(problem);
      return;
    }
    const rulesFields = serializeRulesByKey(groups);
    const profilesJson = serializeProfiles(groups);
    console.log(
      "[\u8C03\u5EA6\u89C4\u5219] \u4FDD\u5B58 - \u6E05\u6D17\u540E\u6700\u7EC8 JSON:",
      JSON.stringify(
        {
          ...JSON.parse(serializeGroups(groups)),
          "scheduler.window_profiles": JSON.parse(profilesJson)
        },
        null,
        2
      )
    );
    setDraft((d) => ({
      ...d,
      scheduler: {
        ...d.scheduler ?? {},
        ...rulesFields,
        "scheduler.window_profiles": profilesJson
      }
    }));
    const payload = changedPayload();
    const origScheduler = data?.sections["scheduler"] ?? {};
    const schedOut = {};
    for (const key of RULES_PRIORITY_KEYS) {
      if (JSON.stringify(rulesFields[key]) !== JSON.stringify(origScheduler[key] ?? "")) {
        schedOut[key] = rulesFields[key];
      }
    }
    if (JSON.stringify(profilesJson) !== JSON.stringify(origScheduler["scheduler.window_profiles"] ?? "")) {
      schedOut["scheduler.window_profiles"] = profilesJson;
    }
    if (Object.keys(schedOut).length > 0) payload["scheduler"] = { ...payload["scheduler"] ?? {}, ...schedOut };
    if (Object.keys(payload).length === 0) {
      setMsg("\u6CA1\u6709\u6539\u52A8");
      return;
    }
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const r = await rendererApi.saveSettings(payload);
      setMsg(r.message || "\u5DF2\u4FDD\u5B58");
      await load();
    } catch (e) {
      setErr(`\u4FDD\u5B58\u5931\u8D25:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }
  function discard() {
    void load();
    void loadBot();
  }
  async function saveReqLog(contentMode) {
    setBusy(true);
    setLogMsg("");
    try {
      const r = await rendererApi.setRequestLog({ content_mode: contentMode });
      setLogMsg(r.message ?? "");
      await loadReqLog();
    } catch (e) {
      setLogMsg(`\u4FDD\u5B58\u5931\u8D25:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }
  async function commitReqLogRetention(key, raw) {
    const current = reqLog?.[key];
    if (current === void 0) return;
    const text = raw.trim();
    const n2 = Number(text);
    const isDays = key === "retention_days";
    const okValue = isDays ? Number.isInteger(n2) && n2 >= 1 && n2 <= 365 : Number.isFinite(n2) && n2 >= 1 && n2 <= 4096;
    if (text === String(current)) {
      setReqLogDraft((d) => ({ ...d, [key]: String(current) }));
      return;
    }
    if (text === "" || !okValue) {
      setLogMsg(
        isDays ? `\u4FDD\u7559\u5929\u6570\u5FC5\u987B\u662F 1-365 \u7684\u6574\u6570,\u6536\u5230:${raw || "(\u7A7A)"}\uFF08\u5DF2\u6062\u590D\u4E3A ${current}\uFF09` : `\u603B\u5927\u5C0F\u4E0A\u9650\u5FC5\u987B\u662F 1-4096 \u7684\u6570\u5B57(MB),\u6536\u5230:${raw || "(\u7A7A)"}\uFF08\u5DF2\u6062\u590D\u4E3A ${current}\uFF09`
      );
      setReqLogDraft((d) => ({ ...d, [key]: String(current) }));
      return;
    }
    if (n2 === current) {
      setReqLogDraft((d) => ({ ...d, [key]: String(current) }));
      return;
    }
    setBusy(true);
    setLogMsg("");
    try {
      const r = await rendererApi.setRequestLog({ [key]: n2 });
      if (!r.ok) setLogMsg(r.message || "\u4FDD\u5B58\u5931\u8D25");
      await loadReqLog();
    } catch (e) {
      setLogMsg(`\u4FDD\u5B58\u5931\u8D25:${errText(e)}`);
      setReqLogDraft((d) => ({ ...d, [key]: String(current) }));
    } finally {
      setBusy(false);
    }
  }
  function sectionOf(spec) {
    if (spec.section) return spec.section;
    return spec.key.includes(".") ? spec.key.slice(0, spec.key.indexOf(".")) : spec.key;
  }
  function specsOf(section) {
    if (!data) return [];
    return data.specs.filter((s) => !s.hidden && sectionOf(s) === section);
  }
  function specOf(key) {
    if (!data) return void 0;
    return data.specs.find((s) => !s.hidden && s.key === key);
  }
  function botSpecsOf(prefix) {
    if (!botData) return [];
    return botData.specs.filter((s) => !s.hidden && s.key.startsWith(prefix + "."));
  }
  function botField(section, spec, extra) {
    const value = botDraft[section]?.[spec.key] ?? "";
    const on = value === "true" || value === "1";
    let control;
    if (spec.kind === "bool") {
      control = /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "setting-check", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
          "input",
          {
            type: "checkbox",
            className: "checkInput",
            checked: on,
            disabled: busy,
            onChange: (ev) => setBotValue(section, spec, ev.target.checked)
          }
        ),
        on ? "\u5DF2\u542F\u7528" : "\u5DF2\u5173\u95ED"
      ] });
    } else if (spec.kind === "enum") {
      control = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        SettingsSelect,
        {
          label: spec.label,
          value,
          busy,
          popoverClassName: "bot-popover",
          options: (spec.options ?? []).map((opt) => ({ value: opt.value, label: opt.label })),
          onChange: (next) => setBotValue(section, spec, next)
        }
      );
    } else if ((spec.suggestions ?? []).length > 0) {
      const base = (spec.suggestions ?? []).map((option) => ({ value: option.value, label: option.label }));
      const chimeNone = base.find((option) => option.value === "none");
      const suggestions = section === "bot.chime" ? [
        { value: "", label: "\u5185\u7F6E\u97F3", group: "\u5185\u7F6E\u97F3" },
        ...base.filter((option) => option.value !== "none").map((option) => ({ ...option, group: "\u5185\u7F6E\u97F3" })),
        { value: "", label: "\u81EA\u9009\u97F3\u9891", group: "\u81EA\u9009\u97F3\u9891" },
        ...botFiles.audio.map((file) => ({
          value: `~/.as-one/audio/${file.name}`,
          label: file.name,
          group: "\u81EA\u9009\u97F3\u9891"
        })),
        ...chimeNone !== void 0 ? [chimeNone] : []
      ] : base;
      control = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        SuggestionInput,
        {
          label: spec.label,
          value,
          busy,
          popoverClassName: "bot-popover",
          suggestions: suggestions.map((option) => ({ value: option.value, label: option.label, group: option.group })),
          soundPreview: section === "bot.chime",
          onChange: (next) => setBotValue(section, spec, next)
        }
      );
    } else {
      control = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        "input",
        {
          className: "input",
          type: spec.kind === "int" || spec.kind === "float" ? "number" : "text",
          min: spec.min,
          max: spec.max,
          value,
          disabled: busy,
          onChange: (ev) => setBotValue(section, spec, ev.target.value)
        }
      );
    }
    return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_react19.default.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: spec.label }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "v", children: [
        control,
        extra ?? null
      ] })
    ] }, spec.key);
  }
  function field(section, spec, wide = false) {
    const value = draft[section]?.[spec.key] ?? "";
    const kind = spec.kind;
    const on = value === "true" || value === "1";
    let control;
    if (kind === "bool") {
      control = /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "setting-check", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
          "input",
          {
            type: "checkbox",
            className: "checkInput",
            checked: on,
            disabled: busy,
            onChange: (ev) => setValue(section, spec, ev.target.checked)
          }
        ),
        on ? "\u5DF2\u542F\u7528" : "\u5DF2\u5173\u95ED"
      ] });
    } else if (kind === "enum") {
      control = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        SettingsSelect,
        {
          label: spec.label,
          value,
          busy,
          options: (spec.options ?? []).map((opt) => ({ value: opt.value, label: opt.label })),
          onChange: (next) => setValue(section, spec, next)
        }
      );
    } else if (kind === "json") {
      control = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        "textarea",
        {
          className: "input setting-json",
          rows: 3,
          value,
          disabled: busy,
          onChange: (ev) => setValue(section, spec, ev.target.value)
        }
      );
    } else {
      const suggestions = spec.suggestions ?? [];
      if (spec.many === true) {
        control = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
          MultiValueInput,
          {
            label: spec.label,
            value,
            busy,
            suggestions: suggestions.map((s) => ({ value: s.value, label: s.label })),
            onChange: (next) => setValue(section, spec, next)
          }
        );
      } else if (suggestions.length > 0) {
        control = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
          SuggestionInput,
          {
            label: spec.label,
            value,
            busy,
            suggestions: suggestions.map((s) => ({ value: s.value, label: s.label })),
            onChange: (next) => setValue(section, spec, next)
          }
        );
      } else {
        control = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
          "input",
          {
            className: "input",
            type: kind === "int" || kind === "float" ? "number" : "text",
            min: spec.min,
            max: spec.max,
            step: kind === "float" ? "0.1" : void 0,
            value,
            disabled: busy,
            onChange: (ev) => setValue(section, spec, ev.target.value)
          }
        );
      }
    }
    return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_react19.default.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: spec.label }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "v", children: [
        control,
        spec.help !== void 0 && spec.help !== "" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "field-help", children: spec.help }) : null
      ] })
    ] }, spec.key);
  }
  function retryGroups() {
    const pick = (keys) => keys.map((k) => specOf(k)).filter((s) => s !== void 0);
    return [
      {
        title: "\u9000\u907F\u5F62\u72B6",
        fields: pick([
          "retry.base_backoff_s",
          "retry.max_backoff_s",
          "retry.factor",
          "retry.jitter_ratio"
        ])
      },
      // ⭐「请求超时时间」(real.wait_budget_s)归在本小节;契约无此字段时 pick 过滤后自然缺席。
      // ⚠️ 2026-11-09:WorkBuddy 的「账号最小请求间隔」已从设置项**移除**
      // (写死在 core 的 `ACCOUNT_MIN_INTERVAL_MS` = 4 秒)—— 它是账号安全下限,
      // 不该让用户调成 0 把节流关掉(那正是 11140 封号的成因)。
      // ⚠️ `retry.logical_cooldown`(泛用冷却兜底)2026-12-15 起**不在设置页**:
      // hidden=true,引擎自动处理(规则没匹配时用它的值,缺省 15 分钟)。
      // ⚠️ 2026-12-16 用户定案「429 重试策略仅按我提供的配置方法,按设定间隔重试」
      // ⇒ 429 的全局等待参数已移除(429 的等待由规则里的冷却秒数决定),只留
      // 「429 同端点重试上限」(次数上限,不是等待间隔)。
      // ⚠️ 2026-12-17 EditHere 批注:`retry.max_honored_retry_after_s`(Retry-After
      // 采纳上限,单位小时)从本组移出 —— 与 codesField 同款独立整行,排在
      // 「默认可重试错误」之下、退避曲线图之上(用户拖框指定的位置)。
      {
        title: "\u91CD\u8BD5\u6B21\u6570",
        fields: pick([
          "real.wait_budget_s",
          "retry.logical_max",
          "retry.real_max",
          "retry.rate_limit_max_retries",
          "retry.max_failover_attempts",
          "retry.logical_switch_delay_s",
          "retry.reset_deadline_min_lead_s"
        ])
      }
    ];
  }
  const providerOptions = [...new Set(deployments.map((d) => d.provider))].sort();
  function modelOptionsFor(provider) {
    const src = provider ? deployments.filter((d) => d.provider === provider) : deployments;
    return [...new Set(src.map((d) => d.model))].sort();
  }
  const ruleProfiles = ruleGroups.profiles;
  const schedListRef = import_react19.default.useRef(null);
  const dragStateRef = import_react19.default.useRef(null);
  const [dragActive, setDragActive] = import_react19.default.useState(false);
  const [dragOutside, setDragOutside] = import_react19.default.useState(false);
  function measureSchedGap(items) {
    for (let i = 0; i + 1 < items.length; i += 1) {
      const gap = items[i + 1].top - (items[i].top + items[i].height);
      if (gap > 0) return gap;
    }
    return 8;
  }
  function onHandlePointerDown(tier, index, e) {
    if (e.button !== 0 || dragStateRef.current !== null) return;
    const root = schedListRef.current;
    if (root === null) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
    }
    const liEls = [...root.children];
    if (liEls.length === 0) return;
    const items = liEls.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        top: r.top,
        bottom: r.bottom,
        height: r.height,
        tier: el.dataset.tier ?? void 0,
        sepTier: el.dataset.sepTier ?? void 0,
        rowIndex: el.dataset.index !== void 0 ? Number(el.dataset.index) : void 0
      };
    });
    const srcFlat = items.findIndex((it) => it.tier === tier && it.rowIndex === index);
    if (srcFlat < 0) return;
    dragStateRef.current = {
      pointerId: e.pointerId,
      srcTier: tier,
      srcIndex: index,
      srcFlat,
      srcTop: items[srcFlat].top,
      srcHeight: items[srcFlat].height,
      started: false,
      startX: e.clientX,
      startY: e.clientY,
      ul: root,
      scrollY0: window.scrollY,
      gap: measureSchedGap(items),
      items,
      liEls,
      lastDeltas: /* @__PURE__ */ new Map(),
      target: null,
      outside: false
    };
  }
  function startSchedDrag(d) {
    d.started = true;
    d.liEls[d.srcFlat].classList.add("isDragSource");
    d.ul.classList.add("isDragging");
    setDragActive(true);
  }
  function tierInsertAt(d, pointerY) {
    const tiers = ["free", "expiry", "degrade", "disabled"];
    let hit = null;
    let lastStartTier = null;
    for (const key of tiers) {
      const rows = d.items.filter((it) => it.tier === key);
      const sep = d.items.find((it) => it.sepTier === key);
      const start = sep !== void 0 ? Math.min(sep.top, rows[0]?.top ?? sep.top) : rows[0]?.top ?? Infinity;
      const end = sep !== void 0 ? Math.max(sep.bottom, rows[rows.length - 1]?.bottom ?? sep.bottom) : rows[rows.length - 1]?.bottom ?? -Infinity;
      if (pointerY >= start && pointerY <= end) {
        hit = {
          tier: key,
          insertAt: insertIndexAt(
            rows.map((it) => ({ top: it.top, bottom: it.top + it.height })),
            pointerY
          )
        };
        break;
      }
      if (pointerY >= start) lastStartTier = key;
    }
    if (hit !== null) return hit;
    if (lastStartTier !== null) {
      const rows = d.items.filter((it) => it.tier === lastStartTier);
      return {
        tier: lastStartTier,
        insertAt: insertIndexAt(
          rows.map((it) => ({ top: it.top, bottom: it.top + it.height })),
          pointerY
        )
      };
    }
    return { tier: tiers[0], insertAt: 0 };
  }
  function writeFlatDeltas(d) {
    const t = d.target;
    if (t === null) return;
    const tierRows = d.items.filter((it) => it.tier === t.tier);
    const rowsExSrc = t.tier === d.srcTier ? tierRows.filter((it) => !(it.tier === d.srcTier && it.rowIndex === d.srcIndex)) : tierRows;
    const sep = d.items.find((it) => it.sepTier === t.tier);
    const tierStartY = tierRows[0]?.top ?? (sep !== void 0 ? sep.top + sep.height + d.gap : 0);
    const insertAtAdj = t.tier === d.srcTier && t.insertAt > d.srcIndex ? t.insertAt - 1 : t.insertAt;
    const occupy = d.srcHeight + d.gap;
    const slotTop = slotTopOf(rowsExSrc, insertAtAdj, tierStartY, d.gap, d.srcTop, occupy);
    const deltas = flatItemDeltas(d.items, d.srcTop, slotTop, occupy);
    d.items.forEach((_, i) => {
      if (i === d.srcFlat) return;
      const delta = deltas.get(i) ?? 0;
      if (d.lastDeltas.get(i) === delta) return;
      d.lastDeltas.set(i, delta);
      d.liEls[i].style.transform = delta === 0 ? "" : `translateY(${delta}px)`;
    });
  }
  function onHandlePointerMove(e) {
    const d = dragStateRef.current;
    if (d === null || d.pointerId !== e.pointerId) return;
    if (!d.started) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
      startSchedDrag(d);
    }
    e.preventDefault();
    if (e.clientY < 80) window.scrollBy(0, -12);
    else if (e.clientY > window.innerHeight - 80) window.scrollBy(0, 12);
    const scrollDelta = window.scrollY - d.scrollY0;
    d.target = tierInsertAt(d, pointerYInStartViewport(e.clientY, window.scrollY, d.scrollY0));
    writeFlatDeltas(d);
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY + scrollDelta;
    d.liEls[d.srcFlat].style.transform = `translate(${dx}px, ${dy}px) scale(1.01)`;
    const outside = outsideRect(d.ul.getBoundingClientRect(), e.clientX, e.clientY, 8);
    if (outside !== d.outside) {
      d.outside = outside;
      setDragOutside(outside);
    }
  }
  function cleanupSchedDragDom(d) {
    d.ul.classList.remove("isDragging");
    d.liEls[d.srcFlat]?.classList.remove("isDragSource");
    for (const el of d.liEls) el.style.transform = "";
    d.lastDeltas.clear();
  }
  function onHandlePointerUp(e) {
    const d = dragStateRef.current;
    dragStateRef.current = null;
    if (d === null || !d.started) return;
    const outside = outsideRect(d.ul.getBoundingClientRect(), e.clientX, e.clientY, 8);
    cleanupSchedDragDom(d);
    if (outside) {
      removeTier(d.srcTier, d.srcIndex);
    } else if (d.target !== null) {
      dragMoveRule({ tier: d.srcTier, index: d.srcIndex }, d.target);
    }
    setDragOutside(false);
    setDragActive(false);
  }
  function onHandlePointerCancel(e) {
    const d = dragStateRef.current;
    dragStateRef.current = null;
    if (d !== null && d.started) cleanupSchedDragDom(d);
    setDragOutside(false);
    setDragActive(false);
  }
  import_react19.default.useEffect(() => {
    if (!dragActive) return;
    const cancel = () => {
      const d = dragStateRef.current;
      dragStateRef.current = null;
      if (d !== null) cleanupSchedDragDom(d);
      setDragOutside(false);
      setDragActive(false);
    };
    const onKey = (ev) => {
      if (ev.key === "Escape") cancel();
    };
    const onBlur = () => cancel();
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [dragActive]);
  import_react19.default.useEffect(() => {
    return () => {
      const d = dragStateRef.current;
      dragStateRef.current = null;
      if (d !== null) cleanupSchedDragDom(d);
    };
  }, []);
  function updateRules(next) {
    setRuleGroups(next);
    const rulesFields = serializeRulesByKey(next);
    setDraft((d) => ({
      ...d,
      scheduler: {
        ...d.scheduler ?? {},
        ...rulesFields,
        "scheduler.window_profiles": serializeProfiles(next)
      }
    }));
  }
  function dragMoveRule(from, to) {
    const fromList = tierList(from.tier);
    const rule = fromList[from.index];
    if (rule === void 0) return;
    if (from.tier === to.tier) {
      updateRules({ ...ruleGroups, [from.tier]: moveItemTo(fromList, from.index, to.insertAt) });
      return;
    }
    const targetList2 = [...tierList(to.tier)];
    const at = Math.max(0, Math.min(targetList2.length, to.insertAt));
    targetList2.splice(at, 0, rule);
    updateRules({
      ...ruleGroups,
      [from.tier]: fromList.filter((_, i) => i !== from.index),
      [to.tier]: targetList2
    });
  }
  function patchProfile(id, patch) {
    updateRules({
      ...ruleGroups,
      profiles: ruleGroups.profiles.map((p) => p.id === id ? { ...p, ...patch } : p)
    });
  }
  function addProfile() {
    const id = `custom-${Date.now().toString(36)}`;
    updateRules({
      ...ruleGroups,
      profiles: [...ruleGroups.profiles, { id, name: "\u65B0\u65F6\u6BB5", segments: [] }]
    });
  }
  function removeProfile(id) {
    updateRules({ ...ruleGroups, profiles: ruleGroups.profiles.filter((p) => p.id !== id) });
  }
  const TIER_KEYS = ["free", "expiry", "degrade", "disabled"];
  function tierList(key) {
    switch (key) {
      case "free":
        return ruleGroups.free;
      case "expiry":
        return ruleGroups.expiry;
      case "consume":
        return ruleGroups.consume;
      case "degrade":
        return ruleGroups.degrade;
      case "disabled":
        return ruleGroups.disabled;
    }
  }
  function patchTier(key, i, patch) {
    const next = { ...ruleGroups, [key]: tierList(key).map((r, at) => at === i ? { ...r, ...patch } : r) };
    updateRules(next);
  }
  function addTier(key) {
    updateRules({ ...ruleGroups, [key]: [...tierList(key), { provider: "", model: "", expires_at: "", profile: "" }] });
  }
  function removeTier(key, i) {
    updateRules({ ...ruleGroups, [key]: tierList(key).filter((_, at) => at !== i) });
  }
  function parseDraftRules(s) {
    const merged = {};
    for (const key of RULES_PRIORITY_KEYS) {
      const raw2 = s.scheduler?.[key] ?? "";
      if (raw2.trim() === "") continue;
      try {
        merged[key] = JSON.parse(raw2);
      } catch {
      }
    }
    const raw = JSON.stringify(merged, null, 2);
    const res = parseRules(raw);
    const groups = {
      ...res.ok ? res.groups : freshGroups(),
      profiles: parseProfiles(s.scheduler?.["scheduler.window_profiles"])
    };
    setRuleGroups(groups);
  }
  function schedulerPanels() {
    const out = [];
    const segments2 = [
      { key: "free", badge: "P1", title: "\u9AD8\u4F18\u5148" },
      { key: "expiry", badge: "P2", title: "\u6B21\u4F18\u5148" },
      { key: "degrade", badge: "P4", title: "\u4F4E\u4F18\u5148" },
      { key: "disabled", badge: "\u7981\u7528", title: "\u7981\u7528" }
    ];
    const rows = [];
    for (const seg of segments2) {
      const list = tierList(seg.key);
      rows.push(
        /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(
          "li",
          {
            className: "sched-sep",
            "data-sep-tier": seg.key,
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "rowTag sched-sep-badge", children: seg.badge }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "sched-sep-title", children: seg.title }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "card-extra", children: [
                list.length,
                " \u6761"
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "rowBtn sched-sep-add", onClick: () => addTier(seg.key), children: "\uFF0B \u6DFB\u52A0" })
            ]
          },
          `sep-${seg.key}`
        )
      );
      for (const [i, r] of list.entries()) {
        rows.push(
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
            "li",
            {
              className: "schedRowOuter",
              "data-tier": seg.key,
              "data-index": i,
              children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                RuleRow,
                {
                  rule: r,
                  profiles: ruleProfiles,
                  providerOptions,
                  modelOptions: modelOptionsFor(r.provider),
                  onHandlePointerDown: (e) => onHandlePointerDown(seg.key, i, e),
                  onHandlePointerMove,
                  onHandlePointerUp,
                  onHandlePointerCancel,
                  onPatch: (patch) => patchTier(seg.key, i, patch),
                  onRemove: () => removeTier(seg.key, i)
                }
              )
            },
            `${seg.key}-${r.provider}-${r.model}-${i}`
          )
        );
      }
    }
    out.push(
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { className: "card setting-card", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "card-head", children: [
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u8C03\u5EA6\u4F18\u5148\u7EA7" }),
          dragOutside ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "chainHint chainHintDanger", children: "\u677E\u624B\u5373\u5220\u9664" }) : null
        ] }),
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
          "ul",
          {
            className: `rows sched-rows${dragOutside ? " schedRowsOutside" : ""}`,
            ref: (el) => {
              schedListRef.current = el;
            },
            children: rows
          }
        )
      ] }, "sched-list")
    );
    return out;
  }
  function profilesCard() {
    const list = ruleGroups.profiles;
    return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { className: "card setting-card", children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "card-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u65F6\u6BB5\u914D\u7F6E" }),
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "btn btn-sm", onClick: addProfile, children: "\uFF0B \u6DFB\u52A0\u65F6\u6BB5" })
      ] }),
      list.length === 0 ? null : /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("ul", { className: "rows profileRows", children: list.map((p) => /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        ProfileCard,
        {
          profile: p,
          onPatch: (patch) => patchProfile(p.id, patch),
          onRemove: () => removeProfile(p.id)
        },
        p.id
      )) })
    ] }, "profiles");
  }
  function miscSchedCard() {
    const routeSpecs = ROUTE_KEYS.map((k) => specOf(k)).filter((s) => s !== void 0);
    const modeSpec = specOf("compaction.promptMode");
    if (pinSecondsSpec === void 0 && routeSpecs.length === 0 && modeSpec === void 0) return null;
    const names = logicalModels.map((m) => m.model).filter((m) => m !== "").sort();
    const labelOf3 = (name2) => {
      const hit = logicalModels.find((m) => m.model === name2);
      return hit?.display_name && hit.display_name !== name2 ? `${hit.display_name}(${name2})` : name2;
    };
    return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { className: "card setting-card", children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u8F85\u52A9\u8BF7\u6C42\u8DEF\u7531" }) }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid kv-wide-grid", children: [
        routeSpecs.map((spec) => {
          const value = draft.route?.[spec.key] ?? "";
          const options = value === "" || names.includes(value) ? names : [value, ...names];
          return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_react19.default.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: spec.label }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "v", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
              SettingsSelect,
              {
                label: spec.label,
                value,
                busy,
                emptyLabel: "\u4E0D\u91CD\u8DEF\u7531",
                options: options.map((name2) => ({ value: name2, label: labelOf3(name2) })),
                onChange: (next) => setValue("route", spec, next)
              }
            ) })
          ] }, spec.key);
        }),
        modeSpec !== void 0 ? field("compaction", modeSpec) : null,
        pinSecondsSpec !== void 0 ? field("scheduler", pinSecondsSpec) : null
      ] })
    ] }, "misc");
  }
  const ROUTE_KEYS = ["route.compact", "route.vision", "route.session_title"];
  function sectionCard(section) {
    const specs = specsOf(section);
    if (specs.length === 0) return null;
    const meta = SECTION_TITLES[section];
    let body;
    if (section === "retry") {
      body = /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "setting-groups", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "setting-group-cols", children: retryGroups().map((grp) => /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "setting-group", children: [
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "setting-group-title", children: grp.title }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "kv-grid", children: grp.fields.map((s) => field("retry", s)) })
        ] }, grp.title)) }),
        codesField ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "kv-grid", children: field("retry", codesField, true) }) : null,
        maxHonoredField ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "kv-grid", children: field("retry", maxHonoredField, true) }) : null,
        chartBlock
      ] });
    } else {
      body = /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "kv-grid", children: specs.map((s) => field(section, s)) });
    }
    return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: section, className: "card setting-card", children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "card-head", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: meta.title }) }),
        /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "card-count-pill", children: [
          specs.length,
          " \u9879"
        ] })
      ] }),
      body
    ] }, section);
  }
  const chart = backoffChart(draft);
  const codesField = specOf("retry.codes");
  const maxHonoredField = specOf("retry.max_honored_retry_after_s");
  const pinSecondsSpec = specOf("scheduler.pin_seconds");
  const ownerOpenId = (botDraft["bot.owner"]?.["bot.owner.openid"] ?? "").trim();
  const ownerLabelRaw = botData?.owner?.label?.trim();
  const ownerLabel = ownerLabelRaw !== "" ? ownerLabelRaw : ownerOpenId !== "" ? `\u597D\u53CB ${ownerOpenId.slice(-6)}` : "\u672A\u7ED1\u5B9A";
  const notifyTargets = parseNotifyTargetsDisplay(botDraft["bot.notify"]?.["bot.notify.targets"] ?? "");
  const backendTargetLabels = new Map(
    (botData?.notifyTargets ?? []).map((t) => [t.openid, t.label.trim()])
  );
  const notifyTargetRows = notifyTargets.map((t) => {
    const label = backendTargetLabels.get(t.id);
    const fallback = `\u597D\u53CB ${t.id.slice(-6)}`;
    return { openid: t.id, label: label !== void 0 && label !== "" ? label : fallback };
  });
  const yunzaiStatus = (botDraft["bot.mhy"]?.["bot.mhy.yunzai.status"] ?? "").trim();
  const mdFont = botData?.mdFont;
  const mdFontRegularSpec = botSpec("bot.md.font.regular");
  const mdFontBoldSpec = botSpec("bot.md.font.bold");
  const mdFontSuggestions = [
    { value: "", label: "\u81EA\u52A8\uFF08\u7559\u7A7A \xB7 \u6CBF\u7528\u9ED8\u8BA4\u67E5\u627E\uFF09", group: "\u81EA\u52A8" },
    ...(mdFont?.candidates ?? []).map((file) => ({
      value: file.path,
      label: file.name,
      group: "\u7528\u6237\u5B57\u4F53\u76EE\u5F55"
    }))
  ];
  function mdFontHint(kind) {
    const state = mdFont?.[kind];
    if (!state) return null;
    if (!state.configured) return /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "md-font-hint", children: "\u81EA\u52A8\uFF1A\u6CBF\u7528\u9ED8\u8BA4\u67E5\u627E" });
    if (!state.exists) {
      return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "md-font-hint is-warn", children: [
        "\u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A",
        state.path
      ] });
    }
    return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "md-font-hint is-ok", children: [
      state.path,
      "\uFF08",
      (state.size / 1024).toFixed(1),
      " KB\uFF09"
    ] });
  }
  const chartBlock = /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "ui-chart-wrap", children: [
    /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("svg", { className: "ui-chart", viewBox: `0 0 ${chart.W} ${chart.H}`, children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("line", { className: "ui-chart-yaxis", x1: chart.padL, y1: chart.padT, x2: chart.padL, y2: chart.y(0) }),
      chart.yTicks.map((t) => /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("g", { children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("line", { className: "ui-chart-grid", x1: chart.padL, y1: t.y, x2: chart.W - chart.padR, y2: t.y }),
        /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("text", { className: "ui-chart-label", x: chart.padL - 6, y: t.y, textAnchor: "end", dominantBaseline: "middle", children: chart.fmtAxis(t.v) })
      ] }, `y${t.v}`)),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("line", { className: "ui-chart-axis", x1: chart.padL, y1: chart.y(0), x2: chart.W - chart.padR, y2: chart.y(0) }),
      chart.seq.map((v, i) => /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        "rect",
        {
          className: "ui-chart-band",
          x: chart.x(i) - chart.bandW / 2,
          y: chart.y(v),
          width: chart.bandW,
          height: Math.max(0, chart.y(v * (1 - chart.jit)) - chart.y(v))
        },
        `band${i}`
      )),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("line", { className: "ui-chart-dash", x1: chart.dashX, y1: chart.padT, x2: chart.dashX, y2: chart.y(0) }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("polyline", { className: "ui-chart-line", points: chart.seq.map((v, i) => `${chart.x(i)},${chart.y(v)}`).join(" ") }),
      chart.seq.map((v, i) => /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("circle", { className: "ui-chart-dot", cx: chart.x(i), cy: chart.y(v), r: 4 }, `dot${i}`)),
      chart.seq.map((_v, i) => /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("text", { className: "ui-chart-tick", x: chart.x(i), y: chart.H - 8, textAnchor: "middle", children: i + 1 }, `tick${i}`))
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "ui-chart-text", children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("p", { children: chart.seqText }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("p", { children: chart.budgetKText }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("p", { children: chart.budgetMText })
    ] })
  ] });
  return /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "settings-page", children: [
    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h1", { className: "page-title", children: "\u8BBE\u7F6E" }),
    busy ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("p", { className: "hint", children: "\u52A0\u8F7D\u4E2D\u2026" }) : null,
    err ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("p", { className: "ov-err", children: err }) : null,
    data ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_jsx_runtime21.Fragment, { children: [
      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("nav", { className: "subtabs", role: "tablist", "aria-label": "\u8BBE\u7F6E\u5206\u7C7B", children: SETTINGS_TABS.map((t) => /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": activeTab === t.key,
          className: `subtab${activeTab === t.key ? " on" : ""}`,
          onClick: () => setActiveTab(t.key),
          children: t.label
        },
        t.key
      )) }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "settings-body", children: [
        activeTab === "scheduler" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_jsx_runtime21.Fragment, { children: [
          schedulerPanels(),
          profilesCard(),
          miscSchedCard()
        ] }) : null,
        activeTab === "policy" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(import_jsx_runtime21.Fragment, { children: sectionCard("retry") }) : null,
        activeTab === "misc" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_jsx_runtime21.Fragment, { children: [
          sectionCard("gateway"),
          sectionCard("external_refresh"),
          sectionCard("ui"),
          reqLog ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "request-log", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u8BF7\u6C42\u65E5\u5FD7" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid", children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u8BB0\u5F55\u6863\u4F4D" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "v", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                SettingsSelect,
                {
                  label: "\u8BB0\u5F55\u6863\u4F4D",
                  value: reqLog.content_mode,
                  busy,
                  options: reqLog.content_modes.map((mode) => ({ value: mode.value, label: mode.label })),
                  onChange: (next) => void saveReqLog(next)
                }
              ) }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u65E5\u5FD7\u4FDD\u7559\u5929\u6570" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "v", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                "input",
                {
                  className: "input",
                  type: "number",
                  min: 1,
                  max: 365,
                  value: reqLogDraft.retention_days,
                  disabled: busy,
                  onChange: (ev) => setReqLogDraft((d) => ({ ...d, retention_days: ev.target.value })),
                  onBlur: (ev) => void commitReqLogRetention("retention_days", ev.target.value),
                  onKeyDown: (ev) => {
                    if (ev.key === "Enter") {
                      ev.preventDefault();
                      void commitReqLogRetention("retention_days", ev.currentTarget.value);
                    }
                  }
                }
              ) }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u65E5\u5FD7\u603B\u5927\u5C0F\u4E0A\u9650(MB)" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "v", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                "input",
                {
                  className: "input",
                  type: "number",
                  min: 1,
                  max: 4096,
                  value: reqLogDraft.max_total_mb,
                  disabled: busy,
                  onChange: (ev) => setReqLogDraft((d) => ({ ...d, max_total_mb: ev.target.value })),
                  onBlur: (ev) => void commitReqLogRetention("max_total_mb", ev.target.value),
                  onKeyDown: (ev) => {
                    if (ev.key === "Enter") {
                      ev.preventDefault();
                      void commitReqLogRetention("max_total_mb", ev.currentTarget.value);
                    }
                  }
                }
              ) }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u843D\u76D8\u4F4D\u7F6E" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "v", children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "setting-key-row", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("code", { className: "setting-key", children: reqLog.path }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "pill", children: [
                    reqLog.counters?.written ?? 0,
                    " \u6761"
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "pill", children: fmtBytes(reqLog.size_bytes) })
                ] }),
                reqLog.last_error ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "ov-err", children: [
                  "\u4E0A\u6B21\u8BB0\u5F55\u5931\u8D25:",
                  reqLog.last_error
                ] }) : null
              ] })
            ] }),
            logMsg ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("p", { className: "hint", children: logMsg }) : null
          ] }) : null,
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "readonly", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u53EA\u8BFB\u4FE1\u606F" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid", children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "ONE_API_KEY" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "v", children: data.master_key ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "setting-key-row", children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("code", { className: "setting-key", children: data.master_key }),
                /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(CopyButton, { value: data.master_key })
              ] }) : /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "ov-err", children: "\u672A\u8BBE\u7F6E" }) })
            ] })
          ] })
        ] }) : null,
        activeTab === "bot" ? botData ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "settings-body bot-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-accounts", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "card-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u673A\u5668\u4EBA\u8D26\u53F7" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: `pill${(botDraft["bot.channel"]?.["bot.channel.qqbot.appId"] ?? "").trim() !== "" ? " ok" : ""}`, children: (botDraft["bot.channel"]?.["bot.channel.qqbot.appId"] ?? "").trim() !== "" ? "\u5DF2\u914D\u7F6E" : "\u672A\u914D\u7F6E" })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid", children: [
              botSpec("bot.channel.qqbot.appId") ? botField("bot.channel", botSpec("bot.channel.qqbot.appId")) : null,
              botSecretField("bot.channel", "bot.channel.qqbot.secret", "\u7C98\u8D34 dsh \u673A\u5668\u4EBA ClientSecret"),
              botSelectRow("bot.channel", "bot.channel.qqbot.persona", "\u804A\u5929\u4EBA\u8BBE", "\uFF08\u4E0D\u6CE8\u5165\uFF09", personaOptions())
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-subhead", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h3", { children: "\u804A\u5929\u4F1A\u8BDD" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid", children: [
              botSpec("bot.chat.workspace") ? botField("bot.chat", botSpec("bot.chat.workspace")) : null,
              botSpec("bot.chat.default_model") ? botSelectRow(
                "bot.chat",
                "bot.chat.default_model",
                "\u804A\u5929\u4F1A\u8BDD\u9ED8\u8BA4\u6A21\u578B",
                "\uFF08\u8DDF\u968F DSH \u9ED8\u8BA4\u6A21\u578B\uFF09",
                chatDefaultModelOptions()
              ) : null
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "hint", children: "\u7559\u7A7A = \u8DDF\u968F DSH \u9ED8\u8BA4\u6A21\u578B\uFF1B\u9009\u4E86\u5C31\u5BF9\u4E4B\u540E\u65B0\u5EFA\u7684\u804A\u5929\u4F1A\u8BDD\u751F\u6548\uFF08\u5DF2\u6709\u4F1A\u8BDD\u4E0D\u6539\uFF09\u3002" })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-media", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u56FE\u7247\u7F13\u5B58" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "media-keep-cols", children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "media-keep-item", children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u56FE\u7247\u6700\u5927\u5F20\u6570" }),
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "v media-keep-control", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                    "input",
                    {
                      className: "input",
                      type: "number",
                      min: 0,
                      max: 1e5,
                      step: 1,
                      value: botDraft["bot.media"]?.["bot.media.keep.count"] ?? "200",
                      disabled: busy,
                      onChange: (ev) => setBotValue(
                        "bot.media",
                        botSpec("bot.media.keep.count"),
                        ev.target.value
                      )
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "media-keep-unit", children: "\u5F20" })
                ] })
              ] }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "media-keep-item", children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u56FE\u7247\u6700\u957F\u4FDD\u7559\u5929\u6570" }),
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "v media-keep-control", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                    "input",
                    {
                      className: "input",
                      type: "number",
                      min: 0,
                      max: 3650,
                      step: 1,
                      value: botDraft["bot.media"]?.["bot.media.keep.days"] ?? "0",
                      disabled: busy,
                      onChange: (ev) => setBotValue(
                        "bot.media",
                        botSpec("bot.media.keep.days"),
                        ev.target.value
                      )
                    }
                  ),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "media-keep-unit", children: "\u5929" })
                ] })
              ] })
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-md-font", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "Markdown \u957F\u56FE\u5B57\u4F53" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid", children: [
              mdFontRegularSpec ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_react19.default.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u5E38\u89C4\u5B57\u4F53\u8DEF\u5F84" }),
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "v", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                    SuggestionInput,
                    {
                      label: "\u5E38\u89C4\u5B57\u4F53\u8DEF\u5F84",
                      value: botDraft["bot.md"]?.["bot.md.font.regular"] ?? "",
                      busy,
                      placeholder: "\u81EA\u52A8\uFF08\u7559\u7A7A = \u6CBF\u7528\u9ED8\u8BA4\u67E5\u627E\uFF09",
                      popoverClassName: "bot-popover",
                      suggestions: mdFontSuggestions,
                      onChange: (next) => setBotValue("bot.md", mdFontRegularSpec, next)
                    }
                  ),
                  mdFontHint("regular")
                ] })
              ] }) : null,
              mdFontBoldSpec ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_react19.default.Fragment, { children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u7C97\u4F53\u5B57\u4F53\u8DEF\u5F84" }),
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "v", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                    SuggestionInput,
                    {
                      label: "\u7C97\u4F53\u5B57\u4F53\u8DEF\u5F84",
                      value: botDraft["bot.md"]?.["bot.md.font.bold"] ?? "",
                      busy,
                      placeholder: "\u81EA\u52A8\uFF08\u7559\u7A7A = \u8DDF\u968F\u5E38\u89C4\u5B57\u4F53\uFF09",
                      popoverClassName: "bot-popover",
                      suggestions: mdFontSuggestions,
                      onChange: (next) => setBotValue("bot.md", mdFontBoldSpec, next)
                    }
                  ),
                  mdFontHint("bold")
                ] })
              ] }) : null
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("p", { className: "md-font-dir", children: [
              "\u5B57\u4F53\u76EE\u5F55\uFF1A",
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("code", { className: "setting-key", children: mdFont?.userFontDir ?? "\u2026" }),
              mdFont && mdFont.candidates.length > 0 ? ` \xB7 ${mdFont.candidates.length} \u4E2A\u5B57\u4F53\u6587\u4EF6` : " \xB7 \u6682\u65E0\u5B57\u4F53\u6587\u4EF6\uFF08\u628A .ttf / .otf / .ttc \u653E\u8FDB\u53BB\u5373\u53EF\u81EA\u52A8\u4F7F\u7528\uFF09"
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-owner", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u4E3B\u4EBA\u7ED1\u5B9A" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid", children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u5F53\u524D\u4E3B\u4EBA" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "v", children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "bot-owner-value", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("code", { className: "setting-key", title: ownerOpenId, children: ownerLabel }),
                  ownerOpenId !== "" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(CopyButton, { value: ownerOpenId, onError: (m) => setBindingsMsg(m) }) : null,
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: `pill${ownerOpenId !== "" ? " ok" : ""}`, children: ownerOpenId !== "" ? "\u5DF2\u7ED1\u5B9A" : "\u672A\u7ED1\u5B9A" })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                  "button",
                  {
                    type: "button",
                    className: "rowBtn danger bot-owner-unbind",
                    disabled: busy || ownerOpenId === "",
                    onClick: () => void unbindOwner(),
                    children: "\u89E3\u9664\u4E3B\u4EBA\u7ED1\u5B9A"
                  }
                )
              ] })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-subhead", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h3", { children: "\u901A\u77E5\u76EE\u6807\uFF08\u4EC5\u79C1\u804A\uFF09" }) }),
            notifyTargetRows.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("ul", { className: "bot-owner-targets", children: notifyTargetRows.map((t, i) => /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("li", { children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("code", { className: "setting-key", title: t.openid, children: t.label }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(CopyButton, { value: t.openid, onError: (m) => setBindingsMsg(m) })
            ] }, i)) }) : /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "hint", children: "\u6682\u65E0\u901A\u77E5\u76EE\u6807\uFF08bot.notify.targets \u4E3A\u7A7A\uFF09\u3002" }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "bot-owner-refresh", children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                "button",
                {
                  type: "button",
                  className: "rowBtn",
                  disabled: identityRefreshing,
                  onClick: () => void refreshIdentities(),
                  children: identityRefreshing ? "\u5237\u65B0\u4E2D\u2026" : "\u5237\u65B0\u6635\u79F0"
                }
              ),
              identityMsg ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "hint", children: identityMsg }) : null
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-chime", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u63D0\u793A\u97F3" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "kv-grid chime-grid", children: botSpecsOf("bot.chime").map((s) => botField("bot.chime", s)) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
            BotFileLibraryCard,
            {
              files: botFiles,
              message: botFilesMsg,
              busy,
              onRefresh: (kind) => void refreshBotFiles(kind),
              onUpload: (kind, file) => {
                void handleBotFileUpload(kind, file);
              },
              onRename: (kind, oldName, newName) => void handleBotFileRename(kind, oldName, newName),
              onDelete: (kind, name2) => void handleBotFileDelete(kind, name2)
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-bindings", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u4F1A\u8BDD\u7ED1\u5B9A" }) }),
            bindings ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-editor", children: [
              bindings.errors.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "ui-err", children: bindings.errors.join("\uFF1B") }) : null,
              bindingsDraft.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("ul", { className: "binding-list", children: bindingsDraft.map((row, i) => /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                BindingRow,
                {
                  row,
                  sessionTitle: sessionTitles[row.session.trim()] ?? "",
                  onUnbind: (r) => void unbindBinding(r),
                  onCopyError: (message) => setBindingsMsg(message)
                },
                i
              )) }) : /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "hint", children: [
                "\u6682\u65E0\u7ED1\u5B9A\uFF1B\u7528 QQ \u804A\u5929\u6307\u4EE4 ",
                /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("code", { children: "/\u7ED1\u5B9A <session id>" }),
                " \u5EFA\u7ACB\u3002"
              ] }),
              bindings.bindings.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "binding-actions", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "rowBtn", onClick: openNewBinding, children: "\u65B0\u589E\u7ED1\u5B9A" }) }) : /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "binding-actions", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "rowBtn", onClick: openNewBinding, children: "\u65B0\u589E\u7ED1\u5B9A" }) }),
              newBindingOpen ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-add-form", children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-add-head", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { children: "\u76EE\u6807" }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "setting-check", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      "input",
                      {
                        type: "radio",
                        name: "addTargetKind",
                        checked: addTargetKind === "private",
                        onChange: () => {
                          setAddTargetKind("private");
                          setAddTargetId("");
                        }
                      }
                    ),
                    "\u597D\u53CB"
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "setting-check", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      "input",
                      {
                        type: "radio",
                        name: "addTargetKind",
                        checked: addTargetKind === "group",
                        onChange: () => {
                          setAddTargetKind("group");
                          setAddTargetId("");
                        }
                      }
                    ),
                    "\u7FA4"
                  ] }),
                  targetList && targetList.connected && (addTargetKind === "private" ? targetList.friends.length > 0 : targetList.groups.length > 0) ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                    SettingsSelect,
                    {
                      label: "\u76EE\u6807",
                      value: addTargetId,
                      busy: targetsLoading,
                      className: "binding-add-target-select",
                      emptyLabel: "\u9009\u62E9\u597D\u53CB/\u7FA4",
                      options: addTargetKind === "private" ? targetList.friends.map((f) => ({ value: f.id, label: f.name, shortLabel: f.name, description: `\u597D\u53CB \xB7 remark ${f.remark || "\u65E0"}` })) : targetList.groups.map((g) => ({ value: g.id, label: g.name, shortLabel: g.name, description: `\u7FA4 \xB7 remark ${g.remark || "\u65E0"}` })),
                      onChange: (next) => {
                        setAddTargetId(next);
                        setAddTargetManual(false);
                        setAddBindingMsg("");
                      }
                    }
                  ) : /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                    "input",
                    {
                      className: "input",
                      placeholder: "\u624B\u5DE5\u586B\u5199 openid\uFF08\u597D\u53CB/\u7FA4\uFF09",
                      value: addTargetId,
                      onChange: (e) => {
                        setAddTargetId(e.target.value);
                        setAddTargetManual(true);
                        setAddBindingMsg("");
                      }
                    }
                  ),
                  addTargetManual ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "hint", children: "SL \u5217\u8868\u672A\u8FDE\u63A5\u6216\u4E3A\u7A7A\uFF0C\u6309\u624B\u5DE5 openid \u5904\u7406\u3002" }) : null
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-add-head", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { children: "\u4F1A\u8BDD" }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "setting-check", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      "input",
                      {
                        type: "radio",
                        name: "addSessionSource",
                        checked: addSessionSource === "existing",
                        onChange: () => setAddSessionSource("existing")
                      }
                    ),
                    "\u9009\u5DF2\u6709\u4F1A\u8BDD"
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "setting-check", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      "input",
                      {
                        type: "radio",
                        name: "addSessionSource",
                        checked: addSessionSource === "new",
                        onChange: () => setAddSessionSource("new")
                      }
                    ),
                    "\u65B0\u5EFA\u4F1A\u8BDD"
                  ] }),
                  addSessionSource === "existing" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_jsx_runtime21.Fragment, { children: [
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      "input",
                      {
                        className: "input",
                        placeholder: "\u6807\u9898\u6216 ID \u5173\u952E\u8BCD",
                        value: existingQuery,
                        onChange: (e) => setExistingQuery(e.target.value)
                      }
                    ),
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "rowBtn", onClick: () => void searchExistingSessions(), disabled: creating, children: "\u641C\u7D22" }),
                    existingSessions.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      SettingsSelect,
                      {
                        label: "\u4F1A\u8BDD",
                        value: existingSessionId,
                        className: "binding-add-session-select",
                        emptyLabel: "\u9009\u62E9\u4F1A\u8BDD",
                        options: existingSessions.map((s) => ({ value: s.id, label: s.title || s.id, shortLabel: s.title || s.id.slice(0, 8), description: s.workspace || "\u672A\u8BB0\u5F55\u5DE5\u4F5C\u533A" })),
                        onChange: (next) => {
                          setExistingSessionId(next);
                          setAddBindingMsg("");
                        }
                      }
                    ) : null
                  ] }) : /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_jsx_runtime21.Fragment, { children: [
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      "input",
                      {
                        className: "input",
                        placeholder: "\u4F1A\u8BDD\u6807\u9898\uFF08\u53EF\u9009\uFF09",
                        value: newTitle,
                        onChange: (e) => setNewTitle(e.target.value)
                      }
                    ),
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "setting-check", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                        "input",
                        {
                          type: "radio",
                          name: "newLocationKind",
                          checked: newLocationKind === "cwd",
                          onChange: () => setNewLocationKind("cwd")
                        }
                      ),
                      "\u666E\u901A\u76EE\u5F55"
                    ] }),
                    newLocationKind === "workspace" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      SettingsSelect,
                      {
                        label: "\u5DE5\u4F5C\u533A",
                        value: newPath,
                        className: "binding-add-workspace-select",
                        emptyLabel: "\u9009\u62E9\u5DE5\u4F5C\u533A",
                        options: workspaces.map((w) => ({ value: w.path, label: `${w.name}\uFF08${w.id}\uFF09`, shortLabel: w.name, description: w.path })),
                        onChange: (next) => setNewPath(next)
                      }
                    ) : /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      "input",
                      {
                        className: "input",
                        placeholder: "\u5DF2\u6709\u76EE\u5F55\u7EDD\u5BF9\u8DEF\u5F84\u6216 ~/\u2026",
                        value: newPath,
                        onChange: (e) => setNewPath(e.target.value)
                      }
                    )
                  ] })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "binding-add-head", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "rowBtn", onClick: closeAddBinding, disabled: creating, children: "\u53D6\u6D88" }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "primaryButton", onClick: () => void submitNewBinding(), disabled: creating, children: creating ? "\u63D0\u4EA4\u4E2D\u2026" : "\u4FDD\u5B58" })
                ] }),
                newBindingMsg ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "ui-err", children: newBindingMsg }) : null
              ] }) : null,
              bindingsMsg ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "setting-savebar-msg", title: bindingsMsg, children: bindingsMsg }) : null
            ] }) : /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "hint", children: "\u7ED1\u5B9A\u8868\u8BFB\u53D6\u4E2D\u2026" })
          ] })
        ] }) : null : null,
        activeTab === "yunzai" ? botData ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "settings-body bot-settings", children: [
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-yunzai-account", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "card-head", children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u673A\u5668\u4EBA\u8D26\u53F7" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: `pill${(botDraft["bot.mhy"]?.["bot.mhy.qqbot.appId"] ?? "").trim() !== "" ? " ok" : ""}`, children: (botDraft["bot.mhy"]?.["bot.mhy.qqbot.appId"] ?? "").trim() !== "" ? "\u5DF2\u914D\u7F6E" : "\u672A\u914D\u7F6E" })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid", children: [
              botSpec("bot.mhy.qqbot.appId") ? botField("bot.mhy", botSpec("bot.mhy.qqbot.appId")) : null,
              botSecretField("bot.mhy", "bot.mhy.qqbot.secret", "\u7C98\u8D34 yunzai \u673A\u5668\u4EBA ClientSecret")
            ] })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-yunzai", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "Yunzai \u8FD0\u884C" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "kv-grid", children: botSpecsOf("bot.mhy").filter(
              (s) => ![
                "bot.mhy.master",
                "bot.mhy.persona",
                // 旧聊天工作区键（batch5 §D1）：只作后端兼容读（新键
                // bot.chat.workspace 非空优先），设置页不再投影它。
                "bot.mhy.workspace",
                "bot.mhy.notify.targets",
                "bot.mhy.qqbot.appId",
                "bot.mhy.qqbot.secret",
                "bot.mhy.signin.enabled",
                "bot.mhy.signin.time",
                "bot.mhy.qqbot.markdown",
                // yunzai 通道无 markdown 发送能力，UI 不投影（批 4 摘除）
                "bot.mhy.signin.ltuids",
                // 只在下面的「ck列表」块里展示（batch5 §C2）
                "bot.mhy.yunzai.status"
                // 2026-12-06 EditHere：作为「自启动」行的附加提示（见下）
              ].includes(s.key)
            ).map(
              (s) => botField(
                "bot.mhy",
                s,
                s.key === "bot.mhy.yunzai.autoStart" && yunzaiStatus !== "" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "bot-yunzai-status", children: [
                  "\u8FDB\u7A0B\uFF1A",
                  yunzaiStatus
                ] }) : void 0
              )
            ) })
          ] }),
          /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("section", { id: "bot-yunzai-signin", className: "card setting-card", children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-head", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h2", { children: "\u81EA\u52A8\u7B7E\u5230" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "kv-grid", children: [
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "k", children: "\u81EA\u52A8\u7B7E\u5230\u65F6\u95F4" }),
              /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "v", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                "input",
                {
                  className: "input",
                  type: "text",
                  inputMode: "numeric",
                  placeholder: "HH:MM\uFF0C\u7559\u7A7A=\u5173\u95ED\u81EA\u52A8\u7B7E\u5230",
                  value: signinTimeDisplay(botDraft),
                  disabled: busy,
                  onChange: (ev) => {
                    const next = ev.target.value;
                    setBotValue("bot.mhy", { key: "bot.mhy.signin.time", kind: "str", label: "\u81EA\u52A8\u7B7E\u5230\u65F6\u95F4" }, next);
                    setBotValue("bot.mhy", { key: "bot.mhy.signin.enabled", kind: "bool", label: "\u81EA\u52A8\u7B7E\u5230\u65F6\u95F4" }, next !== "");
                  }
                }
              ) })
            ] }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "card-subhead", children: /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("h3", { children: "ck\u5217\u8868" }) }),
            /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "bot-signin-list", children: [
              signinCandidates === null ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "hint", children: "\u7B7E\u5230\u8D26\u53F7\u5217\u8868\u8BFB\u53D6\u4E2D\u2026" }) : null,
              signinCandidates !== null && signinCandidates.accounts.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "hint", children: "\u672A\u53D1\u73B0\u8D26\u53F7\u3002" }) : null,
              signinCandidates !== null ? signinCandidates.accounts.map((acc) => /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "bot-signin-account", children: [
                /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "bot-signin-account-name", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "signin-account-title", children: [
                    "\u7C73\u6E38\u793E ",
                    acc.ltuid,
                    acc.nick !== null && acc.nick !== "" ? `\uFF08${acc.nick}\uFF09` : ""
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("label", { className: "signin-toggle", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                      "input",
                      {
                        type: "checkbox",
                        checked: signinEnabledDraft[acc.ltuid] === true,
                        onChange: () => switchSigninEnabled(acc.ltuid)
                      }
                    ),
                    "\u81EA\u52A8\u7B7E\u5230"
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
                    "button",
                    {
                      type: "button",
                      className: "rowBtn danger",
                      onClick: () => void deleteSigninAccountRow(acc.ltuid),
                      children: "\u5220\u9664\u8D26\u53F7"
                    }
                  )
                ] }),
                acc.games.length > 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "bot-signin-account-games", children: acc.games.map((g) => `${g.game} ${g.uid}`).join(" / ") }) : null
              ] }, acc.ltuid)) : null,
              signinMsg !== "" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("div", { className: "hint", children: signinMsg }) : null
            ] })
          ] })
        ] }) : null : null
      ] }),
      /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("div", { className: "setting-savebar", children: [
        /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "setting-savebar-count", children: [
          totalChanged() > 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_jsx_runtime21.Fragment, { children: [
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "setting-savebar-dot" }),
            totalChanged(),
            " \u9879\u672A\u4FDD\u5B58"
          ] }) : "\u6CA1\u6709\u672A\u4FDD\u5B58\u7684\u6539\u52A8",
          botTotalChanged() > 0 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)(import_jsx_runtime21.Fragment, { children: [
            " \xB7 ",
            /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "setting-savebar-dot" }),
            botTotalChanged(),
            " \u9879 Bot \u672A\u4FDD\u5B58"
          ] }) : null
        ] }),
        msg4 ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("span", { className: "setting-savebar-msg", children: msg4 }) : null,
        /* @__PURE__ */ (0, import_jsx_runtime21.jsxs)("span", { className: "setting-savebar-btns", children: [
          /* @__PURE__ */ (0, import_jsx_runtime21.jsx)("button", { type: "button", className: "secondaryButton", disabled: busy, onClick: discard, children: "\u653E\u5F03\u6539\u52A8" }),
          activeTab === "bot" || activeTab === "yunzai" ? /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
            "button",
            {
              type: "button",
              className: "primaryButton",
              disabled: busy || botTotalChanged() === 0,
              onClick: () => void saveBot(),
              children: "\u4FDD\u5B58\u672C\u9875\u8BBE\u7F6E"
            }
          ) : /* @__PURE__ */ (0, import_jsx_runtime21.jsx)(
            "button",
            {
              type: "button",
              className: "primaryButton",
              disabled: busy || totalChanged() === 0,
              onClick: () => void save(),
              children: "\u4FDD\u5B58\u8BBE\u7F6E"
            }
          )
        ] })
      ] })
    ] }) : null
  ] });
}

// panel-ui/pages/SettingsPage.tsx
var import_jsx_runtime22 = require("react/jsx-runtime");
function SettingsPage() {
  return /* @__PURE__ */ (0, import_jsx_runtime22.jsx)(SettingsPanel, {});
}

// panel-ui/App.tsx
var import_jsx_runtime23 = require("react/jsx-runtime");
var NAV_ITEMS = [
  { key: "overview", label: "\u603B\u89C8" },
  { key: "models", label: "\u6A21\u578B" },
  { key: "usage", label: "\u7528\u91CF\u7EDF\u8BA1" },
  { key: "settings", label: "\u8BBE\u7F6E" }
];
function App() {
  const [page, setPage] = import_react20.default.useState("overview");
  return /* @__PURE__ */ (0, import_jsx_runtime23.jsxs)("div", { className: "app", children: [
    /* @__PURE__ */ (0, import_jsx_runtime23.jsxs)("header", { className: "topbar", children: [
      /* @__PURE__ */ (0, import_jsx_runtime23.jsx)("span", { className: "brand", children: "As One \xB7 \u5408\u4E00" }),
      /* @__PURE__ */ (0, import_jsx_runtime23.jsx)(NavTabs, { tabs: NAV_ITEMS, active: page, onChange: (k) => setPage(k) })
    ] }),
    /* @__PURE__ */ (0, import_jsx_runtime23.jsx)("div", { className: "app-scroll", children: /* @__PURE__ */ (0, import_jsx_runtime23.jsxs)("main", { className: "content", children: [
      page === "overview" ? /* @__PURE__ */ (0, import_jsx_runtime23.jsx)(OverviewPage, {}) : null,
      page === "models" ? /* @__PURE__ */ (0, import_jsx_runtime23.jsx)(ModelsPage_default, {}) : null,
      page === "usage" ? /* @__PURE__ */ (0, import_jsx_runtime23.jsx)(UsageStatsPage, {}) : null,
      page === "settings" ? /* @__PURE__ */ (0, import_jsx_runtime23.jsx)(SettingsPage, {}) : null
    ] }) })
  ] });
}

// panel-ui/components/ClientPaths.tsx
var import_jsx_runtime24 = require("react/jsx-runtime");

// src/client/api.ts
var AS_ONE_PROVIDER_ID = "as-one";
var AsOneApiError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "AsOneApiError";
    this.code = code;
  }
};
async function post(method, args) {
  let res;
  try {
    res = await fetch(`as-one/api/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ args })
    });
  } catch {
    throw new AsOneApiError("network", "\u8BF7\u6C42\u5931\u8D25(\u7F51\u7EDC\u9519\u8BEF)");
  }
  let json;
  try {
    json = await res.json();
  } catch {
    throw new AsOneApiError("bad-response", `\u54CD\u5E94\u4E0D\u662F\u5408\u6CD5 JSON(HTTP ${res.status})`);
  }
  const wire = json;
  if (wire !== null && typeof wire === "object" && "ok" in wire) {
    if (wire.ok) return wire.value;
    const failure = wire;
    throw new AsOneApiError(
      failure.error?.code ?? "error",
      failure.error?.message ?? "As One API \u9519\u8BEF"
    );
  }
  return json;
}
function bindPanelBridge() {
  setPanelInvoker((method, ...args) => post(method, args));
}
function fetchSessionCurrentRoute(sessionId, model) {
  return post("getSessionCurrentRoute", [sessionId, model]);
}
function fetchPanelSettings() {
  return post("getSettings", []);
}
function fetchBotSettings() {
  return post("getBotSettings", []);
}
function saveBotSettings(values) {
  return post("saveBotSettings", [values]);
}

// src/client/chime.ts
var POLL_INTERVAL_MS = 250;
function play(url) {
  try {
    if (typeof Audio === "undefined") return;
    const el = new Audio();
    el.src = url;
    el.volume = 1;
    void el.play().catch(() => {
    });
  } catch {
  }
}
function startChimePoller() {
  const timer = setInterval(() => {
    void fetch("/as-one/chime/poll").then((r) => r.json()).then((res) => {
      if (res && Array.isArray(res.sounds)) {
        for (const s of res.sounds) {
          const url = typeof s === "string" ? s : s && typeof s === "object" && typeof s.url === "string" ? s.url : null;
          if (url && url !== "") play(url);
        }
      }
    }).catch(() => {
    });
  }, POLL_INTERVAL_MS);
  return () => clearInterval(timer);
}

// panel-ui/styles.css
var styles_default = '/*\r\n * As One \u7BA1\u7406\u9762\u677F\u5168\u5C40\u6837\u5F0F(plain CSS,\u65E0\u6846\u67B6)\u3002\r\n * 2026-11-02 \u5B9A\u6848:\u914D\u8272**\u8054\u52A8 DSH \u4E3B\u9898** \u2014\u2014 \u9762\u677F\u5168\u90E8\u989C\u8272\u8D70\u5BBF\u4E3B\u4E3B\u9898\u4EE4\u724C\r\n * (`--dsw-alias-*`),`dsh-ui-appearance` \u901A\u8FC7 `ctx.theme.overrideTokens()` \u8986\u76D6\u7684\r\n * \u6B63\u662F\u8FD9\u6279\u4EE4\u724C(\u80CC\u666F/\u9762\u677F/\u6587\u5B57/\u4E3B\u8272/\u8FB9\u6846/\u6309\u94AE/\u4EA4\u4E92\u6001),\u6DF1\u6D45\u53CC\u6A21\u81EA\u52A8\u5207\u6362\u3002\r\n * \u5C11\u6570\u5BBF\u4E3B\u539F\u751F\u4EE4\u724C(\u6EDA\u52A8\u6761 `--dsw-alias-scrollbar-*`\u3001\u72B6\u6001\u8272 `--dsw-alias-state-*`)\r\n * \u63D2\u4EF6\u4E0D\u8986\u76D6,\u4F46\u7531 DSH \u4E3B\u9898\u81EA\u8EAB\u6309\u6DF1\u6D45\u6A21\u5F0F\u7ED9\u51FA,\u540C\u6837\u4E0D\u7528\u5199\u6B7B\u3002\r\n * \u4EE4\u724C\u7F3A\u5E2D\u65F6(\u72EC\u7ACB Electron \u9762\u677F\u7B49\u65E0 DSH \u4E3B\u9898\u7684\u73AF\u5883)\u56DE\u9000\u5230\u5185\u7F6E\u6697\u8272\u7CFB,\u89C2\u611F\u4E0D\u53D8\u3002\r\n */\r\n\r\n.asone-panel * {\r\n  box-sizing: border-box;\r\n}\r\n\r\n.asone-panel {\r\n  /*\r\n   * \u8C03\u8272\u677F:\u6240\u6709\u989C\u8272\u90FD\u53D6\u81EA DSH \u5BBF\u4E3B\u4E3B\u9898\u4EE4\u724C\u5C42(--dsw-alias-*)\u3002\r\n   * dsh-ui-appearance \u8986\u76D6\u7684\u6B63\u662F\u540C\u4E00\u5C42\u4EE4\u724C,\u6240\u4EE5\u5B83\u6362\u914D\u8272\u65B9\u6848/\u6362\u76AE\u80A4\u65F6,\r\n   * \u9762\u677F\u6574\u4F53\u5B9E\u65F6\u8DDF\u968F,\u4E0D\u9700\u8981\u5728\u8FD9\u91CC\u5199\u6B7B\u4EFB\u4F55\u4E00\u4E2A\u989C\u8272\u3002\r\n   * \u9017\u53F7\u540E\u7684 hex \u53EA\u662F\u300C\u72EC\u7ACB Electron(\u6CA1\u6709 DSH \u5BBF\u4E3B\u3001\u6CA1\u6709\u4EE4\u724C)\u300D\u7684\u515C\u5E95\u503C,\r\n   * \u5728 DSH \u4E0B\u6C38\u8FDC\u4E0D\u4F1A\u88AB\u7528\u5230\u3002\r\n   */\r\n  --bg: var(--dsw-alias-bg-base, #101722);\r\n  /*\r\n   * \u80CC\u666F\u5C42(\u4E0D\u662F\u9762\u677F\u5C42):dsh-ui-appearance \u5F00\u4E86\u58C1\u7EB8/\u89C6\u9891\u65F6\u4F1A\u628A\r\n   * --dsw-alias-bg-base \u5199\u6210 transparent,\u4E8E\u662F\u8FD9\u4E00\u5C42\u76F4\u63A5\u900F\u51FA\u80CC\u666F\u56FE,\r\n   * \u9876\u680F\u7528\u5B83\u5C31\u300C\u8DDF\u968F\u80CC\u666F\u300D\u800C\u4E0D\u662F\u300C\u8DDF\u968F\u9762\u677F\u300D\u3002\r\n   * \u515C\u5E95\u503C\u7ED9 transparent:\u72EC\u7ACB Electron \u91CC body \u81EA\u5DF1\u6709\u5E95\u8272,\u9876\u680F\u900F\u660E = \u4E0E body \u540C\u8272\u3002\r\n   */\r\n  --bg-base: var(--dsw-alias-bg-base, transparent);\r\n  --bg-card: var(--dsw-alias-bg-layer-1, #141b26);\r\n  --bg-deep: var(--dsw-alias-bg-layer-2, #10141a);\r\n  --border: var(--dsw-alias-border-l2, #2c3a4d);\r\n  --border-soft: var(--dsw-alias-border-l1, #22303f);\r\n  /*\r\n   * \u5B57\u8272\u4E09\u7EA7(2026-11-03 \u7528\u6237\u5B9A\u6848\u300C\u52A0\u5927\u9ED1\u5B57\u6BD4\u4F8B\u300D):\r\n   *   --text       \u4E3B\u5B57\u8272(label-primary)\u3002\u6D45\u8272\u4E3B\u9898\u4E0B\u5C31\u662F\u9ED1\u5B57,\u6DF1\u8272\u4E3B\u9898\u4E0B\u662F\u767D\u5B57\u3002\r\n   *   --text-soft  \u6B21\u5B57\u8272(label-secondary)\u3002\u53EA\u7559\u7ED9**\u8F85\u52A9\u8BF4\u660E**:\u63D0\u793A/\u6CE8\u91CA/\u526F\u6807\u9898/\u5360\u4F4D\u7B26\u3002\r\n   *   --dim        \u6700\u5F31(label-tertiary)\u3002\u53EA\u7559\u7ED9**\u88C5\u9970\u6027**\u5185\u5BB9:\u6298\u53E0\u7BAD\u5934\u3001\u7A7A\u6001\u3001\u8FB9\u6846\u65C1\u6CE8\u3002\r\n   *\r\n   * \u5206\u7EA7\u53E3\u5F84:**\u51E1\u662F\u300C\u4FE1\u606F\u300D\u90FD\u7528 --text** \u2014\u2014 \u6807\u9898\u3001\u6570\u503C\u3001\u540D\u79F0\u3001\u8868\u5934\u3001\u5B57\u6BB5\u540D\u3001\r\n   * \u5FBD\u6807\u3001\u6309\u94AE\u6587\u5B57\u3001\u8F93\u5165\u6846\u91CC\u7684\u5185\u5BB9\u3001\u8868\u683C\u5355\u5143\u683C\u503C\u4E00\u5F8B\u4E3B\u5B57\u8272;\r\n   * \u53EA\u6709\u300C\u8BF4\u660E\u300D\u624D\u964D\u7EA7,\u8BF4\u660E\u662F\u7ED9\u4EBA\u8BFB\u4E0A\u4E0B\u6587\u7528\u7684,\u4E0D\u8BE5\u8DDF\u4FE1\u606F\u62A2\u6CE8\u610F\u529B\u3002\r\n   * \u6539\u9020\u540E\u4E3B\u5B57\u8272\u5360\u6BD4 19% \u2192 66%,\u5F31\u8272\u53EA\u5269 63 \u5904\u3002\r\n   */\r\n  --text: var(--dsw-alias-label-primary, #e8eef5);\r\n  --text-soft: var(--dsw-alias-label-secondary, #cfe3f5);\r\n  --dim: var(--dsw-alias-label-tertiary, #8b94a3);\r\n  /* \u5F3A\u8C03\u8272\u9762\u4E0A\u7684\u5B57\u8272:\u63D2\u4EF6\u6309\u5F3A\u8C03\u8272\u7B97\u5BF9\u6BD4\u5EA6\u540E\u7ED9\u51FA */\r\n  --on-accent: var(--dsw-alias-label-primary-foreground, #f2f6fc);\r\n  --ok: var(--dsw-alias-state-success-primary, #5fbf7d);\r\n  --bad: var(--dsw-alias-state-error-primary, #e0685f);\r\n  --warn: var(--dsw-alias-state-warn-primary, #d9a441);\r\n  --accent: var(--dsw-alias-brand-primary, #4d6bfe);\r\n  --chip-bg: var(--dsw-alias-bg-layer-2, #232a33);\r\n  --fill: var(--dsw-alias-fill-l1, #1c2430);\r\n  /*\r\n   * \u73BB\u7483\u9762:\u8FD9\u91CC\u7EDD\u5BF9\u4E0D\u80FD\u518D\u53E0\u4E00\u6B21 alpha\u3002\r\n   * dsh-ui-appearance \u5728 surfaceAlpha < 1 \u65F6\u5DF2\u7ECF\u628A\u900F\u660E\u5EA6\u70D8\u7119\u8FDB\r\n   * --dsw-alias-bg-layer-1/2 \u4E0E --dsw-alias-interactive-bg-hover;\r\n   * \u9762\u677F\u82E5\u518D color-mix(..., transparent),\u5B9E\u9645\u4E0D\u900F\u660E\u5EA6\u4F1A\u8FDC\u4F4E\u4E8E\u7528\u6237\u8BBE\u5B9A\u503C,\r\n   * \u58C1\u7EB8\u4E0A\u6B63\u6587\u76F4\u63A5\u7CCA\u6389\u3002\u4EE4\u724C\u76F4\u63A5\u7528,\u65E7\u7684\u534A\u900F\u660E\u5199\u6CD5\u53EA\u7559\u4F5C\u72EC\u7ACB Electron \u7684\u515C\u5E95\u3002\r\n   */\r\n  --surface: var(--dsw-alias-bg-layer-1, color-mix(in srgb, #141b26 64%, transparent));\r\n  --surface-deep: var(--dsw-alias-bg-layer-2, color-mix(in srgb, #10141a 56%, transparent));\r\n  --surface-hover: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, #1f2732 72%, transparent));\r\n  /* \u72B6\u6001\u9762:\u989C\u8272\u6765\u81EA\u4EE4\u724C,\u53EA\u56FA\u5B9A\u6BD4\u4F8B */\r\n  --surface-ok: color-mix(in srgb, var(--ok) 12%, transparent);\r\n  --surface-bad: color-mix(in srgb, var(--bad) 12%, transparent);\r\n  --surface-warn: color-mix(in srgb, var(--warn) 12%, transparent);\r\n  --ok-line: color-mix(in srgb, var(--ok) 45%, transparent);\r\n  --bad-line: color-mix(in srgb, var(--bad) 45%, transparent);\r\n  --warn-line: color-mix(in srgb, var(--warn) 45%, transparent);\r\n  /* \u5F3A\u8C03\u9762 */\r\n  --accent-soft: color-mix(in srgb, var(--accent) 12%, transparent);\r\n  --accent-softer: color-mix(in srgb, var(--accent) 8%, transparent);\r\n  --accent-strong: color-mix(in srgb, var(--accent) 20%, transparent);\r\n  /* \u5361\u4E2D\u5361\uFF1A\u5916\u5C42 .card \u5DF2\u662F\u4E00\u5C42 surface\uFF0C\u5185\u5C42 binding-row \u518D\u53E0\u4E00\u5C42 surface-layer\u3002\r\n     \u7528\u4E3B\u9898 surface \u4E0E fill token \u6DF7\u8272\uFF0C**\u4E0D\u518D\u53E0 transparent alpha**\uFF0C\u907F\u514D\u5BBF\u4E3B\r\n     surfaceAlpha <1 \u65F6\u5B9E\u9645\u4E0D\u900F\u660E\u5EA6\u518D\u964D\u4E00\u622A\u3001\u80CC\u666F\u56FE\u7A7F\u8FC7\u8868\u5355\u63A7\u4EF6\r\n     \uFF08\u7528\u6237 m08493\u300C\u6846\u5185\u53E0\u6846\uFF0C\u989C\u8272\u4E5F\u53E0\u52A0\u300D\uFF1B\u73BB\u7483\u611F\u7531\u4E3B\u9898\u4EE4\u724C\u4FDD\u7559\uFF09\u3002 */\r\n  --surface-layer: color-mix(in srgb, var(--surface) 86%, var(--dsw-alias-fill-l1, #1c2430) 14%);\r\n  /* \u8868\u5355\u63A7\u4EF6\u5B9E\u5E95\uFF1A\u4E0D\u7528 transparent \u6DF7\u8272\uFF0C\u80CC\u666F\u56FE\u4E0D\u80FD\u900F\u8FC7 input/select\uFF08m08493\uFF09\u3002 */\r\n  --surface-input: var(--dsw-alias-bg-layer-1, #141b26);\r\n  /* \u6C60(\u901A\u7528/\u7279\u6B8A)\u914D\u8272:\u53D6\u4E3B\u9898\u4EE4\u724C,\u6E10\u53D8\u5C3E\u8272\u878D\u8FDB\u9762\u677F\u8272 */\r\n  --pool-general: var(--dsw-alias-brand-primary, #4d6bfe);\r\n  --pool-general-soft: color-mix(in srgb, var(--pool-general) 62%, var(--dsw-alias-bg-layer-1, #141b26));\r\n  --pool-special: var(--dsw-alias-state-warn-primary, #d9a441);\r\n  --pool-special-soft: color-mix(in srgb, var(--pool-special) 62%, var(--dsw-alias-bg-layer-1, #141b26));\r\n  --pool-grad-general: linear-gradient(90deg, var(--pool-general), var(--pool-general-soft));\r\n  --pool-grad-special: linear-gradient(90deg, var(--pool-special), var(--pool-special-soft));\r\n  /*\r\n   * \u6BDB\u73BB\u7483:\u5B8C\u5168\u8DDF\u968F dsh-ui-appearance \u7684 glassBlur \u8BBE\u7F6E\u3002\r\n   * \u63D2\u4EF6\u628A --dsw-appearance-glass-filter \u5199\u5230 body \u4E0A,\u503C\u662F\r\n   * "blur(Npx) saturate(150%)";\u7528\u6237\u628A\u73BB\u7483\u5173\u6389\u65F6\u63D2\u4EF6\u5199 "none",\r\n   * \u9762\u677F\u968F\u4E4B\u5B8C\u5168\u4E0D\u78E8\u7802\u3002\u72EC\u7ACB Electron \u6CA1\u6709\u63D2\u4EF6 \u2192 \u6CA1\u6709\u73BB\u7483\u3002\r\n   */\r\n  --glass: var(--dsw-appearance-glass-filter, none);\r\n  /* \u9634\u5F71 / \u906E\u7F69:\u7EAF\u9ED1\u4E0E\u660E\u6697\u6A21\u5F0F\u65E0\u5173,\u7EDF\u4E00\u6536\u53E3\u5230\u4E00\u4E2A\u4EE4\u724C */\r\n  --shadow: rgb(0 0 0 / 45%);\r\n  --scrim: rgb(0 0 0 / 55%);\r\n  --track: color-mix(in srgb, var(--border) 60%, transparent);\r\n  --hairline: color-mix(in srgb, var(--text) 8%, transparent);\r\n  --mono: "JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace;\r\n}\r\n\r\n.asone-panel,\r\n.asone-panel,\r\n.asone-panel {\r\n  margin: 0;\r\n  padding: 0;\r\n  height: 100%;\r\n}\r\n\r\n.asone-panel {\r\n  background: var(--bg);\r\n  color: var(--text);\r\n  font-family: system-ui, "Segoe UI", "Microsoft YaHei", sans-serif;\r\n  font-size: 13px;\r\n  line-height: 1.55;\r\n}\r\n\r\n/* \u2500\u2500 \u6EDA\u52A8\u6761:\u5168\u5C40\u7EDF\u4E00,\u4E0D\u7528\u7CFB\u7EDF\u81EA\u5E26\u6D45\u8272\u6EDA\u52A8\u6761\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n * \u9875\u9762\u4E00\u5F8B\u7528\u8FD9\u7248\u6DF1\u8272\u7EC6\u6EDA\u52A8\u6761(WebKit \u5185\u6838),\u4E0E\u6697\u8272\u9762\u677F\u4FDD\u6301\u4E00\u81F4;\r\n * Firefox \u7528\u6807\u51C6scrollbar-color \u515C\u5E95\u3002*/\r\n.asone-panel * {\r\n  scrollbar-width: thin;\r\n  scrollbar-color: var(--dsw-alias-scrollbar-bg-l2, #3a4a5e) transparent;\r\n}\r\n\r\n.asone-panel ::-webkit-scrollbar {\r\n  width: 8px;\r\n  height: 8px;\r\n}\r\n\r\n.asone-panel ::-webkit-scrollbar-track {\r\n  background: transparent;\r\n}\r\n\r\n.asone-panel ::-webkit-scrollbar-thumb {\r\n  background: var(--dsw-alias-scrollbar-bg-l2, #3a4a5e);\r\n  border-radius: 4px;\r\n}\r\n\r\n.asone-panel ::-webkit-scrollbar-thumb:hover {\r\n  background: var(--dsw-alias-scrollbar-hover-l2, #4a5d74);\r\n}\r\n\r\n.asone-panel ::-webkit-scrollbar-corner {\r\n  background: transparent;\r\n}\r\n\r\n/*\r\n * \u5E94\u7528\u9AA8\u67B6:\u9876\u680F\u56FA\u5B9A\u5728\u4E0A\u65B9,\u5185\u5BB9\u533A\u81EA\u5DF1\u6EDA\u3002\r\n *\r\n * 2026-11-03 \u7528\u6237\u5B9A\u6848\u300C\u9876\u680F\u8DDF\u968F\u80CC\u666F\u300D\u540E,\u9876\u680F\u4E0D\u80FD\u518D sticky \u2014\u2014\r\n * sticky \u7684\u900F\u660E\u9876\u680F\u4F1A\u88AB\u6EDA\u52A8\u4E0A\u6765\u7684\u5361\u7247\u7A7F\u900F(\u5361\u7247\u6807\u9898\u538B\u5728\u5BFC\u822A\u6587\u5B57\u4E0A)\u3002\r\n * \u6240\u4EE5\u628A\u6EDA\u52A8\u5BB9\u5668\u4E0B\u6C89\u4E00\u5C42:.app \u6491\u6EE1\u5BBF\u4E3B\u7ED9\u7684\u6574\u5217\u9AD8\u5EA6,.topbar \u662F\u4E0D\u6EDA\u52A8\u7684\r\n * \u56FA\u5B9A\u884C(\u80CC\u666F\u900F\u51FA\u58C1\u7EB8),.app-scroll \u624D\u662F\u771F\u6B63\u7684\u6EDA\u52A8\u533A\u3002\r\n */\r\n.asone-panel .app {\r\n  display: flex;\r\n  flex-direction: column;\r\n  height: 100%;\r\n  min-height: 0;\r\n}\r\n\r\n/* \u771F\u6B63\u7684\u6EDA\u52A8\u5BB9\u5668:\u9876\u680F\u4E0B\u9762\u7684\u5185\u5BB9\u533A\u3002 */\r\n.asone-panel .app-scroll {\r\n  flex: 1 1 auto;\r\n  min-height: 0;\r\n  overflow-y: auto;\r\n  scrollbar-width: thin;\r\n  scrollbar-color: var(--dsw-alias-scrollbar-bg-l2, #3a4a5e) transparent;\r\n}\r\n\r\n/* \u2500\u2500 \u9876\u680F\u4E0E\u5BFC\u822A\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n/*\r\n * 2026-11-03 \u7528\u6237\u5B9A\u6848:\u9876\u680F**\u8DDF\u968F\u80CC\u666F**,\u4E0D\u8DDF\u968F\u9762\u677F\u3002\r\n * \u4E4B\u524D\u8FD9\u91CC\u94FA\u7684\u662F --surface(= bg-layer-1 \u9762\u677F\u5C42),\u5728\u5F00\u58C1\u7EB8\u65F6\u662F\u4E00\u5C42\u767D\u8499\u8499\u7684\r\n * \u9762\u677F\u8272,\u628A\u58C1\u7EB8\u76D6\u4F4F\u4E00\u5C42;\u4E0B\u9762\u5185\u5BB9\u533A\u5374\u662F\u7EAF\u58C1\u7EB8,\u4E24\u8005\u5BF9\u4E0D\u4E0A\u3002\r\n * \u73B0\u5728\u6539\u7528 --bg-base(bg-base \u4EE4\u724C):dsh-ui-appearance \u5F00\u58C1\u7EB8/\u89C6\u9891\u65F6\u628A\u5B83\r\n * \u5199\u6210 transparent \u2192 \u9876\u680F\u76F4\u63A5\u662F\u80CC\u666F\u56FE,\u4E0E\u5185\u5BB9\u533A\u540C\u4E00\u5C42\u80CC\u666F\u3002\r\n * \u72EC\u7ACB Electron(\u6CA1\u6709\u4EE4\u724C)\u65F6\u515C\u5E95 transparent,body \u7684\u5E95\u8272\u81EA\u7136\u900F\u4E0A\u6765\u3002\r\n *\r\n * \u26A0\uFE0F \u4E0D\u518D position:sticky \u2014\u2014 \u5B83\u73B0\u5728\u662F .app \u91CC\u4E0D\u6EDA\u52A8\u7684\u90A3\u4E00\u884C(\u89C1 .app/.app-scroll)\u3002\r\n * \u900F\u660E\u9876\u680F\u4E00\u65E6 sticky,\u6EDA\u52A8\u4E0A\u6765\u7684\u5361\u7247\u4F1A\u76F4\u63A5\u538B\u5728\u5BFC\u822A\u6587\u5B57\u5E95\u4E0B\u3002\r\n */\r\n.asone-panel .topbar {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 24px;\r\n  padding: 0 20px;\r\n  height: 48px;\r\n  flex: none;\r\n  background: var(--bg-base);\r\n  border-bottom: 1px solid var(--border);\r\n  position: relative;\r\n  z-index: 10;\r\n}\r\n\r\n.asone-panel .brand {\r\n  font-size: 15px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n  letter-spacing: 0.02em;\r\n}\r\n\r\n.asone-panel .tabs {\r\n  display: flex;\r\n  gap: 4px;\r\n}\r\n\r\n.asone-panel .tab {\r\n  appearance: none;\r\n  background: transparent;\r\n  border: none;\r\n  color: var(--text);\r\n  font: inherit;\r\n  padding: 6px 14px;\r\n  border-radius: 6px;\r\n  cursor: pointer;\r\n}\r\n\r\n.asone-panel .tab:hover {\r\n  color: var(--text);\r\n  background: var(--accent-softer);\r\n}\r\n\r\n.asone-panel .tab.on {\r\n  color: var(--text);\r\n  background: var(--accent-strong);\r\n}\r\n\r\n/* \u2500\u2500 \u9875\u9762\u9AA8\u67B6 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .content {\r\n  width: 100%;\r\n  /* \u26A0\uFE0F 2026-10-23:1180px \u2192 1400px\u3002sensenova \u9875\u8981 3 \u5F20 420px \u8D26\u53F7\u5361\u540C\u884C     (3\xD7420 + 2\xD716 = 1292px \u5185\u5BB9 + padding 40px = 1332px),1180px \u653E\u4E0D\u4E0B\r\n     \u53EA\u80FD\u4E24\u5361\u4E00\u884C1400px \u5BCC\u4F59,\u4E14\u7A97\u53E3\u9ED8\u8BA4\u5BBD\u968F\u4E4B\u63D0\u5230 1440px(index.ts)\u3002     \u26A0\uFE0F 2026-10-25(m14379):1400px \u21921680px\u3002920px \u7A97\u53E3\u4E0B\u8981\u8BA9\u8BBE\u7F6E\u9875\r\n     \u300C\u8C03\u5EA6\u89C4\u5219\u300D\u6BCF\u5F20\u5361\u91CC\u7684\u89C4\u5219\u6392\u6210\u4E00\u884C\u30022026-11-18 \u91CD\u505A\u540E\u4E00\u6761\u89C4\u5219\u5C31\u662F\u4E00\u884C\r\n     (.rule-row \u7684 6 \u4E2A .rr-seg),\u9700\u8981\u7EA6 1050px;1680px \u5BCC\u4F59,1920 \u7A97\u53E3\u4E0B\u5C45\u4E2D,\r\n     \u5DE6\u53F3\u5404\u7559 120px\u3002*/\r\n  max-width: 1680px;\r\n  margin: 0 auto;\r\n  padding: 16px 20px 40px;\r\n}\r\n\r\n.asone-panel .page {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 14px;\r\n}\r\n\r\n.asone-panel .page-note,\r\n.asone-panel .hint {\r\n  margin: 0;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n}\r\n\r\n.asone-panel .notice {\r\n  padding: 8px 12px;\r\n  border: 1px solid var(--ok);\r\n  border-radius: 6px;\r\n  color: var(--ok);\r\n  background: var(--surface-ok);\r\n}\r\n\r\n.asone-panel .empty {\r\n  padding: 28px 16px;\r\n  text-align: center;\r\n  color: var(--text-soft);\r\n}\r\n\r\n.asone-panel .loading {\r\n  animation: pulse 1.2s ease-in-out infinite;\r\n}\r\n\r\n@keyframes pulse {\r\n  50% {\r\n    opacity: 0.55;\r\n  }\r\n}\r\n\r\n/* \u2500\u2500 \u5361\u7247 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .card {\r\n  background: var(--surface);\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  padding: 14px 16px;\r\n}\r\n\r\n.asone-panel .card-head {\r\n  display: flex;\r\n  align-items: baseline;\r\n  justify-content: space-between;\r\n  gap: 12px;\r\n  margin-bottom: 10px;\r\n}\r\n\r\n.asone-panel .card-head h2 {\r\n  margin: 0;\r\n  font-size: 14px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n}\r\n\r\n/* \u5361\u5934\u53F3\u4FA7\u7684\u72B6\u6001\u80F6\u56CA\uFF082026-12-06 \u7528\u6237\u622A\u56FE\u53CD\u9988\uFF1AYunzai\u300C\u673A\u5668\u4EBA\u8D26\u53F7\u300D\u5361\u628A\r\n   \u300C\u5DF2\u914D\u7F6E/\u672A\u914D\u7F6E\u300D\u80F6\u56CA\u4E0E <h2> \u540C\u6392\uFF09\u3002.card-head \u662F baseline \u5BF9\u9F50\uFF0C\u80F6\u56CA\u6309\u57FA\u7EBF\r\n   \u6392\u4F1A\u663E\u5F97\u504F\u9AD8\uFF0C\u6545\u5355\u72EC\u5C45\u4E2D\u5BF9\u9F50\u3002 */\r\n.asone-panel .card-head .pill {\r\n  align-self: center;\r\n}\r\n\r\n.asone-panel .card-extra {\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n}\r\n\r\n.asone-panel .card-badges {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n\r\n/* \u2500\u2500 \u8868\u683C \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .tbl {\r\n  width: 100%;\r\n  border-collapse: collapse;\r\n  font-size: 12.5px;\r\n}\r\n\r\n.asone-panel .tbl th,\r\n.asone-panel .tbl td {\r\n  padding: 6px 10px;\r\n  text-align: left;\r\n  border-bottom: 1px solid var(--border);\r\n  vertical-align: top;\r\n}\r\n\r\n.asone-panel .tbl th {\r\n  color: var(--text);\r\n  font-weight: 500;\r\n  white-space: nowrap;\r\n}\r\n\r\n.asone-panel .tbl tbody tr:hover {\r\n  background: var(--accent-softer);\r\n}\r\n\r\n.asone-panel .tbl .num {\r\n  text-align: right;\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n\r\n.asone-panel .tbl .bar-col {\r\n  min-width: 140px;\r\n}\r\n\r\n.asone-panel .row-dim td {\r\n  opacity: 0.55;\r\n}\r\n\r\n/* \u2500\u2500 \u6587\u672C\u5DE5\u5177 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .mono {\r\n  font-family: var(--mono);\r\n  font-size: 12px;\r\n}\r\n\r\n.asone-panel .dim-text {\r\n  color: var(--dim);\r\n}\r\n\r\n.asone-panel .err-cell {\r\n  max-width: 280px;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n  color: var(--bad);\r\n}\r\n\r\n.asone-panel .code-block {\r\n  display: block;\r\n  font-family: var(--mono);\r\n  font-size: 11.5px;\r\n  white-space: pre-wrap;\r\n  word-break: break-all;\r\n  background: var(--bg);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  padding: 8px 10px;\r\n}\r\n\r\n/* \u2500\u2500 \u5FBD\u7AE0\u4E0E\u51ED\u636E\u70B9 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .badge {\r\n  display: inline-block;\r\n  padding: 1px 8px;\r\n  border-radius: 999px;\r\n  font-size: 11.5px;\r\n  border: 1px solid transparent;\r\n  white-space: nowrap;\r\n}\r\n\r\n.asone-panel .badge-ok {\r\n  color: var(--ok);\r\n  border-color: var(--ok-line);\r\n  background: var(--surface-ok);\r\n}\r\n\r\n.asone-panel .badge-bad {\r\n  color: var(--bad);\r\n  border-color: var(--bad-line);\r\n  background: var(--surface-bad);\r\n}\r\n\r\n.asone-panel .badge-warn {\r\n  color: var(--warn);\r\n  border-color: var(--warn-line);\r\n  background: var(--surface-warn);\r\n}\r\n\r\n.asone-panel .badge-dim {\r\n  color: var(--text);\r\n  border-color: var(--border);\r\n  background: transparent;\r\n}\r\n\r\n.asone-panel .cred-dot {\r\n  display: inline-block;\r\n  width: 8px;\r\n  height: 8px;\r\n  border-radius: 50%;\r\n  flex: none;\r\n}\r\n\r\n.asone-panel .cred-dot.ok {\r\n  background: var(--ok);\r\n}\r\n\r\n.asone-panel .cred-dot.bad {\r\n  background: var(--bad);\r\n}\r\n\r\n.asone-panel .cred-cell {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n}\r\n\r\n/* \u2500\u2500 KPI \u4E0E\u72B6\u6001\u884C \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .status-line {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 16px;\r\n  flex-wrap: wrap;\r\n  padding: 10px 14px;\r\n  background: var(--surface);\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n}\r\n\r\n.asone-panel .kpi-grid {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));\r\n  gap: 12px;\r\n}\r\n\r\n.asone-panel .kpi {\r\n  background: var(--surface);\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  padding: 12px 14px;\r\n}\r\n\r\n.asone-panel .kpi-label {\r\n  color: var(--text);\r\n  font-size: 12px;\r\n}\r\n\r\n.asone-panel .kpi-value {\r\n  font-size: 22px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n  font-variant-numeric: tabular-nums;\r\n  margin: 2px 0;\r\n}\r\n\r\n.asone-panel .kpi-sub {\r\n  color: var(--text-soft);\r\n  font-size: 11.5px;\r\n}\r\n\r\n/* \u2500\u2500 \u6761\u5F62 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .bar {\r\n  width: 100%;\r\n  min-width: 90px;\r\n  height: 8px;\r\n  border-radius: 4px;\r\n  background: var(--track);\r\n  overflow: hidden;\r\n}\r\n\r\n.asone-panel .bar-fill {\r\n  height: 100%;\r\n  border-radius: 4px;\r\n}\r\n\r\n.asone-panel .bar-blue {\r\n  background: var(--accent);\r\n}\r\n\r\n.asone-panel .bar-green {\r\n  background: var(--ok);\r\n}\r\n\r\n.asone-panel .bar-orange {\r\n  background: var(--warn);\r\n}\r\n\r\n.asone-panel .bar-na {\r\n  color: var(--text-soft);\r\n}\r\n\r\n.asone-panel .bar-legend {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  gap: 10px 18px;\r\n  margin-top: 12px;\r\n}\r\n\r\n.asone-panel .legend-item {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n}\r\n\r\n.asone-panel .legend-item .bar {\r\n  width: 90px;\r\n}\r\n\r\n.asone-panel .legend-name {\r\n  min-width: 72px;\r\n}\r\n\r\n/* \u2500\u2500 \u952E\u503C\u7F51\u683C(\u6E20\u9053\u5361/\u8BBE\u7F6E) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .kv-grid {\r\n  display: grid;\r\n  grid-template-columns: 140px 1fr;\r\n  gap: 6px 14px;\r\n  margin-bottom: 10px;\r\n  align-items: center;\r\n}\r\n\r\n/* \u26A0\uFE0F 2026-11 \u4FEE\u300C\u4E0A\u4E0B\u4E0D\u5BF9\u9F50\u300D(\u7528\u6237\u53CD\u590D\u62A5\u7684\u90A3\u4E2A)\uFF1A\r\n * \u6807\u7B7E\u662F\u7EAF\u6587\u5B57\u3001\u63A7\u4EF6\u662F 32px \u7684\u8F93\u5165\u6846\u3002\u5B9E\u6D4B\u6807\u7B7E\u57FA\u7EBF\u6BD4\u8F93\u5165\u6846\u5185\u6587\u5B57\u7684\u57FA\u7EBF\r\n * **\u4F4E 4.9px**(\u4E24\u884C\u6807\u7B7E\u4F4E 9.1px)\uFF0C\u770B\u4E0A\u53BB\u6587\u5B57\u538B\u5728\u6846\u7684\u4E0B\u534A\u90E8\u5206\u3002\r\n * \u4FEE\u6CD5:\u6807\u7B7E**\u4E0D\u52A0 flex**(flex \u9879\u4F1A\u6539\u53D8\u884C\u76D2\u8BA1\u7B97),\u76F4\u63A5\u7528 line-height \u6491\u6EE1\r\n * 32px \u8BA9\u6587\u5B57\u5728\u76D2\u5185\u5C45\u4E2D;\u63A7\u4EF6\u4E5F\u5B9A 32px\u3001\u5185\u90E8\u6587\u5B57\u540C\u7406\u5C45\u4E2D \u2014\u2014 \u4E24\u4FA7\u57FA\u7EBF\u91CD\u5408\u3002 */\r\n.asone-panel .kv-grid .k {\r\n  color: var(--text);\r\n  line-height: 32px;\r\n  min-height: 32px;\r\n}\r\n\r\n.asone-panel .kv-grid .v {\r\n  color: var(--text);\r\n  display: flex;\r\n  align-items: center;\r\n  min-height: 32px;\r\n}\r\n\r\n.asone-panel .kv-grid .v > .input,\r\n.asone-panel .kv-grid .v > .selectInput {\r\n  height: 32px;\r\n  line-height: 30px;\r\n}\r\n\r\n/* \u2500\u2500 \u6309\u94AE \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .btn {\r\n  appearance: none;\r\n  font: inherit;\r\n  color: var(--text);\r\n  background: var(--accent-soft);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  padding: 5px 14px;\r\n  cursor: pointer;\r\n}\r\n\r\n.asone-panel .btn:hover:not(:disabled) {\r\n  border-color: var(--accent);\r\n}\r\n\r\n.asone-panel .btn:disabled {\r\n  opacity: 0.5;\r\n  cursor: not-allowed;\r\n}\r\n\r\n.asone-panel .btn-sm {\r\n  padding: 2px 10px;\r\n  font-size: 12px;\r\n}\r\n\r\n/* \u2500\u2500 \u9875\u9762\u6807\u9898\u4E0E\u5360\u4F4D\u58F3 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .page-title {\r\n  margin: 0 0 6px;\r\n  font-size: 18px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n}\r\n\r\n.asone-panel .page-page-shell {\r\n  padding: 28px 16px;\r\n  text-align: center;\r\n  color: var(--text-soft);\r\n  border: 1px dashed var(--border);\r\n  border-radius: 8px;\r\n}\r\n\r\n/* \u2500\u2500 \u5B50\u6807\u9898\u6761(\u6A21\u578B\u9891\u9053\u58F3) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .subtabs {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  align-items: center;\r\n  gap: 4px;\r\n  min-height: 24px;\r\n  margin: 0 0 14px;\r\n  padding-bottom: 8px;\r\n  border-bottom: 1px solid var(--border);\r\n}\r\n\r\n.asone-panel .subtab {\r\n  appearance: none;\r\n  background: none;\r\n  border: none;\r\n  font: inherit;\r\n  color: var(--text);\r\n  padding: 0 10px;\r\n  line-height: 24px;\r\n  cursor: pointer;\r\n}\r\n\r\n.asone-panel .subtab:hover {\r\n  color: var(--text);\r\n}\r\n\r\n.asone-panel .subtab.on {\r\n  color: var(--text);\r\n  background: var(--accent-soft);\r\n  border-radius: 6px;\r\n}\r\n\r\n.asone-panel .subtabs-action {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 10px;\r\n  margin-left: auto;\r\n}\r\n\r\n.asone-panel .act-note {\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n  max-width: 420px;\r\n  white-space: nowrap;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n}\r\n\r\n.asone-panel .act-note.busy {\r\n  color: var(--accent);\r\n}\r\n\r\n.asone-panel .act-btn {\r\n  appearance: none;\r\n  font: inherit;\r\n  background: var(--dsw-alias-button-info-hover, #24425f);\r\n  border: 1px solid var(--border);\r\n  color: var(--on-accent);\r\n  height: 24px;\r\n  box-sizing: border-box;\r\n  border-radius: 5px;\r\n  padding: 0 12px;\r\n  font-size: 12px;\r\n  cursor: pointer;\r\n}\r\n\r\n.asone-panel .act-btn:hover:not(:disabled) {\r\n  background: var(--dsw-alias-button-info-hover, #24425f);\r\n}\r\n\r\n.asone-panel .act-btn:disabled {\r\n  opacity: 0.5;\r\n  cursor: not-allowed;\r\n}\r\n\r\n/* \u2500\u2500 \u6A21\u578B\u8868(ModelTable) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .models-block {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n}\r\n\r\n.asone-panel .models-toolbar {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 12px;\r\n  flex-wrap: wrap;\r\n}\r\n\r\n.asone-panel .models-toolbar-left,\r\n.asone-panel .models-toolbar-right {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n\r\n.asone-panel .models-table {\r\n  width: 100%;\r\n  border-collapse: collapse;\r\n  font-size: 12.5px;\r\n}\r\n\r\n.asone-panel .models-table th,\r\n.asone-panel .models-table td {\r\n  padding: 6px 8px;\r\n  text-align: left;\r\n  border-bottom: 1px solid var(--border);\r\n  vertical-align: middle;\r\n}\r\n\r\n.asone-panel .models-table th {\r\n  color: var(--text);\r\n  font-weight: 500;\r\n  white-space: nowrap;\r\n}\r\n\r\n.asone-panel .models-table .models-col-enable {\r\n  width: 44px;\r\n}\r\n\r\n.asone-panel .models-table td.rate-cell {\r\n  white-space: nowrap;\r\n}\r\n\r\n.asone-panel .models-table tr.on td {\r\n  background: var(--accent-softer);\r\n}\r\n\r\n.asone-panel .models-table tr.off td {\r\n  opacity: 0.55;\r\n}\r\n\r\n.asone-panel .models-table tr.nocall td {\r\n  opacity: 0.75;\r\n}\r\n\r\n.asone-panel .models-table .input {\r\n  width: 100%;\r\n  min-width: 60px;\r\n  height: 26px;\r\n  padding: 0 8px;\r\n}\r\n\r\n.asone-panel .models-table .input.num {\r\n  width: 90px;\r\n}\r\n\r\n.asone-panel .models-table input:disabled {\r\n  opacity: 0.45;\r\n}\r\n\r\n.asone-panel .vision-cell {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n}\r\n\r\n.asone-panel .dot {\r\n  color: var(--ok);\r\n  font-size: 9px;\r\n  line-height: 1;\r\n}\r\n\r\n.asone-panel .tag-warn {\r\n  margin-left: 6px;\r\n  padding: 0 5px;\r\n  border: 1px solid var(--warn);\r\n  border-radius: 3px;\r\n  color: var(--warn);\r\n  font-size: 11px;\r\n  white-space: nowrap;\r\n}\r\n\r\n/* \u2500\u2500 \u903B\u8F91\u6A21\u578B\u7F16\u8F91\u5668(LogicalModelEditor) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .editor {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 14px;\r\n}\r\n\r\n.asone-panel .fieldRow {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 4px;\r\n}\r\n\r\n.asone-panel .fieldLabel {\r\n  color: var(--text);\r\n  font-size: 12px;\r\n}\r\n\r\n.asone-panel .fieldValue {\r\n  color: var(--text);\r\n  font-size: 13px;\r\n}\r\n\r\n.asone-panel .fieldNote {\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n}\r\n\r\n.asone-panel .fieldWarn {\r\n  color: var(--warn);\r\n  font-size: 12px;\r\n}\r\n\r\n.asone-panel .fieldWarn b {\r\n  color: var(--text);\r\n  font-weight: 500;\r\n}\r\n\r\n.asone-panel .input {\r\n  box-sizing: border-box;\r\n  height: 32px;\r\n  padding: 0 10px;\r\n  font: inherit;\r\n  font-size: 13px;\r\n  color: var(--text);\r\n  background: var(--bg);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n}\r\n\r\n.asone-panel .input:focus {\r\n  outline: none;\r\n  border-color: var(--accent);\r\n}\r\n\r\n.asone-panel .input.inputBad {\r\n  border-color: var(--bad);\r\n}\r\n\r\n.asone-panel .selectInput {\r\n  cursor: pointer;\r\n}\r\n\r\n.asone-panel .nodeList {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 6px;\r\n}\r\n\r\n/* \u62D6\u51FA\u5217\u8868\u8303\u56F4\u65F6\u63CF\u7EA2\u63D0\u793A\u300C\u677E\u624B\u5373\u5220\u9664\u300D;outline \u4E0D\u5360\u5E03\u5C40,\u884C\u4E0D\u4F1A\u8DF3\u52A8\u3002 */\r\n.asone-panel .nodeList.nodeListOutside {\r\n  outline: 2px dashed var(--bad);\r\n  outline-offset: 4px;\r\n  border-radius: 4px;\r\n}\r\n\r\n.asone-panel .nodeRow {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n}\r\n\r\n/* \u6307\u9488\u7248\u62D6\u62FD(2026-12-24 v3,\u4E0E\u8C03\u5EA6\u4F18\u5148\u7EA7\u540C\u4E00\u5957):\u8FC7\u6E21\u53EA\u7ED9\u975E\u6E90\u884C\u4E0E\u672B\u5C3E\r\n * \u300C\uFF0B \u6DFB\u52A0\u6863\u4F4D\u300D\u6309\u94AE \u2014\u2014 \u8BA9\u4F4D\u52A8\u753B 160ms;\u6E90\u884C\u672C\u8EAB\u5373\u65F6\u8DDF\u624B(transition:none)\u3002 */\r\n.asone-panel .nodeList.isDragging > .nodeRow:not(.isDragSource),\r\n.asone-panel .nodeList.isDragging > .addModelButton {\r\n  transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);\r\n  will-change: transform;\r\n}\r\n/* \u6E90\u884C = \u88AB\u62D6\u52A8\u7684\u771F\u5B9E .nodeRow(\u7C7B\u76F4\u63A5\u52A0\u5728\u884C\u4E0A):\u6D6E\u8D77\u3001\u4E0D\u900F\u660E\u3001\u65E0\u8FC7\u6E21\u3002 */\r\n.asone-panel .nodeList.isDragging > .nodeRow.isDragSource {\r\n  position: relative;\r\n  z-index: 6;\r\n  opacity: 0.98;\r\n  transition: none;\r\n  will-change: transform;\r\n  border-radius: 10px;\r\n  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);\r\n  cursor: grabbing;\r\n}\r\n\r\n/* \u884C\u9996\u62D6\u52A8\u624B\u67C4:\u53EA\u5728\u624B\u67C4\u4E0A pointer \u8D77\u62D6,\u907F\u514D <select> \u541E\u6389\u6309\u4E0B\u4E8B\u4EF6 */\r\n.asone-panel .dragHandle {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  justify-content: center;\r\n  width: 16px;\r\n  height: 28px;\r\n  flex-shrink: 0;\r\n  color: var(--dim);\r\n  font-size: 14px;\r\n  line-height: 1;\r\n  cursor: grab;\r\n  user-select: none;\r\n  touch-action: none;\r\n  border-radius: 4px;\r\n}\r\n\r\n.asone-panel .dragHandle:hover {\r\n  color: var(--text);\r\n  background: var(--accent-soft);\r\n}\r\n\r\n.asone-panel .dragHandle:active {\r\n  cursor: grabbing;\r\n}\r\n\r\n.asone-panel .nodeProvider {\r\n  width: 150px;\r\n  flex: 0 0 150px;\r\n}\r\n\r\n.asone-panel .nodeSelect {\r\n  flex: 1 1 0;\r\n  min-width: 0;\r\n}\r\n\r\n.asone-panel .addModelButton {\r\n  appearance: none;\r\n  font: inherit;\r\n  background: none;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  height: 28px;\r\n  padding: 0 10px;\r\n  color: var(--text);\r\n  font-size: 12px;\r\n  cursor: pointer;\r\n  align-self: flex-start;\r\n}\r\n\r\n.asone-panel .addModelButton:hover:not(:disabled) {\r\n  border-color: var(--accent);\r\n}\r\n\r\n.asone-panel .addModelButton:disabled {\r\n  opacity: 0.5;\r\n  cursor: not-allowed;\r\n}\r\n\r\n.asone-panel .editorActions {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n\r\n.asone-panel .primaryButton,\r\n.asone-panel .secondaryButton {\r\n  appearance: none;\r\n  font: inherit;\r\n  height: 36px;\r\n  padding: 0 16px;\r\n  border-radius: 6px;\r\n  font-size: 13px;\r\n  cursor: pointer;\r\n}\r\n\r\n.asone-panel .primaryButton {\r\n  background: var(--dsw-alias-button-info-fill, #2f4d6b);\r\n  border: 1px solid var(--dsw-alias-button-info-fill, #2f4d6b);\r\n  color: var(--on-accent);\r\n}\r\n\r\n.asone-panel .primaryButton:hover:not(:disabled) {\r\n  background: var(--dsw-alias-button-info-hover, #24425f);\r\n}\r\n\r\n.asone-panel .secondaryButton {\r\n  background: none;\r\n  border: 1px solid var(--border);\r\n  color: var(--text);\r\n}\r\n\r\n.asone-panel .secondaryButton:hover:not(:disabled) {\r\n  border-color: var(--accent);\r\n}\r\n\r\n.asone-panel .primaryButton:disabled,\r\n.asone-panel .secondaryButton:disabled {\r\n  opacity: 0.5;\r\n  cursor: not-allowed;\r\n}\r\n\r\n/* \u2500\u2500 \u4F9B\u5E94\u5546\u8D26\u6237\u8868(ProviderAccounts) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .provider-accounts {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n}\r\n\r\n.asone-panel .block-title {\r\n  margin: 0;\r\n  font-size: 14px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n}\r\n\r\n.asone-panel .provider-accounts-actions {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n\r\n/* \u2500\u2500 \u5BA2\u6237\u7AEF\u8DEF\u5F84(ClientPaths) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .client-paths {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 8px;\r\n}\r\n\r\n.asone-panel .cp-row {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n\r\n.asone-panel .cp-row b {\r\n  color: var(--text);\r\n  font-size: 12px;\r\n  flex-shrink: 0;\r\n}\r\n\r\n.asone-panel .cp-input {\r\n  flex: 1;\r\n  min-width: 200px;\r\n}\r\n\r\n.asone-panel .cp-state {\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  white-space: nowrap;\r\n  flex-shrink: 0;\r\n}\r\n\r\n/* \u2500\u2500 \u6587\u672C\u7740\u8272\u5DE5\u5177\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .ok {\r\n  color: var(--ok);\r\n}\r\n\r\n.asone-panel .bad {\r\n  color: var(--bad);\r\n}\r\n\r\n.asone-panel .na {\r\n  color: var(--text-soft);\r\n}\r\n\r\n/* \u2500\u2500 \u9519\u8BEF\u6761(\u7528\u91CF\u9875\u7528,\u5BF9\u9F50\u5168\u5C40 .err)\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .err {\r\n  color: var(--bad);\r\n  font-size: 12px;\r\n  padding: 8px;\r\n  border: 1px solid color-mix(in srgb, var(--bad) 45%, transparent);\r\n  background: var(--surface-bad);\r\n  border-radius: 4px;\r\n  margin: 10px 0;\r\n}\r\n\r\n/* ===========================================================================\r\n   \u603B\u89C8\u9875(OverviewPage,scoped \u6837\u5F0F,\r\n   \u7C7B\u540D\u7EDF\u4E00 ov- \u524D\u7F00\u9632\u78B0\u649E;\u914D\u8272\u6CBF\u7528\u65E2\u6709\u4E3B\u9898)\r\n   =========================================================================== */\r\n\r\n.asone-panel .ov-err {\r\n  color: var(--bad);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n/* \u2500\u2500 \u8FD0\u884C\u4E2D:\u5728\u9014\u660E\u7EC6\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .ov-inflight {\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  padding: 10px 12px;\r\n  background: var(--surface);\r\n  margin-top: 12px;\r\n}\r\n.asone-panel .ov-inflightHead {\r\n  display: flex;\r\n  align-items: baseline;\r\n  gap: 8px;\r\n  margin-bottom: 6px;\r\n}\r\n.asone-panel .ov-inflightHead h2 {\r\n  margin: 0;\r\n  font-size: 13px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n}\r\n.asone-panel .ov-inflightHead .count {\r\n  font-size: 12px;\r\n  color: var(--text);\r\n}\r\n.asone-panel .ov-inflightGrid {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  gap: 8px;\r\n}\r\n.asone-panel .ov-inflightCard {\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  padding: 6px 8px;\r\n  background: var(--bg);\r\n  min-width: 180px;\r\n}\r\n.asone-panel .ov-inflightCardHead {\r\n  display: flex;\r\n  justify-content: space-between;\r\n  align-items: baseline;\r\n  font-size: 12px;\r\n}\r\n.asone-panel .ov-inflightLm {\r\n  color: var(--text);\r\n  font-weight: 600;\r\n  word-break: break-all;\r\n}\r\n.asone-panel .ov-inflightMap {\r\n  margin: 4px 0 0;\r\n  padding: 0;\r\n  list-style: none;\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .ov-inflightMap li {\r\n  display: flex;\r\n  align-items: baseline;\r\n  justify-content: space-between;\r\n  gap: 8px;\r\n  /* \u4F1A\u8BDD\u6765\u6E90\uFF082026-12-13 \u7528\u6237\u5B9A\u6848\uFF09\uFF1A\u4E00\u884C\u4E09\u4EF6 = \u6A21\u578B / \u6765\u6E90 / \xD7n\u3002\r\n     \u6A21\u578B\u540D\u53EF\u622A\u65AD\u3001\u6765\u6E90\u53EF\u7701\u7565\uFF0C\u4F46 \xD7n \u6C38\u4E0D\u88AB\u538B\u8D70\u3002 */\r\n  flex-wrap: nowrap;\r\n  min-width: 0;\r\n}\r\n/* \u4F1A\u8BDD\u6765\u6E90\u6807\u7B7E\uFF1A\u4E0E\u300C\u5B9E\u65F6\u65E5\u5FD7\u300D\u7EC4\u5934\u540C\u53E3\u5F84\u7684\u6807\u9898\u6587\u672C\uFF0C\u5F31\u5316\u663E\u793A\u3001\u8D85\u957F\u7701\u7565\u3002 */\r\n.asone-panel .ov-inflightOrigin {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n  text-align: right;\r\n  color: var(--text-soft);\r\n  font-size: 10px;\r\n  opacity: 0.85;\r\n}\r\n.asone-panel .ov-inflightRmN {\r\n  color: var(--text);\r\n  font-variant-numeric: tabular-nums;\r\n  white-space: nowrap;\r\n  /* \u6765\u6E90\u53EF\u7701\u7565\uFF1A\xD7n \u6C38\u4E0D\u88AB\u538B\u3002 */\r\n  flex: 0 0 auto;\r\n}\r\n.asone-panel .ov-inflightLeases {\r\n  margin-top: 4px;\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  gap: 4px;\r\n}\r\n.asone-panel .ov-lease {\r\n  font-size: 10px;\r\n  color: var(--ok);\r\n  background: var(--surface);\r\n  border-radius: 4px;\r\n  padding: 1px 5px;\r\n}\r\n/* \u76F4\u8FDE\u5361:\u903B\u8F91\u6A21\u578B\u4E3A\u7A7A = \u5BA2\u6237\u7AEF\u76F4\u8FDE\u771F\u5B9E\u6A21\u578B(\u865A\u7EBF\u8FB9\u6846 + \u7565\u4E0D\u540C\u5E95\u8272)\u3002*/\r\n.asone-panel .ov-inflightDirect {\r\n  border-style: dashed;\r\n  border-color: var(--ok-line);\r\n  background: var(--surface-ok);\r\n}\r\n.asone-panel .ov-inflightDirect .ov-inflightLm {\r\n  color: var(--ok);\r\n}\r\n.asone-panel .ov-inflightDirect .ov-lease {\r\n  color: var(--ok);\r\n  background: var(--surface-ok);\r\n}\r\n\r\n/* \u2500\u2500 \u5B9E\u65F6\u65E5\u5FD7 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .ov-recentBlock {\r\n  margin-top: 12px;\r\n  border-top: 1px solid var(--border);\r\n  padding-top: 8px;\r\n}\r\n.asone-panel .ov-recentBlock .ov-inflightHead {\r\n  margin-bottom: 6px;\r\n}\r\n.asone-panel .ov-recentLimit {\r\n  display: inline-flex;\r\n  align-items: baseline;\r\n  gap: 4px;\r\n  font-size: 12px;\r\n  color: var(--text);\r\n}\r\n.asone-panel .ov-recentLimit input {\r\n  width: 4.5em;\r\n  font-size: 12px;\r\n  color: var(--text);\r\n  background: var(--bg);\r\n  border: 1px solid var(--border);\r\n  border-radius: 4px;\r\n  padding: 1px 4px;\r\n}\r\n.asone-panel .ov-recentLimit input:disabled {\r\n  opacity: 0.5;\r\n}\r\n.asone-panel .ov-recentLimitErr {\r\n  font-size: 11px;\r\n  color: var(--bad);\r\n}\r\n\r\n/* \u2500\u2500 \u5B9E\u65F6\u65E5\u5FD7\u8868\u683C(\u7528\u6237 2026-12-10\u300C\u63A8\u7FFB\u91CD\u505A\u300D,2026-12-11 \u4E09\u6B21\u5B9A\u6848)\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n   \u5386\u53F2\u5751:\u5148\u7528 14 \u5217/11 \u5217 CSS Grid,\u6BCF\u884C\u5404\u81EA display:grid,fr \u5217\u5728**\u884C\u5185**\u72EC\u7ACB\r\n   \u8BA1\u7B97,\u5185\u5BB9\u4E00\u53D8\u5217\u8FB9\u754C\u5C31\u9519\u5F00(\u7528\u6237\u4E24\u6B21\u53CD\u9988\u300C\u4E0D\u5BF9\u9F50/\u4E32\u5217\u300D)\u3002\r\n   \u73B0\u5728\u6539\u7528\u771F\u6B63\u7684 <table> + table-layout:fixed + <colgroup>:\u5217\u5BBD\u7531\u6574\u5F20\u8868\u7B97\u4E00\u6B21,\r\n   \u6240\u6709\u884C\u5171\u7528,\u5BF9\u9F50\u7531\u6D4F\u89C8\u5668\u4FDD\u8BC1\u3002\u5217\u6570 14 \u2192 11 \u2192 9 \u2192 8(2026-12-12 \u5220\u4F1A\u8BDD\u5217)\u3002\r\n   2026-12-12 \u7528\u6237\u53CD\u9988\u300C\u58C1\u7EB8\u4E0B\u6570\u5B57\u8BFB\u4E0D\u6E05\u300D:\u539F\u6765\u5E95\u8272\u7528 --bg(= --dsw-alias-bg-base),\r\n   \u5F00\u58C1\u7EB8\u65F6\u5BBF\u4E3B\u628A\u5B83\u5199\u6210 transparent \u2192 \u8868\u683C\u7B49\u4E8E\u6CA1\u5E95,\u6B63\u6587\u76F4\u63A5\u538B\u5728\u56FE\u4E0A\u770B\u4E0D\u6E05\u3002\r\n   \u6539\u4E3A\u9762\u677F\u5C42\u53CC\u5C42\u53E0\u52A0(\u89C1 .ov-logTable \u7684 background),\u5E76\u6309\u4E3B\u9898 --glass \u53E0\u6BDB\u73BB\u7483\u3002 */\r\n.asone-panel .ov-logTable {\r\n  /* \u7528\u6237 2026-12-11 \u5B9A\u6848\u300C\u79FB\u9664\u6EDA\u52A8\u300D:8 \u5217\u94FA\u6EE1\u5BB9\u5668,\u4E0D\u6A2A\u5411\u6EDA\u52A8\u3002\r\n     2026-12-12 \u8D77:\u7A84\u5217\u7528\u56FA\u5B9A px\u3001\u62DF\u5408\u5217\u7528\u767E\u5206\u6BD4,\u89C1\u4E0B\u65B9 colgroup \u6CE8\u91CA\u3002 */\r\n  overflow-x: visible;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  /* \u4E0D\u7ED9\u58C1\u7EB8\u900F\u4E0A\u6765\u7684\u673A\u4F1A:\u9762\u677F\u5C42\u53E0\u4E24\u5C42(--surface \u53E0 --surface-deep)\u3002\r\n     \u5355\u5C42 --surface \u5728\u4EAE\u58C1\u7EB8\u4E0B\u4ECD\u7136\u504F\u900F(\u4E3B\u9898\u7684 surfaceAlpha \u4F1A\u88AB\u5BBF\u4E3B\u70D8\u7119\u8FDB alpha,\r\n     \u4E0D\u53EF\u63A7);\u4E24\u5C42\u540C\u8272\u76F8\u53E0\u52A0\u628A\u5408\u6210\u4E0D\u900F\u660E\u5EA6\u62AC\u5230 1-(1-a)\xB2,\u6DF1\u6D45\u4E3B\u9898\u90FD\u8DDF\u7740\u4EE4\u724C\u8D70,\r\n     \u4E0D\u5199\u6B7B\u4EFB\u4F55\u989C\u8272\u3002\u6BDB\u73BB\u7483\u4ECD\u8DDF\u968F\u4E3B\u9898 --glass(\u7528\u6237\u5173\u73BB\u7483\u65F6\u662F none)\u3002 */\r\n  background: linear-gradient(var(--surface), var(--surface)), var(--surface-deep);\r\n  backdrop-filter: var(--glass);\r\n  padding: 0 10px;\r\n}\r\n.asone-panel .ov-logTbl {\r\n  width: 100%;\r\n  /* fixed = \u5217\u5BBD\u53EA\u542C colgroup \u7684,\u4E0D\u968F\u5185\u5BB9\u53D8\u5316 \u2014\u2014 \u8FD9\u662F\u5BF9\u9F50\u7684\u5173\u952E\u3002 */\r\n  table-layout: fixed;\r\n  border-collapse: collapse;\r\n  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;\r\n  font-size: 11px;\r\n}\r\n/* 8 \u5217(2026-12-12 \u7528\u6237\u5B9A\u6848):\u5220\u4F1A\u8BDD\u5217,\u72B6\u6001 / TTFT / \u8017\u65F6 / TPS \u6536\u7A84\u6210\u56FA\u5B9A px\u3002\r\n   \u26A0\uFE0F \u56FA\u5B9A px \u5217 + \u767E\u5206\u6BD4\u5217\u5728\u7A84\u7A97\u53E3\u4F1A\u628A\u5408\u8BA1\u6491\u8FC7 100%\u3001\u6574\u8868\u6A2A\u5411\u6EA2\u51FA(2026-12-11 \u7528\u6237\r\n   \u5DF2\u5426\u6389\u6A2A\u5411\u6EDA\u52A8),\u6240\u4EE5\u53EA\u7ED9\u4E09\u4E2A\u300C\u80FD\u4F38\u7F29\u300D\u7684\u5217\u4E2D\u7684\u4E24\u4E2A\u767E\u5206\u6BD4,\u5269\u4E0B\u7684\u5BBD\u5EA6**\u5168\u90E8**\r\n   \u4EA4\u7ED9\u300C\u4F9B\u5E94\u5546/\u771F\u5B9E\u6A21\u578B\u300D\u5217(\u4E0D\u5199 width = \u81EA\u52A8\u5438\u6536\u5269\u4F59):\u5B83\u672C\u6765\u5C31\u662F\u6700\u957F\u5185\u5BB9\u7684\u5217,\r\n   \u5BBD\u5C4F\u591A\u51FA\u7684\u7A7A\u95F4\u653E\u8FD9\u91CC\u4E0D\u50CF\u6570\u503C\u5217\u90A3\u6837\u96BE\u770B,\u7A84\u5C4F\u4E5F\u80FD\u968F\u7A97\u53E3\u538B\u7F29\u800C\u4E0D\u6EA2\u51FA\u3002\r\n   \u5217\u987A\u5E8F:\u65F6\u95F4 / \u903B\u8F91\u6A21\u578B / \u771F\u5B9E\u6A21\u578B / \u72B6\u6001 / TTFT / \u8017\u65F6 / TPS / tokens\u3002 */\r\n.asone-panel .ov-logTbl col.c-time { width: 68px; }\r\n.asone-panel .ov-logTbl col.c-lm { width: 11%; }\r\n/* c-real \u6545\u610F\u4E0D\u5199\u5BBD\u5EA6:\u56FA\u5B9A\u5E03\u5C40\u4E0B\u5B83\u72EC\u5360\u5269\u4F59\u5BBD\u5EA6\u3002 */\r\n/* 88px = \u300C\u8FDB\u884C\u4E2D \xB7 \u6D41\u5F0F\u300D\u5FBD\u6807(10px \u5B57 + 4px \u5185\u8FB9\u8DDD)\u4E00\u884C\u653E\u5F97\u4E0B\u7684\u6700\u5C0F\u5BBD\u5EA6\u3002 */\r\n.asone-panel .ov-logTbl col.c-status { width: 88px; }\r\n/* 60px = \u6700\u957F\u7684\u300C1234.5s\u300D\u8FD9\u79CD\u56DB\u4F4D\u6570\u8017\u65F6\u4E5F\u653E\u5F97\u4E0B(11px \u7B49\u5BBD + \u5355\u5143\u683C 12px \u5185\u8FB9\u8DDD)\u3002 */\r\n.asone-panel .ov-logTbl col.c-ttft { width: 60px; }\r\n.asone-panel .ov-logTbl col.c-lat { width: 60px; }\r\n.asone-panel .ov-logTbl col.c-tps { width: 86px; }\r\n.asone-panel .ov-logTbl col.c-tokens { width: 16%; }\r\n.asone-panel .ov-logTbl th,\r\n.asone-panel .ov-logTbl td {\r\n  padding: 4px 6px;\r\n  text-align: left;\r\n  vertical-align: middle;\r\n  /* \u5355\u884C + \u7701\u7565\u53F7:\u5185\u5BB9\u518D\u957F\u4E5F\u4E0D\u6491\u5217,\u5217\u5BBD\u6C38\u8FDC\u662F colgroup \u5B9A\u7684\u3002 */\r\n  white-space: nowrap;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  line-height: 1.5;\r\n}\r\n.asone-panel .ov-logHead th {\r\n  /* \u8868\u5934\u662F\u4FE1\u606F\u4E0D\u662F\u8BF4\u660E:\u63D0\u5230\u4E3B\u5B57\u8272(--text),\u4E0D\u518D\u7528\u6B21\u7EA7\u7070\u3002 */\r\n  color: var(--text);\r\n  background: var(--surface-deep);\r\n  font-weight: 600;\r\n  position: sticky;\r\n  top: 0;\r\n  z-index: 1;\r\n  border-bottom: 1px solid var(--border);\r\n}\r\n/* \u6570\u5B57\u5217\u53F3\u5BF9\u9F50(tabular-nums \u8BA9\u6BCF\u5217\u6570\u5B57\u7AD6\u76F4\u5BF9\u9F50)\u3002 */\r\n.asone-panel .ov-logTbl td.ov-num, .asone-panel .ov-logTbl th.ov-num {\r\n  text-align: right;\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n/* \u884C\u5206\u9694\u7EBF\u4E0E\u60AC\u505C(\u7528\u6237 2026-12-11:\u4E00\u5C4F 20 \u6761\u8981\u80FD\u987A\u7740\u770B\u4E0B\u53BB)\u3002 */\r\n/* \u4F1A\u8BDD\u5206\u7EC4\u5934\uFF082026-12-11\uFF09\uFF1A\u6574\u884C\u53EF\u70B9\uFF0C\u6298\u53E0/\u5C55\u5F00\u3002 */\r\n.asone-panel .ov-logTbl tr.ov-logGroup {\r\n  cursor: pointer;\r\n  /* \u5206\u7EC4\u5934\u662F\u300C\u884C\u6807\u9898\u300D:\u7ED9\u4E00\u5C42\u5B9E\u7684\u9762\u677F\u8272,\u548C\u660E\u7EC6\u884C\u62C9\u5F00\u5C42\u6B21(\u767D 3% \u5728\u6D45\u8272\u4E3B\u9898\u4E0B\u7B49\u4E8E\u6CA1\u6709)\u3002 */\r\n  background: var(--surface-deep);\r\n}\r\n.asone-panel .ov-logTbl tr.ov-logGroup:hover { background: var(--surface-hover); }\r\n.asone-panel .ov-logTbl tr.ov-logGroup.fail td { box-shadow: inset 3px 0 0 var(--ov-bad, #e5534b); }\r\n/* bill \u538B\u7F29\u7EC4\u53EA\u662F\u300C\u964D\u6743\u300D,\u522B\u538B\u5230\u770B\u4E0D\u6E05:0.72 \u2192 0.88\u3002 */\r\n.asone-panel .ov-logTbl tr.ov-logGroup.bill td { opacity: 0.88; }\r\n.asone-panel .ov-logTbl .ov-logGroupCaret {\r\n  display: inline-block;\r\n  width: 1.1em;\r\n  opacity: 0.9;\r\n}\r\n.asone-panel .ov-logTbl .ov-logGroupName { font-weight: 600; }\r\n.asone-panel .ov-logTbl .ov-logGroupMeta {\r\n  margin-left: 0.6em;\r\n  /* \u5143\u4FE1\u606F(\u6761\u6570/\u5931\u8D25\u6570/\u6700\u540E\u65F6\u95F4)\u662F\u4FE1\u606F:\u5F31\u5316\u5230 0.9,\u522B 0.6 \u7CCA\u6389\u3002 */\r\n  opacity: 0.9;\r\n  font-size: 0.92em;\r\n}\r\n\r\n.asone-panel .ov-logTbl tbody tr + tr td {\r\n  border-top: 1px solid var(--border-soft, rgba(128, 128, 128, 0.16));\r\n}\r\n.asone-panel .ov-logDetail:hover td {\r\n  background: var(--surface-hover);\r\n}\r\n/* \u5931\u8D25\u884C:\u5DE6\u4FA7\u7EA2\u6761\u7528 box-shadow(\u4E0D\u5360\u5217\u5BBD,\u4E0D\u4F1A\u50CF border \u90A3\u6837\u628A\u5185\u5BB9\u6324\u6B6A)\u3002 */\r\n.asone-panel .ov-logDetail.fail td:first-child {\r\n  box-shadow: inset 3px 0 0 var(--bad);\r\n}\r\n.asone-panel .ov-logLive td {\r\n  background: var(--surface-deep);\r\n}\r\n.asone-panel .ov-logLive td:first-child {\r\n  box-shadow: inset 3px 0 0 var(--accent);\r\n}\r\n/* \u72B6\u6001\u5217:\u9519\u8BEF\u6587\u6848 + \u72B6\u6001\u5FBD\u6807\u540C\u4E00\u683C,\u5FBD\u6807\u4E0D\u6362\u884C,\u6587\u6848\u5360\u5269\u4F59\u5BBD\u5EA6\u540E\u51FA\u7701\u7565\u53F7\u3002 */\r\n.asone-panel .ov-logStatus {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  min-width: 0;\r\n}\r\n/* \u8FDE\u7EED\u76F8\u540C\u5931\u8D25\u7684\u6298\u53E0\u8BA1\u6570\uFF082026-12-16\u300C\u76F8\u540C\u9519\u8BEF\u4E0D\u8FDE\u7EED\u8BB0\u300D\uFF09\u3002\r\n   \u4E0E\u72B6\u6001\u5FBD\u6807\u540C\u683C\u663E\u793A \xD7N\uFF0C\u5F31\u5316\u5B57\u8272\uFF0C\u907F\u514D\u62A2\u8D70\u9519\u8BEF\u72B6\u6001\u672C\u8EAB\u7684\u6CE8\u610F\u529B\u3002 */\r\n.asone-panel .ov-logTbl .ov-repeatBadge {\r\n  margin-left: 2px;\r\n  padding: 0 4px;\r\n  border-radius: 4px;\r\n  color: var(--text-soft);\r\n  background: var(--surface-deep);\r\n  font-size: 10px;\r\n  font-variant-numeric: tabular-nums;\r\n  white-space: nowrap;\r\n}\r\n/* \u9519\u8BEF\u4E00\u952E\u590D\u5236(\u7528\u6237 2026-12-11:\u957F\u9519\u8BEF\u4E32\u4E0D\u8BE5\u6491\u5BBD\u8868\u683C,\u53EA\u7ED9\u77ED\u622A\u65AD + \u590D\u5236)\u3002 */\r\n/* \u5931\u8D25\u5FBD\u6807\u672C\u8EAB\u5C31\u662F\u590D\u5236\u6309\u94AE(\u7528\u6237 2026-12-11:\u70B9\u51FB\u72B6\u6001\u7801\u590D\u5236\u62A5\u9519,\u8868\u683C\u91CC\u4E0D\u663E\u793A\u9519\u8BEF\u6587\u672C)\u3002 */\r\n.asone-panel .ov-logTbl .ov-copyBtn {\r\n  /* \u5173\u952E:\u6E05\u6389\u6D4F\u89C8\u5668\u7ED9 <button> \u7684\u9ED8\u8BA4\u5916\u89C2,\u8BA9\u5B83\u957F\u5F97\u8DDF .ov-badge \u4E00\u6A21\u4E00\u6837 \u2014\u2014\r\n     \u5426\u5219 1px \u8FB9\u6846/\u5185\u8FB9\u8DDD\u4F1A\u548C\u65C1\u8FB9\u7684\u6B63\u5E38\u5FBD\u6807\u5DEE\u51E0\u4E2A\u50CF\u7D20,\u770B\u8D77\u6765\u53C8\u662F\u300C\u6CA1\u5BF9\u9F50\u300D\u3002 */\r\n  border: 0;\r\n  margin: 0;\r\n  font: inherit;\r\n  font-size: 10px;\r\n  line-height: 1.5;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .ov-logTbl .ov-copyBtn:hover {\r\n  /* \u60AC\u505C\u52A0\u4E0B\u5212\u7EBF,\u63D0\u793A\u300C\u8FD9\u73A9\u610F\u513F\u53EF\u4EE5\u70B9\u300D\u800C\u4E0D\u6539\u53D8\u5C3A\u5BF8\u3002 */\r\n  text-decoration: underline;\r\n}\r\n/* \u7A7A\u6001\u884C\u5360\u6EE1\u6574\u8868\u3002 */\r\n.asone-panel .ov-logEmpty {\r\n  text-align: center;\r\n  color: var(--text-soft);\r\n  padding: 14px 0;\r\n}\r\n.asone-panel .ov-logLm {\r\n  color: var(--text);\r\n}\r\n.asone-panel .ov-logLm.direct {\r\n  color: var(--ok);\r\n}\r\n.asone-panel .ov-logReal {\r\n  color: var(--text);\r\n}\r\n.asone-panel .ov-logSource {\r\n  font-size: 10px;\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .ov-logSource.heuristic {\r\n  color: var(--warn, #b8a13c);\r\n}\r\n.asone-panel .ov-badge.live {\r\n  color: var(--ok);\r\n  background: var(--surface-ok, var(--surface));\r\n}\r\n/* (TTFT \u5206\u7EA7\u624B\u52A8\u5F00\u5173 .ov-ttftCtl/.ov-ttftLabel/.ov-ttftSource/.ov-ttftErr \u4E0E\r\n   \u5206\u6BB5\u63A7\u4EF6 .ov-seg \u7684\u6837\u5F0F\u5DF2\u968F fast-due-first \u7B56\u7565\u4E8E 2026-12-12 \u79FB\u9664\u3002) */\r\n.asone-panel .ov-modelQuery {\r\n  max-width: 220px;\r\n}\r\n/* \u5931\u8D25\u7EC4\u7EA2\u8272 FAIL\xD7n \u5FBD\u6807(\u4EFB\u52A1\u5361S \xA74:\u6709\u5931\u8D25\u7684\u7EC4\u7F6E\u9876\u5E76\u9192\u76EE)\u3002 */\r\n.asone-panel .ov-failBadge {\r\n  color: var(--bad);\r\n  background: var(--surface-bad);\r\n  border-radius: 4px;\r\n  padding: 0 4px;\r\n  font-size: 10px;\r\n  font-variant-numeric: tabular-nums;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .ov-provider {\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .ov-recentConvN {\r\n  color: var(--text);\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .ov-mono {\r\n  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;\r\n  font-size: 10.5px;\r\n  word-break: break-all;\r\n}\r\n.asone-panel .ov-dim {\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .ov-num {\r\n  font-variant-numeric: tabular-nums;\r\n  text-align: right;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .ov-badge {\r\n  border-radius: 4px;\r\n  padding: 0 4px;\r\n  font-size: 10px;\r\n}\r\n.asone-panel .ov-badge.ok {\r\n  color: var(--ok);\r\n  background: var(--surface);\r\n}\r\n.asone-panel .ov-badge.bad {\r\n  color: var(--bad);\r\n  background: var(--surface-bad);\r\n}\r\n\r\n/* ===========================================================================\r\n   \u7528\u91CF\u7EDF\u8BA1\u9875(UsageStatsPage,.usage-* \u7C7B)\r\n   =========================================================================== */\r\n.asone-panel .usage-ctl {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 10px;\r\n  flex-wrap: wrap;\r\n  margin: 16px 0 6px;\r\n}\r\n/* \u5206\u6BB5\u63A7\u4EF6(pill \u7EC4):\u4E00\u4E2A\u5706\u89D2\u5BB9\u5668\u91CC\u6392\u6309\u94AE,\u9009\u4E2D\u9879\u586B\u5E95\u3002*/\r\n.asone-panel .usage-seg {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 2px;\r\n  padding: 3px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 9px;\r\n  background: var(--surface);\r\n}\r\n.asone-panel .usage-seg button {\r\n  appearance: none;\r\n  border: 0;\r\n  background: transparent;\r\n  color: var(--text-soft);\r\n  font: inherit;\r\n  font-size: 12px;\r\n  /* \u6240\u6709\u6BB5\u7EDF\u4E00 600\uFF1A\u9009\u4E2D\u65F6\u8981\u52A0\u7C97\uFF0C\u82E5\u53EA\u7ED9\u9009\u4E2D\u6BB5\u52A0\u7C97\uFF0C\u6587\u5B57\u53D8\u5BBD\u4F1A\u8BA9\u6574\u6BB5\u63A7\u4EF6\u6296\u52A8\u3002\r\n     \u7EDF\u4E00\u5B57\u91CD\u540E\u300C\u9009\u4E2D\u300D\u53EA\u6539\u989C\u8272\u4E0E\u5E95\u8272\uFF0C\u5BBD\u5EA6\u5929\u7136\u4E0D\u53D8\uFF082026-12-13\uFF09\u3002 */\r\n  font-weight: 600;\r\n  line-height: 1;\r\n  padding: 7px 12px;\r\n  border-radius: 7px;\r\n  cursor: pointer;\r\n  white-space: nowrap;\r\n  transition: background 0.12s ease, color 0.12s ease;\r\n}\r\n.asone-panel .usage-seg button:hover {\r\n  background: var(--surface-deep);\r\n  color: var(--text);\r\n}\r\n/*\r\n * \u9009\u4E2D\u6BB5\uFF082026-12-13 \u7528\u6237\u300C\u63D0\u9AD8\u5F53\u524D\u9009\u4E2D\u7684\u53EF\u8BFB\u6027\u300D\uFF09\uFF1A\r\n *\r\n * \u539F\u5B9E\u73B0\u53EA\u628A\u80CC\u666F\u6362\u6210 `--surface-hover`\uFF0C\u800C\u5BB9\u5668\u5E95\u8272\u662F `--surface`\u3001hover \u662F\r\n * `--surface-deep` \u2014\u2014 \u4E09\u4E2A\u989C\u8272\u5728\u4EAE/\u6697\u6863\u4E0B\u76F8\u5DEE\u4E0D\u8FC7\u4E00\u6863\uFF0C\u622A\u56FE\u91CC\u300C\u5168\u90E8\u300D\u300C\u6309\u5929\u300D\r\n * \u4E0E\u672A\u9009\u4E2D\u6BB5\u51E0\u4E4E\u5206\u4E0D\u51FA\u6765\uFF0C\u53EA\u80FD\u9760\u6570\u4F4D\u7F6E\u731C\u3002\r\n *\r\n * \u6539\u6210\u4E0E\u9762\u677F\u5185\u5176\u5B83\u9009\u4E2D\u6001\uFF08`.settings-select-option.is-selected`\u3001\r\n * `.target-kind-icon.is-group`\uFF09\u540C\u4E00\u5957\u5F3A\u8C03\u8272\u914D\u65B9\uFF1A**\u5F3A\u8C03\u8272\u6587\u5B57 + accent-soft \u5E95\r\n * + \u5185\u63CF\u8FB9**\u3002\u53E0\u8D77\u6765\u5728\u4EAE\u6863\u6697\u6863\u90FD\u6709\u8DB3\u591F\u5BF9\u6BD4\uFF0C\u4E14\u4E0D\u5F15\u5165\u65B0\u8272\u677F\u3002\r\n *\r\n * \u5185\u63CF\u8FB9\u7528 `box-shadow` \u800C\u4E0D\u662F `border`\uFF1A\u6309\u94AE\u672C\u8EAB `border: 0`\uFF0C\u52A0\u771F border \u4F1A\u8BA9\r\n * \u9009\u4E2D\u65F6\u5185\u5BB9\u76D2\u5DE6\u53F3\u5404\u7F29 1px\uFF0C\u5207\u6362\u77AC\u95F4\u6587\u5B57\u8DF3\u52A8\uFF08\u5206\u6BB5\u63A7\u4EF6\u91CC\u770B\u5F97\u5F88\u660E\u663E\uFF09\u3002\r\n */\r\n.asone-panel .usage-seg button.on,\r\n.asone-panel .usage-seg button.on:hover {\r\n  background: var(--accent-soft);\r\n  color: var(--accent);\r\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent);\r\n}\r\n.asone-panel .usage-refresh {\r\n  appearance: none;\r\n  border: 1px solid var(--border);\r\n  background: var(--surface-deep);\r\n  color: var(--text);\r\n  font: inherit;\r\n  font-size: 12px;\r\n  line-height: 1;\r\n  padding: 10px 14px;\r\n  border-radius: 9px;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .usage-refresh:hover:not(:disabled) {\r\n  background: var(--surface-hover);\r\n}\r\n.asone-panel .usage-refresh:disabled {\r\n  opacity: 0.6;\r\n  cursor: default;\r\n}\r\n.asone-panel .usage-ctl-info {\r\n  margin: 0 0 0 4px;\r\n}\r\n\r\n/* 5 \u5F20 KPI \u5361\u3002*/\r\n.asone-panel .usage-cards {\r\n  display: grid;\r\n  grid-template-columns: repeat(5, minmax(0, 1fr));\r\n  gap: 10px;\r\n  margin-top: 14px;\r\n}\r\n/* 4 \u5F20\u5361\u7684\u573A\u666F(\u7F51\u5173\u5916\u7528\u91CF):\u4E0A\u9762\u90A3\u6392\u5199\u6B7B 5 \u5217,\u76F4\u63A5\u590D\u7528\u4F1A\u5728\u53F3\u4FA7\u7A7A\u4E00\u683C\u3001\r\n   \u5361\u7247\u4E5F\u88AB\u538B\u7A84\u3002\u8FD9\u91CC\u5355\u72EC\u7ED9 4 \u5217,\u5BBD\u5EA6\u4E0E\u4E0A\u65B9 5 \u5217\u5361\u89C6\u89C9\u4E00\u81F4\u3002 */\r\n.asone-panel .usage-cards-4 {\r\n  grid-template-columns: repeat(4, minmax(0, 1fr));\r\n}\r\n.asone-panel .usage-card {\r\n  background: var(--surface);\r\n  border: 1px solid var(--border);\r\n  border-radius: 12px;\r\n  padding: 12px 14px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .usage-card-k {\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n}\r\n.asone-panel .usage-card-v {\r\n  color: var(--text);\r\n  font-size: 22px;\r\n  font-weight: 600;\r\n  line-height: 1.35;\r\n  font-variant-numeric: tabular-nums;\r\n  overflow-wrap: anywhere;\r\n}\r\n.asone-panel .usage-card-v-sm {\r\n  font-size: 15px;\r\n}\r\n.asone-panel .usage-card-s {\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n  overflow-wrap: anywhere;\r\n}\r\n\r\n.asone-panel .usage-sec {\r\n  margin-top: 24px;\r\n}\r\n.asone-panel .usage-sec h2 {\r\n  margin: 0 0 8px;\r\n  font-size: 14px;\r\n  color: var(--text);\r\n  font-weight: 600;\r\n}\r\n\r\n.asone-panel .usage-chart-wrap {\r\n  position: relative;\r\n  width: 100%;\r\n}\r\n.asone-panel .usage-chart {\r\n  display: block;\r\n  overflow: visible;\r\n}\r\n.asone-panel .axis-text {\r\n  fill: var(--text-soft);\r\n  font-size: 10px;\r\n}\r\n.asone-panel .axis-text-r {\r\n  fill: var(--text-soft);\r\n}\r\n.asone-panel .usage-bar {\r\n  stroke: none;\r\n}\r\n/* \u6574\u5217\u900F\u660E\u547D\u4E2D\u533A:\u67F1\u5B50\u518D\u7A84\u4E5F\u80FD hover \u5230\u3002*/\r\n.asone-panel .bar-hit {\r\n  fill: transparent;\r\n  pointer-events: all;\r\n}\r\n.asone-panel .usage-line {\r\n  stroke-linejoin: round;\r\n  stroke-linecap: round;\r\n}\r\n\r\n.asone-panel .usage-tip {\r\n  position: absolute;\r\n  top: 6px;\r\n  transform: translateX(-50%);\r\n  min-width: 170px;\r\n  max-width: calc(100% - 8px);\r\n  padding: 8px 10px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  background: var(--surface);\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n  line-height: 1.6;\r\n  pointer-events: none;\r\n  z-index: 30;\r\n  box-shadow: 0 6px 18px var(--shadow);\r\n}\r\n.asone-panel .usage-tip-head {\r\n  color: var(--text);\r\n  margin-bottom: 4px;\r\n}\r\n.asone-panel .usage-tip-line {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 12px;\r\n}\r\n.asone-panel .usage-tip-line b {\r\n  color: var(--text);\r\n  font-weight: 600;\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n.asone-panel .usage-tip-nm {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 5px;\r\n  min-width: 0;\r\n}\r\n/* \u6A21\u578B\u540D:\u59CB\u7EC8\u5355\u884C,\u592A\u957F\u5C31\u7701\u7565\u53F7\u3002*/\r\n.asone-panel .usage-tip-nm-t {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  white-space: nowrap;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n}\r\n.asone-panel .usage-tip-sep {\r\n  height: 1px;\r\n  background: var(--surface-hover);\r\n  margin: 6px 0;\r\n}\r\n.asone-panel .usage-tip-more {\r\n  color: var(--text-soft);\r\n  font-size: 10px;\r\n}\r\n\r\n.asone-panel .usage-legend {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  gap: 8px 16px;\r\n  margin-top: 10px;\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n}\r\n.asone-panel .usage-legend-i {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .usage-dot {\r\n  display: inline-block;\r\n  width: 10px;\r\n  height: 10px;\r\n  border-radius: 2px;\r\n  flex: 0 0 auto;\r\n}\r\n.asone-panel .usage-dot.sm {\r\n  width: 8px;\r\n  height: 8px;\r\n}\r\n.asone-panel .usage-line-sw {\r\n  display: inline-block;\r\n  width: 14px;\r\n  height: 3px;\r\n  border-radius: 2px;\r\n}\r\n\r\n.asone-panel .usage-split {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 16px;\r\n  flex-wrap: wrap;\r\n}\r\n.asone-panel .usage-donut {\r\n  flex: 0 0 auto;\r\n}\r\n.asone-panel .usage-donut-v {\r\n  fill: var(--text);\r\n  font-size: 20px;\r\n  font-weight: 600;\r\n}\r\n.asone-panel .usage-donut-k {\r\n  fill: var(--text-soft);\r\n  font-size: 11px;\r\n}\r\n\r\n.asone-panel .usage-rank {\r\n  list-style: none;\r\n  margin: 0;\r\n  padding: 0;\r\n  flex: 1 1 260px;\r\n  min-width: 260px;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 2px;\r\n}\r\n.asone-panel .usage-row,\r\n.asone-panel .usage-subrow {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 10px;\r\n  padding: 6px 8px;\r\n  border-radius: 8px;\r\n  font-size: 12px;\r\n  color: var(--text);\r\n}\r\n.asone-panel .usage-row {\r\n  background: var(--surface);\r\n}\r\n.asone-panel .usage-row.clickable {\r\n  cursor: pointer;\r\n}\r\n.asone-panel .usage-row.clickable:hover,\r\n.asone-panel .usage-subrow.clickable:hover {\r\n  background: var(--surface-deep);\r\n}\r\n.asone-panel .usage-rank-i {\r\n  min-width: 14px;\r\n  text-align: right;\r\n  color: var(--text);\r\n  font-size: 11px;\r\n}\r\n/* \u53EF\u5C55\u5F00\u884C\u7684\u6298\u53E0\u6307\u793A:\u6CA1\u6709\u5B50\u9879\u65F6\u7559\u7A7A\u5360\u4F4D,\u4FDD\u8BC1\u5E26\u8272\u5757\u7684\u884C\u5DE6\u8FB9\u7F18\u5BF9\u9F50\u3002*/\r\n.asone-panel .usage-caret {\r\n  width: 8px;\r\n  flex: 0 0 8px;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 1;\r\n  transition: transform 0.15s ease;\r\n}\r\n.asone-panel .usage-caret.open {\r\n  transform: rotate(90deg);\r\n}\r\n.asone-panel .usage-name {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  display: flex;\r\n  flex-direction: column;\r\n  line-height: 1.35;\r\n}\r\n.asone-panel .usage-name-m {\r\n  color: var(--text);\r\n  white-space: nowrap;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n}\r\n.asone-panel .usage-name-s {\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n}\r\n.asone-panel .usage-val {\r\n  text-align: right;\r\n  color: var(--text);\r\n  white-space: nowrap;\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n.asone-panel .usage-pct {\r\n  width: 52px;\r\n  text-align: right;\r\n  color: var(--text);\r\n  white-space: nowrap;\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n.asone-panel .usage-lat {\r\n  width: 52px;\r\n  flex: 0 0 52px;\r\n  text-align: right;\r\n  color: var(--text-soft);\r\n  white-space: nowrap;\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n.asone-panel .usage-fold {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 2px;\r\n  margin: 2px 0 4px 26px;\r\n  padding-left: 10px;\r\n  border-left: 2px solid var(--border);\r\n}\r\n.asone-panel .usage-subrow {\r\n  font-size: 11.5px;\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .usage-foot {\r\n  margin-top: 20px;\r\n}\r\n\r\n@media (max-width: 1100px) {\r\n  .asone-panel .usage-cards {\r\n    grid-template-columns: repeat(2, minmax(0, 1fr));\r\n  }\r\n}\r\n\r\n/* ===========================================================================\r\n   \u8BBE\u7F6E\u9875(SettingsPage,.ui-* \u4F53\u7CFB)\r\n   =========================================================================== */\r\n\r\n/* \u539F\u9875\u9762\u7684.err / .savedNotice \u662F\u7EAF\u6587\u5B57;As One \u5DF2\u6709 .err/.notice \u76D2\u5F0F\u53D8\u4F53,\r\n   \u6545\u8FD9\u91CC\u7528 .ui-err/.ui-notice \u627F\u62C5\u8BBE\u7F6E\u9875\u4E0E\u4F9B\u5E94\u5546\u9875\u7684\u7EAF\u6587\u5B57\u5F62\u6001\u3002*/\r\n.asone-panel .ui-err {\r\n  color: var(--bad);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  margin: 0;\r\n}\r\n\r\n.asone-panel .ui-notice {\r\n  color: var(--ok);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  margin: 0;\r\n}\r\n\r\n/* \u8BBE\u7F6E\u9875\u5916\u58F3(\u4EC5 SettingsPage \u4F7F\u7528)\u3002   \u26A0\uFE0F 2026-10-24 \u7528\u6237 m10716:\u9760\u5DE6\u3001\u4E0D\u9650\u5236\u5BBD\u5EA6\u3002   \u539F\u6765 max-width: 980px + margin: 0 auto \u6709\u4E24\u4E2A\u6BDB\u75C5\u2460\u6574\u9875\u5C45\u4E2D\u53F3\u4FA7\u7559\u4E00\u5927\u7247\r\n   \u7A7A\u767D;980px \u88C5\u4E0D\u4E0B\u300C\u8C03\u5EA6\u89C4\u5219\u300D\u90A3\u4E94\u5F20\u5361(\u6BCF\u5F20 5 \u4E2A box),\u53EA\u80FD\u6324\u6210\u4E24\u5217\u3002   \u5BBD\u5EA6\u4EA4\u7ED9\u5916\u5C42 .content(max-width 1400px)\u63A7\u5236,\u8FD9\u91CC\u4E0D\u518D\u81EA\u8BBE\u4E0A\u9650\u3002*/\r\n.asone-panel .ui-shell {\r\n  width: 100%;\r\n  max-width: none;\r\n  margin: 0;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 12px;\r\n}\r\n\r\n.asone-panel .ui-page-desc {\r\n  margin: 0 0 6px;\r\n  color: var(--text-soft);\r\n  font-size: 13px;\r\n}\r\n\r\n.asone-panel .ui-layout {\r\n  display: flex;\r\n  align-items: flex-start;\r\n  gap: 24px;\r\n}\r\n\r\n.asone-panel .ui-content {\r\n  flex: 1;\r\n  min-width: 0;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 14px;\r\n}\r\n\r\n.asone-panel .ui-card {\r\n  background: var(--surface);\r\n  border: 1px solid var(--border);\r\n  border-radius: 10px;\r\n  padding: 14px 16px;\r\n  scroll-margin-top: 60px;\r\n}\r\n\r\n.asone-panel .ui-card-head {\r\n  display: flex;\r\n  align-items: baseline;\r\n  justify-content: space-between;\r\n  gap: 12px;\r\n  margin-bottom: 10px;\r\n}\r\n\r\n.asone-panel .ui-card-title {\r\n  margin: 0;\r\n  font-size: 14px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n}\r\n\r\n.asone-panel .ui-card-sub {\r\n  margin: 2px 0 0;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n.asone-panel .ui-fields {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));\r\n  gap: 6px 18px;\r\n}\r\n\r\n.asone-panel .ui-field {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 4px;\r\n  min-width: 0;\r\n}\r\n\r\n.asone-panel .ui-field.wide {\r\n  grid-column: 1 / -1;\r\n}\r\n\r\n.asone-panel .ui-field-head {\r\n  display: flex;\r\n  align-items: baseline;\r\n  gap: 8px;\r\n}\r\n\r\n.asone-panel .ui-field-label {\r\n  color: var(--text);\r\n  font-size: 12px;\r\n  font-weight: 500;\r\n  line-height: 18px;\r\n}\r\n\r\n.asone-panel .ui-field-unit {\r\n  color: var(--text);\r\n  font-size: 11px;\r\n}\r\n\r\n.asone-panel .ui-field-hint {\r\n  margin: 0;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n/* \u2500\u2500 \u8BBE\u7F6E\u9875\u91CD\u8BBE\u8BA1(2026-11):\u5168\u7AD9\u8BBE\u8BA1\u8BED\u8A00 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n * \u5361\u7247\u7EDF\u4E00\u7528 `.card/.card-head`(\u4E0E\u603B\u89C8/\u6A21\u578B/\u6E20\u9053/\u7528\u91CF\u5404\u9875\u540C\u6B3E),\u5B57\u6BB5\u884C\u7528\r\n * `.kv-grid`(\u5DE6 140px \u6807\u7B7E / \u53F3\u63A7\u4EF6),\u63A7\u4EF6\u7528 `.input/.selectInput`,\u6309\u94AE\u7528\r\n * `.btn/.primaryButton/.secondaryButton`,\u5FBD\u7AE0\u7528 `.pill/.rowTag`\u3002\r\n * \u4E0D\u518D\u6709\u8BBE\u7F6E\u9875\u4E13\u5C5E\u7684 .ui-* \u89C6\u89C9\u5B64\u5C9B\u3002 */\r\n.asone-panel .settings-page {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 14px;\r\n}\r\n/* \u5361\u7247\u5217**\u4E0D\u5957 720px \u4E0A\u9650**\uFF08\u7528\u6237 2026-11 \u9009\u300C\u53EA\u5BF9\u9F50\u8FB9\u8DDD\u3001\u5361\u7247\u4FDD\u6301\u8F83\u5BBD\u300D\uFF09\uFF1A\r\n * \u8C03\u5EA6\u89C4\u5219\u4E00\u884C\u6709 5 \u4E2A\u63A7\u4EF6\uFF0C\u9650\u5230 720px \u4F1A\u628A\u6A21\u578B\u540D\u622A\u65AD\uFF08\u5982\r\n * `deepseek-v4.1-flash-1` \u5C11\u4E86\u5C3E\u90E8\uFF09\u3002\u4E0E\u6A21\u578B\u9875\u7684\u5BF9\u9F50\u70B9\u53EA\u6709**\u6807\u9898/\u5BFC\u822A\u7684\r\n * \u5DE6\u8FB9\u7F18**\uFF08\u5DF2\u7531\u53BB\u6389\u91CD\u590D `.content` \u4FEE\u597D\uFF09\uFF0C\u5361\u7247\u81EA\u8EAB\u6309\u5185\u5BB9\u533A\u81EA\u7136\u94FA\u5F00\u3002 */\r\n.asone-panel .settings-body {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 14px;\r\n}\r\n/* \u4F1A\u8BDD\u5F39\u5C42\uFF1A\u5DE5\u4F5C\u533A\u7B5B\u9009\u6761\u6A2A\u5411\u6EDA\u52A8\uFF0C\u7B5B\u9009\u4E0D\u6539\u53D8 session \u5B58\u50A8\u503C\uFF0C\u53EA\u7F29\u5C0F\u5019\u9009\u89C6\u56FE\u3002 */\r\n.settings-session-popover {\r\n  min-width: min(420px, calc(100vw - 24px));\r\n}\r\n.session-picker-toolbar {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  padding: 2px 2px 8px;\r\n}\r\n.session-picker-toolbar > .input {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  background: var(--surface-input);\r\n}\r\n.session-workspace-filter {\r\n  display: flex;\r\n  gap: 5px;\r\n  padding: 2px 0 8px;\r\n  margin-bottom: 5px;\r\n  border-bottom: 1px solid var(--border-soft);\r\n  overflow-x: auto;\r\n  scrollbar-width: thin;\r\n}\r\n.session-workspace-filter > button {\r\n  flex: 0 0 auto;\r\n  max-width: 190px;\r\n  padding: 4px 8px;\r\n  border: 1px solid var(--border-soft);\r\n  border-radius: 999px;\r\n  background: transparent;\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n  line-height: 1.3;\r\n  cursor: pointer;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n.session-workspace-filter > button span {\r\n  margin-left: 4px;\r\n  opacity: 0.75;\r\n}\r\n.session-workspace-filter > button:hover {\r\n  color: var(--text);\r\n  border-color: var(--border);\r\n}\r\n.session-workspace-filter > button.is-active {\r\n  color: var(--accent);\r\n  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));\r\n  background: var(--accent-soft);\r\n}\r\n.settings-session-id {\r\n  color: var(--dim);\r\n  font-family: var(--mono);\r\n  font-size: 10px;\r\n  line-height: 1.4;\r\n  overflow-wrap: anywhere;\r\n}\r\n/* \u8BBE\u7F6E\u9875\u7684\u5B57\u6BB5\u6807\u7B7E\u5217\u52A0\u5BBD\u5230 172px \u5E76\u7981\u6B62\u65AD\u884C\u3002\r\n *\r\n * \u5168\u5C40 `.kv-grid` \u662F 140px\uFF0C\u88C5\u4E0D\u4E0B\u300C\u5916\u90E8\u6570\u636E\u5237\u65B0\u65F6\u95F4\uFF08\u5C0F\u65F6\uFF09\u300D\u8FD9\u7C7B\r\n * \u300C\u540D\u79F0 + \u5168\u89D2\u62EC\u53F7\u5355\u4F4D\u300D\u7684 12 \u4E2A\u5168\u89D2\u5B57\u7B26 \u2192 \u4F1A\u65AD\u6210\u4E24\u884C\uFF08\u7528\u6237 2026-11 \u622A\u56FE\uFF09\u3002\r\n * \u5355\u4F4D\u65E2\u7136\u6309\u7528\u6237\u8981\u6C42\u5199\u8FDB\u4E86\u6807\u7B7E\uFF0C\u6807\u7B7E\u5217\u5C31\u5FC5\u987B\u591F\u5BBD\uFF0C\u5426\u5219\u5FC5\u7136\u56DE\u9000\u5230\u6362\u884C\u3002\r\n * \u53EA\u5728\u8BBE\u7F6E\u9875\u4F5C\u7528\u57DF\u8986\u76D6\uFF0C\u4E0D\u6539\u5176\u5B83\u9875\u9762\u7684\u73B0\u6709\u5E03\u5C40\u3002 */\r\n.asone-panel .settings-page .kv-grid {\r\n  grid-template-columns: 172px 1fr;\r\n}\r\n.asone-panel .settings-page .kv-grid .k {\r\n  white-space: nowrap;\r\n}\r\n/* \u63D0\u793A\u97F3\u5361\u4E13\u5C5E\uFF1A\u6807\u7B7E\u5E26\u300C\uFF08\u5185\u7F6E\u540D\u6216\u97F3\u9891\u6587\u4EF6\u8DEF\u5F84\uFF09\u300D\u8FD9\u7C7B\u957F\u8BF4\u660E\uFF0C\u5B9E\u6D4B\u7EA6 260-340px\uFF0C\r\n * \u8FDC\u8D85\u5E38\u89C4 172px \u6807\u7B7E\u5217\uFF0C\u800C `.settings-page .kv-grid .k` \u53C8\u662F `white-space: nowrap`\r\n * \u2014\u2014 \u957F\u6807\u7B7E\u4E0D\u6298\u884C\uFF0C\u4F1A**\u6A2A\u5411\u6EA2\u51FA\u3001\u538B\u5230\u53F3\u4FA7\u8F93\u5165\u6846**\uFF08\u7528\u6237 m07563 \u62A5\u63D0\u793A\u97F3\u91CD\u53E0\uFF09\u3002\r\n *\r\n * \u26A0\uFE0F m08298/m08302 \u4E8C\u6B21\u62A5\u969C\uFF1A\u4E0A\u4E00\u7248 `minmax(172px, max-content)` \u5728 963px\r\n * \u9875\u9762\u4ECD\u538B\u5B57 \u2014\u2014 \u6807\u7B7E\u5217\u6309\u5185\u5BB9\u6491\u5F00\u4F1A\u6324\u5360\u63A7\u4EF6\u5217\u3002\u6539\u6210\u5206\u6570\u5217\uFF1A\u6807\u7B7E\u5217\u6700\u591A\u5360 1 \u4EFD\u3001\r\n * \u63A7\u4EF6\u5217\u5360 2 \u4EFD\uFF0C\u6807\u7B7E\u653E\u4E0D\u4E0B\u5C31\u6298\u884C\uFF08white-space: normal + overflow-wrap:\r\n * anywhere\uFF09\uFF0C`minmax(0, \u2026)` \u4FDD\u8BC1\u4E24\u5217\u90FD\u4E0D\u4F4E\u4E8E 0\u3001\u7EDD\u4E0D\u6A2A\u5411\u6EA2\u51FA\u538B\u63A7\u4EF6\u3002\r\n *\r\n * \u6CE8\uFF1A\u65E7\u300C\u4EBA\u8BBE\u300D\u5361\u7684\u5206\u6570\u5217\u7C7B\u5DF2\u968F\u8BE5\u5361\u4E0B\u7EBF\uFF08\u7528\u6237 2026-12-01 \u7B2C\u4E09\u6279\u5B9A\u6848\uFF09\uFF0C\r\n * \u8FD9\u91CC\u53EA\u4FDD\u7559\u63D0\u793A\u97F3\u5361\u3002 */\r\n.asone-panel .settings-page .kv-grid.chime-grid {\r\n  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);\r\n}\r\n.asone-panel .settings-page .kv-grid.chime-grid .k {\r\n  white-space: normal;\r\n  overflow-wrap: anywhere;\r\n  line-height: 1.4;\r\n}\r\n.asone-panel .settings-page .kv-grid.chime-grid .v {\r\n  min-width: 0;\r\n}\r\n.asone-panel .settings-page .card.setting-card {\r\n  /* \u5916\u5C42\u5361\uFF1Asurface \u4E00\u5C42 + \u6781\u6DE1 accent \u8272\u76F8\uFF0C\u73BB\u7483\u611F\u7531\u4E3B\u9898\u4EE4\u724C\u4FDD\u7559\uFF08m08493\uFF09\u3002 */\r\n  background: color-mix(in srgb, var(--surface) 96%, var(--accent-soft));\r\n  border-color: var(--border);\r\n  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--text) 5%, transparent);\r\n}\r\n/* \u5361\u4E2D\u5361\uFF1Abinding-row \u5728\u5916\u5C42 surface \u4E0A\u518D\u53E0\u4E00\u5C42\u5B9E\u8272\uFF08m08493\u300C\u6846\u5185\u53E0\u6846\uFF0C\u989C\u8272\u4E5F\u53E0\u52A0\u300D\uFF09\u3002 */\r\n.asone-panel .settings-page .card.setting-card .binding-row {\r\n  background: var(--surface-layer);\r\n  border-color: var(--border);\r\n  box-shadow: 0 1px 3px color-mix(in srgb, var(--shadow) 18%, transparent);\r\n}\r\n/* \u91CD\u8BD5\u5361\u7684\u4E24\u4E2A\u5185\u5C42\u5206\u7EC4\u4E5F\u53E0\u4E00\u5C42\uFF0C\u907F\u514D\u53EA\u6709\u6846\u7EBF\uFF08m08493 \u65F6\u6BB5\u914D\u7F6E\u5361\u53C2\u8003\uFF09\u3002 */\r\n.asone-panel .settings-page .card.setting-card .setting-group {\r\n  padding: 10px 12px;\r\n  border: 1px solid var(--border-soft);\r\n  border-radius: 8px;\r\n  background: var(--surface-layer);\r\n}\r\n/* \u5D4C\u5957\u8868\u5355\u5BB9\u5668\u7684\u7EDF\u4E00\u8272\u5C42\uFF1A\u65F6\u6BB5\u914D\u7F6E\u7B49\u201C\u5361\u4E2D\u5361\u201D\u5728\u8FB9\u6846\u4E4B\u5916\u518D\u53E0\u4E00\u5C42\u5B9E\u8272\u3002 */\r\n.asone-panel .settings-page .card.setting-card .panel,\r\n.asone-panel .settings-page .card.setting-card .ui-panel,\r\n.asone-panel .settings-page .card.setting-card .time-slot-group,\r\n.asone-panel .settings-page .card.setting-card .schedule-group {\r\n  border: 1px solid var(--border-soft);\r\n  border-radius: 8px;\r\n  background: var(--surface-layer);\r\n  padding: 10px 12px;\r\n}\r\n/* \u8868\u5355\u63A7\u4EF6\u5B9E\u5E95\uFF1A\u80CC\u666F\u56FE\u4E0D\u900F\u8FC7 input/select\uFF1B\u6240\u6709\u952E\u76D8\u7126\u70B9\u7EDF\u4E00\u663E\u793A\u5F3A\u8C03\u73AF\u3002\r\n   \u89C6\u89C9\u5C42\u7EA7\u4ECE\u201C\u8F93\u5165\u6846\u201D\u6539\u6210\u201C\u5F53\u524D\u7F16\u8F91\u9879\u201D\uFF0C\u4E0B\u62C9\u6253\u5F00\u65F6\u4E5F\u4FDD\u6301\u540C\u4E00\u7126\u70B9\u8BED\u8A00\u3002 */\r\n.asone-panel .settings-page .card.setting-card .input:focus,\r\n.asone-panel .settings-page .card.setting-card .selectInput:focus,\r\n.asone-panel .settings-page .card.setting-card .rowBtn:focus-visible,\r\n.asone-panel .settings-page .card.setting-card .primaryButton:focus-visible,\r\n.asone-panel .settings-page .card.setting-card .secondaryButton:focus-visible {\r\n  outline: none;\r\n  border-color: var(--accent);\r\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);\r\n}\r\n.asone-panel .settings-page .card.setting-card .input,\r\n.asone-panel .settings-page .card.setting-card .selectInput {\r\n  background: var(--surface-input);\r\n}\r\n.asone-panel .setting-card {\r\n  /* .card \u5DF2\u662F 8px \u5706\u89D2/1px border/surface \u5E95;\u8FD9\u91CC\u53EA\u6536\u7D27\u95F4\u8DDD\u6C42"\u7D27\u51D1\u6574\u9F50"\u3002 */\r\n  padding: 12px 16px;\r\n}\r\n.asone-panel .setting-groups {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 14px;\r\n}\r\n.asone-panel .setting-group {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 6px;\r\n}\r\n.asone-panel .setting-group-title {\r\n  color: var(--text);\r\n  font-size: 13px;\r\n  font-weight: 500;\r\n}\r\n/* \u4E24\u4E2A\u5C0F\u8282\u5E76\u6392(\u9000\u907F\u5F62\u72B6 / \u91CD\u8BD5\u6B21\u6570)\u3002\u7A84\u5C4F\u81EA\u52A8\u964D\u4E3A\u4E00\u5217\u3002 */\r\n.asone-panel .setting-group-cols {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));\r\n  gap: 14px 32px;\r\n}\r\n/* \u957F\u6587\u672C\u8F93\u5165(\u53EF\u91CD\u8BD5\u9519\u8BEF\u7801\u7B49):\u4E0E\u6807\u7B7E\u540C\u4E00\u884C,\u4F46\u8F93\u5165\u6846\u6491\u6EE1\u5269\u4F59\u5BBD\u5EA6\u3002 */\r\n.asone-panel .kv-grid .v > .input.wideInput {\r\n  width: 100%;\r\n}\r\n/* \u684C\u9762\u5E38\u89C4\u5B57\u6BB5\u4FDD\u7559\u7D27\u51D1\u8F93\u5165\u6846\uFF1B\u957F\u679A\u4E3E/\u5019\u9009\u6539\u4E3A\u81EA\u9002\u5E94\u5BBD\u5EA6\u5E76\u8BBE 420px \u4E0A\u9650\uFF0C\r\n   \u907F\u514D\u300C\u63D0\u793A\u97F3 done \u5B8C\u6210\u97F3 (opencode bip-bop)\u300D\u8FD9\u7C7B\u5B8C\u6574\u6807\u7B7E\u88AB 180px \u538B\u7F29\u3002 */\r\n.asone-panel .kv-grid .v > .input,\r\n.asone-panel .kv-grid .v > .selectInput {\r\n  width: min(100%, 420px);\r\n  max-width: 420px;\r\n  box-sizing: border-box;\r\n}\r\n/* \u72EC\u5360\u6574\u884C\u7684 wide \u5B57\u6BB5(\u53EF\u91CD\u8BD5\u9519\u8BEF\u7801\u7B49):\u8F93\u5165\u6846\u5FC5\u987B\u6491\u6EE1\u6574\u884C\u3002\r\n * \u26A0\uFE0F \u5FC5\u987B\u5199\u5728 180px \u89C4\u5219**\u4E4B\u540E**\u4E14\u4FDD\u6301\u66F4\u9AD8\u7279\u5F02\u6027,\u5426\u5219\u540C\u4F18\u5148\u7EA7\u4E0B\u88AB\u8986\u76D6\u3002 */\r\n.asone-panel .kv-grid .v.kv-wide > .input,\r\n.asone-panel .kv-grid .v.kv-wide > .selectInput {\r\n  width: 100%;\r\n}\r\n.asone-panel .kv-wide {\r\n  grid-column: 1 / -1;\r\n}\r\n.asone-panel .setting-check {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 7px;\r\n  color: var(--text);\r\n  font-size: 13px;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .setting-check .checkInput {\r\n  accent-color: var(--ok);\r\n}\r\n.asone-panel .setting-json {\r\n  box-sizing: border-box;\r\n  height: auto;\r\n  min-height: 72px;\r\n  max-height: 200px;\r\n  padding: 8px 10px;\r\n  font-family: var(--mono);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  resize: vertical;\r\n}\r\n.asone-panel .setting-json:focus {\r\n  outline: none;\r\n  border-color: var(--accent);\r\n}\r\n/* \u5E26\u5355\u4F4D\u7684\u6570\u503C\u884C \u2014\u2014 \u7EDF\u4E00\u6210\u300C\u5B9A\u5BBD\u8F93\u5165\u6846 + \u7D27\u8DDF\u5355\u4F4D\u300D\u3002\r\n *\r\n * \u26A0\uFE0F 2026-11 \u4FEE\u300C\u6BCF\u884C\u9AD8\u5EA6/\u5BBD\u5EA6\u90FD\u4E0D\u5BF9\u9F50\u300D:\r\n * \u539F\u6765\u8FD9\u91CC\u662F `inline-flex` + `max-width`,\u5BBD\u5EA6\u968F\u5185\u5BB9\u6536\u7F29 \u2014\u2014 `1.5`/`24`\r\n * \u7684\u6846\u6BD4 `10` \u7A84,\u5355\u4F4D\u300C\u79D2\u300D/\u300C\u6BD4\u4F8B\u300D\u7684\u4F4D\u7F6E\u4E5F\u8DDF\u7740\u6D6E\u52A8,\u6574\u5217\u53F3\u7AEF\u53C2\u5DEE\u3002\r\n * \u73B0\u5728\u8F93\u5165\u6846\u5B9A\u5BBD(180px)\u3001\u5355\u4F4D\u7D27\u8D34\u5176\u540E,\u6240\u6709\u884C\u89C6\u89C9\u540C\u5BBD\u540C\u9AD8\u3002 */\r\n.asone-panel .setting-input-unit {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  width: 100%;\r\n}\r\n.asone-panel .setting-input-unit > .input {\r\n  flex: 0 0 180px;\r\n  width: 180px;\r\n  box-sizing: border-box;\r\n}\r\n.asone-panel .setting-unit {\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n  flex: none;\r\n}\r\n.asone-panel .setting-key-row {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  flex-wrap: wrap;\r\n}\r\n.asone-panel .setting-key {\r\n  font-family: var(--mono);\r\n  font-size: 12px;\r\n  color: var(--text);\r\n  background: var(--bg);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  padding: 4px 10px;\r\n  word-break: break-all;\r\n}\r\n\r\n/* \u5E95\u90E8\u4FDD\u5B58\u680F:\u9759\u6001 footer(\u4E0D sticky\u3001\u4E0D\u906E\u6321\u5361\u7247),\u590D\u7528\u5168\u7AD9\u6309\u94AE\u3002 */\r\n.asone-panel .setting-savebar {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 14px;\r\n  padding: 12px 0 4px;\r\n  border-top: 1px solid var(--border);\r\n}\r\n.asone-panel .setting-savebar-count {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  color: var(--text);\r\n  font-size: 13px;\r\n}\r\n.asone-panel .setting-savebar-dot {\r\n  width: 7px;\r\n  height: 7px;\r\n  border-radius: 50%;\r\n  background: var(--bad);\r\n}\r\n.asone-panel .setting-savebar-msg {\r\n  flex: 1;\r\n  min-width: 0;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .setting-savebar-btns {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  margin-left: auto;\r\n}\r\n.asone-panel .setting-savebar .primaryButton,\r\n.asone-panel .setting-savebar .secondaryButton {\r\n  height: 32px;\r\n  font-size: 12px;\r\n  padding: 0 14px;\r\n}\r\n\r\n/* \u2500\u2500 \u8BBE\u7F6E\u9875\u6392\u7248:\u5355\u5217\u6D41\u5F0F + \u7EC4\u5185\u6A2A\u5411\u94FA\u6EE1 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n * \u7528\u6237 2026-11:\u300C\u4E0D\u540C\u7684\u9879\u76EE\u4E0D\u5206\u5217,\u540C\u4E00\u7EC4\u6761\u76EE\u5C3D\u91CF\u5229\u7528\u6A2A\u5411\u7A7A\u95F4\u300D\u3002\r\n * \u6240\u4EE5\u8FD9\u91CC**\u4E0D\u505A\u591A\u5217\u5206\u7EC4**(\u90A3\u5F20 settingColumns \u5DF2\u5220),\u6BCF\u6761\u5B57\u6BB5\u4ECD\u662F\u4E00\u884C\r\n * \u300C\u6807\u7B7E\u5DE6 / \u63A7\u4EF6\u53F3\u300D,\u4F46\u63A7\u4EF6\u5360\u6EE1\u53EF\u7528\u5BBD\u5EA6 \u2014\u2014 \u53F3\u534A\u8FB9\u4E0D\u518D\u7559\u7A7A\u3002 */\r\n/* \u540C\u4E00\u884C\u63A7\u4EF6**\u53F3\u7AEF\u4E5F\u5BF9\u9F50**:\u8F93\u5165\u6846\u4E00\u5F8B\u5360\u6EE1\u5269\u4F59\u5BBD\u5EA6,\u5355\u4F4D\u8D34\u53F3\u3002 */\r\n.asone-panel .kv-wide-grid .v > .input,\r\n.asone-panel .kv-wide-grid .v > .selectInput {\r\n  width: 100%;\r\n  max-width: none;\r\n}\r\n.asone-panel .kv-wide-grid .v > .setting-input-unit {\r\n  width: 100%;\r\n  max-width: none;\r\n}\r\n.asone-panel .kv-wide-grid .v > .setting-input-unit > .input {\r\n  flex: 1;\r\n  max-width: none;\r\n}\r\n.asone-panel .kv-wide-grid {\r\n  gap: 8px 16px;\r\n}\r\n/* \u51B7\u5374\u884C:\u4F9B\u5E94\u5546 + \u5206\u949F + \u5220\u9664,\u6A2A\u6392\u3002\r\n *\r\n * \u4E24\u884C(\u903B\u8F91\u6A21\u578B\u6210\u5458\u51B7\u5374 / \u4F9B\u5E94\u5546\u7EA7\u51B7\u5374)\u5FC5\u987B**\u540C\u6784**:\r\n * \u540C\u6837\u7684 1px \u8FB9\u6846\u300110px \u5706\u89D2\u300112/14 \u5185\u8FB9\u8DDD\u300132px \u63A7\u4EF6\u9AD8\u3002 */\r\n.asone-panel .cooldownRows {\r\n  margin-top: 0;\r\n}\r\n.asone-panel .cooldownRows > li.rowCard {\r\n  border: 1px solid var(--border);\r\n  border-radius: 10px;\r\n  background: var(--surface);\r\n  padding: 12px 14px;\r\n}\r\n/* \u300C\u903B\u8F91\u6A21\u578B\u6210\u5458\u51B7\u5374\u300D\u6807\u7B7E \u2014\u2014 \u505A\u6210**\u5E26\u8FB9\u6846\u7684\u53EA\u8BFB\u6846**\uFF0C\u5916\u89C2\u4E0E\u540C\u884C\u7684\r\n * \u300C\u4F9B\u5E94\u5546\u300D\u4E0B\u62C9\u6846\u4E00\u81F4\uFF08\u7528\u6237 2026-11 \u53C2\u8003\u56FE\u5B9A\u6848\uFF09\uFF1A\u540C\u6837\u7684\u5BBD\u5EA6\u3001\u9AD8\u5EA6\u3001\r\n * \u5706\u89D2\u3001\u5185\u8FB9\u8DDD\u3001\u80CC\u666F\u3002\u8FD9\u6837\u4E24\u884C\u7B2C\u4E00\u5217\u89C6\u89C9\u4E0A\u662F\u540C\u4E00\u79CD\u63A7\u4EF6\u3002 */\r\n.asone-panel .cooldownFieldLabel {\r\n  flex: 0 0 128px;\r\n  box-sizing: border-box;\r\n  height: 30px;\r\n  padding: 0 10px;\r\n  display: inline-flex;\r\n  align-items: center;\r\n  color: var(--text);\r\n  font-size: 12px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  background: var(--surface-raised, var(--surface));\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .cooldownRows .ruleProvider {\r\n  flex: 0 0 128px;\r\n}\r\n.asone-panel .cooldownRows .ruleNum {\r\n  /* \u26A0\uFE0F \u5FC5\u987B\u662F `flex: 0 0 92px` \u800C\u4E0D\u53EA\u662F `width`\uFF1A\u5728 flex \u884C\u91CC\u7EAF width \u4F1A\u88AB\r\n   * \u6536\u7F29\u5230 22px\uFF08\u5B9E\u6D4B\uFF09\uFF0C\u6570\u5B57\u6846\u7A84\u5230\u770B\u4E0D\u5168\u5185\u5BB9\u3002 */\r\n  flex: 0 0 92px;\r\n  width: 92px;\r\n  text-align: right;\r\n}\r\n.asone-panel .cooldownRows .ruleRowLine > .ruleNum,\r\n.asone-panel .cooldownRows .ruleRowLine > .cooldownMinute > .ruleNum {\r\n  height: 30px;\r\n  box-sizing: border-box;\r\n}\r\n.asone-panel .cooldownRows .ruleRowLine {\r\n  /* \u7B2C 1 \u4E2A\u63A7\u4EF6(\u6807\u7B7E/\u4F9B\u5E94\u5546)\u4E0E\u7B2C 2 \u4E2A\u63A7\u4EF6(\u5206\u949F)\u4E4B\u95F4\u7684\u95F4\u8DDD\u4E0E\u8C03\u5EA6\u884C\u4E00\u81F4\u3002 */\r\n  gap: 8px;\r\n}\r\n.asone-panel .cooldownMinute {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  flex: none;\r\n}\r\n.asone-panel .ruleUnit {\r\n  color: var(--text-soft);\r\n  font-size: 11.5px;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .ruleRowCard.hasError {\r\n  border-color: var(--bad);\r\n}\r\n\r\n/* \u2500\u2500 \u8C03\u5EA6\u4F18\u5148\u7EA7\u5217\u8868:\u4E00\u4E2A\u5217\u8868,\u5206\u9694\u5360\u4F4D\u7B26\u5206\u6BB5 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n * \u53C2\u7167\u903B\u8F91\u6A21\u578B\u5217\u8868(.rows > .rowCard)\u3002\u5206\u9694\u6761\u65E2\u662F\u6BB5\u6807\u9898(\u9AD8/\u6B21/\u4F4E/\u7981\u7528),\r\n * \u4E5F\u662F\u8BE5\u6BB5\u7684\u6DFB\u52A0\u4F4D(\u70B9\u300C\uFF0B \u6DFB\u52A0\u300D)\u3002P3 \u4E0D\u663E\u793A \u2014\u2014 \u6CA1\u6709\u89C4\u5219\u5C31\u662F P3 \u57FA\u7EBF\u6863\u3002 */\r\n.asone-panel .sched-rows {\r\n  gap: 8px;\r\n}\r\n.asone-panel .sched-sep {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  margin-top: 6px;\r\n  padding-bottom: 2px;\r\n}\r\n.asone-panel .sched-rows > .sched-sep:first-child {\r\n  margin-top: 0;\r\n}\r\n.asone-panel .sched-sep-badge {\r\n  /* \u5F31\u5316:\u6DE1\u5E95 + \u5F3A\u8C03\u8272\u5B57(\u4E0D\u7528\u5B9E\u5FC3 accent,\u907F\u514D\u4E0E\u9876\u90E8 tab / \u4E3B\u6309\u94AE\u62A2\u4E3B\u6B21)\u3002 */\r\n  color: var(--accent);\r\n  background: var(--accent-soft);\r\n  border-color: transparent;\r\n  font-weight: 600;\r\n}\r\n.asone-panel .sched-sep-title {\r\n  color: var(--text);\r\n  font-size: 13px;\r\n  font-weight: 600;\r\n}\r\n.asone-panel .sched-sep .card-extra {\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n}\r\n.asone-panel .sched-sep-add {\r\n  margin-left: auto;\r\n}\r\n/* \u2500\u2500 \u5B50\u4EE3\u7406\u6A21\u578B\u6620\u5C04\uFF08m12301\uFF09\uFF1A\u7236\u4F1A\u8BDD\u6A21\u578B \u2192 \u5B50\u4EE3\u7406\u903B\u8F91\u6A21\u578B \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n * \u7ED3\u6784\u4E0E\u8C03\u5EA6\u89C4\u5219\u884C\u540C\u6B3E\uFF08.rowCard + \u6A2A\u6392 field + \u884C\u5C3E\u5220\u9664\uFF09\uFF0C\r\n * \u4F46\u4E0D\u652F\u6301\u62D6\u52A8\u6392\u5E8F\uFF08\u6620\u5C04\u987A\u5E8F\u65E0\u610F\u4E49\uFF0C\u6309 from \u7CBE\u786E\u5339\u914D\uFF09\u3002 */\r\n.asone-panel .model-map-rows {\r\n  gap: 8px;\r\n}\r\n.asone-panel .model-map-row {\r\n  padding: 8px 10px;\r\n}\r\n.asone-panel .model-map-line {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  min-width: 0;\r\n}\r\n/* 2026-12-06 \u7528\u6237\u5B9A\u6848\uFF1A\u5217\u5BBD\u4EA4\u7ED9 .model-map-provider/.model-map-model/.model-map-target\u3002\r\n * \u8FD9\u91CC\u5FC5\u987B\u53BB\u6389 .model-map-line .settings-select \u7684 flex\uFF08\u65E7\u540E\u4EE3\u9009\u62E9\u5668 0,2,0 \u4F1A\u538B\u8FC7\u5355\u7C7B\u5217\u5BBD\uFF09\uFF0C\r\n * \u5426\u5219\u4E09\u5217\u53C8\u9000\u56DE\u5E73\u5206\uFF1Bsuggestion \u6CA1\u6709\u5217\u5BBD class\uFF0C\u4FDD\u7559\u539F\u6765\u7684\u5F39\u6027\u3002 */\r\n.asone-panel .model-map-line .settings-suggestion {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n}\r\n/* 2026-12-06 \u7528\u6237\u5B9A\u6848\uFF1A\u4E0E P4 .ruleRowLine \u540C\u6B3E\u56FA\u5B9A\u5217\u5BBD\u5236 \u2014\u2014\r\n * Provider \u5B9A\u5BBD\u3001\u7236\u6A21\u578B\u5403\u6389\u5269\u4F59\u3001\u76EE\u6807\u6A21\u578B\u5B9A\u5BBD\uFF0C\u4FDD\u8BC1\u6574\u884C\u5BF9\u9F50\u4E14\u5220\u9664\u8D34\u53F3\u3002 */\r\n.asone-panel .model-map-provider {\r\n  flex: 0 0 128px;\r\n}\r\n.asone-panel .model-map-model {\r\n  flex: 1 1 auto;\r\n  min-width: 140px;\r\n}\r\n.asone-panel .model-map-target {\r\n  flex: 0 0 200px;\r\n}\r\n.asone-panel .model-map-arrow {\r\n  flex: none;\r\n  color: var(--dim);\r\n  font-size: 13px;\r\n}\r\n.asone-panel .model-map-remove {\r\n  flex: none;\r\n}\r\n.asone-panel .model-map-empty {\r\n  margin: 8px 0 0;\r\n}\r\n/* \u5B50\u4EE3\u7406\u5361\uFF08\u7528\u6237 m10569 \u5B9A\u6848\uFF09\uFF1A\u9ED8\u8BA4\u6A21\u578B/\u515C\u5E95\u6A21\u578B\u6539\u6210\u4E00\u884C\u7D27\u51D1\u6392\u5E03\r\n * \uFF082026-12-05 \u7528\u6237\u5B9A\u6848\uFF0C\u5BF9\u9F50 P4 \u89C4\u5219\u884C .ruleField \u7684 30px/12px \u5EA6\u91CF\uFF09\uFF1B\r\n * \u5B8C\u6574\u8BF4\u660E\u653E\u5728\u6807\u7B7E title\uFF0C\u884C\u5C3E\u53EA\u7559\u4E00\u53E5\u77ED\u63D0\u793A\uFF0C\u4E0D\u5360\u4E0B\u62C9\u4E0B\u65B9\u4E00\u6574\u884C\u3002 */\r\n.asone-panel .subagent-model-line {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  min-width: 0;\r\n  margin-top: 8px;\r\n}\r\n.asone-panel .subagent-model-line .k {\r\n  flex: 0 0 128px;\r\n  line-height: 30px;\r\n  min-height: 30px;\r\n  white-space: nowrap;\r\n}\r\n/* 2026-12-06 \u7528\u6237\u5B9A\u6848\uFF1A\u56FA\u5B9A 420px\uFF0C\u907F\u514D\u4E0D\u540C\u5185\u5BB9\u957F\u5EA6\u8BA9\u4E24\u884C\u4E0B\u62C9\u53F3\u7AEF\u4E0D\u9F50\u3002 */\r\n.asone-panel .subagent-model-field {\r\n  flex: 0 0 420px;\r\n}\r\n.asone-panel .subagent-hint {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  margin: 0;\r\n}\r\n.asone-panel .subagent-priority {\r\n  margin-top: 8px;\r\n}\r\n\r\n/* \u4E00\u6761\u89C4\u5219 = \u5E38\u5C55\u5F00\u7684\u4E00\u884C:\u283F + \u4F9B\u5E94\u5546 + \u6A21\u578B + \u5230\u671F + \u65F6\u6BB5 + \u5220\u9664\u3002 */\r\n.asone-panel .ruleRowCard {\r\n  padding: 8px 10px 8px 6px;\r\n}\r\n.asone-panel .ruleRowLine {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .ruleField {\r\n  height: 30px;\r\n  font-size: 12px;\r\n  min-width: 0;\r\n}\r\n/* \u5217\u5BBD\u5236:\u4F9B\u5E94\u5546/\u5230\u671F/\u65F6\u6BB5\u5B9A\u5BBD(\u540C\u884C\u4E25\u683C\u5BF9\u9F50),\u6A21\u578B\u5403\u6389\u5269\u4F59\u5BBD\u5EA6 \u2014\u2014\r\n * \u8FD9\u6837\u6574\u884C\u94FA\u6EE1\u6A2A\u5411\u7A7A\u95F4\u3001\u53F3\u7AEF\u4E0D\u7559\u7A7A,\u300C\u5220\u9664\u300D\u59CB\u7EC8\u8D34\u53F3\u3002 */\r\n.asone-panel .ruleProvider {\r\n  flex: 0 0 128px;\r\n}\r\n.asone-panel .ruleModel {\r\n  flex: 1 1 auto;\r\n  min-width: 140px;\r\n}\r\n.asone-panel .ruleExpiry {\r\n  flex: 0 0 128px;\r\n}\r\n.asone-panel .ruleProfile {\r\n  flex: 0 0 128px;\r\n}\r\n.asone-panel .ruleDel {\r\n  flex: none;\r\n}\r\n.asone-panel .ruleRowCard .rule-err {\r\n  margin: 4px 0 0;\r\n  padding-left: 22px;\r\n}\r\n.asone-panel .schedRowOuter {\r\n  list-style: none;\r\n}\r\n/* \u6307\u9488\u7248\u62D6\u52A8(2026-12-24 v3):\u53EA\u6709\u62D6\u52A8\u4E2D\u7684 ul \u624D\u542F\u7528 transform \u8FC7\u6E21,\u4E14\u53EA\u7ED9\r\n * \u975E\u6E90\u884C \u2014\u2014 \u8BA9\u4F4D\u52A8\u753B 160ms;\u6E90\u884C\u672C\u8EAB\u8981**\u5373\u65F6**\u8DDF\u624B(transition:none,\u5426\u5219\r\n * \u4F1A\u6709\u300C\u5361\u7247\u6EDE\u540E/\u4E0E\u6307\u9488\u5206\u79BB\u300D\u611F),\u89C1\u4E0B\u9762 .isDragSource\u3002 */\r\n.asone-panel ul.sched-rows.isDragging > li:not(.isDragSource) {\r\n  transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);\r\n  will-change: transform;\r\n}\r\n/* \u6E90\u884C = \u88AB\u62D6\u52A8\u7684\u771F\u5B9E <li>:\u6D6E\u8D77\u3001\u4E0D\u900F\u660E(\u4E0D\u518D opacity:0 \u514B\u9686\u65B9\u6848),\r\n * \u65E0\u8FC7\u6E21\u5373\u65F6\u8DDF\u968F\u6307\u9488;z-index \u538B\u8FC7\u8BA9\u4F4D\u884C\u4E0E\u6BB5\u6807\u9898\u3002 */\r\n.asone-panel ul.sched-rows.isDragging > li.isDragSource {\r\n  position: relative;\r\n  z-index: 6;\r\n  opacity: 0.98;\r\n  transition: none;\r\n  will-change: transform;\r\n}\r\n.asone-panel ul.sched-rows.isDragging > li.isDragSource .ruleRowCard {\r\n  border-radius: 10px;\r\n  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);\r\n  cursor: grabbing;\r\n}\r\n.asone-panel .sched-rows {\r\n  /* \u4E0E .rows \u5BF9\u9F50:\u53BB\u6389\u9ED8\u8BA4 padding,\u9760 gap \u5206\u9694\u3002 */\r\n  margin: 0;\r\n  padding: 0;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 8px;\r\n  list-style: none;\r\n}\r\n/* \u62D6\u52A8\u628A\u624B:\u4E0E\u903B\u8F91\u6A21\u578B\u6863\u94FE\u540C\u6B3E\u3002touch-action:none \u2014\u2014 \u89E6\u6478\u62D6\u52A8\u65F6\u4E0D\u8BA9\r\n * \u6D4F\u89C8\u5668\u628A pointer \u5E8F\u5217\u8F6C\u6210\u9875\u9762\u6EDA\u52A8(\u6307\u9488\u7248\u62D6\u52A8\u7684\u524D\u63D0)\u3002 */\r\n.asone-panel .ruleRowCard .dragHandle {\r\n  flex: none;\r\n  color: var(--dim);\r\n  cursor: grab;\r\n  user-select: none;\r\n  touch-action: none;\r\n  font-size: 13px;\r\n  line-height: 1;\r\n}\r\n.asone-panel .ruleRowCard .dragHandle:active {\r\n  cursor: grabbing;\r\n}\r\n.asone-panel .schedRowsOutside {\r\n  outline: 1px dashed var(--bad);\r\n  outline-offset: 4px;\r\n  border-radius: 8px;\r\n}\r\n.asone-panel .ruleOpen {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n  border-top: 1px solid var(--border);\r\n  padding-top: 10px;\r\n}\r\n/* \u7F16\u8F91\u5668:\u4E0E\u903B\u8F91\u6A21\u578B\u7F16\u8F91\u5668\u540C\u6B3E .editor + .fieldRow(\u6807\u7B7E\u5728\u4E0A)\u3002 */\r\n.asone-panel .ruleEditor,\r\n.asone-panel .ruleOpen .editor {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n}\r\n.asone-panel .ruleEditor .fieldRow,\r\n.asone-panel .ruleOpen .fieldRow {\r\n  max-width: 520px;\r\n}\r\n/* \u5361\u5934\u64CD\u4F5C\u533A:\u7F16\u8F91 / \u5220\u9664 \u7D27\u51D1\u6392\u5217\u3002 */\r\n.asone-panel .ruleRowCard .rowActions {\r\n  gap: 6px;\r\n}\r\n.asone-panel .ruleModelTag {\r\n  max-width: 320px;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n/* \u65F6\u6BB5\u914D\u7F6E\u5361:\u4E00\u6761\u65F6\u6BB5 = \u540D\u79F0 + \u82E5\u5E72\u5B50\u89C4\u5219(\u5E38\u5C55\u5F00)\u3002 */\r\n.asone-panel .profileRows {\r\n  gap: 10px;\r\n}\r\n.asone-panel .profileRow {\r\n  list-style: none;\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  background: var(--surface-deep);\r\n  padding: 10px 12px;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 8px;\r\n}\r\n.asone-panel .profileTop {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n.asone-panel .profileName {\r\n  flex: 0 1 220px;\r\n  height: 30px;\r\n  font-size: 12.5px;\r\n  font-weight: 500;\r\n}\r\n.asone-panel .profileDel {\r\n  margin-left: auto;\r\n}\r\n.asone-panel .profileSeg {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 12px;\r\n  flex-wrap: wrap;\r\n  padding-top: 6px;\r\n  border-top: 1px dashed var(--border);\r\n}\r\n.asone-panel .profileSegDays {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  flex: none;\r\n}\r\n.asone-panel .profileSegTimes {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  flex-wrap: wrap;\r\n  min-width: 0;\r\n}\r\n.asone-panel .profileTime {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 4px;\r\n}\r\n.asone-panel .profileTime .input {\r\n  width: 104px;\r\n  height: 28px;\r\n  font-size: 12px;\r\n  padding: 0 6px;\r\n}\r\n.asone-panel .profileNote {\r\n  color: var(--text-soft);\r\n  font-size: 11.5px;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .profileActions {\r\n  display: flex;\r\n  gap: 8px;\r\n  padding-top: 2px;\r\n}\r\n.asone-panel .profileRow .rr-day-set {\r\n  display: inline-flex;\r\n  gap: 3px;\r\n}\r\n.asone-panel .profileRow .rr-day {\r\n  appearance: none;\r\n  width: 24px;\r\n  height: 24px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 5px;\r\n  background: transparent;\r\n  color: var(--text-soft);\r\n  font-size: 11.5px;\r\n  line-height: 1;\r\n  cursor: pointer;\r\n  padding: 0;\r\n}\r\n.asone-panel .profileRow .rr-day.on {\r\n  background: var(--accent);\r\n  border-color: var(--accent);\r\n  color: var(--on-accent);\r\n}\r\n\r\n\r\n.asone-panel .ui-field-err {\r\n  margin: 0;\r\n  color: var(--bad);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n.asone-panel .ui-check {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  font-size: 13px;\r\n  cursor: pointer;\r\n  color: var(--text);\r\n}\r\n\r\n.asone-panel .ui-jsonbox {\r\n  box-sizing: border-box;\r\n  width: 100%;\r\n  padding: 8px 10px;\r\n  font-family: var(--mono);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  color: var(--text);\r\n  background: var(--bg);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  resize: vertical;\r\n  /* rows=3 \u8D77\u6B65\uFF1B\u5185\u5BB9\u591A\u65F6\u624B\u52A8\u5F80\u4E0B\u62D6\uFF0C\u4F46\u4E0D\u8BB8\u62D6\u5230\u628A\u6574\u5F20\u5361\u7247\u6491\u6EE1\u5C4F\u3002 */\r\n  max-height: 200px;\r\n}\r\n\r\n.asone-panel .ui-jsonbox:focus {\r\n  outline: none;\r\n  border-color: var(--accent);\r\n}\r\n\r\n.asone-panel .ui-json-toggle {\r\n  appearance: none;\r\n  background: none;\r\n  border: none;\r\n  font: inherit;\r\n  color: var(--accent);\r\n  padding: 4px 0;\r\n  cursor: pointer;\r\n  font-size: 12.5px;\r\n}\r\n\r\n.asone-panel .ui-json-err {\r\n  margin: 0;\r\n  color: var(--bad);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n.asone-panel .ui-json-actions {\r\n  display: flex;\r\n  justify-content: flex-end;\r\n  gap: 8px;\r\n}\r\n\r\n.asone-panel .ui-key-row {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 10px;\r\n  flex-wrap: wrap;\r\n}\r\n\r\n.asone-panel .ui-key {\r\n  font-family: var(--mono);\r\n  font-size: 12px;\r\n  color: var(--text);\r\n  background: var(--bg);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  padding: 4px 10px;\r\n  word-break: break-all;\r\n}\r\n\r\n.asone-panel .ui-badge {\r\n  display: inline-block;\r\n  padding: 1px 8px;\r\n  border-radius: 999px;\r\n  font-size: 11.5px;\r\n  color: var(--text);\r\n  border: 1px solid var(--border);\r\n  background: transparent;\r\n  white-space: nowrap;\r\n}\r\n\r\n/* \u2500\u2500 \u8C03\u5EA6\u89C4\u5219\u7F16\u8F91\u5668(2026-11-18 \u91CD\u505A:\u4E00\u6761\u89C4\u5219\u4E00\u884C) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n *\r\n * \u7ED3\u6784:section.ui-card.rule-panel.asone-scheduler\r\n *         > .ui-card-head(badge + \u526F\u6807\u9898 + \u6761\u6570 + \u6DFB\u52A0\u6309\u94AE)\r\n *         > .rule-rows > .rule-item > .rule-row > .rr-seg \xD7 N\r\n *                        > .rule-item > .rule-detail(\u65F6\u6BB5\u5C55\u5F00\u533A,\u6309\u9700)\r\n *\r\n * \u26A0\uFE0F \u5206\u9694\u7EBF\u7684\u5386\u53F2 bug(\u672C\u6B21\u4FEE\u6389,\u6839\u56E0\u89C1 `.rule-rows` \u6CE8\u91CA):\u65E7\u7248\u6BCF\u6761\u89C4\u5219\u662F\r\n * \u4E00\u4E2A `.blocks-container`,\u9760 `.rule-panel .blocks-container { padding: 12px 0 0;\r\n * border-top: 1px solid }` \u753B\u5206\u9694\u7EBF \u2014\u2014 **padding-bottom \u4E3A 0**,\u4E8E\u662F\u4E0A\u4E00\u4E2A\r\n * `.box` \u7684 border-bottom \u4E0E\u4E0B\u4E00\u6761\u7684 border-top \u4E25\u4E1D\u5408\u7F1D\u8D34\u5728\u4E00\u8D77(\u5B9E\u6D4B\u95F4\u8DDD\r\n * 0.0px),\u4E24\u6761 1px \u8FB9\u6846\u5E76\u6210\u4E00\u9053\u538B\u5728\u4E0A\u4E00\u5143\u7D20\u5E95\u8FB9\u4E0A\u7684\u7C97\u7EBF\u3002\r\n *\r\n * \u5168\u90E8 scoped \u5230 .asone-scheduler,\u907F\u514D\u6C61\u67D3\u5168\u5C40;\u989C\u8272\u4E00\u5F8B\u8D70\u4E3B\u9898\u4EE4\u724C\r\n * (--border / --text / --dim / --accent / --bad \u7B49,\u5747\u6765\u81EA --dsw-alias-*)\u3002\r\n */\r\n.asone-panel .asone-scheduler {\r\n  --asec-bg-card: var(--bg-card);\r\n  --asec-bg-box: var(--dsw-alias-bg-layer-2, #182130);\r\n  --asec-bg-input: var(--dsw-alias-bg-layer-3, #101722);\r\n  --asec-border: var(--border);\r\n  --asec-text: var(--text-soft);\r\n  --asec-muted: var(--dim);\r\n  --asec-primary: var(--accent);\r\n  --asec-primary-bg: var(--accent-soft);\r\n  --asec-danger: var(--bad);\r\n}\r\n\r\n/* \u6863\u4F4D\u5FBD\u7AE0(\u4F5C\u7528\u57DF\u5185\u8986\u76D6\u5168\u5C40 .badge) */\r\n.asone-panel .asone-scheduler .badge {\r\n  display: inline-block;\r\n  background: var(--asec-primary);\r\n  color: var(--on-accent);\r\n  font-weight: bold;\r\n  font-size: 12px;\r\n  padding: 2px 10px;\r\n  border-radius: 6px;\r\n  border: 1px solid transparent;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .asone-scheduler .btn-add {\r\n  background: transparent;\r\n  color: var(--asec-text);\r\n  border: 1px solid var(--asec-border);\r\n  padding: 4px 12px;\r\n  border-radius: 4px;\r\n  cursor: pointer;\r\n  transition: all 0.2s;\r\n}\r\n.asone-panel .asone-scheduler .btn-add:hover {\r\n  background: var(--surface-hover);\r\n}\r\n\r\n/* \u7A7A\u7EC4\u63D0\u793A */\r\n.asone-panel .asone-scheduler .card-empty {\r\n  margin: 0;\r\n  padding: 14px 0 0;\r\n  color: var(--asec-muted);\r\n  font-size: 13px;\r\n}\r\n\r\n/* \u2500\u2500 \u89C4\u5219\u5217\u8868:\u5206\u9694\u7EBF\u552F\u4E00\u51FA\u5904 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n * \u5206\u9694\u7EBF\u53EA\u7531 `.rule-item + .rule-item` \u7684 border-top \u63D0\u4F9B,\u5E76\u4E14\u6BCF\u4E2A\r\n * `.rule-item` **\u4E0A\u4E0B\u5404\u6709\u7B49\u91CF padding**(10px),\u6240\u4EE5\u7EBF\u4E24\u4FA7\u6C38\u8FDC\u6709\u7559\u767D,\r\n * \u4E0D\u53EF\u80FD\u518D\u548C\u4E0A\u4E00\u4E2A\u5143\u7D20\u7684\u8FB9\u6846\u8D34\u5728\u4E00\u8D77\u3002\r\n * \u26A0\uFE0F \u4E0D\u8981\u5728\u8FD9\u91CC\u6216 .rule-item \u4E0A\u52A0\u8D1F margin \u2014\u2014 \u90A3\u6B63\u662F\u65E7 bug \u7684\u6210\u56E0\u4E4B\u4E00\r\n * (\u65E7\u7684 `.rule-err { margin: -8px 20px 20px }` \u628A\u9519\u8BEF\u6587\u6848\u4E0A\u63D0 8px \u538B\u8FDB\r\n * \u4E0A\u4E00\u4E2A .box,\u5B9E\u6D4B\u91CD\u53E0 8.0px)\u3002\r\n */\r\n.asone-panel .asone-scheduler .rule-rows {\r\n  display: flex;\r\n  flex-direction: column;\r\n}\r\n.asone-panel .asone-scheduler .rule-item {\r\n  padding: 10px 0;\r\n}\r\n.asone-panel .asone-scheduler .rule-item + .rule-item {\r\n  border-top: 1px solid var(--asec-border);\r\n}\r\n/* \u9996\u6761\u4E0D\u518D\u53E0\u4E00\u6B21\u5361\u7247\u5934\u7684\u4E0B\u8FB9\u8DDD(.ui-card-head \u81EA\u5E26 10px)\u3002 */\r\n.asone-panel .asone-scheduler .rule-rows > .rule-item:first-child {\r\n  padding-top: 2px;\r\n}\r\n\r\n/* \u2500\u2500 \u4E00\u884C\u5E03\u5C40 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .asone-scheduler .rule-row {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  align-items: center;\r\n  gap: 8px 14px;\r\n  min-width: 0;\r\n}\r\n\r\n/* \u4E00\u4E2A\u300C\u6BB5\u300D= \u5C0F\u6807\u7B7E + \u63A7\u4EF6;\u7A84\u5C4F\u6574\u4F53\u6298\u884C,\u4E0D\u5728\u6BB5\u5185\u90E8\u65AD\u5F00 */\r\n.asone-panel .asone-scheduler .rr-seg {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .asone-scheduler .rr-lab {\r\n  flex: none;\r\n  color: var(--asec-muted);\r\n  font-size: 11.5px;\r\n  line-height: 1;\r\n  white-space: nowrap;\r\n  cursor: help;\r\n}\r\n.asone-panel .asone-scheduler .rr-req {\r\n  color: var(--asec-danger);\r\n  margin-left: 2px;\r\n}\r\n.asone-panel .asone-scheduler .rr-unit {\r\n  flex: none;\r\n  color: var(--asec-muted);\r\n  font-size: 11.5px;\r\n}\r\n/* \u7A7A\u6001\u8BF4\u660E(\u300C\u6BCF\u5929\u300D/\u300C\u5168\u5929\u300D):\u8BA9\u300C\u4E0D\u8BBE = \u4E0D\u9650\u300D\u8FD9\u4EF6\u4E8B\u663E\u5F0F\u53EF\u89C1 */\r\n.asone-panel .asone-scheduler .rr-note {\r\n  flex: none;\r\n  color: var(--asec-muted);\r\n  font-size: 11.5px;\r\n  font-style: normal;\r\n  cursor: help;\r\n}\r\n\r\n/* \u4F9B\u5E94\u5546 / \u6A21\u578B:\u53EF\u4F38\u7F29\u4F46\u6709\u4E0A\u9650\u3002\r\n * \u5B8C\u5168\u4E0D\u4F38\u7F29\u4F1A\u5728\u884C\u5C3E\u7559\u4E00\u5927\u7247\u7A7A\u767D(\xD7 \u88AB margin-left:auto \u9876\u5230\u6700\u53F3);\r\n * \u5B8C\u5168\u81EA\u7531\u4F38\u7F29\u5728 1440 \u5BBD\u4E0B\u53C8\u4F1A\u5404\u5360 300px\u3001\u628A\u884C\u644A\u5F97\u592A\u6563\u3002\u53D6\u4E2D\u95F4:\r\n * flex-basis 150/160,\u6700\u591A\u957F\u5230 260/280,\u5269\u4E0B\u7684\u7A7A\u767D\u7559\u7ED9\u884C\u5C3E\u7684 \xD7 \u2014\u2014 \u4F4D\u7F6E\r\n * \u56FA\u5B9A(\u6C38\u8FDC\u5728\u6700\u53F3),\u626B\u884C\u65F6\u597D\u627E,\u4E5F\u4E0D\u81F3\u4E8E\u79BB\u5185\u5BB9\u592A\u8FDC\u3002 */\r\n.asone-panel .asone-scheduler .rr-provider select,\r\n.asone-panel .asone-scheduler .rr-model select {\r\n  width: 100%;\r\n  min-width: 0;\r\n}\r\n.asone-panel .asone-scheduler .rr-provider {\r\n  flex: 1 1 150px;\r\n  max-width: 260px;\r\n  min-width: 110px;\r\n}\r\n.asone-panel .asone-scheduler .rr-model {\r\n  flex: 1 1 160px;\r\n  max-width: 280px;\r\n  min-width: 110px;\r\n}\r\n.asone-panel .asone-scheduler .rr-expiry {\r\n  flex: 0 0 auto;\r\n}\r\n.asone-panel .asone-scheduler .rr-expiry input[type="date"] {\r\n  width: 128px;\r\n}\r\n.asone-panel .asone-scheduler .rr-cooldown input[type="number"] {\r\n  width: 64px;\r\n}\r\n.asone-panel .asone-scheduler .rr-days {\r\n  flex: 0 0 auto;\r\n}\r\n.asone-panel .asone-scheduler .rr-times {\r\n  flex: 0 0 auto;\r\n}\r\n.asone-panel .asone-scheduler .rr-actions {\r\n  flex: 0 0 auto;\r\n  display: flex;\r\n  align-items: center;\r\n  margin-left: auto;\r\n}\r\n\r\n/* \u7D27\u51D1\u63A7\u4EF6:\u884C\u5185\u63A7\u4EF6\u538B\u5230 26px,\u4FDD\u8BC1\u4E00\u884C\u653E\u5F97\u4E0B\u4E14\u4E0D\u62AC\u9AD8\u884C\u9AD8 */\r\n.asone-panel .asone-scheduler .rule-row .input-control {\r\n  height: 26px;\r\n  padding: 0 6px;\r\n  font-size: 12.5px;\r\n  border-radius: 5px;\r\n  line-height: 1;\r\n}\r\n.asone-panel .asone-scheduler .input-control {\r\n  background: var(--asec-bg-input);\r\n  border: 1px solid var(--asec-border);\r\n  color: var(--asec-text);\r\n  padding: 6px 10px;\r\n  border-radius: 6px;\r\n  font-size: 13px;\r\n  font-family: inherit;\r\n  width: 100%;\r\n  outline: none;\r\n  transition: border-color 0.2s;\r\n}\r\n.asone-panel .asone-scheduler .input-control:focus {\r\n  border-color: var(--asec-primary);\r\n}\r\n.asone-panel .asone-scheduler select.input-control {\r\n  cursor: pointer;\r\n}\r\n\r\n/* \u65E5\u5386\u548C\u65F6\u949F\u56FE\u6807\u53CD\u8272\u6D45\u8272(\u8BBE\u8BA1\u7A3F\u5173\u952E\u70B9) */\r\n.asone-panel .asone-scheduler input[type="date"]::-webkit-calendar-picker-indicator,\r\n.asone-panel .asone-scheduler input[type="time"]::-webkit-calendar-picker-indicator {\r\n  filter: invert(0.6);\r\n  cursor: pointer;\r\n  opacity: 0.8;\r\n}\r\n.asone-panel .asone-scheduler input[type="date"]::-webkit-calendar-picker-indicator:hover,\r\n.asone-panel .asone-scheduler input[type="time"]::-webkit-calendar-picker-indicator:hover {\r\n  opacity: 1;\r\n}\r\n\r\n/* \u26A0 \u9690\u85CF\u672A\u9009\u62E9\u65E5\u671F\u65F6\u7684 yyyy/mm/\u65F6 \u5360\u4F4D\u7B26(\u7528\u6237\u70B9\u540D\u5FC5\u987B\u4FDD\u7559)\r\n * \u26A0\uFE0F \u7528 JS \u9A71\u52A8\u7684 `.is-empty` \u7C7B,\u4E0D\u7528 `:invalid`:\u7A7A\u7684\u975E required date \u8F93\u5165\r\n *    \u662F `:valid`(\u6CA1\u6709 valueMissing/typeMismatch),`:invalid` \u53EA\u5728 required \u65F6\u624D\r\n *    \u5339\u914D\u7A7A\u503C \u2014\u2014 \u800C required \u4F1A\u987A\u5E26\u7981\u6389 Chromium \u7684 \xD7 \u6E05\u9664\u6309\u94AE(\u89C1 settings-rules)\u3002*/\r\n.asone-panel .asone-scheduler input[type="date"].is-empty::-webkit-datetime-edit {\r\n  color: transparent;\r\n}\r\n.asone-panel .asone-scheduler input[type="date"]:focus::-webkit-datetime-edit {\r\n  color: var(--asec-text);\r\n}\r\n\r\n/* \u2500\u2500 \u661F\u671F\u6BB5:7 \u4E2A\u5C0F\u65B9\u5757 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .asone-scheduler .rr-day-set {\r\n  display: flex;\r\n  gap: 3px;\r\n  flex: none;\r\n}\r\n.asone-panel .asone-scheduler .rr-day {\r\n  appearance: none;\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: center;\r\n  width: 22px;\r\n  height: 22px;\r\n  padding: 0;\r\n  border-radius: 4px;\r\n  border: 1px solid var(--asec-border);\r\n  background: var(--asec-bg-input);\r\n  color: var(--asec-muted);\r\n  font: inherit;\r\n  font-size: 11.5px;\r\n  line-height: 1;\r\n  cursor: pointer;\r\n  transition: background 0.15s, border-color 0.15s, color 0.15s;\r\n  flex: none;\r\n}\r\n.asone-panel .asone-scheduler .rr-day:hover {\r\n  border-color: var(--asec-primary);\r\n  color: var(--asec-text);\r\n}\r\n.asone-panel .asone-scheduler .rr-day.on {\r\n  background: var(--asec-primary-bg);\r\n  border-color: var(--asec-primary);\r\n  color: var(--asec-primary);\r\n  font-weight: bold;\r\n}\r\n.asone-panel .asone-scheduler .rr-clear {\r\n  appearance: none;\r\n  background: none;\r\n  border: none;\r\n  color: var(--asec-muted);\r\n  font: inherit;\r\n  font-size: 11px;\r\n  line-height: 1;\r\n  padding: 2px 3px;\r\n  border-radius: 3px;\r\n  cursor: pointer;\r\n  flex: none;\r\n}\r\n.asone-panel .asone-scheduler .rr-clear:hover {\r\n  color: var(--asec-danger);\r\n}\r\n\r\n/* \u2500\u2500 \u65F6\u6BB5\u6BB5:\u7D27\u51D1 chip + \u5C55\u5F00\u5F00\u5173 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .asone-scheduler .rr-spans {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 4px;\r\n  flex: none;\r\n}\r\n.asone-panel .asone-scheduler .rr-span {\r\n  display: inline-block;\r\n  padding: 1px 6px;\r\n  border-radius: 4px;\r\n  border: 1px solid var(--asec-border);\r\n  background: var(--asec-bg-input);\r\n  color: var(--asec-text);\r\n  font-size: 11.5px;\r\n  font-variant-numeric: tabular-nums;\r\n  line-height: 16px;\r\n  white-space: nowrap;\r\n  cursor: default;\r\n}\r\n.asone-panel .asone-scheduler .rr-span-more {\r\n  color: var(--asec-muted);\r\n}\r\n.asone-panel .asone-scheduler .rr-caret {\r\n  appearance: none;\r\n  background: none;\r\n  border: 1px solid transparent;\r\n  color: var(--asec-muted);\r\n  font: inherit;\r\n  font-size: 10px;\r\n  line-height: 1;\r\n  padding: 3px 4px;\r\n  border-radius: 4px;\r\n  cursor: pointer;\r\n  flex: none;\r\n  transition: transform 0.15s, color 0.15s;\r\n}\r\n.asone-panel .asone-scheduler .rr-caret:hover {\r\n  color: var(--asec-text);\r\n  border-color: var(--asec-border);\r\n}\r\n.asone-panel .asone-scheduler .rr-caret.on {\r\n  transform: rotate(180deg);\r\n  color: var(--asec-primary);\r\n}\r\n\r\n/* \u5220\u9664\u89C4\u5219(\u884C\u5C3E \xD7) */\r\n.asone-panel .asone-scheduler .rr-del {\r\n  appearance: none;\r\n  background: none;\r\n  border: 1px solid transparent;\r\n  color: var(--asec-muted);\r\n  font: inherit;\r\n  font-size: 15px;\r\n  line-height: 1;\r\n  padding: 2px 6px;\r\n  border-radius: 4px;\r\n  cursor: pointer;\r\n  flex: none;\r\n}\r\n.asone-panel .asone-scheduler .rr-del:hover {\r\n  color: var(--asec-danger);\r\n  border-color: var(--bad-line);\r\n  background: var(--surface-bad);\r\n}\r\n\r\n/* \u2500\u2500 \u65F6\u6BB5\u5C55\u5F00\u533A(\u5B8C\u6574\u7F16\u8F91:\u589E / \u5220 / \u6539\u591A\u6BB5) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .asone-scheduler .rule-detail {\r\n  margin-top: 8px;\r\n  padding: 8px 10px;\r\n  border: 1px dashed var(--asec-border);\r\n  border-radius: 6px;\r\n  background: var(--asec-bg-box);\r\n}\r\n.asone-panel .asone-scheduler .rd-head {\r\n  display: flex;\r\n  align-items: baseline;\r\n  gap: 8px;\r\n  flex-wrap: wrap;\r\n  margin-bottom: 6px;\r\n}\r\n.asone-panel .asone-scheduler .rd-title {\r\n  color: var(--asec-text);\r\n  font-size: 12px;\r\n  font-weight: 500;\r\n}\r\n.asone-panel .asone-scheduler .rd-hint {\r\n  color: var(--asec-muted);\r\n  font-size: 11.5px;\r\n}\r\n.asone-panel .asone-scheduler .rd-times {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  align-items: center;\r\n  gap: 8px 12px;\r\n}\r\n.asone-panel .asone-scheduler .rd-time-row {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n}\r\n.asone-panel .asone-scheduler .rd-time-row input[type="time"] {\r\n  width: 110px;\r\n  flex: none;\r\n}\r\n.asone-panel .asone-scheduler .rd-tilde {\r\n  color: var(--asec-muted);\r\n}\r\n.asone-panel .asone-scheduler .btn-del-time {\r\n  background: none;\r\n  border: none;\r\n  color: var(--asec-danger);\r\n  cursor: pointer;\r\n  font-size: 15px;\r\n  line-height: 1;\r\n  padding: 0 4px;\r\n}\r\n.asone-panel .asone-scheduler .btn-add-time {\r\n  background: none;\r\n  border: none;\r\n  color: var(--asec-primary);\r\n  cursor: pointer;\r\n  font: inherit;\r\n  font-size: 12.5px;\r\n  padding: 0;\r\n}\r\n.asone-panel .asone-scheduler .btn-add-time:hover {\r\n  text-decoration: underline;\r\n}\r\n\r\n/* \u89C4\u5219\u6821\u9A8C\u9519\u8BEF(\u26A0\uFE0F \u5FC5\u987B\u7528**\u6B63** margin:\u65E7\u7684 -8px \u4F1A\u538B\u8FDB\u4E0A\u4E00\u4E2A\u5143\u7D20) */\r\n.asone-panel .asone-scheduler .rule-err {\r\n  margin: 4px 0 0;\r\n  color: var(--asec-danger);\r\n  font-size: 12px;\r\n  line-height: 1.5;\r\n}\r\n\r\n/* \u2500\u2500 \u7A84\u5C4F:\u6BB5\u6574\u4F53\u6298\u884C(\u6BB5\u5185\u90E8\u4E0D\u65AD\u5F00),\u4E00\u884C\u53D8\u4E24\u4E09\u884C\u4F46\u6BCF\u884C\u4ECD\u662F\u7D27\u51D1\u6BB5 \u2500\u2500 */\r\n@media (max-width: 1180px) {\r\n  .asone-panel .asone-scheduler .rr-provider,\r\n  .asone-panel .asone-scheduler .rr-model {\r\n    flex: 1 1 180px;\r\n  }\r\n  .asone-panel .asone-scheduler .rr-actions {\r\n    margin-left: 0;\r\n  }\r\n}\r\n\r\n/* \u5206\u7EC4\u5E03\u5C40(\u8C03\u5EA6\u7F16\u8F91\u5668\u5DF2\u6362.asone-scheduler \u7ED3\u6784;\u8FD9\u51E0\u4E2A\u4EC5\u300C\u91CD\u8BD5\u7B56\u7565\u300D\u5361\u8FD8\u5728\u7528) */\r\n.asone-panel .ui-rule-groups {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 16px;\r\n}\r\n.asone-panel .ui-group {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 8px;\r\n}\r\n.asone-panel .ui-group-head {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 8px;\r\n}\r\n.asone-panel .ui-group-title {\r\n  color: var(--text);\r\n  font-size: 13px;\r\n  font-weight: 500;\r\n}\r\n\r\n/* \u2500\u2500 \u9000\u907F\u66F2\u7EBF\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .ui-chart-box {\r\n  width: 100%;\r\n  overflow-x: auto;\r\n  padding: 8px 0 2px;\r\n}\r\n.asone-panel .ui-chart-yaxis {\r\n  stroke: var(--border);\r\n}\r\n.asone-panel .ui-chart-grid {\r\n  stroke: var(--border);\r\n}\r\n.asone-panel .ui-chart-axis {\r\n  stroke: var(--border);\r\n}\r\n.asone-panel .ui-chart-band {\r\n  fill: var(--accent-soft);\r\n}\r\n.asone-panel .ui-chart-dash {\r\n  stroke: var(--warn);\r\n  stroke-dasharray: 4 4;\r\n}\r\n.asone-panel .ui-chart-line {\r\n  fill: none;\r\n  stroke: var(--accent);\r\n  stroke-width: 1.8;\r\n}\r\n.asone-panel .ui-chart-dot {\r\n  fill: var(--accent);\r\n}\r\n.asone-panel .ui-chart-label {\r\n  fill: var(--text-soft);\r\n  font-size: 10px;\r\n}\r\n.asone-panel .ui-chart-tick {\r\n  fill: var(--text-soft);\r\n  font-size: 10px;\r\n}\r\n.asone-panel .ui-chart-text {\r\n  margin-top: 10px;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 2px;\r\n}\r\n.asone-panel .ui-chart-text p {\r\n  margin: 0;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n/* \u2500\u2500 \u5E95\u90E8\u4FDD\u5B58\u680F\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .ui-savebar {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 14px;\r\n  background: var(--surface);\r\n  border: 1px solid var(--border);\r\n  border-radius: 10px;\r\n  padding: 10px 14px;\r\n  /* \u9759\u6001 footer:\u4E0D\u60AC\u6D6E\u3001\u4E0D\u906E\u6321\u5361\u7247\u5185\u5BB9(\u7528\u6237\u91CD\u8BBE\u8BA1\u540E\u5361\u7247\u66F4\u5BC6,sticky \u4F1A\u538B\u4F4F\u672B\u5361)\u3002 */\r\n}\r\n.asone-panel .ui-savebar-count {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  color: var(--text);\r\n  font-size: 13px;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .ui-savebar-dot {\r\n  width: 7px;\r\n  height: 7px;\r\n  border-radius: 50%;\r\n  background: var(--bad);\r\n}\r\n.asone-panel .ui-savebar-msg {\r\n  flex: 1;\r\n  min-width: 0;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .ui-savebar-btns {\r\n  display: flex;\r\n  gap: 8px;\r\n}\r\n\r\n/* \u2500\u2500 ui-btn \u6309\u94AE\u4F53\u7CFB(\u8BBE\u7F6E\u9875) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .ui-btn {\r\n  appearance: none;\r\n  font: inherit;\r\n  color: var(--text);\r\n  background: var(--accent-soft);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  height: 30px;\r\n  padding: 0 12px;\r\n  font-size: 12.5px;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .ui-btn:hover:not(:disabled) {\r\n  border-color: var(--accent);\r\n}\r\n.asone-panel .ui-btn:disabled {\r\n  opacity: 0.5;\r\n  cursor: not-allowed;\r\n}\r\n.asone-panel .ui-btn-sm {\r\n  height: 24px;\r\n  padding: 0 10px;\r\n  font-size: 12px;\r\n}\r\n.asone-panel .ui-btn-primary {\r\n  background: var(--dsw-alias-button-info-fill, #2f4d6b);\r\n  border-color: var(--dsw-alias-button-info-fill, #2f4d6b);\r\n  color: var(--on-accent);\r\n}\r\n.asone-panel .ui-btn-primary:hover:not(:disabled) {\r\n  background: var(--dsw-alias-button-info-hover, #24425f);\r\n}\r\n.asone-panel .ui-btn-ghost {\r\n  background: none;\r\n  color: var(--text);\r\n}\r\n.asone-panel .ui-btn-danger {\r\n  color: var(--bad);\r\n}\r\n\r\n/* ===========================================================================\r\n   \u5176\u4ED6\u4F9B\u5E94\u5546\u9875(ProvidersPage,scoped \u6837\u5F0F)\r\n   =========================================================================== */\r\n\r\n.asone-panel .providers-page {\r\n  max-width: 760px;\r\n}\r\n\r\n.asone-panel .rows {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n  margin: 12px 0 0;\r\n  padding: 0;\r\n  list-style: none;\r\n}\r\n\r\n.asone-panel .rowCard {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n  border: 1px solid var(--border);\r\n  background: var(--surface);\r\n  border-radius: 10px;\r\n  padding: 12px 14px;\r\n}\r\n\r\n.asone-panel .rowHead {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n\r\n.asone-panel .rowName {\r\n  color: var(--text);\r\n  font-size: 14px;\r\n  font-weight: 500;\r\n}\r\n\r\n.asone-panel .credentialDot {\r\n  flex: none;\r\n  width: 8px;\r\n  height: 8px;\r\n  border-radius: 50%;\r\n  display: inline-block;\r\n}\r\n\r\n.asone-panel .dotOk {\r\n  background: var(--ok);\r\n}\r\n\r\n.asone-panel .dotMissing {\r\n  background: var(--bad);\r\n}\r\n\r\n.asone-panel .rowActions {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  margin-left: auto;\r\n}\r\n\r\n.asone-panel .rowBtn {\r\n  appearance: none;\r\n  font: inherit;\r\n  border-radius: 6px;\r\n  height: 28px;\r\n  padding: 0 12px;\r\n  font-size: 12px;\r\n  cursor: pointer;\r\n  border: 1px solid var(--border);\r\n  background: transparent;\r\n  color: var(--text);\r\n}\r\n.asone-panel .rowBtn:hover:not(:disabled) {\r\n  background: var(--surface-hover);\r\n}\r\n.asone-panel .rowBtn.danger {\r\n  color: var(--bad);\r\n}\r\n.asone-panel .rowBtn:disabled {\r\n  opacity: 0.4;\r\n  cursor: default;\r\n}\r\n\r\n.asone-panel .panel {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 6px;\r\n  background: var(--surface-deep);\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  padding: 12px;\r\n}\r\n\r\n.asone-panel .panelTitle {\r\n  color: var(--text);\r\n  font-size: 13px;\r\n  font-weight: 500;\r\n  line-height: 20px;\r\n  margin-bottom: 2px;\r\n}\r\n\r\n.asone-panel .catalogSection {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 6px;\r\n}\r\n\r\n.asone-panel .catalogTitle {\r\n  color: var(--text);\r\n  font-size: 12px;\r\n  font-weight: 500;\r\n  line-height: 18px;\r\n}\r\n\r\n.asone-panel .modelListHead {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 8px;\r\n  margin-bottom: 2px;\r\n}\r\n\r\n.asone-panel .modelCatalogMeta {\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n.asone-panel .headActions {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 2px;\r\n}\r\n\r\n.asone-panel .linkButton {\r\n  appearance: none;\r\n  background: none;\r\n  border: none;\r\n  font: inherit;\r\n  border-radius: 4px;\r\n  height: 28px;\r\n  color: var(--text);\r\n  cursor: pointer;\r\n  padding: 0 8px;\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  display: inline-flex;\r\n  align-items: center;\r\n}\r\n.asone-panel .linkButton:hover:not(:disabled) {\r\n  background: var(--surface-hover);\r\n  color: var(--text);\r\n}\r\n.asone-panel .linkButton:disabled {\r\n  opacity: 0.4;\r\n  cursor: default;\r\n}\r\n\r\n.asone-panel .modelEmpty {\r\n  margin: 0;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  border: 1px dashed var(--border);\r\n  border-radius: 8px;\r\n  text-align: center;\r\n  padding: 12px;\r\n}\r\n\r\n.asone-panel .addButton {\r\n  box-sizing: border-box;\r\n  flex: none;\r\n  width: 100%;\r\n  border: 1px dashed var(--border);\r\n  border-radius: 10px;\r\n  background: var(--surface);\r\n  height: 54px;\r\n  margin-top: 10px;\r\n  color: var(--text);\r\n  font: inherit;\r\n  cursor: pointer;\r\n  display: flex;\r\n  justify-content: center;\r\n  align-items: center;\r\n  gap: 6px;\r\n  padding: 0 14px;\r\n  font-size: 14px;\r\n}\r\n.asone-panel .addButton:hover:not(:disabled) {\r\n  background: var(--surface-hover);\r\n  border-color: var(--border);\r\n}\r\n.asone-panel .addButton:disabled {\r\n  opacity: 0.4;\r\n  cursor: default;\r\n}\r\n\r\n.asone-panel .cardFooter {\r\n  justify-content: flex-end;\r\n}\r\n\r\n.asone-panel .envPrefix {\r\n  font-family: var(--mono);\r\n  font-size: 12px;\r\n  color: var(--text);\r\n  background: var(--bg);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  padding: 4px 10px;\r\n  display: inline-block;\r\n  align-self: flex-start;\r\n  word-break: break-all;\r\n}\r\n\r\n/* \u2500\u2500 \u903B\u8F91\u6A21\u578B / \u6A21\u578B\u603B\u89C8 \u5B50\u9875(\u79FB\u690D\u81EA\u65E2\u6709\u9762\u677F,\u7C7B\u540D\u6CBF\u7528\u539F\u8BBE\u8BA1)\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .section {\r\n  color: var(--text);\r\n  flex-direction: column;\r\n  gap: 12px;\r\n  display: flex;\r\n}\r\n\r\n/* \u4E24\u9875 section \u5BBD\u5EA6\u5DEE\u5F02(\u590D\u7528\u540C\u4E00 .section,\u4EC5 max-width \u4E0D\u540C) */\r\n.asone-panel .lm-section {\r\n  /* \u26A0\uFE0F 2026-10-25(m14379):\u903B\u8F91\u6A21\u578B\u5217\u8868\u5728\u52A0\u5BBD\u7684 content \u91CC\u5C45\u4E2D\u3002     \u663E\u5F0F width:min(720px,100%) \u2014\u2014\u5149\u9760 max-width + margin-inline:auto\r\n     \u4F1A\u8BA9 flex item \u6536\u7F29\u5230\u5185\u5BB9\u5BBD(\u5B9E\u6D4B 531px),\u5FC5\u987B\u7ED9\u56FA\u5B9A\u5BBD\u5EA6\u3002*/\r\n  max-width: 720px;\r\n  width: min(720px, 100%);\r\n  margin-inline: auto;\r\n}\r\n.asone-panel .dep-section {\r\n  /* \u26A0\uFE0F 2026-10-25(m14922):\u6A21\u578B\u603B\u89C8\u6574\u7EC4\u5C45\u4E2D\u3002section \u5168\u5BBD,\u5361\u7247\u7EC4\u81EA\u8EAB     (dep-grid)\u7528 width:min(1464px,100%) + margin-inline:auto \u5C45\u4E2D;\r\n     \u4E0D\u518D\u7528 max-width 1200 \u9650\u5236(\u90A3\u4F1A\u5361\u6B7B\u53EA\u80FD 2 \u5217)\u3002*/\r\n  width: 100%;\r\n}\r\n.asone-panel .pv-section {\r\n  /* \u26A0\uFE0F 2026-10-25(m14379):\u5176\u4ED6\u4F9B\u5E94\u5546\u5217\u8868\u5728\u52A0\u5BBD\u7684 content \u91CC\u5C45\u4E2D\u3002     \u540C\u4E0A,\u663E\u5F0F\u5BBD\u5EA6\u9632\u6B62\u6536\u7F29(\u5B9E\u6D4B 248px)\u3002*/\r\n  max-width: 720px;\r\n  width: min(720px, 100%);\r\n  margin-inline: auto;\r\n}\r\n\r\n/* \u300C\u652F\u6301\u7684\u601D\u8003\u5F3A\u5EA6\u300D\u5FBD\u7AE0(\u603B\u89C8\u9875\u6BCF\u884C\u6A21\u578B\u4E00\u4E2A;pill \u6837\u5F0F\u7EDF\u4E00\u8D70 .pill) */\r\n.asone-panel .pill.efforts {\r\n  max-width: 22ch;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n\r\n/* \u539F\u9875\u9762\u7684.err / .savedNotice \u662F\u7EAF\u6587\u5B57;As One \u5DF2\u6709 .err \u76D2\u5F0F\u53D8\u4F53,\r\n   \u7528\u4F5C\u7528\u57DF\u8986\u76D6(.section .err,\u7279\u5F02\u6027 0,2,0)\u8FD8\u539F\u7EAF\u6587\u5B57\u5F62\u6001,\u4E0D\u52A8\u5168\u5C40 .err */\r\n.asone-panel .section .err {\r\n  padding: 0;\r\n  border: 0;\r\n  background: none;\r\n  border-radius: 0;\r\n  margin: 0;\r\n  color: var(--bad);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n.asone-panel .savedNotice {\r\n  color: var(--ok);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  margin: 0;\r\n}\r\n\r\n/* \u884C\u5361\u5934\u90E8(\u903B\u8F91\u6A21\u578B) */\r\n.asone-panel .rowIdentity {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  min-width: 0;\r\n}\r\n\r\n.asone-panel .rowTag {\r\n  border: 1px solid var(--border);\r\n  border-radius: 4px;\r\n  color: var(--text);\r\n  flex: none;\r\n  padding: 1px 6px;\r\n  font-size: 11px;\r\n  line-height: 16px;\r\n}\r\n\r\n.asone-panel .rowRuntime {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 4px;\r\n  margin-left: 8px;\r\n}\r\n\r\n/* \u5FBD\u7AE0 pill */\r\n.asone-panel .pill {\r\n  display: inline-block;\r\n  padding: 1px 7px;\r\n  border-radius: 9px;\r\n  font-size: 11px;\r\n  line-height: 16px;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .pill.ok {\r\n  background: var(--surface-ok);\r\n  color: var(--ok);\r\n}\r\n.asone-panel .pill.bad {\r\n  background: var(--surface-bad);\r\n  color: var(--bad);\r\n}\r\n.asone-panel .pill.info {\r\n  background: var(--surface);\r\n  color: var(--dsw-alias-state-business-primary, var(--accent));\r\n}\r\n.asone-panel .pill.na {\r\n  background: var(--chip-bg);\r\n  color: var(--dim);\r\n}\r\n.asone-panel .pill.metric {\r\n  background: var(--chip-bg);\r\n  color: var(--text);\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n.asone-panel .pill.alert {\r\n  background: var(--surface-warn);\r\n  color: var(--warn);\r\n}\r\n\r\n/* \u6A21\u578B\u603B\u89C8\u9876\u680F(2026-10-25 m14379 \u91CD\u65B0\u8BBE\u8BA1;m14922 \u8D77\u4E0D\u518D\u6709\u6279\u91CF\u6309\u94AE,\u53EA\u7559\u7EDF\u8BA1) */\r\n.asone-panel .dep-toolbar {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 12px;\r\n  flex-wrap: wrap;\r\n}\r\n.asone-panel .dep-summary {\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n\r\n/* \u6A21\u578B\u603B\u89C8\u591A\u5217\u5361\u7247(m14922 \u5B9A\u6848:\u4E0D\u518D\u5206\u7EC4\u6298\u53E0,\u6BCF\u90E8\u7F72\u4E00\u884C\u5F39\u6027\u5217\u5BBD + \u6574\u7EC4\u5C45\u4E2D\u3002\r\n   \u26A0\uFE0F auto-fill \u7684\u5217\u6570\u6309**\u786E\u5B9A\u7684\u6700\u5927\u5217\u5BBD**\u7B97(CSS Grid \xA77.2.3.1):\u4E0A\u9650\u5C31\u662F\u53CC\u5217\u95E8\u69DB,\r\n   2\xD7max + gap \u5FC5\u987B\u88C5\u5F97\u4E0B\u5185\u5BB9\u533A\u30022026-12-12 \u7528\u6237\u8981\u6C42\u300C\u9ED8\u8BA4\u5BBD\u5EA6\u53CC\u5217\u300D:\u65E7\u7684\r\n   max 480px \u9700\u8981 972px \u5185\u5BB9\u533A\u624D\u6392\u4E24\u5217,\u7EA6 992px \u7A97\u53E3(\u5185\u5BB9\u533A 952px)\u53EA\u5269\u5355\u5217,\r\n   \u5361\u7247\u8FD8\u88AB\u6491\u5230 480px \u5C45\u4E2D \u2014\u2014 \u8FD9\u5C31\u662F\u300C\u6A21\u578B\u5217\u8868\u53EA\u663E\u793A\u4E00\u5217\u300D\u7684\u6839\u56E0\u3002\r\n   \u73B0\u6536\u5230 max 440px(2\xD7440 + 12 = 892):\u5185\u5BB9\u533A \u2265892px(\u7A97\u53E3\u7EA6 932px \u8D77)\u5373\u53CC\u5217,\r\n   992px \u7A97\u53E3\u7A33\u7A33\u4E24\u5217;1400px \u5185\u5BB9\u533A\u653E 3 \u5217(3\xD7440 + 24 = 1344),\u4E0E\u65E7 1920 \u4E09\u5217\r\n   \u89C2\u611F\u4E00\u81F4\u3002min 300px \u4FDD\u8BC1\u66F4\u7A84\u7A97\u53E3\u4F18\u96C5\u964D\u4E3A\u5355\u5217,\u800C\u4E0D\u662F\u628A\u5185\u5BB9\u6324\u574F\u3002\r\n   \u26A0\uFE0F \u957F\u6A21\u578B\u540D(hyperai/deepseek-v4.1-flash-fastest)\u4ECD\u9760 .depCode \u7701\u7565\u53F7\u622A\u65AD,\u4E0D\u6362\u884C\u3002*/\r\n.asone-panel .dep-grid {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fill, minmax(300px, 440px));\r\n  justify-content: center;\r\n  gap: 12px;\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  width: min(1400px, 100%);\r\n  margin-inline: auto;\r\n}\r\n\r\n.asone-panel .depCard {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 10px;\r\n  padding: 10px 12px;\r\n  background: var(--surface);\r\n}\r\n\r\n.asone-panel .depCardHead {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 10px;\r\n  flex-wrap: wrap;\r\n  min-width: 0;\r\n}\r\n\r\n.asone-panel .depProvider {\r\n  flex: none;\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  color: var(--text);\r\n  border: 1px solid var(--border);\r\n  border-radius: 999px;\r\n  padding: 1px 8px;\r\n  background: var(--bg-deep);\r\n  white-space: nowrap;\r\n}\r\n\r\n.asone-panel .depCardBody {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 8px;\r\n  min-width: 0;\r\n}\r\n\r\n/* \u90E8\u7F72\u5361(\u65E0 hover \u9AD8\u4EAE:\u5361\u7247\u672C\u8EAB\u5DF2\u662F\u72EC\u7ACB\u5757,\u4E0D\u518D\u6A21\u4EFF\u884C) */\r\n.asone-panel .depCard:hover {\r\n  background: var(--surface);\r\n}\r\n\r\n.asone-panel .depCode {\r\n  background: none;\r\n  padding: 0;\r\n  border: 0;\r\n  border-radius: 0;\r\n  font-family: var(--mono);\r\n  font-size: 12.5px;\r\n  color: var(--text);\r\n  white-space: nowrap;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  max-width: 100%;\r\n}\r\n\r\n.asone-panel .depChips {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  flex-wrap: wrap;\r\n  min-width: 0;\r\n}\r\n\r\n.asone-panel .depChipEdit {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 4px;\r\n  background: var(--chip-bg);\r\n  border-radius: 9px;\r\n  padding: 1px 6px 1px 8px;\r\n  line-height: 16px;\r\n  /* \u53CC\u5217\u540E\u5361\u7247\u6700\u7A84 300px:\u5141\u8BB8\u6536\u7F29,\u907F\u514D\u4E0B\u62C9\u628A\u5361\u7247\u9876\u5BBD\u6491\u51FA\u7F51\u683C\u5217\u3002 */\r\n  min-width: 0;\r\n  max-width: 100%;\r\n}\r\n\r\n.asone-panel .chipLabel {\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n}\r\n\r\n.asone-panel .chipNum {\r\n  width: 42px;\r\n  background: var(--bg-deep);\r\n  border: 1px solid var(--border);\r\n  border-radius: 4px;\r\n  color: var(--text);\r\n  font-size: 12px;\r\n  font-variant-numeric: tabular-nums;\r\n  padding: 1px 4px;\r\n  text-align: center;\r\n}\r\n.asone-panel .chipNum:disabled {\r\n  opacity: 0.5;\r\n}\r\n.asone-panel .chipNum::-webkit-outer-spin-button,\r\n.asone-panel .chipNum::-webkit-inner-spin-button {\r\n  -webkit-appearance: none;\r\n  margin: 0;\r\n}\r\n\r\n/* \u601D\u8003\u5F3A\u5EA6\u9009\u62E9\u5668(\u6A21\u578B\u603B\u89C8\u5361\u7247\u5185\u7684\u4E0B\u62C9) */\r\n.asone-panel .chipSelect {\r\n  background: var(--bg-deep);\r\n  border: 1px solid var(--border);\r\n  border-radius: 4px;\r\n  color: var(--text);\r\n  font-size: 12px;\r\n  padding: 1px 4px;\r\n  /* \u95ED\u5408\u6001\u663E\u793A\u7684\u662F**\u6570\u636E\u5E93\u539F\u59CB\u6587\u672C**(\u5982 ["low","medium","high","max"]),\r\n     \u6BD4\u539F\u6765\u7684\u679A\u4E3E\u6807\u7B7E\u957F\u5F97\u591A,\u5BBD\u5EA6\u653E\u5BBD;\u8D85\u957F\u65F6\u7701\u7565\u53F7\u622A\u65AD,\u5168\u6587\u5728 title \u91CC\u3002\r\n     \u26A0\uFE0F \u518D\u5BBD\u4E5F\u4E0D\u8BB8\u8D85\u8FC7\u5361\u7247\u5185\u5BBD:\u53CC\u5217\u540E\u5361\u7247\u53EA\u6709 440px,\u5199\u6B7B 320px \u4F1A\u628A\u5361\u7247\u9876\u51FA\u53BB\u3002 */\r\n  max-width: min(320px, 100%);\r\n  min-width: 0;\r\n  text-overflow: ellipsis;\r\n}\r\n.asone-panel .chipSelect:disabled {\r\n  opacity: 0.5;\r\n}\r\n\r\n.asone-panel .depCheck {\r\n  margin-left: auto;\r\n  flex: none;\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  font-size: 12px;\r\n  color: var(--text);\r\n  cursor: pointer;\r\n  white-space: nowrap;\r\n}\r\n\r\n.asone-panel .checkInput {\r\n  width: 15px;\r\n  height: 15px;\r\n  accent-color: var(--ok);\r\n}\r\n.asone-panel .checkInput:disabled {\r\n  opacity: 0.4;\r\n}\r\n\r\n/* \u6A21\u578B\u603B\u89C8 2026-10-25(m14379)\u5DF2\u628A\u6279\u91CF\u6309\u94AE\u632A\u5230\u9876\u90E8\u5DE5\u5177\u6761(m14922 \u8D77\u79FB\u9664\u6309\u94AE),\r\n   \u4E0D\u518D\u7528 .section .headActions \u7AD6\u6392\u5F62\u6001\u3002*/\r\n\r\n/* \u2500\u2500 \u6E20\u9053\u5408\u5E76\u9875(2026-11-07 \u5B9A\u6848:\u6298\u53E0\u5361 + \u5E38\u663E\u4F59\u989D\u5361\u5934)\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n.asone-panel .channels-page { display: flex; flex-direction: column; gap: 12px; }\r\n\r\n.asone-panel .channels-checkin {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 10px;\r\n  flex-wrap: wrap;\r\n  padding: 10px 14px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 12px;\r\n  background: var(--surface);\r\n}\r\n.asone-panel .channels-checkin-chips { display: flex; gap: 8px; flex-wrap: wrap; }\r\n/* \u53F3\u4E0A\u89D2\u4E24\u4E2A\u52A8\u4F5C:\u5168\u90E8\u5237\u65B0(\u53EA\u5237\u79EF\u5206)/ \u5168\u90E8\u7B7E\u5230(\u663E\u5F0F\u52A8\u4F5C)\u2014\u2014 \u5E38\u663E */\r\n.asone-panel .channels-checkin-actions { display: flex; gap: 8px; margin-left: auto; }\r\n.asone-panel .chx-chip {\r\n  font-size: 12px;\r\n  padding: 3px 9px;\r\n  border-radius: 999px;\r\n  border: 1px solid var(--border);\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .chx-chip.is-ok { color: var(--ok, #1a7f37); border-color: var(--ok, #1a7f37); }\r\n.asone-panel .chx-chip.is-warn { color: #b35900; border-color: #b35900; }\r\n.asone-panel .chx-note { margin: 0; font-size: 12px; color: var(--text-soft); word-break: break-all; }\r\n\r\n.asone-panel .chx-card {\r\n  border: 1px solid var(--border);\r\n  border-radius: 12px;\r\n  background: var(--surface);\r\n  overflow: hidden;\r\n}\r\n.asone-panel .chx-head {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 12px;\r\n  padding: 12px 16px;\r\n  flex-wrap: wrap;\r\n}\r\n.asone-panel .chx-toggle {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  background: none;\r\n  border: none;\r\n  cursor: pointer;\r\n  padding: 0;\r\n  color: var(--text);\r\n  font-size: 14px;\r\n  font-weight: 600;\r\n}\r\n.asone-panel .chx-caret {\r\n  width: 0;\r\n  height: 0;\r\n  border-left: 6px solid var(--text-soft);\r\n  border-top: 4px solid transparent;\r\n  border-bottom: 4px solid transparent;\r\n  transition: transform 0.12s ease;\r\n}\r\n.asone-panel .chx-caret.open { transform: rotate(90deg); }\r\n.asone-panel .chx-balance { display: inline-flex; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--text-soft); }\r\n.asone-panel .chx-acct b { color: var(--text); font-weight: 600; margin-right: 4px; }\r\n.asone-panel .chx-acct .chx-none { color: var(--text-soft); font-style: italic; }\r\n/* 2026-12-16:\u63A2\u6D4B\u5931\u8D25\u65F6\u5361\u5934\u663E\u793A\u300C\u767B\u5F55\u5931\u6548/\u8D85\u65F6\u300D\u800C\u4E0D\u662F\u300C\u672A\u91C7\u96C6\u300D\u2014\u2014 \u8B66\u793A\u8272\uFF0C\r\n   \u4E0E\u300C\u672A\u91C7\u96C6\u300D\uFF08\u7070\u659C\u4F53\uFF09\u533A\u5206\u5F00\uFF1A\u524D\u8005\u662F\u300C\u8BE5\u53BB\u91CD\u767B\u300D\uFF0C\u540E\u8005\u662F\u300C\u8FD8\u6CA1\u62C9\u8FC7\u300D\u3002 */\r\n.asone-panel .chx-acct .chx-error { color: var(--warn); font-weight: 500; }\r\n.asone-panel .chx-expiry { font-style: normal; margin-left: 6px; opacity: 0.8; }\r\n.asone-panel .chx-balance.none, .asone-panel .chx-hint { opacity: 0.7; }\r\n/* 2026-11-15 \u7528\u6237\u5B9A\u6848:\u6E20\u9053\u5361\u7684\u98CE\u63A7\u5FBD\u7AE0/\u8BF4\u660E\u5DF2\u79FB\u9664(\u6837\u5F0F\u4E00\u5E76\u5220\u6389,\u514D\u5F97\u7559\u4E0B\u6B7B\u89C4\u5219)\u3002 */\r\n.asone-panel .chx-body {\r\n  padding: 4px 16px 16px;\r\n  border-top: 1px solid var(--border);\r\n}\r\n/* \u5185\u5D4C\u9875\u81EA\u5E26 gap \u5E03\u5C40,\u6298\u53E0\u4F53\u91CC\u8865\u4E00\u70B9\u4E0A\u8FB9\u8DDD\u5373\u53EF */\r\n.asone-panel .chx-body .chan-page { padding-top: 12px; }\r\n\r\n/* \u2500\u2500 \u6E20\u9053\u9875\u4E09\u6BB5\u5F0F\u9AA8\u67B6(\u5168\u5C40 .chan-* \u6BB5) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n.asone-panel .chan-page { display: flex; flex-direction: column; gap: 16px; }\r\n\r\n.asone-panel .chan-card {\r\n  border: 1px solid var(--border);\r\n  border-radius: 12px;\r\n  padding: 16px;\r\n  background: var(--surface);\r\n}\r\n\r\n.asone-panel .chan-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 0 10px; }\r\n.asone-panel .chan-head h3 { margin: 0; font-size: 14px; color: var(--text); }\r\n\r\n/* `.chan-tag` \u5DF2\u968F\u7528\u6237 2026-10-31 \u5B9A\u6848\u5220\u9664(\u300C\u7EDF\u4E00\u5220\u9664\u300E\u6A21\u578B\u76EE\u5F55\u300F\u65C1\u7684\u5FBD\u7AE0\r\n * \u5982\u300E\u4E0A\u6E38 API \xB7 3 \u4E2A\u300F\u300E\u5DF2\u52FE\u9009 4 / 11\u300F\u300D)\u2014\u2014 \u56DB\u4E2A\u6E20\u9053\u9875\u7684\u6A21\u578B\u76EE\u5F55\u6807\u9898\u884C\u53EA\u5269 h3\u3002 */\r\n\r\n.asone-panel .chan-hint { color: var(--text-soft); font-size: 12px; line-height: 1.6; margin: 6px 0 0; }\r\n.asone-panel .chan-empty { color: var(--text-soft); font-size: 13px; }\r\n\r\n/* \u8BBE\u7F6E\u9879\u7684 help \u8BF4\u660E(2026-12-15\u300C\u6240\u6709\u7B56\u7565\u53EF\u89C1\u5316\u300D)\u2014\u2014\r\n * \u76F4\u63A5\u663E\u793A\u5728\u63A7\u4EF6\u4E0B\u65B9(\u4E0D\u53EA\u9760 hover):\u7528\u6237\u8981\u300C\u770B\u5F97\u89C1\u300D\u7684\u7B56\u7565\u8BED\u4E49\u3002\r\n * \u6302\u5728 .kv-grid .v \u91CC(\u4E0E\u63A7\u4EF6\u540C\u4E00\u683C),\u5BBD\u5EA6\u8DDF\u7740\u63A7\u4EF6\u5217\u8D70\u3002 */\r\n.asone-panel .field-help {\r\n  display: block;\r\n  margin-top: 4px;\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n  line-height: 1.55;\r\n}\r\n\r\n.asone-panel .chan-banner { margin: 0 0 8px; padding: 7px 10px; border-radius: 6px; font-size: 12px; }\r\n.asone-panel .chan-banner.err { color: var(--bad); border: 1px solid color-mix(in srgb, var(--bad) 45%, transparent); background: var(--surface-bad); }\r\n.asone-panel .chan-banner.warn { color: var(--warn); border: 1px solid color-mix(in srgb, var(--warn) 45%, transparent); background: var(--surface-warn); }\r\n.asone-panel .chan-banner.ok { color: var(--ok); border: 1px solid color-mix(in srgb, var(--ok) 45%, transparent); background: var(--surface-ok); }\r\n\r\n.asone-panel .chan-badge {\r\n  font-size: 11px;\r\n  padding: 2px 8px;\r\n  border-radius: 999px;\r\n  background: var(--surface-deep);\r\n  color: var(--text);\r\n}\r\n.asone-panel .chan-badge.ok { background: var(--surface-ok); color: var(--ok); }\r\n.asone-panel .chan-badge.bad { background: var(--surface-bad); color: var(--bad); }\r\n.asone-panel .chan-badge.off { background: var(--surface-warn); color: var(--warn); }\r\n\r\n.asone-panel .chan-sub { color: var(--text-soft); font-size: 12px; }\r\n\r\n/* \u6E20\u9053\u9875\u9876\u90E8\u52A8\u4F5C\u884C:ModelsPage \u5B50\u6807\u9898\u884C action \u672A\u63A5\u7EBF,\u58F3\u672A\u4F20,\u9875\u9762\u5185\u6E32\u67D3   \u4E0E\u5B50\u6807\u9898\u884C\u53F3\u7AEF\u52A8\u4F5C\u533A(act-note / act-btn)\u540C\u6B3E\u7684\u5237\u65B0\u6761 */\r\n.asone-panel .chan-action { display: flex; align-items: center; gap: 10px; justify-content: flex-end; margin-bottom: 2px; }\r\n\r\n/* \u8D26\u53F7\u5361\u5934(ProviderCard / SenseNovaPanel \u5171\u7528) */\r\n.asone-panel .acct-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }\r\n.asone-panel .acct-head h3 { margin: 0; font-size: 16px; color: var(--text); }\r\n.asone-panel .who { display: flex; align-items: center; gap: 8px; }\r\n.asone-panel .who h3 { margin: 0; font-size: 16px; color: var(--text); }\r\n.asone-panel .badges { display: flex; gap: 6px; flex-wrap: wrap; }\r\n.asone-panel .acct-side { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }\r\n.asone-panel .acct-side b { font-size: 13px; color: var(--text); font-variant-numeric: tabular-nums; }\r\n.asone-panel .acct-cta { margin-top: 10px; }\r\n.asone-panel .warn-line { color: var(--warn); }\r\n\r\n/* \u8D26\u53F7\u72B6\u6001\u5706\u70B9(\u4EC5\u6E20\u9053\u9875\u4F5C\u7528\u57DF\u5185;\u4E0D\u52A8 ModelTable \u89C6\u89C9\u5217\u7684\u6587\u672C .dot) */\r\n.asone-panel .chan-page .dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; flex: none; }\r\n.asone-panel .chan-page .dot.ok { background: var(--ok); }\r\n.asone-panel .chan-page .dot.bad { background: var(--bad); }\r\n.asone-panel .chan-page .dot.off { background: var(--dim); }\r\n\r\n/* \u2500\u2500 \u7EDF\u4E00\u8D26\u53F7\u72B6\u6001\u884C(Trae / WorkBuddy / SenseNova \u7B49\u5904\u5171\u7528) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n   \u7248\u5F0F\u7531\u7528\u6237 2026-10-30 \u5B9A\u6848:\u4E00\u4E2A\u8D26\u53F7\u4E00\u4E2A\u6846(\u591A\u8D26\u53F7\u5C31\u591A\u4E2A\u6846,\u4E0D\u5408\u5E76),\r\n   \u6846\u5185\u5DE6\u300C\u7528\u6237\u540D\u300D\u3001\u53F3\u300C\u5269\u4F59\u79EF\u5206/\u5230\u671F\u300D;   \u5237\u65B0\u6309\u94AE 2026-10-30 \u7B2C\u4E8C\u8F6E\u4E0A\u79FB\u5230**\u5B50\u6807\u9898\u884C\u53F3\u7AEF**(\u89C1 ModelsPage.tsx),\r\n   \u8D26\u53F7\u5E26\u91CC\u53EA\u5269\u8D26\u53F7\u6846,\u6240\u4EE5\u4E0D\u518D\u9700\u8981 `.acct-band` \u7684\u53F3\u4FA7\u680F\u3002   SenseNova \u4E00\u4E2A\u8D26\u53F7\u8981\u6446\u4E24\u4E09\u4E2A\u6C60\u5FBD\u7AE0\u653E\u4E0D\u4E0B\u5C31\u6362\u884C \u2014\u2014\u5B81\u53EF\u8BA9\u6846\u53D8\u9AD8,\r\n   \u4E5F\u4E0D\u80FD\u628A\u5FBD\u7AE0\u538B\u51FA\u6846\u5916(\u90A3\u6837\u6570\u5B57\u4F1A\u88AB\u88C1\u6389,\u7B49\u4E8E\u6CA1\u663E\u793A)\u3002*/\r\n.asone-panel .acct-cards {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 12px;\r\n}\r\n.asone-panel .acct-card { padding: 14px 16px; }\r\n.asone-panel .acct-row {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 8px 12px;\r\n  flex-wrap: wrap;\r\n}\r\n.asone-panel .acct-row-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }\r\n.asone-panel .acct-name {\r\n  font-size: 15px;\r\n  /* \u7528\u6237\u540D\u52A0\u7C97(\u7528\u6237 2026-10-30 \u5B9A\u6848):\u4E00\u884C\u91CC\u6700\u8BE5\u5148\u88AB\u8BA4\u51FA\u6765\u7684\u662F\u300C\u8FD9\u662F\u8C01\u7684\u8D26\u53F7\u300D,\r\n     \u53F3\u4FA7\u90A3\u51E0\u4E2A\u5FBD\u7AE0\u6570\u5B57\u53CD\u800C\u662F\u7B2C\u4E8C\u773C\u4FE1\u606F\u3002*/\r\n  font-weight: 700;\r\n  color: var(--text);\r\n  white-space: nowrap;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n}\r\n.asone-panel .acct-row-right { display: flex; align-items: center; gap: 8px; flex: none; }\r\n.asone-panel .acct-row-right .chan-badge b { font-variant-numeric: tabular-nums; font-weight: 600; }\r\n/* 2026-11-08 SenseNova \u4E00\u884C\u6587\u672C\u89C4\u683C:\u5FBD\u7AE0\u4E4B\u95F4\u7684\u300C\u91CD\u7F6E 12:45\u300D\u662F\u7EAF\u6587\u672C,\r\n   \u4E0D\u5957\u5FBD\u7AE0\u5E95\u8272;nowrap \u4FDD\u8BC1\u300C\u91CD\u7F6E + \u65F6\u95F4\u300D\u4E0D\u4F1A\u88AB\u62C6\u6210\u4E24\u884C\u3002 */\r\n.asone-panel .acct-inline { white-space: nowrap; }\r\n\r\n/* \u6A21\u578B\u8868\u7684\u53EA\u8BFB\u5217(\u672A\u767B\u8BB0\u884C\u4E0D\u6446\u8F93\u5165\u6846) */\r\n.asone-panel .plain-cell { color: var(--text); font-size: 12px; font-variant-numeric: tabular-nums; }\r\n\r\n/* \u6E20\u9053\u9875\u4E3B\u6309\u94AE(ProviderCard \u540C\u6B3E;\u4E0D\u6539\u52A8\u65E2\u6709.btn) */\r\n.asone-panel .chan-page .btn.primary { background: var(--dsw-alias-button-info-hover, #24425f); }\r\n.asone-panel .chan-page .btn.primary:hover:not(:disabled) { background: var(--dsw-alias-button-info-hover, #24425f); }\r\n\r\n/* \u901A\u7528\u7F51\u683C\u8868(\u51ED\u636E / \u989D\u5EA6 / \u8D26\u53F7\u7BA1\u7406 / \u8FDE\u901A\u6027\u5171\u7528) */\r\n.asone-panel .grid { width: 100%; border-collapse: collapse; margin: 8px 0; }\r\n.asone-panel .grid th, .asone-panel .grid td { border-bottom: 1px solid var(--border); padding: 7px 6px; font-size: 13px; text-align: left; }\r\n.asone-panel .grid th { background: var(--surface-deep); color: var(--text); font-weight: 600; }\r\n.asone-panel .grid th.num, .asone-panel .grid td.num { text-align: right; font-variant-numeric: tabular-nums; }\r\n.asone-panel .grid td.sub { color: var(--text-soft); }\r\n.asone-panel .th-note { margin-left: 6px; color: var(--text-soft); font-weight: 400; }\r\n\r\n/* SenseNova \u8D26\u53F7\u5361 + \u79EF\u5206\u6C60(\u901A\u7528\u6C60\u7D2B / \u4E13\u5C5E\u6C60\u6A59)\r\n   \u26A0\uFE0F 2026-10-23:\u4FDD\u6301\u5361\u5BBD 420px \u8D70\u7528\u6237\u8981\u6C42\u4E0D\u538B\u7A84\u5361\u7247\u5BFC\u81F4\u6837\u5F0F\u9519\u4E71\u3002   **\u5F39\u6027\u5E03\u5C40**:`repeat(auto-fill, minmax(420px, 1fr))` \u672C\u8EAB\u5C31\u4F1A\u5728\u9875\u9762\u5BBD\u5EA6   \u8DB3\u591F\u65F6\u653E 3 \u5F20\u5355\u884C\u3001\u5BBD\u5EA6\u4E0D\u8DB3\u65F6\u81EA\u52A8\u6362\u884C \u2014\u2014\u52A0\u5BBD .content \u53EA\u662F\u8BA9\u300C\u8DB3\u591F\u300D   \u7684\u95E8\u69DB\u5728\u9ED8\u8BA4\u7A97\u53E3\u4E0B\u5C31\u8FBE\u5230(3\xD7420 + 2\xD716 = 1292px \u2248 \u5185\u5BB9\u533A)\u3002*/\r\n.asone-panel .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 16px; }\r\n\r\n.asone-panel .pools {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));\r\n  gap: 12px;\r\n  margin: 12px 0 0;\r\n}\r\n.asone-panel .pool {\r\n  position: relative;\r\n  overflow: hidden;\r\n  display: flex;\r\n  flex-direction: column;\r\n  border: 1px solid var(--border);\r\n  border-radius: 10px;\r\n  padding: 12px 12px 10px;\r\n  background: var(--surface-deep);\r\n}\r\n.asone-panel .pool-accent { position: absolute; inset: 0 0 auto 0; height: 2px; }\r\n.asone-panel .pool.general .pool-accent { background: var(--pool-grad-general); }\r\n.asone-panel .pool.special .pool-accent { background: var(--pool-grad-special); }\r\n.asone-panel .pool-head { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }\r\n.asone-panel .pool-head strong { color: var(--text); font-size: 12px; }\r\n.asone-panel .pdot { width: 7px; height: 7px; border-radius: 50%; flex: none; }\r\n.asone-panel .pool.general .pdot { background: var(--pool-general-soft); box-shadow: 0 0 0 2px var(--dsw-alias-bg-layer-1, #141b26); }\r\n.asone-panel .pool.special .pdot { background: var(--pool-special-soft); box-shadow: 0 0 0 2px var(--dsw-alias-bg-layer-1, #141b26); }\r\n.asone-panel .row { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; font-size: 11px; color: var(--dim); margin: 8px 0 4px; }\r\n.asone-panel .row-label { flex: none; }\r\n.asone-panel .row-val { display: inline-flex; align-items: baseline; gap: 6px; min-width: 0; }\r\n.asone-panel .row-val b { font-size: 15px; color: var(--text); font-variant-numeric: tabular-nums; font-weight: 600; }\r\n.asone-panel .row-val .pct { color: var(--dim); font-size: 11px; font-variant-numeric: tabular-nums; }\r\n.asone-panel .row.split { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--border); }\r\n.asone-panel .bar { height: 5px; background: var(--surface-deep); border-radius: 999px; overflow: hidden; }\r\n.asone-panel .bar-fill { height: 100%; border-radius: 999px; transition: width 0.3s ease; }\r\n.asone-panel .pool.general .bar-fill { background: var(--pool-grad-general); }\r\n.asone-panel .pool.special .bar-fill { background: var(--pool-grad-special); }\r\n.asone-panel .pool.cooling .bar-fill { background: var(--dim); }\r\n.asone-panel .grant, .asone-panel .reset-row {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 7px;\r\n  min-height: 30px;\r\n  box-sizing: border-box;\r\n  margin-top: auto;\r\n  padding: 0 2px;\r\n  border-radius: 8px;\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .grant b { color: var(--text); font-size: 13px; font-variant-numeric: tabular-nums; }\r\n.asone-panel .g-label { flex: 1 1 auto; }\r\n.asone-panel .reset-row { justify-content: space-between; padding: 0 2px; }\r\n.asone-panel .r-label { flex: none; }\r\n.asone-panel .r-val { color: var(--text); font-variant-numeric: tabular-nums; white-space: nowrap; }\r\n\r\n/* \u9875\u811A\u8BF4\u660E */\r\n.asone-panel .foot { margin-top: 0; }\r\n\r\n/* ===========================================================================\r\n   \u903B\u8F91\u6A21\u578B\u5B50\u9875(LogicalModelsPage)\u7684scoped\r\n   \u6837\u5F0F \u2014\u2014\u4E0A\u65B9 .rows/.rowCard/.rowBtn/.addButton/.editor \u7B49\u901A\u7528\u5757\u7531\u4F9B\u5E94\u5546\u9875\u7B49   \u5171\u7528,\u4E0D\u80FD\u6539\u8FD9\u91CC\u5BF9 .lm-section \u4F5C\u7528\u57DF\u5185\u7684\u5DEE\u5F02\u505A\u540C\u503C\u8986\u76D6\u3002   =========================================================================== */\r\n\r\n/* ul.rows:gap 8px(\u901A\u7528\u5757\u662F\u4F9B\u5E94\u5546\u9875\u7684 10px) */\r\n.asone-panel .lm-section .rows {\r\n  gap: 8px;\r\n}\r\n\r\n/* li.rowCard:\u8FB9\u6846 var(--border) / \u5E95\u8272 var(--surface) / gap 12px */\r\n.asone-panel .lm-section .rowCard {\r\n  border-color: var(--border);\r\n  background: var(--surface);\r\n  gap: 12px;\r\n}\r\n\r\n/* rowHead \u95F4\u8DDD 10px */\r\n.asone-panel .lm-section .rowHead {\r\n  gap: 10px;\r\n}\r\n\r\n/* rowName \u884C\u9AD8 22px */\r\n.asone-panel .lm-section .rowName {\r\n  line-height: 22px;\r\n}\r\n\r\n/* rowActions \u95F4\u8DDD 4px */\r\n.asone-panel .lm-section .rowActions {\r\n  gap: 4px;\r\n}\r\n\r\n/* rowBtn:\u5706\u89D2 4px / \u5185\u8DDD 0 10px / \u8FB9\u6846 var(--border) / \u5B57\u8272 var(--text-soft);hover \u5E95\u8272 var(--dsw-alias-interactive-bg-hover, #1f2732) */\r\n.asone-panel .lm-section .rowBtn {\r\n  border-radius: 4px;\r\n  padding: 0 10px;\r\n  border-color: var(--border);\r\n  color: var(--text);\r\n  line-height: 18px;\r\n}\r\n.asone-panel .lm-section .rowBtn:hover:not(:disabled) {\r\n  background: var(--surface-hover);\r\n}\r\n\r\n/* addButton:\u865A\u7EBF\u8FB9 var(--border) / \u5E95\u8272 var(--surface) / margin-top 8px(\u4E0E .rows \u884C\u8DDD\u4E00\u81F4) */\r\n.asone-panel .lm-section .addButton {\r\n  border-color: var(--border);\r\n  background: var(--surface);\r\n  margin-top: 8px;\r\n  line-height: 22px;\r\n}\r\n\r\n/* \u2500\u2500 \u7F16\u8F91\u5668(LogicalModelEditor.vue scoped \u540C\u503C) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500 */\r\n\r\n/* \u7F16\u8F91\u5668\u5168\u90E8.input \u5E95\u8272 var(--bg-deep) / \u8FB9\u6846 var(--border) / \u5B57\u8272 var(--text-soft) /\r\n   \u5B57\u53F7 14px / \u884C\u9AD8 22px / \u805A\u7126\u8FB9\u6846 var(--accent)(\u901A\u7528 .input \u662F\u9875\u9762\u5168\u5C40 13px \u53D8\u91CF\u7248 */\r\n.asone-panel .lm-section .editor .input {\r\n  width: 100%;\r\n  height: 32px;\r\n  padding: 0 10px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  background: var(--bg-deep);\r\n  color: var(--text);\r\n  font: inherit;\r\n  font-size: 14px;\r\n  line-height: 22px;\r\n}\r\n.asone-panel .lm-section .editor .input::placeholder {\r\n  color: var(--dim);\r\n}\r\n.asone-panel .lm-section .editor .input:focus {\r\n  border-color: var(--accent);\r\n  outline: none;\r\n}\r\n.asone-panel .lm-section .editor .input.inputBad {\r\n  border-color: var(--bad);\r\n}\r\n.asone-panel .lm-section .editor .input.inputBad:focus {\r\n  border-color: var(--bad);\r\n}\r\n.asone-panel .lm-section .editor .input:disabled {\r\n  opacity: 0.6;\r\n  cursor: default;\r\n}\r\n.asone-panel .lm-section .editor .selectInput {\r\n  cursor: pointer;\r\n}\r\n\r\n/* fieldLabel / fieldNote / fieldWarn / fieldValue:\u8272\u4E0E\u884C\u9AD8 */\r\n.asone-panel .lm-section .editor .fieldLabel {\r\n  color: var(--text);\r\n  font-weight: 500;\r\n  line-height: 18px;\r\n}\r\n.asone-panel .lm-section .editor .fieldValue {\r\n  color: var(--text);\r\n  font-size: 14px;\r\n  line-height: 22px;\r\n}\r\n.asone-panel .lm-section .editor .fieldNote {\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n.asone-panel .lm-section .editor .fieldWarn {\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n.asone-panel .lm-section .editor .fieldWarn b {\r\n  color: var(--text);\r\n  font-weight: 500;\r\n}\r\n\r\n/* chainHead:\u6863\u94FE\u5C0F\u8282\u5934 + \u53F3\u4FA7\u62D6\u62FD\u7528\u6CD5\u63D0\u793A(\u540C\u4E00\u884C,\u522B\u628A\u63D0\u793A\u9876\u6210\u7B2C\u4E8C\u884C) */\r\n.asone-panel .chainHead {\r\n  display: flex;\r\n  flex-direction: row;\r\n  align-items: baseline;\r\n  gap: 10px;\r\n}\r\n\r\n.asone-panel .chainHint {\r\n  color: var(--dim);\r\n  font-size: 11px;\r\n  line-height: 18px;\r\n}\r\n\r\n.asone-panel .chainHint.chainHintDanger {\r\n  color: var(--bad);\r\n}\r\n\r\n/* nodeRow \u5185:.input \u7684 width:100% \u4F1A\u8BA9\u884C\u6EA2\u51FA\u5361\u7247,\u5FC5\u987B\u8D62\u8FC7\u5B83(\u540C\u503C) */\r\n.asone-panel .lm-section .editor .nodeRow .nodeProvider {\r\n  width: 150px;\r\n  flex: 0 0 150px;\r\n}\r\n.asone-panel .lm-section .editor .nodeRow .nodeSelect {\r\n  width: auto;\r\n  flex: 1 1 0;\r\n  min-width: 0;\r\n}\r\n\r\n/* addModelButton:\u65B9\u89D2 4px / \u8FB9\u6846 var(--border) / \u5E95\u900F\u660E / hover \u5E95\u8272 var(--dsw-alias-interactive-bg-hover, #1f2732) */\r\n.asone-panel .lm-section .editor .addModelButton {\r\n  border: 1px solid var(--border);\r\n  border-radius: 4px;\r\n  height: 28px;\r\n  padding: 0 10px;\r\n  color: var(--text);\r\n  font: inherit;\r\n  cursor: pointer;\r\n  background: none;\r\n  align-self: flex-start;\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 4px;\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n}\r\n.asone-panel .lm-section .editor .addModelButton:hover:not(:disabled) {\r\n  background: var(--surface-hover);\r\n  border-color: var(--border);\r\n}\r\n.asone-panel .lm-section .editor .addModelButton:disabled {\r\n  opacity: 0.4;\r\n  cursor: default;\r\n}\r\n\r\n/* primaryButton / secondaryButton:36px / \u5706\u89D2 6px / \u5185\u8DDD 0 14px /\r\n   \u5B5714px \u884C\u9AD8 22px;\u4E3B\u6309\u94AE\u5E95\u8272 var(--dsw-alias-button-info-fill, #2f4d6b) hover var(--dsw-alias-button-info-hover, var(--dsw-alias-button-info-hover, #24425f)),\u526F\u6309\u94AE\u900F\u660E\u5EA6 + \u8FB9\u6846 var(--border) */\r\n.asone-panel .lm-section .editor .primaryButton,\r\n.asone-panel .lm-section .editor .secondaryButton {\r\n  box-sizing: border-box;\r\n  height: 36px;\r\n  padding: 0 14px;\r\n  border-radius: 6px;\r\n  font: inherit;\r\n  cursor: pointer;\r\n  display: inline-flex;\r\n  justify-content: center;\r\n  align-items: center;\r\n  gap: 4px;\r\n  font-size: 14px;\r\n  line-height: 22px;\r\n}\r\n.asone-panel .lm-section .editor .primaryButton {\r\n  background: var(--dsw-alias-button-info-fill, #2f4d6b);\r\n  border: none;\r\n  color: var(--text);\r\n}\r\n.asone-panel .lm-section .editor .primaryButton:hover:not(:disabled) {\r\n  background: var(--dsw-alias-button-info-hover, #24425f);\r\n}\r\n.asone-panel .lm-section .editor .secondaryButton {\r\n  border: 1px solid var(--border);\r\n  color: var(--text);\r\n  background: none;\r\n}\r\n.asone-panel .lm-section .editor .secondaryButton:hover:not(:disabled) {\r\n  background: var(--surface-hover);\r\n  border-color: var(--border);\r\n}\r\n.asone-panel .lm-section .editor .primaryButton:disabled,\r\n.asone-panel .lm-section .editor .secondaryButton:disabled {\r\n  opacity: 0.4;\r\n  cursor: default;\r\n}\r\n\r\n/* ===========================================================================\r\n   \u5176\u4ED6\u4F9B\u5E94\u5546\u9875(ProvidersPage):\u9010\u6761\u7167\u642C\u65E2\u6709\u7684   \\3c style scoped>(L1005-1261)\u3002\u7C7B\u540D\u5168\u90E8\u52A0 .pv- \u524D\u7F00\u4EE5\u514D\u4E0E As One \u73B0\u6709\u6837\u5F0F\u51B2\u7A81,\r\n   \u989C\u8272 / \u5C3A\u5BF8 / \u95F4\u8DDD / \u5706\u89D2 / \u8FB9\u6846 / \u5B57\u91CD\u9010\u5B57\u4FDD\u7559(\u6697\u8272\u57FA\u8C03\u4E0E\u73B0\u6709\u9875\u9762\u4E00\u81F4)\u3002   =========================================================================== */\r\n\r\n/* \u5E03\u5C40\u5BF9\u7167 dsh \u7684\u4F9B\u5E94\u5546\u5361\u7247:\u5916\u5C42\u4E00\u884C\u5934 + \u5185\u5D4C\u7070\u9762\u677F(\u5B57\u6BB5 / \u6A21\u578B\u76EE\u5F55) */\r\n.asone-panel .pv-section {\r\n  max-width: 720px;\r\n  color: var(--text-soft);\r\n  flex-direction: column;\r\n  gap: 12px;\r\n  display: flex;\r\n}\r\n.asone-panel .pv-title { color: var(--text); margin: 0; font-size: 16px; font-weight: 500; line-height: 24px; }\r\n.asone-panel .pv-intro { color: var(--text-soft); margin: 0; font-size: 14px; line-height: 22px; }\r\n.asone-panel .pv-err { color: var(--bad); font-size: 12px; line-height: 18px; }\r\n.asone-panel .pv-savedNotice { color: var(--ok); font-size: 12px; line-height: 18px; margin: 0; }\r\n/* As One \u65B0\u589E:API \u5BC6\u94A5\u8F93\u5165\u6846\u4E0B\u9762\u90A3\u884C\u300C\u5BC6\u94A5\u7531\u51ED\u636E\u5C42\u7BA1\u7406\u300D\u8BF4\u660E(\u5951\u7EA6\u65E0\u5199\u5BC6\u94A5\u63A5\u53E3)\u3002*/\r\n.asone-panel .pv-hint { color: var(--text-soft); margin: 0; font-size: 12px; line-height: 18px; }\r\n\r\n/* \u5361\u7247 */\r\n.asone-panel .pv-rows { flex-direction: column; gap: 10px; margin: 12px 0 0; padding: 0; list-style: none; display: flex; }\r\n.asone-panel .pv-rowCard {\r\n  border: 1px solid var(--border);\r\n  background: var(--surface);\r\n  border-radius: 10px;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n  padding: 12px 14px;\r\n  display: flex;\r\n}\r\n.asone-panel .pv-rowHead { align-items: center; gap: 8px; display: flex; }\r\n.asone-panel .pv-rowName { color: var(--text); font-size: 14px; font-weight: 500; line-height: 22px; }\r\n.asone-panel .pv-credentialDot { flex: none; width: 8px; height: 8px; border-radius: 50%; display: inline-block; }\r\n.asone-panel .pv-dotOk { background: var(--ok); }\r\n.asone-panel .pv-dotMissing { background: var(--bad); }\r\n.asone-panel .pv-rowActions { align-items: center; gap: 8px; margin-left: auto; display: inline-flex; }\r\n.asone-panel .pv-cardFooter { justify-content: flex-end; gap: 8px; }\r\n.asone-panel .pv-rowBtn {\r\n  border-radius: 6px;\r\n  height: 28px;\r\n  padding: 0 12px;\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  cursor: pointer;\r\n  border: 1px solid var(--border);\r\n  background: transparent;\r\n  color: var(--text);\r\n}\r\n.asone-panel .pv-rowBtn:hover:not(:disabled) { background: var(--surface-hover); }\r\n.asone-panel .pv-rowBtn.pv-rowBtnDanger { color: var(--bad); }\r\n.asone-panel .pv-rowBtn:disabled { opacity: 0.4; cursor: default; }\r\n\r\n/* \u5185\u5C42\u9762\u677F */\r\n.asone-panel .pv-panel {\r\n  background: var(--surface-deep);\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  padding: 12px;\r\n  flex-direction: column;\r\n  gap: 6px;\r\n  display: flex;\r\n}\r\n.asone-panel .pv-panelTitle { color: var(--text); font-size: 13px; font-weight: 500; line-height: 20px; margin-bottom: 2px; }\r\n.asone-panel .pv-fieldLabel { color: var(--text); font-size: 12px; font-weight: 500; line-height: 18px; margin-top: 4px; }\r\n\r\n/* \u6A21\u578B\u76EE\u5F55 */\r\n.asone-panel .pv-catalogSection { flex-direction: column; gap: 6px; display: flex; }\r\n.asone-panel .pv-catalogTitle { color: var(--text); font-size: 12px; font-weight: 500; line-height: 18px; }\r\n.asone-panel .pv-modelListHead { justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 2px; display: flex; }\r\n.asone-panel .pv-modelCatalogMeta, .asone-panel .pv-modelEmpty { color: var(--text-soft); margin: 0; font-size: 12px; line-height: 18px; }\r\n.asone-panel .pv-headActions { align-items: center; gap: 2px; display: inline-flex; }\r\n.asone-panel .pv-modelList { flex-direction: column; gap: 8px; display: flex; }\r\n.asone-panel .pv-modelEntry {\r\n  border: 1px solid var(--border);\r\n  background: var(--surface);\r\n  border-radius: 8px;\r\n  padding: 8px;\r\n  gap: 6px;\r\n  display: flex;\r\n  flex-direction: column;\r\n}\r\n.asone-panel .pv-modelRow {\r\n  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) auto auto;\r\n  align-items: center;\r\n  gap: 6px;\r\n  display: grid;\r\n}\r\n.asone-panel .pv-modelAdvanced { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 2px 2px 0; display: grid; }\r\n.asone-panel .pv-modelField { flex-direction: column; gap: 4px; min-width: 0; display: flex; }\r\n.asone-panel .pv-modelInputTypes { border: none; grid-column: 1 / -1; min-width: 0; margin: 0; padding: 0; }\r\n.asone-panel .pv-modelInputTypes legend { margin-bottom: 4px; padding: 0; }\r\n.asone-panel .pv-modelInputChoices { flex-wrap: wrap; align-items: center; gap: 16px; min-height: 32px; display: flex; }\r\n.asone-panel .pv-modelFieldLabel { color: var(--text); font-size: 12px; line-height: 18px; }\r\n.asone-panel .pv-modelEmpty { border: 1px dashed var(--border); border-radius: 8px; text-align: center; padding: 12px; }\r\n\r\n/* \u8F93\u5165 */\r\n.asone-panel .pv-input {\r\n  box-sizing: border-box;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  width: 100%;\r\n  height: 32px;\r\n  font: inherit;\r\n  background: var(--bg-deep);\r\n  color: var(--text);\r\n  padding: 0 10px;\r\n  font-size: 14px;\r\n  line-height: 22px;\r\n}\r\n.asone-panel .pv-input::placeholder { color: var(--dim); }\r\n.asone-panel .pv-input:focus { border-color: var(--accent); outline: none; }\r\n.asone-panel .pv-input:disabled { opacity: 0.6; cursor: default; }\r\n.asone-panel .pv-selectInput { cursor: pointer; max-width: 280px; }\r\n\r\n/* \u6309\u94AE */\r\n.asone-panel .pv-primaryButton, .asone-panel .pv-secondaryButton {\r\n  box-sizing: border-box;\r\n  border-radius: 6px;\r\n  height: 36px;\r\n  font: inherit;\r\n  cursor: pointer;\r\n  border: none;\r\n  justify-content: center;\r\n  align-items: center;\r\n  gap: 4px;\r\n  padding: 0 14px;\r\n  font-size: 14px;\r\n  line-height: 22px;\r\n  display: inline-flex;\r\n}\r\n.asone-panel .pv-primaryButton { background: var(--dsw-alias-button-info-fill, #2f4d6b); color: var(--on-accent); }\r\n.asone-panel .pv-primaryButton:hover:not(:disabled) { background: var(--dsw-alias-button-info-hover, #24425f); }\r\n.asone-panel .pv-secondaryButton { border: 1px solid var(--border); color: var(--text); background: none; }\r\n.asone-panel .pv-secondaryButton:hover:not(:disabled) { background: var(--surface-hover); }\r\n.asone-panel .pv-primaryButton:disabled, .asone-panel .pv-secondaryButton:disabled { opacity: 0.4; cursor: default; }\r\n\r\n/* \u300C\u6DFB\u52A0\u300D\u6309\u94AE = \u4E00\u6574\u5757\u865A\u7EBF\u5361\u7247(\u4E0E LogicalModels.vue \u540C\u4E00\u5957\u6837\u5F0F,\u5BF9\u7167 dsh \u7684\u6DFB\u52A0\u5361):\r\n   \u9AD8\u5EA6 54px / \u5706\u89D2 10px / \u5E95\u8272\u4E0E.pv-rowCard \u4E00\u81F4\u2192\u4E0E\u4E0A\u9762\u7684\u5361\u7247\u4E00\u6837\u5927\u3002*/\r\n.asone-panel .pv-addButton {\r\n  box-sizing: border-box;\r\n  flex: none;\r\n  width: 100%;\r\n  border: 1px dashed var(--border);\r\n  border-radius: 10px;\r\n  background: var(--surface);\r\n  height: 54px;\r\n  margin-top: 10px; /* \u4E0E .pv-rows \u7684\u884C\u8DDD\u4E00\u81F4*/\r\n  color: var(--text);\r\n  font: inherit;\r\n  cursor: pointer;\r\n  justify-content: center;\r\n  align-items: center;\r\n  gap: 6px;\r\n  padding: 0 14px;\r\n  font-size: 14px;\r\n  line-height: 22px;\r\n  display: flex;\r\n}\r\n.asone-panel .pv-addButton:hover:not(:disabled) { background: var(--surface-hover); border-color: var(--border); }\r\n.asone-panel .pv-addButton:disabled { opacity: 0.4; cursor: default; }\r\n.asone-panel .pv-linkButton {\r\n  border-radius: 4px;\r\n  height: 28px;\r\n  color: var(--text);\r\n  cursor: pointer;\r\n  background: none;\r\n  border: none;\r\n  align-items: center;\r\n  padding: 0 8px;\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  display: inline-flex;\r\n}\r\n.asone-panel .pv-linkButton:hover:not(:disabled) { background: var(--surface-hover); color: var(--text); }\r\n.asone-panel .pv-linkButton:disabled { opacity: 0.4; cursor: default; }\r\n.asone-panel .pv-addModelButton {\r\n  box-sizing: border-box;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  height: 30px;\r\n  color: var(--text);\r\n  font: inherit;\r\n  cursor: pointer;\r\n  background: none;\r\n  align-self: flex-start;\r\n  align-items: center;\r\n  gap: 4px;\r\n  padding: 0 10px;\r\n  font-size: 12px;\r\n  line-height: 18px;\r\n  display: inline-flex;\r\n}\r\n.asone-panel .pv-addModelButton:hover:not(:disabled) { background: var(--surface-hover); }\r\n.asone-panel .pv-addModelButton:disabled { opacity: 0.4; cursor: default; }\r\n\r\n.asone-panel .pv-iconButton {\r\n  background: none;\r\n  border: none;\r\n  color: var(--dim);\r\n  cursor: pointer;\r\n  padding: 2px 6px;\r\n  font-size: 12px;\r\n  flex-shrink: 0;\r\n  border-radius: 4px;\r\n}\r\n.asone-panel .pv-iconButton:hover:not(:disabled) { background: var(--surface-hover); color: var(--text); }\r\n.asone-panel .pv-iconButton.pv-iconButtonDanger:hover:not(:disabled) { color: var(--bad); }\r\n.asone-panel .pv-choice { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; cursor: pointer; }\r\n/* \u539F\u4E3A\u5168\u5C40 `input[type="checkbox"]`;\u8FD9\u91CC\u6309 .pv- \u4F5C\u7528\u57DF\u6536\u7A84\u5230\u672C\u9875\u4E24\u4E2A\u52FE\u9009\u4F4D\r\n   (\u8F93\u5165\u7C7B\u578B / \u9009\u62E9\u5668\u5019\u9009\u9879),\u907F\u514D\u5F71\u54CD\u5176\u4ED6\u9875\u9762\u3002*/\r\n.asone-panel .pv-choice input[type="checkbox"],\r\n.asone-panel .pv-candidateLabel input[type="checkbox"] { accent-color: var(--accent); }\r\n\r\n/* \u9009\u62E9\u5668\u5F39\u7A97*/\r\n.asone-panel .pv-mask {\r\n  position: fixed;\r\n  inset: 0;\r\n  background: var(--scrim);\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: center;\r\n  z-index: 50;\r\n}\r\n.asone-panel .pv-dialog {\r\n  width: 520px;\r\n  max-width: calc(100vw - 32px);\r\n  max-height: calc(100vh - 64px);\r\n  overflow: auto;\r\n  background: var(--surface);\r\n  border: 1px solid var(--border);\r\n  border-radius: 10px;\r\n  padding: 16px 18px;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n}\r\n.asone-panel .pv-dialogTitle { margin: 0; font-size: 15px; font-weight: 500; color: var(--text-soft); }\r\n.asone-panel .pv-dialogDesc { margin: 0; font-size: 13px; color: var(--text-soft); }\r\n.asone-panel .pv-candidateToolbar { align-items: center; gap: 8px; margin-bottom: 6px; display: flex; }\r\n.asone-panel .pv-candidateSearch { flex: 240px; min-width: 0; }\r\n.asone-panel .pv-candidateList {\r\n  flex-direction: column;\r\n  gap: 2px;\r\n  max-height: 320px;\r\n  margin: 0;\r\n  padding: 0;\r\n  list-style: none;\r\n  display: flex;\r\n  overflow-y: auto;\r\n}\r\n.asone-panel .pv-candidate { border-radius: 6px; }\r\n.asone-panel .pv-candidate:hover { background: var(--surface-hover); }\r\n.asone-panel .pv-candidateLabel { cursor: pointer; align-items: center; gap: 8px; padding: 6px 8px; display: flex; }\r\n.asone-panel .pv-candidateId {\r\n  min-width: 0;\r\n  font-family: ui-monospace, Consolas, monospace;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n  flex: auto;\r\n  font-size: 13px;\r\n  overflow: hidden;\r\n}\r\n.asone-panel .pv-candidateEmpty { color: var(--text-soft); text-align: center; margin: 24px 0; font-size: 13px; line-height: 20px; }\r\n.asone-panel .pv-dialogFooter { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }\r\n\r\n/* ===========================================================================\r\n    \u8BBE\u7F6E\u9875\u8FFD\u52A0\u6837\u5F0F(\u914D\u5957\u8865\u5145;\u53EA\u8FFD\u52A0,\u4E0D\u52A8\u65E2\u6709\u89C4\u5219)\r\n    =========================================================================== */\r\n\r\n/* \u9875\u5934 h1(.ui-page-title) */\r\n.asone-panel .ui-page-title {\r\n  margin: 0 0 4px;\r\n  font-size: 18px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n}\r\n\r\n/* \u63A7\u4EF6(.ui-input / .ui-select) */\r\n.asone-panel .ui-input,\r\n.asone-panel .ui-select {\r\n  width: 100%;\r\n  box-sizing: border-box;\r\n  height: 32px;\r\n  padding: 0 10px;\r\n  font: inherit;\r\n  font-size: 13px;\r\n  color: var(--text);\r\n  background: var(--bg);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n}\r\n.asone-panel .ui-input:focus,\r\n.asone-panel .ui-select:focus {\r\n  outline: none;\r\n  border-color: var(--accent);\r\n}\r\n.asone-panel .ui-input[type="number"] {\r\n  font-variant-numeric: tabular-nums;\r\n}\r\n.asone-panel .ui-select {\r\n  cursor: pointer;\r\n}\r\n.asone-panel .ui-check input[type="checkbox"] {\r\n  accent-color: var(--accent);\r\n  width: auto;\r\n}\r\n\r\n/* \u72EC\u7ACB\u6309\u94AE(\u88F8\u7C7B .ui-btn-ghost / .ui-btn-danger / .ui-btn-primary) */\r\n.asone-panel .ui-btn-ghost {\r\n  appearance: none;\r\n  font: inherit;\r\n  color: var(--text);\r\n  background: none;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  height: 30px;\r\n  padding: 0 12px;\r\n  font-size: 12.5px;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .ui-btn-ghost:hover:not(:disabled) {\r\n  border-color: var(--accent);\r\n  color: var(--text);\r\n}\r\n.asone-panel .ui-btn-ghost:disabled {\r\n  opacity: 0.5;\r\n  cursor: not-allowed;\r\n}\r\n.asone-panel .ui-btn-danger {\r\n  appearance: none;\r\n  font: inherit;\r\n  color: var(--bad);\r\n  background: none;\r\n  border: 1px solid transparent;\r\n  border-radius: 6px;\r\n  height: 30px;\r\n  padding: 0 10px;\r\n  font-size: 12px;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .ui-btn-danger:hover:not(:disabled) {\r\n  background: var(--surface-bad);\r\n}\r\n.asone-panel .ui-btn-danger:disabled {\r\n  opacity: 0.5;\r\n  cursor: not-allowed;\r\n}\r\n.asone-panel .ui-btn-primary {\r\n  appearance: none;\r\n  font: inherit;\r\n  color: var(--on-accent);\r\n  background: var(--accent);\r\n  border: 1px solid var(--accent);\r\n  border-radius: 6px;\r\n  height: 30px;\r\n  padding: 0 12px;\r\n  font-size: 12.5px;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .ui-btn-primary:hover:not(:disabled) {\r\n  filter: brightness(1.12);\r\n}\r\n.asone-panel .ui-btn-primary:disabled {\r\n  opacity: 0.5;\r\n  cursor: not-allowed;\r\n}\r\n\r\n/* \u9000\u907F\u66F2\u7EBF(.ui-chart-wrap / .ui-chart) */\r\n.asone-panel .ui-chart-wrap {\r\n  margin-top: 10px;\r\n  max-width: 760px;\r\n}\r\n.asone-panel .ui-chart {\r\n  display: block;\r\n  width: 100%;\r\n}\r\n\r\n/* \u5361\u7247\u5934:h2 \u4E0E .ui-card-sub \u76F8\u90BB\u6392\u5E03(\u8FD8\u539F flex \u8D77\u70B9\u5E03\u5C40) */\r\n.asone-panel .ui-card-head {\r\n  justify-content: flex-start;\r\n}\r\n\r\n/* <960px:\u8BBE\u7F6E\u9875\u65E0 nav(2026-10-25 m14922 \u79FB\u9664\u4FA7\u680F),\u5361\u7247\u5934\u7684\u5C0F\u5C4F\u89C4\u5219\u4FDD\u7559 */\r\n@media (max-width: 959px) {\r\n  .asone-panel .ui-layout {\r\n    flex-direction: column;\r\n    gap: 12px;\r\n  }\r\n  .asone-panel .ui-card {\r\n    scroll-margin-top: 90px;\r\n  }\r\n}\r\n\r\n/* ===========================================================================\r\n   SenseNova \u4E13\u9875(SenseNovaPage)\u7684scoped CSS\u3002   \u26A0\uFE0F \u5168\u90E8\u52A0 `.sn-` \u524D\u7F00:.row / .bar / .bar-fill / .pill / .grid \u8FD9\u4E9B\u540D\u5B57\u5728   styles.css \u91CC*\u5DF2\u6709\u5168\u5C40\u5B9A\u4E49**(\u72B6\u6001\u6761\u3001ModelTable\u3001\u6E20\u9053\u9875\u5171\u7528),\u88F8\u7528\u4F1A\u4E92\u76F8\u6C61\u67D3\r\n   \u524D\u7F00\u7248\u9010\u5B57\u642C\u8FD0\u989C\u8272\u95F4\u8DDD/\u5706\u89D2,\u9875\u9762\u4E0A\u53EA\u8BA4\u524D\u7F00\u7248\u3002   =========================================================================== */\r\n\r\n/* \u8D26\u53F7\u5361\u5934(\u4E0E\u6E20\u9053\u9875 ProviderCard \u5171\u7528\u7684\u5168\u5C40 .acct-head / .who / .badges \u540C\u503C,\u4E0D\u91CD\u590D\u5B9A\u4E49) */\r\n\r\n/* \u79EF\u5206\u6C60\u5757:\u4E24\u4E2A\u6C60*\u5E76\u6392**\u3002\u5217\u5BBD\u523B\u610F\u538B\u7A84170px \u8D70\u2014\u2014\u4E4B\u524D\u7528210px,420px \u7684\u8D26\u53F7\u5361\u91CC   \u653E\u4E0D\u4E0B\u4E24\u4E2A\u81EA\u52A8\u9000\u5316\u6210\u4E0A\u4E0B\u5806\u53E0,\u800C\u300C\u901A\u7528 vs \u4E13\u5C5E\u300D\u6700\u8BE5\u505A\u7684\u662F\u6A2A\u5411\u6446\u5728\u4E00\u8D77\u5BF9\u6BD4\u3002   \u26A0\uFE0F `gap: 12px` \u662F\u6309\u53C2\u8003\u56FE\u91CF\u51FA\u6765\u7684:\u5B9E\u6D4B\u4E24\u6C60\u5916\u6CBF\u76F8\u8DDD 12px,\u539F\u503C10px \u4F1A\u8BA9\u7D2B\u6A59\u4E24\u5757\r\n   \u5E95\u8272\u51E0\u4E4E\u8D34\u4E0A\u3002*/\r\n.asone-panel .sn-pools {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));\r\n  gap: 12px;\r\n  margin: 12px 0 0;\r\n}\r\n/* flex \u5217 + \u7B49\u9AD8(\u7F51\u683C stretch):\u8BA9\u300C\u6D3B\u52A8\u56FA\u5B9A\u79EF\u5206\u300D\u80FD\u8D34\u4F4F\u5361\u7247\u5E95\u90E8,\r\n   \u4E24\u4E2A\u6C60\u56E0\u6B64\u5728\u540C\u4E00\u6C34\u5E73\u7EBF\u4E0A\u6536\u5C3E\u3002*/\r\n.asone-panel .sn-pool {\r\n  position: relative;\r\n  overflow: hidden; /* \u8BA9\u9876\u90E8\u8272\u6761\u8D34\u5408\u5706\u89D2*/\r\n  display: flex;\r\n  flex-direction: column;\r\n  border: 1px solid var(--border);\r\n  border-radius: 10px;\r\n  padding: 12px 12px 10px;\r\n  background: var(--surface-deep);\r\n}\r\n/* \u9876\u90E8\u8272\u6761:\u6BCF\u5F20\u6C60\u5361\u9876\u7AEF\u90A3\u9053\u5F69\u8272\u7EBF\u3002\u901A\u7528\u6C60\u53D6**\u7D2B**(violet-500/400),\u4E13\u5C5E\u6C60\u53D6\u6A59   (orange-500/400)\u3002\u26A0\uFE00\u8FD9\u4E24\u7EC4\u503C\u662F\u4E3A\u6DF1\u8272\u5E95\u9009\u7684:\u53C2\u8003\u56FE\u662F\u6D45\u5E95\u540C\u4E00\u7EC4\u8272\u76F4\u63A5\u642C\u5230\r\n   `var(--surface-deep)` \u4E0A\u4F1A\u7CCA\u6210\u4E00\u7248\u2014\u2014\u4EAE\u6863\u964D\u4E00\u6863\u3001\u9971\u548C\u5EA6\u7565\u964D\u624D\u7ACB\u5F97\u4F4F\u3002*/\r\n.asone-panel .sn-pool-accent { position: absolute; inset: 0 0 auto 0; height: 2px; }\r\n.asone-panel .sn-pool.general .sn-pool-accent { background: var(--pool-grad-general); }\r\n.asone-panel .sn-pool.special .sn-pool-accent { background: var(--pool-grad-special); }\r\n\r\n.asone-panel .sn-pool-head { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }\r\n.asone-panel .sn-pool-head strong { color: var(--text); font-size: 12px; }\r\n/* \u4E13\u5C5E\u6807\u7B7E\u6539\u6210\u5C0F\u5706\u70B9:\u901A\u7528=\u7D2B,\u4E13\u5C5E=\u6A59(\u60AC\u505C\u6709 tooltip \u8BF4\u660E\u662F\u54EA\u4E00\u79CD) */\r\n.asone-panel .sn-pdot { width: 7px; height: 7px; border-radius: 50%; flex: none; }\r\n.asone-panel .sn-pool.general .sn-pdot { background: var(--pool-general-soft); box-shadow: 0 0 0 2px var(--dsw-alias-bg-layer-1, #141b26); }\r\n.asone-panel .sn-pool.special .sn-pdot { background: var(--pool-special-soft); box-shadow: 0 0 0 2px var(--dsw-alias-bg-layer-1, #141b26); }\r\n\r\n/* \u884C\u5DE6\u6807\u7B7E / \u53F3\u4FA7\u300C\u6570\u503C + \u767E\u5206\u6BD4\u300D\u540C\u884C,\u628A\u6570\u503C\u6536\u8FDB\u6807\u7B7E\u884C,\u7701\u6389\u4E00\u6574\u884C\u9AD8\u5EA6)\u3002   `margin` \u538B\u5230 8px/4px:\u4F59\u91CF\u6761\u8981\u8D34\u7740\u5B83\u4E0A\u65B9\u7684\u6807\u7B7E\u884C\u4E2D\u95F4\u4E0D\u7559\u7A7A\u6863\u3002*/\r\n.asone-panel .sn-row {\r\n  display: flex;\r\n  justify-content: space-between;\r\n  align-items: baseline;\r\n  gap: 6px;\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n  margin: 8px 0 4px;\r\n}\r\n.asone-panel .sn-row-label { flex: none; }\r\n/* \u53F3\u4FA7\u6570\u503C:\u6570\u5B57\u6BD4\u6807\u7B7E\u5927\u4E00\u53F7\u3001\u767D\u4E00\u6863 \u2014\u2014 \u626B\u89C6\u65F6\u5148\u843D\u5728\u6570\u5B57\u4E0A\u3002   \u767E\u5206\u6BD4\u8DDF\u5728\u540E\u9762\u3001\u5C0F\u4E00\u53F7\u4E14\u538B\u6697,\u8BFB\u4F5C\u6570\u5B57\u7684\u6CE8\u89E3\u800C\u4E0D\u662F\u5E76\u5217\u7684\u7B2C\u4E8C\u9879\u3002*/\r\n.asone-panel .sn-row-val { display: inline-flex; align-items: baseline; gap: 6px; min-width: 0; }\r\n.asone-panel .sn-row-val b { font-size: 15px; color: var(--text); font-variant-numeric: tabular-nums; font-weight: 600; }\r\n.asone-panel .sn-row-val .sn-pct { color: var(--text); font-size: 11px; font-variant-numeric: tabular-nums; }\r\n/* \u7B2C\u4E8C\u4E2A\u7A97\u53E3(\u672C\u5468\u4F59\u989D)\u4E0E 5h \u4E4B\u95F4\u7528\u865A\u7EBF\u9694\u5F00:\u4E24\u8005\u662F\u540C\u4E00\u4E2A\u6C60\u7684\u4E24\u4E2A\u7A97\u53E3\r\n   \u9694\u4E00\u6761\u7EBF\u6BD4\u591A\u7559\u767D\u66F4\u80FD\u8BF4\u660E\u300C\u4E0A\u9762\u90A3\u4E2A\u662F 5h\u3001\u8FD9\u4E2A\u662F 7d\u300D\u3002*/\r\n.asone-panel .sn-row.split { margin-top: 12px; padding-top: 10px; border-top: 1px dashed var(--border); }\r\n.asone-panel .sn-bar { height: 5px; background: var(--surface-deep); border-radius: 999px; overflow: hidden; }\r\n.asone-panel .sn-bar-fill { height: 100%; border-radius: 999px; transition: width 0.3s ease; }\r\n.asone-panel .sn-pool.general .sn-bar-fill { background: var(--pool-grad-general); }\r\n.asone-panel .sn-pool.special .sn-bar-fill { background: var(--pool-grad-special); }\r\n/* \u51B7\u5374\u4E2D:\u8FDB\u5EA6\u6761\u7EDF\u4E00\u8F6C\u7070 \u2014\u2014 \u989C\u8272\u6B64\u65F6\u53EA\u8868\u793A\u300C\u8FD9\u4E2A\u6C60\u5728\u4F11\u606F\u300D,\u4E0D\u518D\u8868\u793A\u4F59\u91CF\u3002*/\r\n.asone-panel .sn-pool.cooling .sn-bar-fill { background: var(--dim); }\r\n\r\n/* \u6C60\u5E95\u69FD\u4F4D(**\u4E24\u4E2A\u6C60\u6545\u610F\u4E0D\u4E00\u6837*)\u3002   `margin-top:auto` \u662F\u8FD9\u91CC\u7684\u5173\u952E:\u5B83\u628A\u69FD\u4F4D\u9489\u5728\u5361\u7247\u5E95\u90E8,\u4E24\u4E2A\u6C60\u56E0\u6B64\u7B49\u9AD8\u6536\u5C3E\u3002   \u26A0\uFE0F \u4E24\u4E2A\u69FD\u4F4D\u5FC5\u987B**\u5360\u4E00\u6837\u7684\u9AD8\u5EA6**,\u5426\u5219\u4E24\u4E2A\u6C60\u7B49\u9AD8\u3001\u5E95\u8FB9\u5BF9\u9F50\u4E86,\u5185\u90E8\u5185\u5BB9\u5374\u4E00\u9AD8\u4E00\u4F4E\r\n   \u6A2A\u5411\u626B\u89C6\u4ECD\u4F1A\u89C9\u5F97\u300C\u53F3\u8FB9\u5C11\u4E00\u5757\u300D\u3002\u6240\u4EE5\u4E24\u6761\u90FD\u9489\u4E86\u540C\u6837\u7684\u9AD8\u5EA6(30px)\u4E0E\u5185\u8FB9\u8DDD\u3002   \u26A0\uFE0F \u69FD\u4F4D\u662F*\u7EAF\u6587\u5B57*:\u4E0D\u7ED9\u5E95\u8272\u3001\u4E0D\u7ED9\u8FB9\u6846\u3001\u4E0D\u7ED9\u5C0F\u5706\u70B9(\u6309\u53C2\u8003\u56FE\u5B9E\u6D4B,\u539F\u5148\u90A3\u7EC4\r\n   `var(--dim)` + `var(--border)` \u63CF\u8FB9\u5728\u6574\u5F20\u622A\u56FE\u91CC\u5404\u51FA\u73B00 \u6B21\u3002*/\r\n.asone-panel .sn-grant,\r\n.asone-panel .sn-reset-row {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 7px;\r\n  min-height: 30px;\r\n  box-sizing: border-box;\r\n  margin-top: auto; /* \u8D34\u4F4F\u5361\u7247\u5E95\u90E8 \u2192\u4E24\u6C60\u5E95\u8FB9\u5BF9\u9F50 */\r\n  padding: 0 2px;\r\n  border-radius: 8px;\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .sn-grant b { color: var(--text); font-size: 13px; font-variant-numeric: tabular-nums; }\r\n.asone-panel .sn-g-label { flex: 1 1 auto; }\r\n/* \u6CA1\u6709\u6D3B\u52A8\u53D1\u653E:\u663E\u793A 5h / 7d \u7684\u91CD\u7F6E\u65F6\u523B\u7EAF\u6587\u5B57\u4E0D\u7ED9\u5E95\u8272\u4E5F\u4E0D\u7ED9\u8FB9\u6846\u2014\u2014\u7ED9\u5B83\u52A0\u5E95\u8272   \u53CD\u800C\u4F1A\u8BA9\u4EBA\u4EE5\u4E3A Flash-Lite \u6C60\u4E5F\u6709\u6D3B\u52A8\u79EF\u5206\u3002*/\r\n.asone-panel .sn-reset-row { justify-content: space-between; padding: 0 2px; }\r\n.asone-panel .sn-r-label { flex: none; }\r\n.asone-panel .sn-r-val { color: var(--text); font-variant-numeric: tabular-nums; white-space: nowrap; }\r\n\r\n/* \u8D26\u53F7\u7BA1\u7406\u8868(\u6A21\u578B\u76EE\u5F55\u90A3\u5F20\u8868\u7684\u5217\u5BBD / \u8F93\u5165\u6846 / \u56FE\u50CF\u5217\u7EFF\u70B9\u90FD\u5728 ModelTable \u91CC) */\r\n.asone-panel .sn-grid { width: 100%; border-collapse: collapse; margin: 8px 0; }\r\n.asone-panel .sn-grid th,\r\n.asone-panel .sn-grid td { border-bottom: 1px solid var(--border); padding: 7px 6px; font-size: 13px; text-align: left; }\r\n.asone-panel .sn-grid th { background: var(--surface-deep); color: var(--text); font-weight: 600; }\r\n.asone-panel .sn-grid th.num,\r\n.asone-panel .sn-grid td.num { text-align: right; font-variant-numeric: tabular-nums; }\r\n.asone-panel .sn-grid td.sub { color: var(--text-soft); }\r\n/* \u8D26\u53F7\u7BA1\u7406\u8868\u91CC\u7684\u80F6\u56CA\u5DF2\u4FDD\u5B58/ \u6709\u5BC6\u94A5\u3002\u548C `.chan-badge` \u662F\u540C\u4E00\u65CF\u5F62\u72B6\u4F46\u90A3\u679A\u662F\u89D2\u6807\u3002   \u8FD9\u679A\u5728\u8868\u683C\u5355\u5143\u683C\u91CC\u5B57\u53F7\u5DEE\u534A\u53F7\u6240\u4EE5\u5404\u7559\u5404\u7684\u3002*/\r\n.asone-panel .sn-pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--surface-deep); color: var(--text-soft); }\r\n.asone-panel .sn-pill.ok { background: var(--surface-ok); color: var(--ok); }\r\n.asone-panel .sn-pill.na { background: var(--surface-warn); color: var(--warn); }\r\n\r\n/* \u8D26\u53F7\u7BA1\u7406\u8868:\u64CD\u4F5C\u5217\u6309\u94AE(\u767B\u5F55/\u91CD\u6293 key/\u5220\u9664) */\r\n.asone-panel .sn-ops { display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }\r\n.asone-panel .sn-ops .btn-sm { padding: 2px 9px; }\r\n.asone-panel .sn-ops .btn-sm.danger { background: var(--surface-bad); }\r\n.asone-panel .sn-ops .btn-sm.danger:hover:not(:disabled) { border-color: var(--bad); }\r\n\r\n/* \u8D26\u53F7\u7BA1\u7406\u8868:\u767B\u5F55\u884C(\u5BC6\u7801\u8F93\u5165 + \u767B\u5F55\u5E76\u6293 key/\u53EA\u4FDD\u5B58\u5BC6\u7801) */\r\n.asone-panel .sn-login { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }\r\n.asone-panel .sn-login input[type="password"],\r\n.asone-panel .sn-add input {\r\n  font: inherit;\r\n  color: var(--text, var(--text));\r\n  background: var(--surface);\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  padding: 5px 10px;\r\n  min-width: 180px;\r\n}\r\n.asone-panel .sn-login input[type="password"]:focus,\r\n.asone-panel .sn-add input:focus { border-color: var(--accent, #4d6bfe); outline: none; }\r\n.asone-panel .sn-login .chan-hint { margin: 0; flex: 1 1 100%; }\r\n\r\n/* \u8D26\u53F7\u7BA1\u7406\u8868:\u6DFB\u52A0\u8868\u5355\u884C */\r\n.asone-panel .sn-add { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0 2px; }\r\n.asone-panel .sn-add .chan-hint { margin: 0; flex: 1 1 100%; }\r\n\r\n/* \u2500\u2500 \u8D26\u53F7\u7BA1\u7406\u9875 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n   \u56DB\u5757\u7ED3\u6784:\u81EA\u52A8\u9274\u6743 / \u5DF2\u5165\u6C60\u8D26\u53F7/ \u771F\u5B9E\u6A21\u578B / \u7B7E\u5230\u5237\u65B0\u3002   \u590D\u7528 .grid / .btn / .chan-hint / .chan-banner \u7B49\u65E2\u6709\u7C7B,\u4E0D\u53E6\u9020\u4E00\u5957\u3002*/\r\n.asone-panel .acct-page { display: flex; flex-direction: column; gap: 6px; }\r\n.asone-panel .acct-title { margin: 0 0 6px; font-size: 17px; color: var(--text); }\r\n.asone-panel .acct-h3 { margin: 14px 0 6px; font-size: 13px; color: var(--text); }\r\n.asone-panel .acct-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }\r\n.asone-panel .acct-form { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 8px; }\r\n.asone-panel .acct-form input[type="text"],\r\n.asone-panel .acct-form input[type="password"] {\r\n  width: 420px; padding: 4px 6px; background: var(--surface); color: var(--text);\r\n  border: 1px solid var(--border); border-radius: 4px; font-size: 12px;\r\n}\r\n.asone-panel .acct-form input::placeholder { color: var(--dim); }\r\n\r\n/*\r\n * \u2500\u2500 \u73BB\u7483:\u4E3B\u9762/\u5361\u7247/\u4E0B\u62C9\u5206\u7EC4\u900F\u51FA\u58C1\u7EB8(dsh-ui-appearance \u7684\u80CC\u666F\u56FE/\u89C6\u9891) \u2500\u2500\r\n * \u26A0\uFE0F \u9876\u680F\u4E0D\u5728\u540D\u5355\u91CC:2026-11-03 \u7528\u6237\u5B9A\u6848\u300C\u9876\u680F\u8DDF\u968F\u80CC\u666F\u300D\u2014\u2014\u9876\u680F\u8981\u900F\u51FA\u7684\u662F\r\n * \u58C1\u7EB8\u672C\u8EAB(\u6E05\u6670),\u4E0D\u662F\u5B83\u7684\u78E8\u7802\u7248\u672C;\u78E8\u7802\u7559\u7ED9\u771F\u6B63\u538B\u5728\u58C1\u7EB8\u4E0A\u7684\u5361\u7247\u3002\r\n */\r\n.asone-panel .ov-inflight,\r\n.asone-panel .usage-card,\r\n.asone-panel .usage-seg,\r\n.asone-panel .rowCard,\r\n.asone-panel .depCard,\r\n.asone-panel .card,\r\n.asone-panel .panel {\r\n  backdrop-filter: var(--glass);\r\n  -webkit-backdrop-filter: var(--glass);\r\n}\r\n\r\n\r\n\r\n/* \u2500\u2500 \u8C03\u5EA6\u89C4\u5219:\u6BCF\u4E2A\u6863\u4F4D\u4E00\u5F20\u4E0E\u300C\u5916\u90E8\u6570\u636E\u5237\u65B0\u300D\u540C\u7EA7\u7684\u72EC\u7ACB\u9762\u677F \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n   \u539F\u5148\u628A\u4E94\u6863 + \u51B7\u5374 + \u4F1A\u8BDD\u7C98\u6027\u5168\u585E\u8FDB\u4E00\u4E2A\u300C\u8C03\u5EA6\u89C4\u5219\u300D\u603B\u5361,\u73B0\u5728\u62C6\u6210\u5E73\u7EA7\u5361\u7247\u3002\r\n   \u989C\u8272\u4E00\u5F8B\u8D70 --dsw-alias-* / \u8BED\u4E49\u4EE4\u724C,\u8DDF\u7740 dsh-ui-appearance \u5B9E\u65F6\u8054\u52A8\u3002\r\n\r\n   \u26A0\uFE0F \u8FD9\u91CC**\u53EA**\u653E\u5361\u7247\u58F3\u7684\u8986\u76D6:.ui-card \u7684 padding \u6536\u7A84\u7ED9\u89C4\u5219\u884C\u8BA9\u4F4D,\r\n   \u5361\u7247\u5934\u7684\u95F4\u8DDD\u538B\u7D27\u3002\u89C4\u5219\u884C\u672C\u8EAB\u7684\u6837\u5F0F\u5728\u6587\u4EF6\u4E0A\u534A\u90E8\u5206 `.asone-scheduler`\r\n   \u6BB5\u91CC(\u542B\u5206\u9694\u7EBF\u6839\u56E0\u8BF4\u660E)\u3002 */\r\n.asone-panel .rule-panel .ui-card-head {\r\n  align-items: center;\r\n  margin-bottom: 6px;\r\n}\r\n.asone-panel .rule-panel .ui-card-title {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n.asone-panel .rule-panel .ui-card-sub {\r\n  margin: 0;\r\n  font-weight: 400;\r\n}\r\n.asone-panel .rule-panel .badge {\r\n  font-size: 12px;\r\n  padding: 2px 10px;\r\n}\r\n/* \u5361\u7247\u5185\u8FB9\u8DDD\u6536\u7A84:\u4E00\u884C\u9AD8\u4E4B\u540E\u7EB5\u5411\u7A7A\u95F4\u4E3B\u8981\u8BE5\u7559\u7ED9\u89C4\u5219,\u800C\u4E0D\u662F\u58F3\u3002 */\r\n.asone-panel .rule-panel.ui-card {\r\n  padding: 10px 14px;\r\n}\r\n\r\n/* \u2500\u2500 \u4F1A\u8BDD\u7ED1\u5B9A\u7F16\u8F91\u5668\uFF08bot-bindings.json \u552F\u4E00\u771F\u6E90\uFF0C\u9762\u677F\u53EA\u505A\u7F16\u8F91\uFF1B2026-11-29 \u5B9A\u6848\uFF09 \u2500\u2500 */\r\n.asone-panel .binding-editor {\r\n  padding: 4px 2px;\r\n}\r\n.asone-panel .binding-file {\r\n  font-family: var(--mono);\r\n  font-size: 12px;\r\n  color: var(--text-soft);\r\n  word-break: break-all;\r\n  margin-bottom: 10px;\r\n}\r\n/* \u4EBA\u8BBE\u5361\u53EA\u4FDD\u7559\u8DEF\u5F84\u8F93\u5165\u6846\uFF08\u7528\u6237 m08677\uFF1A\u4E0D\u63D0\u4F9B\u5185\u5BB9\u9884\u89C8\u6846\uFF1BAGENTS.md:76\uFF1A\r\n   \u6240\u6709\u72B6\u6001\u4ECE as-one.db \u8BFB\u5199\uFF0C\u4E0D\u5F15\u5165\u7B2C\u4E8C\u4E2A\u771F\u6E90\u6216\u65C1\u8DEF\u914D\u7F6E\uFF09\u3002 */\r\n.asone-panel .binding-list {\r\n  list-style: none;\r\n  margin: 0 0 12px;\r\n  padding: 0;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 10px;\r\n}\r\n/* \u4E00\u6761\u7ED1\u5B9A = \u72EC\u7ACB\u5361\u7247\uFF08\u7528\u6237 m08493 \u622A\u56FE\u53CD\u9988\u300C\u9875\u9762\u4E5F\u91CD\u505A/\u4F18\u5316\u300D\u300C\u4F18\u5316\u6837\u5F0F\u300D\uFF0C\r\n   2026-11-30 \u91CD\u6392\uFF09\uFF1A\u9876\u90E8\u6458\u8981\u6761\uFF08\u79C1\u804A/\u7FA4\u5FBD\u6807 + \u53F7\u7801 + \u6A21\u5F0F\u5FBD\u6807 + \u5220\u9664/\u66F4\u591A\u64CD\u4F5C\uFF09\uFF0C\r\n   \u4E3B\u7F16\u8F91\u533A\u5B57\u6BB5\u9876\u5BF9\u9F50\u81EA\u9002\u5E94\u6805\u683C\uFF0C\u300C\u66F4\u591A\u300D\u6298\u53E0\u533A\u72EC\u7ACB\u6D45\u80CC\u666F\u9762\u677F\u3002\u5B57\u6BB5/\u8BED\u4E49\u4E0D\u53D8\u3002 */\r\n.asone-panel .binding-row {\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  padding: 10px 12px;\r\n  /* \u5361\u4E2D\u5361\u7684\u7B2C\u4E8C\u5C42\u8272\u9762\uFF08m08493\uFF09\uFF1A\u4E0D\u53EA\u7528\u6846\u7EBF\uFF0C\u53E0\u5728 setting-card \u7684 surface \u4E0A\u3002 */\r\n  background: var(--surface-layer);\r\n  /* \u53EA\u8BFB\u884C\uFF1A\u5DE6\u4FA7\u4E09\u683C\u6805\u683C\u5360\u6EE1\uFF0C\u884C\u5C3E\u300C\u89E3\u9664\u7ED1\u5B9A\u300D\u6309\u94AE\u9760\u53F3\uFF08\u7528\u6237 2026-12-01 \u8FFD\u52A0\u9700\u6C42 m06908\uFF09\u3002 */\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 12px;\r\n}\r\n.asone-panel .binding-row .binding-readonly-grid {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n}\r\n.asone-panel .binding-unbind {\r\n  flex: 0 0 auto;\r\n}\r\n/* \u5361\u7247\u5185\u6309\u94AE\u4E0E\u8F93\u5165/select \u7EDF\u4E00 32px \u9AD8\uFF08\u57FA\u7840 .rowBtn 28px\u3001.input 32px\uFF09\u3002 */\r\n.asone-panel .binding-row .rowBtn {\r\n  height: 32px;\r\n}\r\n/* \u4E3B\u7F16\u8F91\u533A\uFF1A\u5B57\u6BB5\u9876\u5BF9\u9F50\u3001\u81EA\u9002\u5E94\u5217\u6570\uFF1B\u5BB9\u5668\u67E5\u8BE2\u8BA9\u5BBD\u5C4F\u4E0B\u4F1A\u8BDD\u5B57\u6BB5\u8DE8\u4E24\u5217\u5360\u4E3B\u5BBD\u5EA6\u3002 */\r\n.asone-panel .binding-field-grid {\r\n  container-type: inline-size;\r\n  container-name: binding-grid;\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));\r\n  gap: 10px 14px;\r\n}\r\n.asone-panel .binding-field {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 4px;\r\n  font-size: 12px;\r\n  color: var(--text-soft);\r\n  min-width: 0;\r\n}\r\n.asone-panel .binding-field > .input,\r\n.asone-panel .binding-field > .selectInput {\r\n  width: 100%;\r\n  box-sizing: border-box;\r\n  /* \u5B9E\u5E95\u80CC\u666F\uFF1A\u9875\u9762\u88C5\u9970\u80CC\u666F\u4E0D\u518D\u900F\u8FDB\u8F93\u5165/select\uFF08m08493 \u4F4E\u5BF9\u6BD4\u5EA6\u53CD\u9988\uFF09\u3002 */\r\n  background: var(--surface-input);\r\n}\r\n.asone-panel .binding-field > .input:focus,\r\n.asone-panel .binding-field > .selectInput:focus {\r\n  outline: none;\r\n  border-color: var(--accent);\r\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);\r\n}\r\n/* \u5BBD\u6805\u683C\u91CC\u76EE\u6807/\u4F1A\u8BDD\u9009\u62E9\u5668\u5404\u5360\u4E24\u5217\uFF08\u8F93\u5165 + \u6D4F\u89C8\u6309\u94AE\uFF09\uFF0C\u907F\u514D\u88AB\u538B\u5230 170px \u5185\uFF1B\r\n   \u53EA\u4FDD\u7559\u76EE\u6807\u3001\u6A21\u5F0F\u3001\u4F1A\u8BDD\u4E09\u4E2A\u5B57\u6BB5\uFF0C\u7A84\u5C4F\u56DE\u9000\u5355\u5217\u3002 */\r\n@container binding-grid (min-width: 540px) {\r\n  .asone-panel .binding-field-grid > .session-field,\r\n  .asone-panel .binding-field-grid > .target-field {\r\n    grid-column: span 2;\r\n  }\r\n}\r\n.asone-panel .binding-actions {\r\n  display: flex;\r\n  align-items: center;\r\n  flex-wrap: wrap;\r\n  gap: 10px;\r\n}\r\n/* \u65B0\u589E\u7ED1\u5B9A\u5185\u8054\u8868\u5355\uFF08lead m10128\uFF09\uFF1A\u4E09\u6BB5\u6A2A\u6392\uFF08\u76EE\u6807/\u4F1A\u8BDD/\u6863\u4F4D\uFF09\uFF0C\u4E0D\u5F39\u6A21\u6001\u3002 */\r\n.asone-panel .binding-add-form {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 8px;\r\n  margin-top: 10px;\r\n  padding: 10px;\r\n  border: 1px solid var(--border, #ccc);\r\n  border-radius: 6px;\r\n}\r\n.asone-panel .binding-add-head {\r\n  display: flex;\r\n  align-items: center;\r\n  flex-wrap: wrap;\r\n  gap: 8px;\r\n}\r\n.asone-panel .binding-add-head > span {\r\n  flex: 0 0 auto;\r\n  font-size: 12px;\r\n  color: var(--text-soft, #888);\r\n}\r\n.asone-panel .binding-add-head .input {\r\n  flex: 1 1 160px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .binding-add-head .settings-select {\r\n  flex: 1 1 160px;\r\n  min-width: 0;\r\n}\r\n/* \u4F1A\u8BDD\u9009\u62E9\u5668\uFF08\u7528\u6237 m04768 \u5B9A\u6848\uFF09\uFF1A\u8F93\u5165\u6846 + \u6D4F\u89C8\u6309\u94AE + \u7EDD\u5BF9\u5B9A\u4F4D\u4E0B\u62C9\u3002 */\r\n.asone-panel .session-field {\r\n  position: relative;\r\n  min-width: 0;\r\n}\r\n.asone-panel .session-field > .input {\r\n  padding-right: 64px;\r\n  /* \u957F\u4F1A\u8BDD\u6807\u9898\u4E0D\u6EA2\u51FA\uFF1A\u7701\u7565\u53F7\u622A\u65AD\uFF08\u5B8C\u6574\u6807\u9898\u5728\u6D4F\u89C8\u4E0B\u62C9\u91CC\u53EF\u89C1\uFF09\u3002 */\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .session-field.invalid .input {\r\n  border-color: var(--danger, #d33);\r\n}\r\n/* \u517C\u5BB9\u65E7 class\uFF1A\u5F53\u524D TargetPicker / SessionPicker \u5DF2\u5168\u90E8\u8FC1\u79FB\u5230 portal\u3002\r\n   \u4FDD\u7559\u8FD9\u4E9B\u5B9A\u4E49\uFF0C\u907F\u514D\u672A\u91CD\u5EFA\u9875\u9762\u6216\u7B2C\u4E09\u65B9\u590D\u7528 class \u65F6\u51FA\u73B0\u65E0\u6837\u5F0F\u5F39\u5C42\u3002 */\r\n.asone-panel .session-pop {\r\n  position: absolute;\r\n  z-index: 20;\r\n  left: 0;\r\n  right: 0;\r\n  top: 100%;\r\n  margin: 4px 0 0;\r\n  padding: 4px;\r\n  list-style: none;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  background: var(--surface, #fff);\r\n  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);\r\n  max-height: 240px;\r\n  overflow: auto;\r\n}\r\n.asone-panel .session-pop-item {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 2px;\r\n  width: 100%;\r\n  padding: 6px 8px;\r\n  border: 0;\r\n  border-radius: 4px;\r\n  background: none;\r\n  text-align: left;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .session-pop-item:hover {\r\n  background: var(--surface-deep, #f2f4f7);\r\n}\r\n.asone-panel .session-pop-title {\r\n  font-size: 12px;\r\n}\r\n.asone-panel .session-pop-id {\r\n  font-family: var(--mono);\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n  word-break: break-all;\r\n}\r\n/* SL \u76EE\u6807\u9009\u62E9\u5668\u4E0E SessionPicker \u5171\u7528\u300C\u8F93\u5165 + \u6D4F\u89C8 + \u7EDD\u5BF9\u5B9A\u4F4D\u4E0B\u62C9\u300D\u9AA8\u67B6\u3002\r\n   \u5907\u6CE8\u4F18\u5148\u7531\u540E\u7AEF name \u4FDD\u8BC1\uFF1B\u524D\u7AEF\u59CB\u7EC8\u663E\u793A ID\uFF0C\u672A\u8FDE\u63A5\u65F6\u4FDD\u7559\u624B\u586B\uFF08m08493\uFF09\u3002 */\r\n.asone-panel .target-field {\r\n  position: relative;\r\n}\r\n.asone-panel .target-field > .input {\r\n  padding-right: 64px;\r\n}\r\n.asone-panel .target-field > .rowBtn {\r\n  position: absolute;\r\n  right: 4px;\r\n  top: 50%;\r\n  transform: translateY(-50%);\r\n  padding: 2px 8px;\r\n  font-size: 12px;\r\n}\r\n.asone-panel .target-pop {\r\n  width: 100%;\r\n  max-width: min(420px, calc(100vw - 48px));\r\n}\r\n.asone-panel .target-search {\r\n  padding: 4px;\r\n  border-bottom: 1px solid var(--border);\r\n  margin-bottom: 4px;\r\n}\r\n.asone-panel .target-search > .input {\r\n  width: 100%;\r\n  background: var(--surface-input);\r\n}\r\n/* Notification Targets \u7F16\u8F91\u5668\u5DF2\u4E0B\u7EBF\uFF08\u7528\u6237 2026-12-01 EditHere \u6807\u6CE8 8/3\uFF09\uFF1A\r\n   \u5168\u5C40\u5361\u4E0E Yunzai \u5B50\u5757\u8FDE\u540C .notify-target-* \u89C4\u5219\u4E00\u8D77\u79FB\u9664\uFF0C\u76EE\u6807\u6539\u7531 QQ `#\u7ED1\u5B9A` \u767B\u8BB0\u3002 */\r\n/* \u5361\u5185\u5C0F\u8282\u6807\u9898\uFF08Yunzai \u5361\u91CC\u7684\u300C\u901A\u77E5\u63A5\u6536\u76EE\u6807\uFF08\u4EBA+\u7FA4\uFF09\u300D\uFF09\u3002 */\r\n.asone-panel .card-subhead {\r\n  margin: 14px 0 8px;\r\n  padding-top: 12px;\r\n  border-top: 1px solid var(--border-soft);\r\n}\r\n.asone-panel .card-subhead h3 {\r\n  margin: 0;\r\n  font-size: 13px;\r\n  font-weight: 600;\r\n  color: var(--text);\r\n}\r\n/* (\u56FE\u7247\u538B\u7F29\u5361\u7684\u8FD0\u884C\u65F6\u5F15\u64CE\u72B6\u6001\u6837\u5F0F\u5DF2\u968F\u8BE5\u5361\u4E8E 2026-12-13 \u79FB\u9664\u3002) */\r\n/* \u673A\u5668\u4EBA\u8D26\u53F7\u6807\u9898\u884C\uFF082026-12-06 EditHere\uFF1A\u53BB\u6389 .robot-accounts/.robot-account-card\r\n   \u7070\u8272\u5185\u5C42\u5D4C\u5957\u540E\uFF0Cdsh / yunzai \u51ED\u636E\u76F4\u63A5\u653E\u5728\u5404\u81EA setting-card \u5185\uFF1B\u6B64\u5904\u53EA\u4FDD\u7559\r\n   \u300C\u5C0F\u6807\u9898 + \u5DF2\u914D\u7F6E\u80F6\u56CA\u300D\u7684\u6A2A\u5411\u6392\u7248\uFF09\u3002\r\n   2026-12-06 \u7528\u6237\u622A\u56FE\u53CD\u9988\uFF08\u53BB\u91CD\u590D\u6807\u9898\uFF09\uFF1AYunzai \u9875\u7684\u540C\u6B3E\u6807\u9898\u884C\u5DF2\u5220\uFF08\u6807\u9898\u4E0E\u9875\u9762\r\n   \u91CD\u590D\uFF09\uFF0C\u80F6\u56CA\u4E0A\u79FB\u5230 .card-head\u3002\r\n   2026-12-07 \u7528\u6237\u622A\u56FE\u5B9A\u6848\uFF08\u4EFB\u52A1\u5361E\uFF09\uFF1ABot \u9875\u540C\u6B3E\u6807\u9898\u884C\u4E5F\u5220\uFF08H2 \u5DF2\u5199\u660E dsh \u673A\u5668\u4EBA\uFF0C\r\n   \u5185\u5C42 H3 \u91CD\u590D\uFF09\uFF0C\u80F6\u56CA\u540C\u6837\u4E0A\u79FB\u5230 .card-head \u2014\u2014 \u81F3\u6B64\u672C\u89C4\u5219\u5DF2\u65E0\u4F7F\u7528\u65B9\uFF0C\u89C4\u5219\u4FDD\u7559\r\n   \u4E0D\u5220\uFF08\u4FDD\u5B88\u8D77\u89C1\uFF0C\u907F\u514D\u5176\u5B83\u9875\u9762\u56DE\u5F52\uFF09\u3002 */\r\n.asone-panel .robot-account-head {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 8px;\r\n  margin-bottom: 8px;\r\n}\r\n.asone-panel .robot-account-head h3 {\r\n  margin: 0;\r\n  font-size: 13px;\r\n  font-weight: 600;\r\n}\r\n/* \u5BC6\u94A5\u884C\uFF1A\u6052\u4E3A password \u7684\u5355\u8F93\u5165\u6846\uFF0C\u300C\u663E\u793A/\u9690\u85CF\u300D\u6309\u94AE\u5DF2\u6309\u7528\u6237 2026-12-01 \u5B9A\u6848\u79FB\u9664\uFF0C\r\n   .secret-input-row \u5305\u88C5\u5C42\u968F\u4E4B\u5220\u9664\uFF08\u4E0D\u518D\u6709\u4EFB\u4F55\u660E\u6587\u56DE\u663E\u8DEF\u5F84\uFF09\u3002 */\r\n/* \u4F1A\u8BDD\u7ED1\u5B9A\u53EA\u8BFB\u5C55\u793A\uFF08\u7528\u6237 2026-12-01 \u6279 2\uFF09\uFF1A\u76EE\u6807 / \u4F1A\u8BDD / \u6A21\u5F0F\u4E09\u5217\uFF0C\u7A84\u5C4F\u81EA\u52A8\u5806\u53E0\u3002\r\n   \u7F16\u8F91\u5165\u53E3\uFF08\u76EE\u6807\u9009\u62E9\u5668\u3001\u4F1A\u8BDD\u9009\u62E9\u5668\u3001\u6A21\u5F0F\u4E0B\u62C9\u3001\u9010\u884C\u5220\u9664\uFF09\u5DF2\u5168\u90E8\u79FB\u9664\u3002 */\r\n.asone-panel .binding-readonly-grid {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));\r\n  gap: 8px 16px;\r\n}\r\n.asone-panel .binding-readonly-cell {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 2px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .binding-readonly-label {\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .binding-readonly-value {\r\n  min-width: 0;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n  font-size: 13px;\r\n  color: var(--text);\r\n  flex: 1 1 auto;\r\n}\r\n/* \u4F1A\u8BDD ID \u5F88\u957F\uFF0C\u53EA\u8BFB\u884C\u91CC\u4FDD\u6301\u7B49\u5BBD\u5B57\u4F53\u4FBF\u4E8E\u6838\u5BF9\u3002 */\r\n.asone-panel .binding-readonly-cell:nth-child(2) .binding-readonly-value {\r\n  font-family: var(--mono);\r\n}\r\n/* \u2500\u2500 \u8BBE\u7F6E\u9875\u7EDF\u4E00\u4EA4\u4E92\u63A7\u4EF6\uFF082026-11-30 \u91CD\u65B0\u8BBE\u8BA1\uFF09 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n * \u6240\u6709 select / datalist / \u8F93\u5165\u578B\u5019\u9009\u90FD\u4F7F\u7528\u540C\u4E00\u5957\u6309\u94AE + portal \u5F39\u5C42\uFF1A\r\n * \u5F39\u5C42\u4E0D\u518D\u88AB\u5361\u7247 overflow \u88C1\u5207\uFF0C\u957F\u9009\u9879\u81EA\u7136\u6362\u884C\uFF0C\u952E\u76D8\u53EF\u5B8C\u6210\u6574\u4E2A\u4E3B\u6D41\u7A0B\u3002 */\r\n.asone-panel .settings-select {\r\n  display: inline-flex;\r\n  min-width: 0;\r\n  max-width: 100%;\r\n  position: relative;\r\n}\r\n.asone-panel .settings-select-native {\r\n  position: absolute !important;\r\n  width: 1px !important;\r\n  height: 1px !important;\r\n  min-width: 0 !important;\r\n  padding: 0 !important;\r\n  margin: -1px !important;\r\n  overflow: hidden !important;\r\n  clip: rect(0, 0, 0, 0) !important;\r\n  clip-path: inset(50%) !important;\r\n  white-space: nowrap !important;\r\n  border: 0 !important;\r\n}\r\n.asone-panel .settings-select-trigger {\r\n  display: flex;\r\n  align-items: center;\r\n  justify-content: space-between;\r\n  gap: 10px;\r\n  width: 100%;\r\n  padding: 0 10px;\r\n  text-align: left;\r\n  color: var(--text);\r\n  background: var(--surface-input);\r\n  cursor: pointer;\r\n  appearance: none;\r\n}\r\n.asone-panel .settings-select-trigger:hover:not(:disabled) {\r\n  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));\r\n  background: var(--surface-hover);\r\n}\r\n.asone-panel .settings-select-trigger[aria-expanded="true"] {\r\n  border-color: var(--accent);\r\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);\r\n}\r\n.asone-panel .settings-select-value {\r\n  min-width: 0;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .settings-select-caret {\r\n  flex: 0 0 auto;\r\n  color: var(--text-soft);\r\n  transition: transform 120ms ease;\r\n}\r\n.asone-panel .settings-select-trigger[aria-expanded="true"] .settings-select-caret {\r\n  transform: rotate(180deg);\r\n}\r\n/* .kv-grid \u7684 .v \u662F\u7F51\u683C\u9879\uFF0Csuggestion/select \u5FC5\u987B\u81EA\u8EAB\u6491\u6EE1\u624D\u4E0D\u4F1A\u88AB\u5217\u62C9\u4F38\u6216\u538B\u6241\uFF1B\r\n   \u540C\u65F6\u7EDF\u4E00 select \u4E0E\u5916\u5C42 suggestion \u7684 32px \u9AD8\u5EA6\uFF0C\u907F\u514D\u7BAD\u5934\u4E2D\u5FC3\u504F\u79BB\u5B57\u6BB5\u4E2D\u5FC3\u3002 */\r\n.asone-panel .kv-grid .v > .settings-select,\r\n.asone-panel .kv-grid .v > .settings-suggestion {\r\n  display: flex;\r\n  flex: 0 1 420px;\r\n  width: min(100%, 420px);\r\n  min-width: 0;\r\n  height: 32px;\r\n}\r\n.asone-panel .kv-grid .v > .settings-select > .settings-select-trigger,\r\n.asone-panel .kv-grid .v > .settings-suggestion {\r\n  width: 100%;\r\n}\r\n/* portal \u6D6E\u5C42\uFF1A\u5BBD\u5EA6\u7531 PopoverField \u6309\u951A\u70B9/\u89C6\u53E3\u8BA1\u7B97\uFF1B\u9009\u9879\u6C38\u4E0D nowrap \u622A\u65AD\u3002 */\r\n.settings-popover {\r\n  position: fixed;\r\n  z-index: 10000;\r\n  display: flex;\r\n  flex-direction: column;\r\n  box-sizing: border-box;\r\n  overflow: hidden;\r\n  padding: 5px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 10px;\r\n  background: var(--surface);\r\n  color: var(--text);\r\n  box-shadow: 0 12px 36px var(--shadow), 0 2px 8px rgb(0 0 0 / 16%);\r\n  overscroll-behavior: contain;\r\n  animation: settings-popover-in 100ms ease-out;\r\n}\r\n@keyframes settings-popover-in {\r\n  from { opacity: 0; transform: translateY(-3px); }\r\n  to { opacity: 1; transform: translateY(0); }\r\n}\r\n.settings-picker-options {\r\n  min-height: 0;\r\n  overflow-y: auto;\r\n  overscroll-behavior: contain;\r\n  scrollbar-gutter: stable;\r\n}\r\n/* \u591A\u503C\u8F93\u5165\uFF08chip\uFF09\u2014\u2014 2026-12-17 EditHere \u6279\u6CE8\uFF1A\r\n   \u300C\u8FD9\u91CC\u662F\u591A\u4E2A\u503C\u4E0D\u662F\u5355\u4E2A\u503C\u300D(`retry.codes`)\u3002\u5916\u89C2\u5BF9\u9F50 .input \u7684\u9AD8\u5EA6\u4E0E\u5706\u89D2\uFF0C\r\n   chip \u5185\u8054\u6362\u884C\uFF1B\u8F93\u5165\u6846\u672C\u8EAB\u65E0\u8FB9\u6846\uFF0C\u5360\u6EE1\u5269\u4F59\u5BBD\u5EA6\u3002 */\r\n.asone-panel .mv-input {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  align-items: center;\r\n  gap: 4px;\r\n  box-sizing: border-box;\r\n  min-height: 32px;\r\n  width: 100%;\r\n  padding: 3px 6px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  background: var(--surface);\r\n  cursor: text;\r\n}\r\n.asone-panel .mv-input:focus-within {\r\n  border-color: var(--accent);\r\n}\r\n.asone-panel .mv-input.is-disabled {\r\n  opacity: 0.55;\r\n  cursor: not-allowed;\r\n}\r\n.asone-panel .mv-chip {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 2px;\r\n  max-width: 100%;\r\n  padding: 1px 2px 1px 7px;\r\n  border-radius: 4px;\r\n  background: var(--accent-soft);\r\n  color: var(--accent);\r\n  font-size: 12px;\r\n  line-height: 1.6;\r\n}\r\n.asone-panel .mv-chip-text {\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .mv-chip-del {\r\n  border: 0;\r\n  padding: 0 4px;\r\n  background: transparent;\r\n  color: inherit;\r\n  font-size: 13px;\r\n  line-height: 1;\r\n  cursor: pointer;\r\n  border-radius: 3px;\r\n}\r\n.asone-panel .mv-chip-del:hover:not(:disabled) {\r\n  background: var(--surface-hover);\r\n}\r\n.asone-panel .mv-field {\r\n  flex: 1 1 80px;\r\n  min-width: 80px;\r\n  padding: 2px 4px;\r\n  border: 0;\r\n  outline: none;\r\n  background: transparent;\r\n  color: var(--text);\r\n  font: inherit;\r\n}\r\n.settings-select-option {\r\n  display: flex;\r\n  align-items: flex-start;\r\n  gap: 10px;\r\n  box-sizing: border-box;\r\n  width: 100%;\r\n  padding: 9px 10px;\r\n  border-radius: 6px;\r\n  color: var(--text);\r\n  cursor: pointer;\r\n  outline: none;\r\n  overflow-wrap: anywhere;\r\n  user-select: none;\r\n}\r\n.settings-select-option + .settings-select-option {\r\n  margin-top: 2px;\r\n}\r\n.settings-select-option.is-active {\r\n  background: var(--surface-hover);\r\n}\r\n.settings-select-option.is-selected {\r\n  color: var(--accent);\r\n  background: var(--accent-soft);\r\n}\r\n.settings-select-option[aria-disabled="true"] {\r\n  opacity: 0.45;\r\n  cursor: not-allowed;\r\n}\r\n/* \u5019\u9009\u5206\u7EC4\u6807\u9898\uFF08\u5185\u7F6E\u97F3 / \u81EA\u9009\u97F3\u9891\uFF09\uFF1A\u7EAF\u89C6\u89C9\u5206\u9694\uFF0C\u4E0D\u53C2\u4E0E\u952E\u76D8\u5BFC\u822A\u4E0E\u9009\u62E9\u3002 */\r\n.asone-panel .settings-suggestion-group {\r\n  padding: 10px 10px 4px;\r\n  font-size: 12px;\r\n  color: var(--text-muted);\r\n  user-select: none;\r\n}\r\n.asone-panel .settings-suggestion-group + .settings-select-option {\r\n  margin-top: 2px;\r\n}\r\n.settings-select-option > svg {\r\n  flex: 0 0 auto;\r\n  margin-top: 2px;\r\n}\r\n.settings-select-option-main {\r\n  display: flex;\r\n  flex: 1 1 auto;\r\n  flex-direction: column;\r\n  gap: 3px;\r\n  min-width: 0;\r\n}\r\n.settings-select-option-label {\r\n  font-size: 13px;\r\n  line-height: 1.45;\r\n  white-space: normal;\r\n  overflow-wrap: anywhere;\r\n}\r\n.settings-select-option-desc {\r\n  color: var(--text-soft);\r\n  font-family: var(--mono);\r\n  font-size: 11px;\r\n  line-height: 1.5;\r\n  white-space: normal;\r\n  overflow-wrap: anywhere;\r\n}\r\n/* \u5019\u9009\u9879\u8BD5\u542C\u6309\u94AE\uFF08\u25B6/\u23F8\uFF09\uFF1B\u64AD\u653E\u4E2D\u9AD8\u4EAE\u3002 */\r\n.asone-panel .settings-suggestion-preview {\r\n  flex: 0 0 auto;\r\n  display: inline-flex;\r\n  align-items: center;\r\n  justify-content: center;\r\n  width: 26px;\r\n  height: 26px;\r\n  margin-left: 6px;\r\n  border: 1px solid var(--border-soft);\r\n  border-radius: 6px;\r\n  background: var(--surface-input);\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 1;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .settings-suggestion-preview:hover {\r\n  border-color: var(--accent);\r\n  color: var(--accent);\r\n}\r\n.asone-panel .settings-suggestion-preview.is-playing {\r\n  border-color: var(--accent);\r\n  background: var(--accent-soft);\r\n  color: var(--accent);\r\n}\r\n.settings-picker-popover {\r\n  max-height: min(420px, calc(100vh - 24px));\r\n}\r\n.settings-select-popover {\r\n  padding: 5px;\r\n}\r\n.picker-status {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  padding: 9px 10px;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 1.5;\r\n  overflow-wrap: anywhere;\r\n}\r\n.picker-status.is-error {\r\n  color: var(--bad);\r\n}\r\n.target-popover-search {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  padding: 2px 2px 7px;\r\n  margin-bottom: 5px;\r\n  border-bottom: 1px solid var(--border-soft);\r\n}\r\n.target-popover-search > .input {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  background: var(--surface-input);\r\n}\r\n.target-popover-count {\r\n  flex: 0 0 auto;\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n  white-space: nowrap;\r\n}\r\n.settings-picker-spinner {\r\n  display: inline-block;\r\n  flex: 0 0 auto;\r\n  width: 12px;\r\n  height: 12px;\r\n  border: 2px solid color-mix(in srgb, currentColor 25%, transparent);\r\n  border-top-color: currentColor;\r\n  border-radius: 50%;\r\n  animation: settings-spin 700ms linear infinite;\r\n}\r\n@keyframes settings-spin { to { transform: rotate(360deg); } }\r\n.settings-target-option {\r\n  align-items: center;\r\n}\r\n.target-kind-icon {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  justify-content: center;\r\n  flex: 0 0 auto;\r\n  width: 28px;\r\n  height: 28px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  color: var(--text-soft);\r\n  background: var(--surface-deep);\r\n  font-size: 11px;\r\n}\r\n.target-kind-icon.is-group {\r\n  color: var(--accent);\r\n  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));\r\n  background: var(--accent-soft);\r\n}\r\n.settings-session-silent {\r\n  border-bottom: 1px solid var(--border-soft);\r\n  border-radius: 6px 6px 0 0;\r\n  margin-bottom: 4px;\r\n  padding-bottom: 11px;\r\n}\r\n/* \u53EF\u624B\u586B\u5019\u9009\uFF1A\u8F93\u5165\u663E\u793A\u5C42\u4E0E\u7BAD\u5934\u5408\u5E76\u6210\u5355\u4E00\u9009\u62E9\u5668\uFF0C\u907F\u514D\u300C\u9009\u62E9\u300D\u6309\u94AE\u50CF\u7B2C\u4E8C\u5217\u72EC\u7ACB\u5B57\u6BB5\u3002\r\n   \u771F\u5B9E input \u900F\u660E\u627F\u8F7D\u53EF\u7F16\u8F91/\u8868\u5355\u503C\uFF0C\u8986\u76D6\u5C42\u8D1F\u8D23\u5C55\u793A\u5B8C\u6574\u5019\u9009\u540D\uFF1B\u7BAD\u5934\u59CB\u7EC8\u5782\u76F4\u5C45\u4E2D\u3002 */\r\n/* \u8F93\u5165\u663E\u793A\u5C42\u4E0E\u7BAD\u5934\u5408\u5E76\u6210\u5355\u4E00\u9009\u62E9\u5668\u3002\u5B9E\u9645\u5C3A\u5BF8\u53EA\u7531\u5168\u5C40 .input \u89C4\u5219\u51B3\u5B9A\uFF0C\r\n   \u907F\u514D\u7EE7\u627F\u5BBF\u4E3B .kv-grid/.v \u7684\u884C\u76D2\u89C4\u5219\u9020\u6210 24px \u9AD8\u5EA6\u6216\u7BAD\u5934\u504F\u79FB\u3002 */\r\n.asone-panel .settings-suggestion {\r\n  display: inline-flex;\r\n  position: relative;\r\n  box-sizing: border-box;\r\n  align-items: center;\r\n  min-width: 0;\r\n  max-width: 100%;\r\n  height: 32px !important;\r\n  min-height: 32px !important;\r\n  margin: 0;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  background: var(--surface-input);\r\n  line-height: 30px;\r\n  transition: border-color 120ms ease, box-shadow 120ms ease;\r\n}\r\n.asone-panel .settings-suggestion:hover:not(.is-disabled) {\r\n  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));\r\n}\r\n.asone-panel .settings-suggestion:focus-within,\r\n.asone-panel .settings-suggestion.is-open {\r\n  border-color: var(--accent);\r\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent);\r\n}\r\n.asone-panel .settings-suggestion > .input {\r\n  position: absolute;\r\n  inset: 0;\r\n  width: 100%;\r\n  height: 100%;\r\n  min-width: 0;\r\n  border: 0;\r\n  padding: 0 34px 0 10px;\r\n  color: transparent;\r\n  caret-color: var(--text);\r\n  background: transparent;\r\n  box-shadow: none;\r\n  z-index: 1;\r\n}\r\n.asone-panel .settings-suggestion > .input:focus {\r\n  border-color: transparent;\r\n  box-shadow: none;\r\n  outline: none;\r\n}\r\n.asone-panel .settings-suggestion > .input:disabled {\r\n  cursor: not-allowed;\r\n}\r\n.asone-panel .settings-suggestion-value {\r\n  min-width: 0;\r\n  padding: 0 34px 0 10px;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n  color: var(--text);\r\n  font-size: 13px;\r\n  line-height: 30px;\r\n  pointer-events: none;\r\n}\r\n.asone-panel .settings-suggestion-trigger {\r\n  position: absolute;\r\n  z-index: 2;\r\n  top: 1px;\r\n  right: 1px;\r\n  display: inline-flex;\r\n  align-items: center;\r\n  justify-content: center;\r\n  width: 30px;\r\n  height: 28px !important;\r\n  min-height: 28px !important;\r\n  line-height: 28px !important;\r\n  padding: 0;\r\n  border: 0;\r\n  border-radius: 5px;\r\n  color: var(--text-soft);\r\n  background: transparent;\r\n  cursor: pointer;\r\n}\r\n.asone-panel .settings-suggestion-trigger:hover:not(:disabled) {\r\n  color: var(--text);\r\n  background: var(--surface-hover);\r\n}\r\n.asone-panel .settings-suggestion-trigger[aria-expanded="true"] svg {\r\n  transform: rotate(180deg);\r\n}\r\n.asone-panel .settings-suggestion-trigger svg {\r\n  transition: transform 120ms ease;\r\n}\r\n.asone-panel .settings-suggestion:has(.input:disabled) {\r\n  opacity: 0.55;\r\n}\r\n.settings-suggestion-current {\r\n  flex: 0 0 auto;\r\n  padding: 1px 6px;\r\n  border-radius: 999px;\r\n  color: var(--accent);\r\n  background: var(--accent-soft);\r\n  font-size: 11px;\r\n}\r\n.asone-panel .picker-input-shell {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .picker-input-shell > .input {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  background: var(--surface-input);\r\n}\r\n.asone-panel .settings-picker-trigger {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  justify-content: center;\r\n  gap: 5px;\r\n  flex: 0 0 auto;\r\n  height: 32px;\r\n  padding: 0 10px;\r\n  background: var(--surface-input);\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .settings-picker-trigger[aria-expanded="true"] {\r\n  color: var(--accent);\r\n  border-color: var(--accent);\r\n}\r\n/* \u9875\u9762\u4FE1\u606F\u5C42\u7EA7\uFF1A\u5361\u7247\u6807\u9898\u4E0B\u589E\u52A0\u4EFB\u52A1\u5BFC\u8BED\uFF0C\u5B57\u6BB5\u4E0D\u518D\u662F\u4E00\u6574\u7247\u65E0\u5206\u7EC4\u7684\u952E\u503C\u8868\u3002 */\r\n.asone-panel .setting-card-intro {\r\n  margin: 5px 0 0;\r\n  color: var(--text-soft);\r\n  font-size: 12px;\r\n  line-height: 1.6;\r\n}\r\n.asone-panel .card-count-pill {\r\n  flex: 0 0 auto;\r\n  padding: 2px 8px;\r\n  border: 1px solid var(--border-soft);\r\n  border-radius: 999px;\r\n  color: var(--text-soft);\r\n  font-size: 11px;\r\n  white-space: nowrap;\r\n}\r\n@media (max-width: 600px) {\r\n  /* \u624B\u673A\u6539\u4E3A\u201C\u6807\u7B7E\u5728\u4E0A\u3001\u63A7\u4EF6\u5728\u4E0B\u201D\uFF0C\u5F7B\u5E95\u79FB\u9664 172px \u6807\u7B7E\u5217\u5BF9\u4E0B\u62C9\u7684\u6324\u538B\u3002 */\r\n  .asone-panel .settings-page .kv-grid {\r\n    grid-template-columns: minmax(0, 1fr);\r\n    gap: 4px;\r\n    margin-bottom: 14px;\r\n  }\r\n  .asone-panel .settings-page .kv-grid .k {\r\n    line-height: 1.4;\r\n    min-height: 0;\r\n    padding-top: 4px;\r\n    white-space: normal;\r\n  }\r\n  .asone-panel .settings-page .kv-grid .v {\r\n    min-width: 0;\r\n  }\r\n  .asone-panel .kv-grid .v > .input,\r\n  .asone-panel .kv-grid .v > .selectInput,\r\n  .asone-panel .kv-grid .v > .settings-select,\r\n  .asone-panel .kv-grid .v > .settings-suggestion {\r\n    width: 100%;\r\n    max-width: 100%;\r\n  }\r\n  .settings-popover {\r\n    border-radius: 8px;\r\n  }\r\n  .asone-panel .settings-suggestion-trigger {\r\n    padding: 0 8px;\r\n  }\r\n}\r\n@media (prefers-reduced-motion: reduce) {\r\n  .settings-popover { animation: none; }\r\n  .settings-picker-spinner { animation-duration: 1600ms; }\r\n  .asone-panel .settings-select-caret { transition: none; }\r\n}\r\n\r\n/* \u2500\u2500 Bot \u8BBE\u7F6E\u9875\uFF1A\u767D\u5E95\u9ED1\u5B57\u63A7\u4EF6\uFF08\u7528\u6237 m11110 2026-12-01 \u622A\u56FE\u5B9A\u6848\uFF09 \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\r\n * \u7528\u6237\u660E\u786E\u8981\u6C42 Bot \u8BBE\u7F6E\u9875\u7684\u6240\u6709\u4E0B\u62C9/\u5F39\u5C42\u56FA\u5B9A\u767D\u5E95\u9ED1\u5B57\uFF0C**\u4E0D\u8DDF\u968F\u6DF1\u8272\u4E3B\u9898\u53D8\u6697**\uFF1B\r\n * \u4E3B\u9009\u9879\u9ED1\u8272\u3001\u6B21\u8981\u8BF4\u660E\u6DF1\u7070\u5C0F\u5B57\u3002\u5F39\u5C42\u8D70 portal \u6302\u5728 body\uFF0C\u7956\u5148\u4F5C\u7528\u57DF\u591F\u4E0D\u5230\uFF0C\r\n * \u6240\u4EE5\u7531 SettingsSelect/SuggestionInput \u7684 popoverClassName \u628A .bot-popover\r\n * \u5E26\u5230\u5F39\u5C42\u6839\u8282\u70B9\uFF1B\u89E6\u53D1\u6309\u94AE/\u8F93\u5165\u6846\u7528 bot tab \u5BB9\u5668\u7684 .bot-settings \u9650\u5B9A\u3002\r\n * \u53EA\u5F71\u54CD Bot \u8BBE\u7F6E\u9875\uFF0C\u4E0D\u6539\u5176\u5B83\u9875\u9762\u4E0B\u62C9\u3002 */\r\n.asone-panel .bot-settings .settings-select-trigger,\r\n.asone-panel .bot-settings .settings-suggestion > .input,\r\n.asone-panel .bot-settings .selectInput,\r\n.asone-panel .bot-settings .input {\r\n  background: #fff;\r\n  color: #111;\r\n  border-color: #c5ccd6;\r\n}\r\n.asone-panel .bot-settings .settings-select-trigger:hover:not(:disabled) {\r\n  background: #f3f6fa;\r\n  border-color: #aab4c2;\r\n}\r\n.asone-panel .bot-settings .settings-select-caret,\r\n.asone-panel .bot-settings .settings-suggestion-trigger,\r\n.asone-panel .bot-settings .settings-suggestion-value {\r\n  color: #333;\r\n}\r\n.asone-panel .bot-settings .settings-suggestion.is-open > .input:focus,\r\n.asone-panel .bot-settings .settings-select-trigger[aria-expanded="true"] {\r\n  border-color: #6b7a90;\r\n  box-shadow: 0 0 0 3px rgb(107 122 144 / 18%);\r\n}\r\n.settings-popover.bot-popover {\r\n  background: #fff;\r\n  color: #111;\r\n  border-color: #c5ccd6;\r\n  box-shadow: 0 12px 36px rgb(15 23 42 / 22%), 0 2px 8px rgb(15 23 42 / 14%);\r\n}\r\n.settings-popover.bot-popover .settings-select-option {\r\n  color: #111;\r\n}\r\n.settings-popover.bot-popover .settings-select-option.is-active {\r\n  background: #eef2f7;\r\n}\r\n.settings-popover.bot-popover .settings-select-option.is-selected {\r\n  color: #111;\r\n  background: #e3e9f2;\r\n}\r\n.settings-popover.bot-popover .settings-select-option-label {\r\n  color: #111;\r\n  font-weight: 500;\r\n}\r\n.settings-popover.bot-popover .settings-select-option-desc {\r\n  color: #5b6472;\r\n}\r\n.settings-popover.bot-popover .settings-suggestion-current {\r\n  color: #111;\r\n  background: #e3e9f2;\r\n}\r\n.settings-popover.bot-popover .target-popover-search > .input,\r\n.settings-popover.bot-popover .settings-suggestion-search {\r\n  background: #fff;\r\n  color: #111;\r\n  border-color: #c5ccd6;\r\n}\r\n.settings-popover.bot-popover .target-popover-count,\r\n.settings-popover.bot-popover .picker-status {\r\n  color: #5b6472;\r\n}\r\n.settings-popover.bot-popover .settings-select-caret {\r\n  color: #333;\r\n}\r\n\r\n/* \u4E3B\u4EBA\u7ED1\u5B9A\u5361\uFF08\xA7F\uFF09\uFF1A\u5F53\u524D\u4E3B\u4EBA\u4E00\u884C = openid \u7801 + \u5DF2\u7ED1\u5B9A/\u672A\u7ED1\u5B9A pill\uFF1B\u76EE\u6807\u662F\u53EA\u8BFB\u5217\u8868\u3002 */\r\n.asone-panel .bot-owner-value {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  flex-wrap: wrap;\r\n  min-width: 0;\r\n}\r\n.asone-panel .bot-owner-value > .setting-key {\r\n  overflow-wrap: anywhere;\r\n}\r\n.asone-panel .bot-owner-targets {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 4px;\r\n  margin: 0;\r\n  padding: 0;\r\n  list-style: none;\r\n}\r\n/* \u901A\u77E5\u76EE\u6807\u884C\uFF1Alabel + \u590D\u5236\u6309\u94AE\u540C\u884C\uFF08\u7528\u6237 2026-12-02 23:24 \u5B9A\u6848\uFF09\u3002 */\r\n.asone-panel .bot-owner-targets li {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n}\r\n.asone-panel .bot-owner-targets li > .setting-key {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n  overflow-wrap: anywhere;\r\n}\r\n/* \u5237\u65B0\u6635\u79F0\u6309\u94AE\u533A\uFF08\u7528\u6237 2026-12-02 23:24 \u5B9A\u6848\uFF09\uFF1A\u6309\u94AE + \u7ED3\u679C\u63D0\u793A\u4E00\u884C\u3002 */\r\n.asone-panel .bot-owner-refresh {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 10px;\r\n  margin-top: 10px;\r\n}\r\n/* \u89E3\u9664\u4E3B\u4EBA\u7ED1\u5B9A\u6309\u94AE\u632A\u5230\u300C\u5F53\u524D\u4E3B\u4EBA\u300D\u884C\u5C3E\uFF082026-12-06 EditHere\uFF09\u3002 */\r\n.asone-panel .bot-owner-unbind {\r\n  margin-left: 8px;\r\n}\r\n\r\n/* QQ \u83DC\u5355 / \u6307\u4EE4\u9762\u677F**\u53EA\u8BFB**\u5C55\u793A\u533A\uFF08\u7528\u6237 m21111 / m21115 \u5B9A\u6848\uFF09\uFF1A\u8BF4\u660E +\r\n   \u300C\u8BFB\u53D6\u5F53\u524D\u83DC\u5355\u300D\u6309\u94AE + \u83DC\u5355/\u9762\u677F\u6E05\u5355\u3002\u5931\u8D25\u884C\u4ECD\u8D70 ui-err \u7EA2\u8272\u3002 */\r\n.asone-panel .command-panel-sync {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 8px;\r\n  margin-top: 10px;\r\n}\r\n.asone-panel .command-panel-actions {\r\n  display: flex;\r\n  gap: 8px;\r\n}\r\n.asone-panel .command-panel-result {\r\n  margin: 6px 0 0;\r\n  font-size: 12px;\r\n  color: var(--text-secondary, var(--text));\r\n}\r\n.asone-panel .command-panel-msg {\r\n  margin: 0;\r\n}\r\n/* \u8BFB\u5230\u7684\u83DC\u5355\u9879 / \u9762\u677F\u6E05\u5355\uFF1A\u6BCF\u884C\u4E00\u4E2A\uFF0C\u540D\u79F0\u7B49\u5BBD\u663E\u793A\u3001\u8BF4\u660E\u5F31\u5316\u3002 */\r\n.asone-panel .command-panel-read {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 4px;\r\n}\r\n.asone-panel .command-panel-list {\r\n  margin: 4px 0 0;\r\n  padding-left: 18px;\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 2px;\r\n  font-size: 12px;\r\n}\r\n.asone-panel .command-panel-list li {\r\n  min-width: 0;\r\n  overflow-wrap: anywhere;\r\n}\r\n\r\n/* \u81EA\u52A8\u7B7E\u5230\u540D\u5355\uFF08\xA7C2\uFF09\uFF1A\u8D26\u53F7\u4E00\u884C + \u5176\u4E0B\u6E38\u620F UID \u4E00\u884C\u3002 */\r\n.asone-panel .bot-signin-list {\r\n  display: flex;\r\n  flex-direction: column;\r\n  gap: 8px;\r\n}\r\n.asone-panel .bot-signin-account {\r\n  padding: 8px 10px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  background: var(--surface-layer, var(--surface));\r\n}\r\n.asone-panel .bot-signin-account-name {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 8px;\r\n  flex-wrap: wrap;\r\n  font-size: 13px;\r\n  color: var(--text);\r\n}\r\n.asone-panel .bot-signin-account-games {\r\n  margin-top: 4px;\r\n  font-size: 12px;\r\n  color: var(--text-soft, #5b6472);\r\n  overflow-wrap: anywhere;\r\n}\r\n\r\n/* \u7B7E\u5230\u8D26\u53F7\u884C\uFF08task-57 / \u7528\u6237 m17546\uFF09\uFF1A\u6807\u9898 + \u81EA\u52A8\u7B7E\u5230\u5F00\u5173 + \u5220\u9664\u6309\u94AE\u3002 */\r\n.asone-panel .signin-account-title {\r\n  font-size: 13px;\r\n  color: var(--text);\r\n  overflow-wrap: anywhere;\r\n}\r\n.asone-panel .signin-toggle {\r\n  display: inline-flex;\r\n  align-items: center;\r\n  gap: 4px;\r\n  font-size: 12px;\r\n  color: var(--text-soft, #5b6472);\r\n  cursor: pointer;\r\n  white-space: nowrap;\r\n}\r\n.asone-panel .signin-toggle input[type="checkbox"] {\r\n  margin: 0;\r\n}\r\n/* 2026-12-06 EditHere\uFF1A\u300C\u9AD8\u7EA7 / \u624B\u52A8\u6DFB\u52A0\u300D\u6298\u53E0\u533A UI \u79FB\u9664\uFF0C\r\n   .signin-advanced \u76F8\u5173\u6837\u5F0F\u4E00\u5E76\u5220\u9664\uFF08\u540E\u7AEF\u51FD\u6570/\u72B6\u6001\u4FDD\u7559\uFF09\u3002 */\r\n\r\n/* yunzai \u8FDB\u7A0B\u72B6\u6001\uFF08\xA7G\uFF1B2026-12-06 EditHere\uFF1A\u4ECE\u5361\u7247\u9876\u90E8\u632A\u5230\u300C\u81EA\u542F\u52A8\u300D\u884C\u5C3E\uFF09\uFF1A\r\n   \u5931\u8D25\u539F\u56E0\u6765\u81EA supervisor\uFF0C\u53EA\u8BFB\u7070\u5B57\u3002 */\r\n.asone-panel .bot-yunzai-status {\r\n  margin-left: 10px;\r\n  color: var(--text-soft, #5b6472);\r\n}\r\n/* \u4EFB\u52A1 B\uFF08lead m09058\uFF09\uFF1A\u7ED1\u5B9A\u884C value \u884C\uFF08\u6587\u672C + \u590D\u5236\u6309\u94AE\uFF09\u4E0E\u6B21\u8981 id\u3002 */\r\n.asone-panel .binding-readonly-value-row {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .binding-readonly-secondary {\r\n  font-size: 11px;\r\n  color: var(--text-soft, #5b6472);\r\n  overflow-wrap: anywhere;\r\n}\r\n.asone-panel .copy-btn {\r\n  flex: 0 0 auto;\r\n  font-size: 11px;\r\n  padding: 2px 8px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  background: var(--surface-layer, var(--surface));\r\n  color: var(--text-soft, #5b6472);\r\n  cursor: pointer;\r\n}\r\n.asone-panel .copy-btn:hover {\r\n  color: var(--text);\r\n  border-color: var(--accent, var(--border));\r\n}\r\n.asone-panel .copy-btn.is-copied {\r\n  color: var(--ok, #2e9e5b);\r\n  border-color: var(--ok, #2e9e5b);\r\n}\r\n\r\n.asone-panel .bot-file-library-card {\r\n  margin-top: 14px;\r\n}\r\n/* \u6587\u4EF6\u5E93\u4E24\u680F\uFF08\u7528\u6237 2026-12-01 \u6279 2 \u5B9A\u6848\uFF09\uFF1A\u4EBA\u8BBE\u5361 / \u63D0\u793A\u97F3\u540C\u65F6\u5C55\u793A\uFF0C\u7A84\u5C4F\u81EA\u52A8\u4E00\u5217\u3002\r\n   \u539F\u6765\u7684\u300C\u7C7B\u578B\u300D\u4E0B\u62C9\u5DF2\u79FB\u9664\uFF0C\u4E24\u680F\u5404\u81EA\u5E26\u6807\u9898\u3001\u6587\u4EF6\u6570\u4E0E\u4E0A\u4F20\u6309\u94AE\u3002 */\r\n.asone-panel .bot-file-groups {\r\n  display: grid;\r\n  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));\r\n  gap: 16px;\r\n}\r\n.asone-panel .bot-file-group {\r\n  min-width: 0;\r\n  padding: 10px 12px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 8px;\r\n  background: var(--surface-layer, var(--surface));\r\n}\r\n.asone-panel .bot-file-group-head {\r\n  display: flex;\r\n  align-items: baseline;\r\n  justify-content: space-between;\r\n  gap: 8px;\r\n  margin-bottom: 8px;\r\n}\r\n.asone-panel .bot-file-group-head h3 {\r\n  margin: 0;\r\n  font-size: 13px;\r\n  font-weight: 600;\r\n}\r\n.asone-panel .bot-file-group-count {\r\n  flex: 0 0 auto;\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .bot-file-library-toolbar {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  align-items: center;\r\n  gap: 10px;\r\n  margin-bottom: 10px;\r\n}\r\n.asone-panel .bot-file-library-list {\r\n  display: grid;\r\n  grid-template-columns: minmax(0, 1fr);\r\n  gap: 6px;\r\n  margin-bottom: 10px;\r\n}\r\n.asone-panel .bot-file-row {\r\n  display: flex;\r\n  align-items: center;\r\n  min-width: 0;\r\n  gap: 10px;\r\n  padding: 7px 10px;\r\n  border: 1px solid var(--border);\r\n  border-radius: 6px;\r\n  background: var(--surface-layer, var(--surface));\r\n}\r\n.asone-panel .bot-file-name {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n}\r\n.asone-panel .bot-file-title {\r\n  display: block;\r\n  overflow: hidden;\r\n  text-overflow: ellipsis;\r\n  white-space: nowrap;\r\n  font-size: 13px;\r\n}\r\n.asone-panel .bot-file-meta {\r\n  display: block;\r\n  margin-top: 2px;\r\n  font-size: 11px;\r\n  color: var(--text-soft);\r\n}\r\n.asone-panel .bot-file-actions {\r\n  display: flex;\r\n  gap: 6px;\r\n  flex: 0 0 auto;\r\n}\r\n.asone-panel .bot-file-rename {\r\n  display: grid;\r\n  grid-template-columns: 90px minmax(0, 1fr);\r\n  gap: 10px;\r\n  align-items: start;\r\n  padding-top: 10px;\r\n  border-top: 1px solid var(--border);\r\n}\r\n.asone-panel .bot-file-rename .v {\r\n  display: flex;\r\n  flex-wrap: wrap;\r\n  gap: 8px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .bot-file-rename .input {\r\n  flex: 1 1 220px;\r\n  min-width: 0;\r\n}\r\n\r\n.asone-panel .visually-hidden {\r\n  position: absolute;\r\n  width: 1px;\r\n  height: 1px;\r\n  padding: 0;\r\n  margin: -1px;\r\n  overflow: hidden;\r\n  clip: rect(0 0 0 0);\r\n  white-space: nowrap;\r\n  border: 0;\r\n}\r\n\r\n@media (max-width: 600px) {\r\n  .asone-panel .bot-file-row {\r\n    flex-wrap: wrap;\r\n  }\r\n  .asone-panel .bot-file-name {\r\n    flex: 1 1 100%;\r\n  }\r\n  .asone-panel .bot-file-rename {\r\n    grid-template-columns: 1fr;\r\n  }\r\n}\r\n\r\n/* \u56FE\u7247\u7559\u5B58\u5361\uFF08\u7528\u6237 2026-12-02 \u5B9A\u6848\uFF09\uFF1A\u4E24\u4E2A\u6570\u5B57\u8F93\u5165\u5E76\u5217\u6392\u5E03\uFF0C\u7A84\u89C6\u53E3\u81EA\u52A8\u5806\u53E0\uFF1B\r\n * \u590D\u7528 .card/.setting-card/.input/.setting-card-intro\uFF0C\u53EA\u6709\u5E03\u5C40\u662F\u65B0\u7684\u3002 */\r\n.asone-panel .bot-settings .media-keep-cols {\r\n  display: grid;\r\n  grid-template-columns: repeat(2, minmax(0, 1fr));\r\n  gap: 12px 16px;\r\n}\r\n.asone-panel .bot-settings .media-keep-item {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 10px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .bot-settings .media-keep-item > .k {\r\n  flex: 0 0 auto;\r\n  min-width: 96px;\r\n}\r\n.asone-panel .bot-settings .media-keep-control {\r\n  display: flex;\r\n  align-items: center;\r\n  gap: 6px;\r\n  min-width: 0;\r\n}\r\n.asone-panel .bot-settings .media-keep-control .input {\r\n  flex: 1 1 auto;\r\n  min-width: 0;\r\n}\r\n.asone-panel .bot-settings .media-keep-unit {\r\n  color: var(--text-soft, #8a93a3);\r\n  font-size: 12px;\r\n  white-space: nowrap;\r\n}\r\n@media (max-width: 640px) {\r\n  .asone-panel .bot-settings .media-keep-cols {\r\n    grid-template-columns: 1fr;\r\n  }\r\n}\r\n\r\n/* Markdown \u957F\u56FE\u5B57\u4F53\u5361\uFF08\u7528\u6237 2026-12-06 m25767 \u5B9A\u6848\uFF1A\u5B57\u4F53\u8DEF\u5F84\u4E5F\u505A\u8BBE\u7F6E\u9879\uFF09\uFF1A\r\n   \u8DEF\u5F84\u5B58\u5728\u6027\u63D0\u793A\uFF08\u7EFF=\u5DF2\u627E\u5230 / \u9EC4=\u6587\u4EF6\u4E0D\u5B58\u5728\uFF09+ \u5B57\u4F53\u76EE\u5F55\u56DE\u663E\u884C\u3002\r\n   \u63D0\u793A\u884C\u8981\u80FD\u6298\u884C\uFF08\u957F\u8DEF\u5F84\uFF09\uFF0C\u6240\u4EE5\u4E0D\u7528 inline-block/nowrap \u7684 .pill\u3002 */\r\n.asone-panel .md-font-hint {\r\n  margin-left: 8px;\r\n  font-size: 12px;\r\n  color: var(--text-soft, #8a93a3);\r\n  overflow-wrap: anywhere;\r\n}\r\n.asone-panel .md-font-hint.is-ok {\r\n  color: var(--ok);\r\n}\r\n.asone-panel .md-font-hint.is-warn {\r\n  color: var(--warn);\r\n}\r\n.asone-panel .md-font-dir {\r\n  margin: 8px 0 0;\r\n  font-size: 12px;\r\n  color: var(--text-soft, #8a93a3);\r\n  overflow-wrap: anywhere;\r\n}\r\n\r\n:root {\r\n  /*\r\n   * \u8C03\u8272\u677F:\u6240\u6709\u989C\u8272\u90FD\u53D6\u81EA DSH \u5BBF\u4E3B\u4E3B\u9898\u4EE4\u724C\u5C42(--dsw-alias-*)\u3002\r\n   * dsh-ui-appearance \u8986\u76D6\u7684\u6B63\u662F\u540C\u4E00\u5C42\u4EE4\u724C,\u6240\u4EE5\u5B83\u6362\u914D\u8272\u65B9\u6848/\u6362\u76AE\u80A4\u65F6,\r\n   * \u9762\u677F\u6574\u4F53\u5B9E\u65F6\u8DDF\u968F,\u4E0D\u9700\u8981\u5728\u8FD9\u91CC\u5199\u6B7B\u4EFB\u4F55\u4E00\u4E2A\u989C\u8272\u3002\r\n   * \u9017\u53F7\u540E\u7684 hex \u53EA\u662F\u300C\u72EC\u7ACB Electron(\u6CA1\u6709 DSH \u5BBF\u4E3B\u3001\u6CA1\u6709\u4EE4\u724C)\u300D\u7684\u515C\u5E95\u503C,\r\n   * \u5728 DSH \u4E0B\u6C38\u8FDC\u4E0D\u4F1A\u88AB\u7528\u5230\u3002\r\n   */\r\n  --bg: var(--dsw-alias-bg-base, #101722);\r\n  /*\r\n   * \u80CC\u666F\u5C42(\u4E0D\u662F\u9762\u677F\u5C42):dsh-ui-appearance \u5F00\u4E86\u58C1\u7EB8/\u89C6\u9891\u65F6\u4F1A\u628A\r\n   * --dsw-alias-bg-base \u5199\u6210 transparent,\u4E8E\u662F\u8FD9\u4E00\u5C42\u76F4\u63A5\u900F\u51FA\u80CC\u666F\u56FE,\r\n   * \u9876\u680F\u7528\u5B83\u5C31\u300C\u8DDF\u968F\u80CC\u666F\u300D\u800C\u4E0D\u662F\u300C\u8DDF\u968F\u9762\u677F\u300D\u3002\r\n   * \u515C\u5E95\u503C\u7ED9 transparent:\u72EC\u7ACB Electron \u91CC body \u81EA\u5DF1\u6709\u5E95\u8272,\u9876\u680F\u900F\u660E = \u4E0E body \u540C\u8272\u3002\r\n   */\r\n  --bg-base: var(--dsw-alias-bg-base, transparent);\r\n  --bg-card: var(--dsw-alias-bg-layer-1, #141b26);\r\n  --bg-deep: var(--dsw-alias-bg-layer-2, #10141a);\r\n  --border: var(--dsw-alias-border-l2, #2c3a4d);\r\n  --border-soft: var(--dsw-alias-border-l1, #22303f);\r\n  /*\r\n   * \u5B57\u8272\u4E09\u7EA7(2026-11-03 \u7528\u6237\u5B9A\u6848\u300C\u52A0\u5927\u9ED1\u5B57\u6BD4\u4F8B\u300D):\r\n   *   --text       \u4E3B\u5B57\u8272(label-primary)\u3002\u6D45\u8272\u4E3B\u9898\u4E0B\u5C31\u662F\u9ED1\u5B57,\u6DF1\u8272\u4E3B\u9898\u4E0B\u662F\u767D\u5B57\u3002\r\n   *   --text-soft  \u6B21\u5B57\u8272(label-secondary)\u3002\u53EA\u7559\u7ED9**\u8F85\u52A9\u8BF4\u660E**:\u63D0\u793A/\u6CE8\u91CA/\u526F\u6807\u9898/\u5360\u4F4D\u7B26\u3002\r\n   *   --dim        \u6700\u5F31(label-tertiary)\u3002\u53EA\u7559\u7ED9**\u88C5\u9970\u6027**\u5185\u5BB9:\u6298\u53E0\u7BAD\u5934\u3001\u7A7A\u6001\u3001\u8FB9\u6846\u65C1\u6CE8\u3002\r\n   *\r\n   * \u5206\u7EA7\u53E3\u5F84:**\u51E1\u662F\u300C\u4FE1\u606F\u300D\u90FD\u7528 --text** \u2014\u2014 \u6807\u9898\u3001\u6570\u503C\u3001\u540D\u79F0\u3001\u8868\u5934\u3001\u5B57\u6BB5\u540D\u3001\r\n   * \u5FBD\u6807\u3001\u6309\u94AE\u6587\u5B57\u3001\u8F93\u5165\u6846\u91CC\u7684\u5185\u5BB9\u3001\u8868\u683C\u5355\u5143\u683C\u503C\u4E00\u5F8B\u4E3B\u5B57\u8272;\r\n   * \u53EA\u6709\u300C\u8BF4\u660E\u300D\u624D\u964D\u7EA7,\u8BF4\u660E\u662F\u7ED9\u4EBA\u8BFB\u4E0A\u4E0B\u6587\u7528\u7684,\u4E0D\u8BE5\u8DDF\u4FE1\u606F\u62A2\u6CE8\u610F\u529B\u3002\r\n   * \u6539\u9020\u540E\u4E3B\u5B57\u8272\u5360\u6BD4 19% \u2192 66%,\u5F31\u8272\u53EA\u5269 63 \u5904\u3002\r\n   */\r\n  --text: var(--dsw-alias-label-primary, #e8eef5);\r\n  --text-soft: var(--dsw-alias-label-secondary, #cfe3f5);\r\n  --dim: var(--dsw-alias-label-tertiary, #8b94a3);\r\n  /* \u5F3A\u8C03\u8272\u9762\u4E0A\u7684\u5B57\u8272:\u63D2\u4EF6\u6309\u5F3A\u8C03\u8272\u7B97\u5BF9\u6BD4\u5EA6\u540E\u7ED9\u51FA */\r\n  --on-accent: var(--dsw-alias-label-primary-foreground, #f2f6fc);\r\n  --ok: var(--dsw-alias-state-success-primary, #5fbf7d);\r\n  --bad: var(--dsw-alias-state-error-primary, #e0685f);\r\n  --warn: var(--dsw-alias-state-warn-primary, #d9a441);\r\n  --accent: var(--dsw-alias-brand-primary, #4d6bfe);\r\n  --chip-bg: var(--dsw-alias-bg-layer-2, #232a33);\r\n  --fill: var(--dsw-alias-fill-l1, #1c2430);\r\n  /*\r\n   * \u73BB\u7483\u9762:\u8FD9\u91CC\u7EDD\u5BF9\u4E0D\u80FD\u518D\u53E0\u4E00\u6B21 alpha\u3002\r\n   * dsh-ui-appearance \u5728 surfaceAlpha < 1 \u65F6\u5DF2\u7ECF\u628A\u900F\u660E\u5EA6\u70D8\u7119\u8FDB\r\n   * --dsw-alias-bg-layer-1/2 \u4E0E --dsw-alias-interactive-bg-hover;\r\n   * \u9762\u677F\u82E5\u518D color-mix(..., transparent),\u5B9E\u9645\u4E0D\u900F\u660E\u5EA6\u4F1A\u8FDC\u4F4E\u4E8E\u7528\u6237\u8BBE\u5B9A\u503C,\r\n   * \u58C1\u7EB8\u4E0A\u6B63\u6587\u76F4\u63A5\u7CCA\u6389\u3002\u4EE4\u724C\u76F4\u63A5\u7528,\u65E7\u7684\u534A\u900F\u660E\u5199\u6CD5\u53EA\u7559\u4F5C\u72EC\u7ACB Electron \u7684\u515C\u5E95\u3002\r\n   */\r\n  --surface: var(--dsw-alias-bg-layer-1, color-mix(in srgb, #141b26 64%, transparent));\r\n  --surface-deep: var(--dsw-alias-bg-layer-2, color-mix(in srgb, #10141a 56%, transparent));\r\n  --surface-hover: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, #1f2732 72%, transparent));\r\n  /* \u72B6\u6001\u9762:\u989C\u8272\u6765\u81EA\u4EE4\u724C,\u53EA\u56FA\u5B9A\u6BD4\u4F8B */\r\n  --surface-ok: color-mix(in srgb, var(--ok) 12%, transparent);\r\n  --surface-bad: color-mix(in srgb, var(--bad) 12%, transparent);\r\n  --surface-warn: color-mix(in srgb, var(--warn) 12%, transparent);\r\n  --ok-line: color-mix(in srgb, var(--ok) 45%, transparent);\r\n  --bad-line: color-mix(in srgb, var(--bad) 45%, transparent);\r\n  --warn-line: color-mix(in srgb, var(--warn) 45%, transparent);\r\n  /* \u5F3A\u8C03\u9762 */\r\n  --accent-soft: color-mix(in srgb, var(--accent) 12%, transparent);\r\n  --accent-softer: color-mix(in srgb, var(--accent) 8%, transparent);\r\n  --accent-strong: color-mix(in srgb, var(--accent) 20%, transparent);\r\n  /* \u5361\u4E2D\u5361\uFF1A\u5916\u5C42 .card \u5DF2\u662F\u4E00\u5C42 surface\uFF0C\u5185\u5C42 binding-row \u518D\u53E0\u4E00\u5C42 surface-layer\u3002\r\n     \u7528\u4E3B\u9898 surface \u4E0E fill token \u6DF7\u8272\uFF0C**\u4E0D\u518D\u53E0 transparent alpha**\uFF0C\u907F\u514D\u5BBF\u4E3B\r\n     surfaceAlpha <1 \u65F6\u5B9E\u9645\u4E0D\u900F\u660E\u5EA6\u518D\u964D\u4E00\u622A\u3001\u80CC\u666F\u56FE\u7A7F\u8FC7\u8868\u5355\u63A7\u4EF6\r\n     \uFF08\u7528\u6237 m08493\u300C\u6846\u5185\u53E0\u6846\uFF0C\u989C\u8272\u4E5F\u53E0\u52A0\u300D\uFF1B\u73BB\u7483\u611F\u7531\u4E3B\u9898\u4EE4\u724C\u4FDD\u7559\uFF09\u3002 */\r\n  --surface-layer: color-mix(in srgb, var(--surface) 86%, var(--dsw-alias-fill-l1, #1c2430) 14%);\r\n  /* \u8868\u5355\u63A7\u4EF6\u5B9E\u5E95\uFF1A\u4E0D\u7528 transparent \u6DF7\u8272\uFF0C\u80CC\u666F\u56FE\u4E0D\u80FD\u900F\u8FC7 input/select\uFF08m08493\uFF09\u3002 */\r\n  --surface-input: var(--dsw-alias-bg-layer-1, #141b26);\r\n  /* \u6C60(\u901A\u7528/\u7279\u6B8A)\u914D\u8272:\u53D6\u4E3B\u9898\u4EE4\u724C,\u6E10\u53D8\u5C3E\u8272\u878D\u8FDB\u9762\u677F\u8272 */\r\n  --pool-general: var(--dsw-alias-brand-primary, #4d6bfe);\r\n  --pool-general-soft: color-mix(in srgb, var(--pool-general) 62%, var(--dsw-alias-bg-layer-1, #141b26));\r\n  --pool-special: var(--dsw-alias-state-warn-primary, #d9a441);\r\n  --pool-special-soft: color-mix(in srgb, var(--pool-special) 62%, var(--dsw-alias-bg-layer-1, #141b26));\r\n  --pool-grad-general: linear-gradient(90deg, var(--pool-general), var(--pool-general-soft));\r\n  --pool-grad-special: linear-gradient(90deg, var(--pool-special), var(--pool-special-soft));\r\n  /*\r\n   * \u6BDB\u73BB\u7483:\u5B8C\u5168\u8DDF\u968F dsh-ui-appearance \u7684 glassBlur \u8BBE\u7F6E\u3002\r\n   * \u63D2\u4EF6\u628A --dsw-appearance-glass-filter \u5199\u5230 body \u4E0A,\u503C\u662F\r\n   * "blur(Npx) saturate(150%)";\u7528\u6237\u628A\u73BB\u7483\u5173\u6389\u65F6\u63D2\u4EF6\u5199 "none",\r\n   * \u9762\u677F\u968F\u4E4B\u5B8C\u5168\u4E0D\u78E8\u7802\u3002\u72EC\u7ACB Electron \u6CA1\u6709\u63D2\u4EF6 \u2192 \u6CA1\u6709\u73BB\u7483\u3002\r\n   */\r\n  --glass: var(--dsw-appearance-glass-filter, none);\r\n  /* \u9634\u5F71 / \u906E\u7F69:\u7EAF\u9ED1\u4E0E\u660E\u6697\u6A21\u5F0F\u65E0\u5173,\u7EDF\u4E00\u6536\u53E3\u5230\u4E00\u4E2A\u4EE4\u724C */\r\n  --shadow: rgb(0 0 0 / 45%);\r\n  --scrim: rgb(0 0 0 / 55%);\r\n  --track: color-mix(in srgb, var(--border) 60%, transparent);\r\n  --hairline: color-mix(in srgb, var(--text) 8%, transparent);\r\n  --mono: "JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace;\r\n}\r\n';

// src/client/styles.ts
var STYLE_TAG_ID = "as-one-plugin-styles";
var SHELL_STYLE_TAG_ID = "as-one-plugin-shell-styles";
var SHELL_CSS = `
.asone-panel {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--dsw-alias-scrollbar-bg-l2, #3a4a5e) transparent;
}
.asone-panel::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
.asone-panel::-webkit-scrollbar-track {
  background: transparent;
}
.asone-panel::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-scrollbar-bg-l2, #3a4a5e);
  border-radius: 4px;
}
.asone-panel::-webkit-scrollbar-thumb:hover {
  background: var(--dsw-alias-scrollbar-hover-l2, #4a5d74);
}
.asone-panel::-webkit-scrollbar-corner {
  background: transparent;
}
`;
function injectAsOneStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_TAG_ID) === null) {
    const el = document.createElement("style");
    el.id = STYLE_TAG_ID;
    el.textContent = styles_default;
    document.head.appendChild(el);
  }
  if (document.getElementById(SHELL_STYLE_TAG_ID) === null) {
    const el = document.createElement("style");
    el.id = SHELL_STYLE_TAG_ID;
    el.textContent = SHELL_CSS;
    document.head.appendChild(el);
  }
}

// src/client/locales.ts
var LOCALE_NS = "asOne";
var zh = {
  nav: "As One \xB7 \u5408\u4E00",
  "rowConfig.botMhy": "\u4E91\u5D3D\u7B7E\u5230",
  "rowConfig.yunzaiAutoStart": "\u81EA\u52A8\u542F\u52A8\u4E91\u5D3D",
  "rowConfig.yunzaiPort": "\u4E91\u5D3D\u7AEF\u53E3",
  "rowConfig.yunzaiDir": "\u4E91\u5D3D\u76EE\u5F55",
  "rowConfig.yunzaiHeartbeat": "\u4E91\u5D3D\u5FC3\u8DF3\u95F4\u9694(ms)",
  "rowConfig.signinEnabled": "\u542F\u7528\u6BCF\u65E5\u7B7E\u5230",
  "rowConfig.signinTime": "\u7B7E\u5230\u65F6\u95F4(\u5982 08:30)",
  "rowConfig.signinOwnerQQ": "\u901A\u77E5\u63A5\u6536 QQ",
  "rowConfig.loadFailed": "\u8BFB\u53D6\u914D\u7F6E\u5931\u8D25",
  "rowConfig.saveFailed": "\u4FDD\u5B58\u5931\u8D25",
  "rowConfig.saving": "\u4FDD\u5B58\u4E2D\u2026",
  "rowConfig.save": "\u4FDD\u5B58"
};
var en = {
  nav: "As One \xB7 Unity",
  "rowConfig.botMhy": "Yunzai sign-in",
  "rowConfig.yunzaiAutoStart": "Auto-start Yunzai",
  "rowConfig.yunzaiPort": "Yunzai port",
  "rowConfig.yunzaiDir": "Yunzai directory",
  "rowConfig.yunzaiHeartbeat": "Yunzai heartbeat interval (ms)",
  "rowConfig.signinEnabled": "Enable daily sign-in",
  "rowConfig.signinTime": "Sign-in time (e.g. 08:30)",
  "rowConfig.signinOwnerQQ": "Notification recipient QQ",
  "rowConfig.loadFailed": "Failed to load settings",
  "rowConfig.saveFailed": "Save failed",
  "rowConfig.saving": "Saving\u2026",
  "rowConfig.save": "Save"
};

// src/client/panel.tsx
var import_jsx_runtime25 = require("react/jsx-runtime");
function AsOnePanelPage() {
  return /* @__PURE__ */ (0, import_jsx_runtime25.jsx)("div", { className: "asone-panel", children: /* @__PURE__ */ (0, import_jsx_runtime25.jsx)(App, {}) });
}
function AsOnePanelIcon({ size = 16 }) {
  return /* @__PURE__ */ (0, import_jsx_runtime25.jsxs)(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      xmlns: "http://www.w3.org/2000/svg",
      "aria-hidden": "true",
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime25.jsx)("circle", { cx: "12", cy: "12", r: "9.4", stroke: "currentColor", strokeWidth: "1.6" }),
        /* @__PURE__ */ (0, import_jsx_runtime25.jsx)("path", { d: "M6.5 12h11", stroke: "currentColor", strokeWidth: "1.9", strokeLinecap: "round" })
      ]
    }
  );
}

// src/client/routeBadge.tsx
var import_react21 = __toESM(require("react"), 1);
var import_jsx_runtime26 = require("react/jsx-runtime");
var POLL_MS = 2e3;
function selectionOf(projection) {
  if (projection === null || typeof projection !== "object") return null;
  const typed = projection;
  const picked = typed.next ?? typed.lastUsed;
  if (picked === null || picked === void 0) return null;
  const provider = typeof picked.provider === "string" ? picked.provider : "";
  const model = typeof picked.model === "string" ? picked.model : "";
  if (provider === "" || model === "") return null;
  return { provider, model };
}
function realNameOf(route) {
  return route.display_name !== null && route.display_name !== "" ? route.display_name : route.model;
}
function logicalLabelOf(route) {
  const name2 = route.logical_display_name ?? route.logical_model;
  return name2 !== null && name2 !== "" ? name2 : null;
}
function providerLabelOf(route) {
  return route.provider_display_name ?? route.provider;
}
function titleOf(route) {
  const base = `\u771F\u5B9E\u6A21\u578B:${providerLabelOf(route)}/${route.model}`;
  return route.in_flight ? `\u672C\u6B21\u8BF7\u6C42\u6B63\u5728\u4F7F\u7528 ${base}(\u7F51\u5173\u5728\u9014\u8D26\u672C,${POLL_MS / 1e3}s \u5237\u65B0)` : `\u4E0B\u4E00\u6761\u6D88\u606F\u9884\u8BA1\u4F7F\u7528 ${base}(\u4F1A\u8BDD\u4EB2\u548C\u9489\u4F4F\u7684\u6210\u5458;\u89C4\u5219\u53D8\u52A8\u4F1A\u91CD\u65B0\u9009\u8DEF)`;
}
function AsOneCurrentModelBadge(props) {
  const sid = typeof props.sessionId === "string" ? props.sessionId : "";
  const projection = typeof props.useProjection === "function" ? props.useProjection("modelSelection") : void 0;
  const selection = selectionOf(projection);
  const mine = selection !== null && selection.provider === AS_ONE_PROVIDER_ID;
  const model = mine ? selection.model : "";
  const [route, setRoute] = import_react21.default.useState(null);
  import_react21.default.useEffect(() => {
    if (sid === "" || !mine) {
      setRoute(null);
      return;
    }
    let cancelled = false;
    const load = () => {
      void fetchSessionCurrentRoute(sid, model).then((next) => {
        if (!cancelled) setRoute(next);
      }).catch(() => {
        if (!cancelled) setRoute(null);
      });
    };
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sid, model, mine]);
  if (!mine || route === null) return null;
  const dotColor = route.in_flight ? "var(--dsw-alias-state-business-primary, #2ea043)" : "var(--dsw-alias-label-tertiary, #8b94a3)";
  return /* @__PURE__ */ (0, import_jsx_runtime26.jsxs)(
    "span",
    {
      "data-as-one-current-model": "",
      title: titleOf(route),
      style: {
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        maxWidth: 300,
        fontSize: 11,
        lineHeight: "16px",
        color: route.in_flight ? "var(--dsw-alias-label-secondary, #4c5563)" : "var(--dsw-alias-label-tertiary, #8b94a3)",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis"
      },
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime26.jsx)(
          "span",
          {
            "aria-hidden": "true",
            style: {
              flex: "0 0 auto",
              width: 6,
              height: 6,
              borderRadius: 3,
              background: dotColor
            }
          }
        ),
        /* @__PURE__ */ (0, import_jsx_runtime26.jsx)("span", { style: { flex: "0 0 auto", opacity: 0.75 }, children: route.in_flight ? "\u6B63\u5728\u4F7F\u7528" : "\u9884\u8BA1\u4F7F\u7528" }),
        /* @__PURE__ */ (0, import_jsx_runtime26.jsxs)(
          "span",
          {
            style: {
              minWidth: 0,
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              overflow: "hidden",
              fontVariantNumeric: "tabular-nums"
            },
            children: [
              /* @__PURE__ */ (0, import_jsx_runtime26.jsx)(
                "span",
                {
                  title: route.in_flight ? `\u672C\u6B21\u8BF7\u6C42\u6B63\u5728\u4F7F\u7528 ${providerLabelOf(route)}/${route.model}` : `\u4E0B\u4E00\u6761\u6D88\u606F\u9884\u8BA1\u4F7F\u7528 ${providerLabelOf(route)}/${route.model}`,
                  style: {
                    flex: "0 0 auto",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  },
                  children: route.is_logical && logicalLabelOf(route) !== null ? `${logicalLabelOf(route)} \u2192` : ""
                }
              ),
              route.provider !== "" && /* @__PURE__ */ (0, import_jsx_runtime26.jsx)(
                "span",
                {
                  "data-as-one-current-model-provider": "",
                  title: `\u4F9B\u5E94\u5546:${providerLabelOf(route)}`,
                  style: {
                    flex: "0 0 auto",
                    maxWidth: 96,
                    padding: "0 4px",
                    borderRadius: 3,
                    fontSize: 10,
                    lineHeight: "14px",
                    color: "var(--dsw-alias-label-tertiary, #8b94a3)",
                    background: "var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.12))",
                    overflow: "hidden",
                    textOverflow: "ellipsis"
                  },
                  children: providerLabelOf(route)
                }
              ),
              /* @__PURE__ */ (0, import_jsx_runtime26.jsx)(
                "span",
                {
                  style: {
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis"
                  },
                  children: realNameOf(route)
                }
              )
            ]
          }
        )
      ]
    }
  );
}

// src/client/rowConfig.tsx
var import_react22 = require("react");
var import_jsx_runtime27 = require("react/jsx-runtime");
var inputStyle = {
  width: "100%",
  padding: "6px 10px",
  fontSize: "13px",
  background: "var(--dsw-alias-bg-primary, #fff)",
  color: "var(--dsw-alias-text-primary, inherit)",
  border: "1px solid var(--dsw-alias-border-l2, #ccc)",
  borderRadius: "6px"
};
function RowConfigForm({
  t,
  fields,
  load,
  save,
  applyHint
}) {
  const [state, setState] = (0, import_react22.useState)({ values: {}, saving: false, error: null });
  (0, import_react22.useEffect)(() => {
    let alive = true;
    void load().then((read) => {
      if (alive) setState({ values: { ...read.values }, saving: false, error: null });
    }).catch(() => {
      if (alive) setState({ values: {}, saving: false, error: t("rowConfig.loadFailed") });
    });
    return () => {
      alive = false;
    };
  }, [load, t]);
  function setField(key, value) {
    setState((s) => ({ ...s, values: { ...s.values, [key]: value } }));
  }
  async function onSave() {
    setState((s) => ({ ...s, saving: true, error: null }));
    try {
      await save(state.values);
      setState((s) => ({ ...s, saving: false, error: null }));
    } catch (err) {
      setState((s) => ({
        ...s,
        saving: false,
        error: err instanceof Error ? err.message : t("rowConfig.saveFailed")
      }));
    }
  }
  return /* @__PURE__ */ (0, import_jsx_runtime27.jsxs)("div", { style: { display: "flex", flexDirection: "column", gap: "14px", maxWidth: "460px" }, children: [
    state.error !== null && /* @__PURE__ */ (0, import_jsx_runtime27.jsx)("div", { style: { color: "var(--dsw-alias-state-failed, #d33)", fontSize: "12px" }, children: state.error }),
    fields.map((f) => /* @__PURE__ */ (0, import_jsx_runtime27.jsxs)("label", { style: { display: "flex", flexDirection: "column", gap: "4px", fontSize: "13px" }, children: [
      f.label,
      f.kind === "bool" ? /* @__PURE__ */ (0, import_jsx_runtime27.jsx)(
        "input",
        {
          type: "checkbox",
          checked: state.values[f.key] === "1",
          onChange: (e) => setField(f.key, e.target.checked ? "1" : "0")
        }
      ) : f.kind === "textarea" ? /* @__PURE__ */ (0, import_jsx_runtime27.jsx)(
        "textarea",
        {
          rows: 7,
          style: { ...inputStyle, resize: "vertical", fontFamily: "monospace", lineHeight: 1.5 },
          value: state.values[f.key] ?? "",
          onChange: (e) => setField(f.key, e.target.value)
        }
      ) : /* @__PURE__ */ (0, import_jsx_runtime27.jsx)(
        "input",
        {
          type: f.kind === "int" ? "number" : "text",
          value: state.values[f.key] ?? "",
          onChange: (e) => setField(f.key, e.target.value)
        }
      )
    ] }, f.key)),
    applyHint !== void 0 && /* @__PURE__ */ (0, import_jsx_runtime27.jsx)("div", { style: { fontSize: "12px", color: "var(--dsw-alias-text-tertiary, #888)" }, children: applyHint }),
    /* @__PURE__ */ (0, import_jsx_runtime27.jsx)(
      "button",
      {
        type: "button",
        disabled: state.saving,
        onClick: () => void onSave(),
        style: {
          alignSelf: "flex-start",
          padding: "6px 16px",
          fontSize: "13px",
          borderRadius: "6px",
          border: "1px solid var(--dsw-alias-border-l2, #ccc)",
          background: "var(--dsw-alias-bg-primary, #fff)",
          cursor: state.saving ? "wait" : "pointer"
        },
        children: state.saving ? t("rowConfig.saving") : t("rowConfig.save")
      }
    )
  ] });
}
function BotMhyRowConfig({ t, view }) {
  if (view === "summary") return /* @__PURE__ */ (0, import_jsx_runtime27.jsx)(import_jsx_runtime27.Fragment, { children: t("rowConfig.botMhy") });
  const load = () => fetchBotSettings();
  return /* @__PURE__ */ (0, import_jsx_runtime27.jsx)(
    RowConfigForm,
    {
      t,
      load,
      save: saveBotSettings,
      fields: [
        { key: "bot.mhy.yunzai.autoStart", label: t("rowConfig.yunzaiAutoStart"), kind: "bool" },
        { key: "bot.mhy.yunzai.port", label: t("rowConfig.yunzaiPort"), kind: "int" },
        { key: "bot.mhy.yunzai.dir", label: t("rowConfig.yunzaiDir"), kind: "text" },
        { key: "bot.mhy.yunzai.heartbeatMs", label: t("rowConfig.yunzaiHeartbeat"), kind: "int" },
        { key: "bot.mhy.signin.enabled", label: t("rowConfig.signinEnabled"), kind: "bool" },
        { key: "bot.mhy.signin.time", label: t("rowConfig.signinTime"), kind: "text" },
        { key: "bot.mhy.signin.ownerQQ", label: t("rowConfig.signinOwnerQQ"), kind: "text" }
      ]
    }
  );
}

// src/client.ts
injectAsOneStyles();
bindPanelBridge();
var BUNDLE_NAME = "@bvbhu/as-one";
var PANEL_ID = "as-one";
var PANEL_ORDER = 30;
var name = "@bvbhu/as-one/client";
var inject = ["slots", "locale"];
function apply(ctx, _config = {}) {
  ctx.effect(() => ctx.locale.register(LOCALE_NS, "zh-CN", zh));
  ctx.effect(() => ctx.locale.register(LOCALE_NS, "zh", zh));
  ctx.effect(() => ctx.locale.register(LOCALE_NS, "en", en));
  const t = ctx.locale.bind(LOCALE_NS);
  ctx.effect(startChimePoller, "as-one chime poller");
  const mountSidebarEntry = () => {
    ctx.slots.inject(
      "sidebar.panellist",
      () => ctx.slots.register(
        { name: "sidebar.panellist", id: PANEL_ID, order: PANEL_ORDER, label: () => t("nav"), locale: LOCALE_NS },
        AsOnePanelIcon
      )
    );
  };
  ctx.effect(() => {
    let alive = true;
    void fetchPanelSettings().then((read) => {
      if (alive && read.values["ui.sidebar_enabled"] !== "0") mountSidebarEntry();
    }).catch(() => {
      if (alive) mountSidebarEntry();
    });
    return () => {
      alive = false;
    };
  });
  ctx.effect(
    () => ctx.slots.inject(
      "main",
      () => ctx.slots.register(
        { name: "main", key: PANEL_ID, locale: LOCALE_NS },
        AsOnePanelPage
      )
    )
  );
  for (const [rowId, component] of [
    ["as-one-bot-mhy", BotMhyRowConfig]
  ]) {
    ctx.effect(
      () => ctx.slots.inject(
        "plugins.row.config",
        () => ctx.slots.register(
          { name: "plugins.row.config", key: `${BUNDLE_NAME}#${rowId}`, locale: LOCALE_NS },
          component
        )
      )
    );
  }
  ctx.effect(
    () => ctx.slots.inject(
      "conversation.input.left",
      () => ctx.slots.register(
        {
          name: "conversation.input.left",
          id: "as-one-current-model",
          order: 5,
          locale: LOCALE_NS
        },
        AsOneCurrentModelBadge
      )
    )
  );
}
	return module.exports;
	}
});

//# sourceMappingURL=client.js.map
