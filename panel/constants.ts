/**
 * 装配层模块级常量与设置表 —— 从 assembly.ts 拆站。
 *
 * 内容:引擎级协议/策略常量(KNOWN_PROTOCOLS / STRATEGY_LABELS / KIND_BY_PROTOCOL),请求日志档位表(REQUEST_LOG_CONTENT_MODES),客户端路径约定(LDRIVE / CLIENT_CANDIDATES / CLIENT_CHANNELS),设置页字段表(SETTING_FIELDS + SettingFieldSpec)。
 *
 * 谁在用:assembly.ts(读服务/设置页)与 index.ts(DEFAULT_GATEWAY_PORT)。
 * 契约:只 import;zero-dependency(仅 process.env 全局)。
 */

export const GATEWAY_HOST = "127.0.0.1";
export const DEFAULT_GATEWAY_PORT = 4000;

// magpie / OpenCode 插件桥也作为 provider 协议登记（用户 m02230 定案「都做」）：
// 只是多一种请求站口，模型/凭据/调度仍按 endpoint 管理。
export const KNOWN_PROTOCOLS = ["openai", "anthropic", "workbuddy", "trae", "sensenova", "minimax", "codearts", "astudio", "responses", "plugin"] as const;

/**
 * 请求日志记录档位 —— 顺序即 UI 下拉展示顺序(后端原样回传,不重排)。
 *
 * 用户 2026-12-19 定案「精简选项排上面」:metadata 第一、structure 第二,
 * 然后才是不记录/完整正文/首尾。label 是**中文说明**,不是机器值:
 * 下拉框里摆 `off` / `structure` 等于把这一层信息丢掉。
 *
 * `metadata` 档保留全部既有元数据(status/error/latency/usage/来源等),
 * 但彻底不写 payload / payload_edges / structure —— label 明说「不记正文」。
 * error 字段可能带失败摘要(排障要看),保留它不等于记正文。
 */
export const REQUEST_LOG_CONTENT_MODES: Array<{
  value: "metadata" | "errors" | "off" | "structure" | "full" | "edges";
  label: string;
}> = [
  { value: "metadata", label: "仅元数据（不记正文）" },
  { value: "errors", label: "精简（不记正文）" },
  { value: "structure", label: "记录结构" },
  { value: "off", label: "不记录日志" },
  { value: "full", label: "记录完整正文" },
  { value: "edges", label: "记录正文首尾" },
];
export const KIND_BY_PROTOCOL: Record<string, "channel" | "endpoint"> = {
  openai: "endpoint",
  // Anthropic Messages 是**自建端点**(base URL + key),没有签到/额度/账号池,
  // 与 openai 同类 → "endpoint"。
  anthropic: "endpoint",
  workbuddy: "channel",
  trae: "channel",
  sensenova: "channel",
  // MiniMax 有签到/额度/内置模型目录,同样是渠道;2026-11-08 接通聊天转发后
  // 仍是渠道 → 只是多了一条 `/mavis/api/v1/llm/v1/messages` 的站站路径。
  minimax: "channel",
  // CodeArts 是 AK/SK 账号池(一个 AK 一条凭据 + 每账号并发上限 3),
  // 归 "channel";推理走 `snap-access` 的签名网关,签到走 `/v1/ops/*`。
  codearts: "channel",
  // AStudio 有桌面登录态发现、签到和积分池，和 codearts 一样属于账号池渠道；
  // 不登记会被概览当成 endpoint，渠道卡的账号/签到入口都站不来。
  astudio: "channel",
  // 通用 Responses 兼容供应商与 openai/anthropic 同类：base URL + key，没有
  // 签到/额度/账号池，归 endpoint。
  responses: "endpoint",
  plugin: "endpoint",
};

/**
 * 有运行期额度探针的渠道(assembly-channels.ts 从这里取,第十一刀从 channels 域搬来)。
 *
 * ⚠️ 2026-11-16 补入 `codearts`:它有 B 族 AK/SK 可读的积分总览
 * (`GET /snap-manager/v1/package/overview`,实测 200)。在此之前它不在这个集合里,
 * 于是 `syncAllQuota` 的循环从来没碰过它,`chQuotaTableForScheduler()` 里也就没有
 * 它的额度/到期 —— 用户定案「非 openai 供应商必须全部读到数据」正是针对这类漏网。
 */
/**
 * 有额度探针的渠道。
 *
 * ⚠️ 2026-12-12 补入 `sensenova`:它有独立的 pool-usage 探针(`panel/sensenova.ts`
 * 的 `snQuotaFetch`),但**不在这个集合里** —— 于是 `runQuotaSegment` 一进门就
 * 判「该渠道无额度协议」直接返回,sensenova 的额度/到期从来没被 `syncAllQuota`
 * 刷过。后果:重启后 warmup 门刷不到 sensenova → 它的到期恒为 null → due-first
 * 把它沉到末位,而 codearts(到期 12-17)排最前,实测第一条请求就打到积分已耗尽
 * 的 codearts 上吃 400。
 *
 * 这个集合是「**有额度协议**」的声明,不是「探针写在本文件里」的声明 ——
 * sensenova 的探针实现由装配层注入(`ChannelsSyncDeps.probeSensenovaQuota`),
 * 避免 panel/sensenova.ts 与本文件循环 import。
 */
export const CH_QUOTA_PROVIDERS = new Set(["trae", "workbuddy", "minimax", "codearts", "sensenova", "astudio"]);
/**
 * 有模型目录采集的渠道(与 core catalog.ts `CATALOG_PROVIDERS` 一致)。
 *
 * ⚠️ 2026-11-08 补回 `minimax`:core 的 `fetch_minimax_catalog` 是**内置固定
 * 名单**(`MINIMAX_BUILTIN_MODELS` 6 行,纯本地合成、不打上游),但以前这个
 * Set 漏了 minimax → 展开 MiniMax 卡片调 `syncChannelCatalog` 时,
 * `runCatalogSegment` 直接判「该渠道没有 upstream_catalog 的能力声明」返回,
 * 内置清单永远进不了 `catalogRows`,页面的「模型目录」就一直空着。
 * 名字叫 CATALOG 不是 CATALOG_UPSTREAM:内置目录同样要走这条合并路径。
 *
 * ⚠️ 2026-11-16 补入 `codearts`:B 族(AK/SK 签名网关)有真实模型清单接口
 * `GET /v1/model/builtin`(Agent-Type: PromptCenter + SDK-HMAC-SHA256 签名,
 * 实测 200 / 12 个模型)。以前它不在这个集合里,`runCatalogSegment` 直接判
 * 「该渠道没有 upstream_catalog 的能力声明」返回,渠道页一直挂红条。
 */
export const CH_CATALOG_PROVIDERS = new Set(["trae", "workbuddy", "sensenova", "minimax", "codearts", "astudio"]);

/**
 * 策略机器键 → 显示名 —— 逐字对齐既有的 `_STRATEGY_LABELS`。
 *
 * ⚠️ 是「中文 + 英文全名」而不是简短中文:这个值经 `strategy_label` 回给面板,
 * 而面板的逻辑模型页用的是自己的 `STRATEGY_LABELS`(同款全名)。两处写不一样
 * 会让同一个策略在 API 响应和页面标签里显示成两个名字。
 */
export const STRATEGY_LABELS: Record<string, string> = {
  "due-first": "最先到期 Due first",
  random: "随机 Random",
  "usage-balanced": "用量平衡 Usage balanced",
  "ordered-fallback": "按序降级链 Ordered fallback",
  "least-busy": "最少在途 Least busy",
  balanced: "平均使用 Balanced",
};

/**
 * 客户端路径页的渠道清单(设置键 client_path.<channel>)。
 */
export const CLIENT_CHANNELS: Array<{ channel: string; description: string }> = [
  { channel: "workbuddy", description: "WorkBuddy 客户端路径" },
  { channel: "trae", description: "Trae 客户端路径" },
  { channel: "sensenova", description: "SenseNova 客户端路径" },
];

/**
 * L 盘约定根(可经 AS_ONE_CLIENT_DRIVE 覆盖)。
 *
 * 2026-12-02 修复(`process is not defined`)：本文件原本只在宿主/node 侧被 import，
 * 所以可以直接读 `process.env`。但 `panel-ui/pages/SettingsPanel.tsx:45` 现在也
 * import 了本文件的 `BOT_SETTING_FIELDS` / `sanitizeBoundedInt`，于是 client bundle
 * 里站现了一行模块级的 `process.env.AS_ONE_CLIENT_DRIVE`（lib/client.js 里原文
 * `var LDRIVE = process.env.AS_ONE_CLIENT_DRIVE || "L:"`）。浏览器 / Electron 渲染
 * 进程没有 node 的 `process` 全局，这行在 import 时直接抛 ReferenceError，**整个
 * as-one client 包注册失败** —— 表现为侧栏 as-one 入口、面板页、subagent 模型选择、
 * 输入框模型徽标一起消失（用户 2026-12-02 22:55 反馈）。
 *
 * 因此改成惰性探测：没有 process 就回落默认值 `L:`。宿主侧行为不变。
 */
export const LDRIVE =
  typeof process !== "undefined" && process.env && process.env.AS_ONE_CLIENT_DRIVE
    ? process.env.AS_ONE_CLIENT_DRIVE
    : "L:";

/**
 * 客户端安装根目录(按探测顺序)。
 *
 * 2026-10-30 修正:原先只试 `%LOCALAPPDATA%\Programs` 与 L 盘,查证后补上
 * **官方默认安装位置**——
 * - Trae CN 官方安装器默认装到 `C:\Program Files\Trae\`(部分分支在
 *   `%LOCALAPPDATA%\TRAE`),见 CLI 帮助与社区教程;
 * - 因此 `%PROGRAMFILES%` / `%PROGRAMFILES(X86)%` / `%LOCALAPPDATA%` 都要试。
 *
 * `%...%` 由 `probeClientPath` 运行期展开;展开不站来的根整条跳过。
 * `source` 回流到页面的 `source` 字段(命中哪一类根)。
 */
export const CLIENT_INSTALL_ROOTS: ReadonlyArray<{ dir: string; source: string; label: string }> = [
  { dir: "%LOCALAPPDATA%\\Programs", source: "candidates", label: "%LOCALAPPDATA%\\Programs" },
  { dir: "%PROGRAMFILES%", source: "program-files", label: "C:\\Program Files" },
  { dir: "%PROGRAMFILES(X86)%", source: "program-files-x86", label: "C:\\Program Files (x86)" },
  { dir: "%LOCALAPPDATA%", source: "localappdata", label: "%LOCALAPPDATA%" },
  { dir: LDRIVE + "\\", source: "ldrive", label: LDRIVE + " 盘约定" },
];

/** 客户端 exe 候选表(相对上面的安装根);顺序即优先级。 */
export const CLIENT_CANDIDATES: Record<string, string[]> = {
  // Trae:官方默认 `C:\Program Files\Trae\Trae.exe`;国内版目录名是 `Trae CN`。
  trae: ["Trae\\Trae.exe", "Trae CN\\Trae CN.exe", "Trae.exe"],
  workbuddy: ["WorkBuddy\\WorkBuddy.exe", "WorkBuddy.exe"],
  // sensenova 无 exe 候选表。
  sensenova: [],
};

/** 设置页字段表(键 = db.setting 点号键;kind 按设置值形态推断)。 */
export interface SettingFieldSpec {
  key: string;
  def: string;
  kind: "str" | "int" | "float" | "bool" | "json" | "enum";
  label: string;
  /** 数值型下界(spec 同名字段);页面据此给输入框 min。 */
  min?: number;
  /** 数值型上界。 */
  max?: number;
  /** 展示分组覆盖(如:`real.wait_budget_s` 归 retry 段,不按键前缀落 real 段)。 */
  section?: string;
  /** `kind: "enum"` 的候选项(值 + 中文标签);页面渲染成下拉框。 */
  options?: ReadonlyArray<{ value: string; label: string }>;
  /**
   * `kind: "str"` 的候选提示(值 + 中文标签):页面渲染成 datalist ——
   * 输入框既能从候选里选内置音名,也能直接粘贴自定义路径(提示音音源用,
   * 用户 m07165/m06946 定案:内置音名或外部文件路径二选一)。
   */
  suggestions?: ReadonlyArray<{ value: string; label: string }>;
  /**
   * 多值字段(逗号分隔清单,如 `retry.codes`) —— 2026-12-17 EditHere 批注:
   * 「这里是多个值不是单个值」。页面用 MultiValueInput(chip + 输入框)渲染;
   * 存储格式仍是逗号拼接串,引擎侧不变。
   */
  many?: boolean;
  /**
   * 字段下方的**直接显示**说明(2026-12-15「所有策略可见化」:不只靠 hover)。
   * 透传到 SettingSpec.help,由 field() 渲染成 .field-help。
   */
  help?: string;
  /** true = 引擎在用但设置页不显示(如 retry.logical_cooldown 泛用兜底)。 */
  hidden?: boolean;
}

/**
 * 有界整数设置的校验（用户 2026-12-02 定案，图片留存 bot.media.keep.*）：
 * 合法整数（含 0，0 = 该维度不限）原样返回；空、非整数、越界一律回落默认值 ——
 * 不抛错、不拒绝提交，避免把坏值写进 bot_setting。
 */
export function sanitizeBoundedInt(raw: string, def: string, min: number, max: number): string {
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isInteger(n) || n < min || n > max) return def;
  return String(n);
}
/**
 * 设置页字段表 —— 逐字段对齐 `_SETTING_SPECS`。
 *
 * ⚠️ **这一张表就是代码里读到的设置键全集**(同款纪律):新增设置项时,
 * 先让代码真的读它,再在这里加一行 —— 顺序反了就会站现死开关。
 *
 * ⚠️ `min` / `max` 不是装饰:`_settings_save` 会拿它们**拒绝越界值**,
 * 缺了就等于把校验关掉(用户填 0.01 小时的刷新间隔也能存进去)。
 */
export const SETTING_FIELDS: SettingFieldSpec[] = [
  {
    // 对外网关固定端口（src/gateway-port-server.ts 的 readGatewayPort 读取此键；2026-12-17 port 子组件并入网关行）。
    // ⚠️ 用户 m00240/m02265 定案：**只登记 gateway.port，绝不登记 gateway.host** ——
    // host 由网关行中的端口 server 直接读 setting 缺失即用默认 127.0.0.1，不进设置页。
    key: "gateway.port",
    def: "4000",
    kind: "int",
    label: "网关端口",
    min: 1,
    max: 65535,
    section: "gateway",
  },
  {
    // 网关使用方式（用户 2026-12-25 定案：取代旧复选框 gateway.dsh_via_port）：
    // - off = 不监听 4000（本机外部请求也连不上）；
    // - external = 监听，但 DSH 自己的请求走进程内直连；
    // - all = 监听且 DSH 请求经本地端口（即旧「开启」）。
    // 默认 all 与旧行为一致；旧库 gateway.dsh_via_port="0" 时 getSettings 迁移成
    // external（见 panel/overview.ts 的迁移段）。启动时快照，改后需重载插件生效。
    key: "gateway.mode",
    def: "all",
    kind: "enum",
    label: "网关使用方式",
    options: [
      { value: "off", label: "关闭" },
      { value: "external", label: "仅外部请求使用" },
      { value: "all", label: "所有请求都使用" },
    ],
    section: "gateway",
    help:
      "关闭 = 不监听网关端口（本机外部请求也连不上）；仅外部 = 端口监听但 DSH 自己的请求走进程内直连；所有 = 端口监听且 DSH 请求经本地端口。启动时读取一次，改后需重载插件生效。",
  },
  {
    key: "external_refresh.interval_hours",
    def: "5",
    kind: "float",
    // ⚠️ 单位只在输入框右侧显示一次(UNIT_BY_KEY)。标签里再写「(小时)」就重复了
    // —— 用户 2026-11 定案:要么统一有单位、要么统一没有,不要前后各来一遍。
    label: "外部数据刷新时间（小时）",
    min: 0.1,
    max: 168,
  },
  {
    // 统计归并映射表(供应商名):代码读取键 external_usage.provider_renames
    // (src/external-usage-row.ts SETTING_KEYS)。空 {} = 用内置逐条核对表。
    key: "external_usage.provider_renames",
    def: "{}",
    kind: "json",
    label: "外部用量 · 供应商名归并映射",
  },
  {
    // 统计归并映射表(模型名):代码读取键 external_usage.model_renames。
    // 空 {} = 不做模型归并。
    key: "external_usage.model_renames",
    def: "{}",
    kind: "json",
    label: "外部用量 · 模型名归并映射",
  },
  {
    key: "scheduler.rules_p1",
    def: "",
    kind: "json",
    label: "调度规则 · 免费档(priority 1)",
  },
  {
    key: "scheduler.rules_p2",
    def: "",
    kind: "json",
    label: "调度规则 · 有到期时间的档(priority 2)",
  },
  {
    key: "scheduler.rules_p3",
    def: "",
    kind: "json",
    label: "调度规则 · 普通消耗档(priority 3)",
  },
  {
    key: "scheduler.rules_p4",
    def: "",
    kind: "json",
    label: "调度规则 · 高峰低优先(priority 4)",
  },
  {
    key: "scheduler.rules_p0",
    def: "",
    kind: "json",
    label: "调度规则 · 禁用档(priority 0)",
  },
  {
    key: "scheduler.window_profiles",
    def: "",
    kind: "json",
    label: "命名时段配置(星期 + 时段)",
  },
  {
    key: "scheduler.cooldown_overrides",
    def: "",
    kind: "json",
    label: "供应商级冷却覆盖(分钟)",
  },
  {
    key: "scheduler.pin_seconds",
    def: "900",
    kind: "float",
    label: "会话粘性时长（秒）",
    min: 0,
    max: 86400,
  },
  // (fast-due-first 的五个设置项 fast.ttft_max_ms / fast.ttft_exclude_ratio /
  //  fast.ttft_off_at / fast.ttft_on_at / fast.first_token_timeout_ms 已随
  //  策略于 2026-12-12 整体移除;getSettings 只按本表播种,库里残留的 fast.*
  //  键读不到即等价不存在。)
  {
    key: "retry.base_backoff_s",
    def: "1",
    kind: "float",
    label: "初始退避（秒）",
    min: 0.05,
    max: 60,
  },
  {
    key: "retry.max_backoff_s",
    def: "15",
    kind: "float",
    label: "最大退避（秒）",
    min: 0.05,
    max: 300,
  },
  {
    key: "retry.jitter_ratio",
    def: "0.2",
    kind: "float",
    label: "抖动比例（0-1）",
    min: 0,
    max: 1,
  },
  // ── 2026-12-16 用户定案「429 重试策略仅按我提供的配置方法,按设定间隔重试」──
  // ⚠️ 429 的四项全局等待参数(floor/base/cap/factor)已**从面板移除**:429 的
  // 等待间隔改由**规则里的 `action.cooldown` 秒数**决定(规则命中即终审),没配
  // 规则走通用退避。
  // ── 2026-12-17 用户定案「精简重试策略」:以下五项已移除(死开关不留)──
  // - `retry.max_failover_attempts`(直连换档次数上限)→ maxAttempts 统一为
  //   `max(策略上限, 链长)`;
  // - `retry.rate_limit_max_retries`(429 同端点重试上限)→ 跟随 maxAttempts;
  // - `retry.logical_switch_delay_s`(逻辑模型换档间隔)→ 固定无间隔;
  // - `retry.factor`(退避递增倍数)→ 固定 2;
  // - `retry.reset_deadline_min_lead_s`(到期前最少提前)→ 机制已删,reset_deadline
  //   不再参与 shouldRetry 裁决。
  // 库里残留的旧键不再被读取(沿用 fast.* 先例:读不到即等价不存在)。
  {
    key: "retry.max_honored_retry_after_s",
    def: "24",
    kind: "int",
    label: "上游 Retry-After 最长采纳（小时）",
    min: 0,
    help: "",
  },
  {
    key: "retry.codes",
    def: "timeout,connection,429,500,502,503,504",
    kind: "str",
    // 2026-12-15 用户定案:label 从「可重试错误码(全局兜底)」改为
    // 「默认可重试错误」(单行)。help 长文案按 2026-12-17 EditHere 批注删空。
    label: "默认可重试错误",
    help: "",
    // 候选提示(2026-12-15「可配置 ≠ 看得懂」):错误族 + 常见状态码。
    // 走 SuggestionInput(可搜索弹层)—— 设置页禁用原生 datalist。
    // ⚠️ 2026-12-17 EditHere 批注:这里是**多个值**(逗号清单)不是单个值,
    // 页面用 MultiValueInput(chip + 输入框)渲染,对外仍输出逗号拼接串。
    many: true,
    suggestions: [
      { value: "rate_limit", label: "rate_limit(限流)" },
      { value: "timeout", label: "timeout(超时)" },
      { value: "connection", label: "connection(连接失败)" },
      { value: "bad_request", label: "bad_request(请求被拒)" },
      { value: "auth", label: "auth(鉴权失败)" },
      { value: "upstream", label: "upstream(上游故障)" },
      { value: "quota_exhausted", label: "quota_exhausted(额度耗尽)" },
      { value: "429", label: "429(限流)" },
      { value: "500", label: "500" },
      { value: "502", label: "502" },
      { value: "503", label: "503" },
      { value: "504", label: "504" },
      { value: "401", label: "401" },
      { value: "403", label: "403" },
      { value: "400", label: "400" },
    ],
  },
  // ── 敏感信息（API key）占位替换（用户 2026-12-17 定案「主要识别替换 apikey」）──
  // 语义：本地把 prompt / 工具参数里的 API key 换成 `{{API_KEY_xxx}}` 再发上游；
  // 上游回复里的占位符换回真值；原值只在进程内存，日志/统计只记类型+长度+前后缀。
  // ⚠️ 默认开关开、fail-closed 开：脱敏逻辑异常时拒绝请求，绝不把明文发出去。
  {
    key: "redact.enabled",
    def: "1",
    kind: "bool",
    label: "API key 占位替换",
    help:
      "本地识别 prompt 与工具调用参数里的 API key，换成占位符后再发上游；上游回复里的占位符会自动换回真值，Agent 拿到的仍是真 key。原值只存在进程内存，不会落盘。",
  },
  {
    key: "redact.extra_patterns",
    def: "",
    kind: "json",
    label: "脱敏额外规则",
    help:
      '用户自定义正则，JSON 数组，每项 {"name":"规则名","pattern":"正则"}。坏条目会跳过并在日志里提示；内置规则（OpenAI/Anthropic/GitHub/Google/AWS/JWT/Bearer/PEM 等）始终生效。',
  },
  {
    key: "redact.allowlist",
    def: "",
    kind: "str",
    label: "脱敏白名单",
    help:
      "从不脱敏的字面量或正则，按换行或逗号分隔；命中则不替换（用于误伤保护，例如已知的公开示例 key）。",
  },
  {
    key: "redact.fail_closed",
    def: "1",
    kind: "bool",
    label: "脱敏失败时拒绝请求",
    help:
      "默认开启：脱敏逻辑异常时直接拦下请求（5xx），绝不把可能含明文 key 的请求发出去。关闭后异常时按原样转发（fail-open，风险自负）。",
  },
  {
    // 每供应商重试与冷却策略(2026-12-15,docs/provider-retry-policy-task.md §3.1)。
    // ⚠️ 键名必须与引擎(core/scheduler/retry-policy.ts 的
    // SETTING_RETRY_PROVIDER_POLICIES)一字不差 —— 引擎只读这一个键。
    // ⚠️ **编辑入口不在设置页**(用户 2026-12-15 定案:逐供应商设置跟供应商走):
    // 渠道页(ChannelPage)与兼容供应商页(ProvidersPage)里的
    // ProviderRetryCooldown 组件读写本键。这里登记是为了让 getSettings 能读到
    // 该键(设置页的「重试策略」卡只渲染显式 pick 的字段,不会多出一个 JSON 框),
    // 同时保留 API 读写通路。空串 = 未配置(零行为变化,任务卡 §五「默认 = 当前行为」)。
    key: "retry.provider_policies",
    def: "",
    kind: "json",
    // label 单行(140px 标签列折行会破坏整列节奏,同 retry.logical_max 的教训)。
    label: "每供应商重试与冷却策略",
    // 2026-12-15「顺序可见化」:help 自包含(用户在界面上看不到 docs/)。
    help:
      "渠道页/兼容供应商页配置；按数组序首个命中，内置规则（封号等）优先且不可覆盖；四项全空的不限条件规则会匹配该供应商的一切错误，建议放最后。",
  },
  {
    key: "retry.logical_max",
    def: "1",
    kind: "int",
    // 标签保持单行(用户 2026-11):「(作为逻辑模型成员)」在 140px 标签列里会
    // 折成两行把行高撑到 64px,破坏整列的垂直节奏。
    label: "最大重试次数（逻辑）",
    min: 1,
    max: 20,
  },
  {
    key: "retry.real_max",
    def: "10",
    kind: "int",
    label: "最大重试次数（次）",
    min: 0,
  },
  {
    // ⚠️ 2026-12-15 用户定案:设置页**不再露出**这一项 —— 泛用冷却兜底由引擎
    // 自动处理(规则没匹配时用本键的值,缺省 15 分钟)。键在引擎里继续生效:
    // `RetryPolicy.of` 与 router.globalCooldownFloorS() 都读它,缺值播种 15。
    // hidden 只前端隐藏,getSettings/saveSettings 仍认它(API/脚本可读写)。
    key: "retry.logical_cooldown",
    def: "15",
    kind: "int",
    label: "逻辑模型冷却（分钟）",
    min: 1,
    max: 1440,
    hidden: true,
  },
  // ⭐ 2026-10-18 重进设置页(同批改动):键名前缀是 `real` 但**归在 retry 段
  // 渲染** —— 它与 retry.* 同一决策语境。段名只是展示分组,不影响键本身。
  //
  // ⚠️ 2026-11-18 语义变更(用户定案):它现在表达**整个请求的总尝试时间**,
  // 不再是「单次上游调用愿意等多久」。所有换档 / 重试 / 连接器内部的 429
  // 等待都从这一个预算里扣；单次连接的超时取「剩余总预算」。
  {
    key: "real.wait_budget_s",
    def: "60",
    kind: "float",
    label: "请求总超时时间（秒）",
    min: 0,
    max: 3600,
    section: "retry",
  },
  // ⚠️ 2026-11-09 用户定案:「WorkBuddy 账号最小请求间隔」**不再是设置项** ——
  // 写死在 `@as-one/core/router/account-throttle` 的 `ACCOUNT_MIN_INTERVAL_MS`
  // (4 秒,抖动 25%)。它是账号安全下限,不是使用偏好:做成设置项意味着能被
  // 调成 0(关掉节流),而那正是导致 11140 封号、凭据被物理删除的行为。
  {
    key: "ui.recent_limit",
    def: "50",
    kind: "int",
    label: "实时日志最大显示条数",
    min: 1,
    max: 500,
  },
  {
    // 侧栏面板显示开关（用户 m02265/m02331 定案：设置页登记 +「其他」tab 显式渲染）。
    key: "ui.sidebar_enabled",
    def: "1",
    kind: "bool",
    label: "显示侧栏面板",
  },
  // ── 重路由车道(辅助请求换模型) ────────────────────────────────────────
  // 键名与 `src/reroute.ts` 的 REROUTE_SETTING_KEYS 逐字对应;**默认空 = 不重路由**。
  // 值填 as-one 里的抽象模型名(逻辑模型名),例如 free。
  {
    key: "route.compact",
    def: "",
    kind: "str",
    label: "压缩摘要",
  },
  {
    key: "route.vision",
    def: "",
    kind: "str",
    label: "图片解析(必须能看图)",
  },
  {
    key: "route.session_title",
    def: "",
    kind: "str",
    label: "会话标题",
  },
  // ── 出站图片压缩（已移除）──────────────────────────────────────────────
  // 用户 2026-12-13 撤掉三项设置键；2026-12-25 进一步定案「全渠道全供应商
  // 保留原始分辨率与原始画质，不做压缩/转码」—— CodeArts 出站压缩功能与
  // `src/image-compress.ts` 已彻底移除，超量只靠 offload 整图省略旧图
  // （最新单张高清大图豁免），故这里也不再有设置键。
  // ── 嵌入式组件:压缩增强(src/components/compaction) ───────────────────
  //
  // ⚠️ 2026-11 用户定案:压缩增强**不再是独立卡片**,只保留「压缩模式」一个下拉,
  // 并进「辅助请求路由」卡。其余三项全部退役:
  //   - `compaction.enabled`   → 恒启用(路由卡里选了逻辑模型就生效);
  //   - `compaction.logicalModel` → 复用同卡的 `route.compact`(逻辑模型名,一一真源);
  //   - `compaction.tiers`     → 由该逻辑模型的 members 自动推导。
  // 用户原话:「逻辑模型和压缩模式已经提供了所有信息」。
  {
    key: "compaction.promptMode",
    def: "default",
    kind: "enum",
    label: "压缩模式",
    options: [
      // 2026-11 用户定案文案：「一次完成」强调 DSH 原生行为，
      // 「带锚点分块-合并」「分块-合并」直接描述做法（不再站现英文 quilt）。
      { value: "default", label: "一次完成（DSH 默认方式）" },
      { value: "anchored", label: "带锚点分块-合并" },
      { value: "quilt", label: "分块-合并" },
    ],
    section: "compaction",
  },
  {
    // magpie / OpenCode 插件桥（用户 m02230 定案「都做」）：provider id → 插件
    // 配置。spec 是插件目录或入口文件（相对路径按 as-one dataDir 解析），其余
    // 字段可选。改完需要重启 DSH —— 宿主在 setup 阶段预载插件并缓存 hooks。
    // 空 {} = 不加载任何插件，plugin 协议 provider 会明确报「未加载插件钩子」。
    key: "plugin.providers",
    def: "{}",
    kind: "json",
    label: "magpie 插件桥配置（provider → spec/modelMap）",
    section: "plugin",
  },
  {
    // SenseNova「是否登录」开关（2026-12-21 用户定案：做成开关放在渠道页，取代原
    // 「上游风控中，暂不…」状态文案）。
    // ⚠️ 编辑入口在**渠道页 SenseNova 卡头**（ChannelsPage 的 .signin-toggle），
    // 不在设置页 —— `hidden: true` 让设置页不渲染，但 getSettings/saveSettings 仍认它。
    // 值语义：`"1"` = 允许登录/续期（SENSENOVA_LOGIN_STATE.frozen = false）；
    // 缺省 / `"0"` = 冻结（保持 2026-12-18 定案的默认冻结，不因新增开关默认放开）。
    // 同步逻辑在 `panel/sensenova-login.ts`（createPanel / getSettings / saveSettings）。
    key: "sensenova.login_enabled",
    def: "0",
    kind: "bool",
    label: "SenseNova 允许登录",
    help:
      "关闭时 SenseNova 不发任何登录/续期请求（保持默认冻结，避免上游风控）；打开后由面板原生探针按需登录与续期。",
    hidden: true,
  },
];

/**
 * Bot 配置字段表 —— 键集合单列,与 `SETTING_FIELDS`(网关 setting 表)彻底解耦。
 *
 * 用户 m02265/m02331 定案:bot.* 键存 `bot_setting` 表(同库独立表),设置页
 * 「Bot」tab 走 getBotSettings/saveBotSettings,不再往 setting 表塞 bot 键。
 * 默认值与 src/bot-dsh-row.ts / src/bot-mhy-row.ts 的 DEFAULT_* 常量逐字对齐,
 * 缺键时由 getBotSettings 播种并回显(与 getSettings 同语义)。
 */
export const BOT_SETTING_FIELDS: SettingFieldSpec[] = [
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
    label: "目录",
  },
  {
    key: "bot.mhy.yunzai.port",
    def: "2536",
    kind: "int",
    label: "端口",
    min: 1,
    max: 65535,
  },
  {
    key: "bot.mhy.yunzai.autoStart",
    def: "1",
    kind: "bool",
    label: "自启动",
  },
  {
    key: "bot.mhy.yunzai.heartbeatMs",
    def: "60000",
    kind: "int",
    label: "心跳间隔（毫秒）",
    min: 5000,
    max: 3600000,
  },
  {
    key: "bot.mhy.signin.enabled",
    def: "1",
    kind: "bool",
    label: "签到 · 启用",
  },
  {
    key: "bot.mhy.signin.time",
    def: "00:02",
    kind: "str",
    label: "签到 · 时刻（HH:MM）",
  },
  // 自动签到按 ck / ltuid 识别（用户 2026-12-01 定案 batch5 §C2）：JSON 数组字符串
  // （形如 `["309046837","470965129"]`），空数组 = 不签到。旧白名单 signQQList 只作兼容回退。
  {
    key: "bot.mhy.signin.ltuids",
    def: "[]",
    kind: "json",
    label: "自动签到账号（ltuid）",
  },
  // yunzai supervisor 的只读诊断（compact-fix 在 G 项写入）：页面只展示，不提供编辑入口。
  // 形如「未运行（启动失败：Cannot find package 'log4js'）」，空 = 还没诊断站结果。
  {
    key: "bot.mhy.yunzai.status",
    def: "",
    kind: "str",
    label: "进程状态",
  },
  // ── Bot 设置页改造（docs/bot-settings-page-impl.md「一」，2026-12-01）──
  // Yunzai 卡：主人 / 独立通知目标 / 聊天人设 / 聊天工作区。后端 resolveConfig
  // 读这四键；notify.targets 空数组=尊重删空，缺键=回退全局 bot.notify.targets。
  {
    key: "bot.mhy.master",
    def: "",
    kind: "str",
    label: "主人 QQ",
  },
  // 主人 openid（batch5 §F 主人绑定卡的数据源；认主时由 QQ 私聊 `#绑定` 写入，
  // 设置页只做「解除绑定」这一个写口 —— 写空字符串即解除，下次认主重新写入）。
  {
    key: "bot.owner.openid",
    def: "",
    kind: "str",
    label: "主人 openid",
  },  {
    // Yunzai 独立通知目标（历史键）。用户 2026-12-04 定案：通知只发私聊 —— QQ 官方
    // 机器人没有「群主动消息」权限，往群里主动推消息会被平台拒（2026-12-04 实测
    // 40034105），所以群不能作为通知目标；本键已不在设置页投影（SettingsPanel 过滤），
    // 且签到通知只发主人私聊（src/bot-mhy-row.ts:655），历史群条目不再有投递效果。
    // ⚠️ 只约束「通知目标」，**与群聊绑定无关**：群里仍可 /绑定、仍能 @ 机器人提问。
    key: "bot.mhy.notify.targets",
    def: "[]",
    kind: "json",
    label: "通知接收目标（仅私聊）",
  },
  {
    key: "bot.mhy.persona",
    def: "",
    kind: "str",
    label: "聊天人设文件（空=不注入）",
  },
  {
    key: "bot.mhy.workspace",
    def: "",
    kind: "str",
    label: "聊天工作区（空=不自动建会话）",
  },
  // 聊天会话工作区（用户 2026-12-01 定案 batch5 §D1）：原 `bot.mhy.workspace` 是
  // yunzai 专用，新键改成**所有机器人**的聊天会话工作区（自动建会话按 <根>/dsh、
  // <根>/yunzai 分子目录）。旧键保留在后端兼容读（新键非空优先），设置页不再投影它。
  {
    key: "bot.chat.workspace",
    def: "",
    kind: "str",
    label: "聊天会话工作区",
  },
  {
    // 聊天会话默认模型（用户 2026-12-08 定案）：聊天模式自动建会话成功后设的模型，
    // 值为 `provider/model`，留空 = 跟随
    // DSH 默认模型。应用逻辑在 src/bot-chat-default-model.ts（compact-fix），
    // 键名与语义不动；设置页只投影本键，不引入第二真源。
    key: "bot.chat.default_model",
    def: "",
    kind: "str",
    label: "聊天会话默认模型",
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
    label: "图片最大张数",
    min: 0,
    max: 100000,
  },
  {
    key: "bot.media.keep.days",
    def: "0",
    kind: "int",
    label: "图片最长保留天数",
    min: 0,
    max: 3650,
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
    label: "AppID",
  },
  {
    key: "bot.channel.qqbot.secret",
    def: "",
    kind: "str",
    label: "ClientSecret",
  },
  {
    key: "bot.channel.qqbot.persona",
    def: "deepseek-qq.md",
    kind: "str",
    label: "dsh 聊天人设（default: deepseek-qq.md）",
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
    label: "Markdown 回复",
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
    label: "读取 QQ 菜单/面板",
  },
  {
    key: "bot.mhy.qqbot.appId",
    def: "",
    kind: "str",
    label: "AppID",
  },
  {
    key: "bot.mhy.qqbot.secret",
    def: "",
    kind: "str",
    label: "ClientSecret",
  },
  // Markdown 回复（yunzai 机器人，批 4 曾复制自 dsh 通道口径）：用户 2026-12-01 定案：
  // yunzai 通道当前无 markdown 发送能力（一一站站路径是 bot-signin-push.ts 的
  // { msg_type: 0, content } 纯文本，无 markdown 载荷分支），UI 暂不投影，键留作预留。
  // 留着开关但点了没反应比没有更误导；接线需后端另开任务（可复用 sendMarkdownBody）。
  {
    key: "bot.mhy.qqbot.markdown",
    def: "1",
    kind: "bool",
    label: "Markdown 回复",
  },
  // 本地聊天接口令牌（用户 2026-12-01 定案）：yunzai 侧调 POST /as-one/api/bot/chat
  // 时带请求头 x-as-one-bot-token；留空则只允许 127.0.0.1 回环调用。
  {
    key: "bot.api.token",
    def: "",
    kind: "str",
    // 标签只留「令牌」：完整名「本地聊天接口令牌（空=仅回环地址放行）」长于 172px
    // 标签列会压到输入框；回环语义写在页面 hint 里（用户 2026-12-01 标注 5）。
    label: "令牌",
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
    label: "Notification Targets",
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
    label: "提示音 · 总开关",
  },
  {
    key: "bot.chime.sound.done",
    def: "done",
    kind: "str",
    label: "提示音 · 会话完成（内置名或音频文件路径）",
    suggestions: [
      { value: "none", label: "静音" },
      { value: "done", label: "完成音（opencode bip-bop）" },
      { value: "question", label: "注意音（opencode yup）" },
      { value: "error", label: "错误音（opencode nope）" },
      { value: "bubble", label: "气泡音" },
      { value: "ringtone", label: "叮铃铃（dsh-turn-music）" },
      { value: "notify-turn", label: "回合通知" },
      { value: "notify-intervention", label: "干预通知" },
    ],
  },
  {
    key: "bot.chime.sound.question",
    def: "question",
    kind: "str",
    label: "提示音 · 提问/授权（内置名或音频文件路径）",
    suggestions: [
      { value: "none", label: "静音" },
      { value: "done", label: "完成音（opencode bip-bop）" },
      { value: "question", label: "注意音（opencode yup）" },
      { value: "error", label: "错误音（opencode nope）" },
      { value: "bubble", label: "气泡音" },
      { value: "ringtone", label: "叮铃铃（dsh-turn-music）" },
      { value: "notify-turn", label: "回合通知" },
      { value: "notify-intervention", label: "干预通知" },
    ],
  },
  {
    key: "bot.chime.sound.error",
    def: "error",
    kind: "str",
    label: "提示音 · 站错轮结束（内置名或音频文件路径）",
    suggestions: [
      { value: "none", label: "静音" },
      { value: "done", label: "完成音（opencode bip-bop）" },
      { value: "question", label: "注意音（opencode yup）" },
      { value: "error", label: "错误音（opencode nope）" },
      { value: "bubble", label: "气泡音" },
      { value: "ringtone", label: "叮铃铃（dsh-turn-music）" },
      { value: "notify-turn", label: "回合通知" },
      { value: "notify-intervention", label: "干预通知" },
    ],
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
    label: "常规字体路径",
  },
  {
    key: "bot.md.font.bold",
    def: "",
    kind: "str",
    label: "粗体字体路径",
  },
];
