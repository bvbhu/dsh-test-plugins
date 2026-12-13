/**
 * magpie 插件返回结构的收窄/归一化（纯逻辑，零宿主依赖）。
 *
 * 为什么全部不抛错：插件是第三方代码，字段可能缺失、类型乱、版本漂移
 * （docs/magpie-host-design.md §5 风险 #5）。收窄失败一律返回 null / 空数组，
 * 由调用方决定是否降级（例如 npm 未知时按 chat 方言走），避免一个坏插件
 * 让整个网关 provider 加载失败。
 *
 * 证据行号指 yetone/magpie HEAD 3e5d6c0；详见 docs/magpie-host-design.md §0。
 */

/** as-one 内部线族；与 core/wire/index.ts 的 chat/anthropic/responses 对齐。 */
export type PluginFamily = "chat" | "anthropic" | "responses";

/**
 * 插件 npm 包名 → as-one 线族。
 *
 * 依据 docs §0.2 / §0.5：magpie 网关按 `npm` 选路径（gateway.go:12802-12815），
 * 而不是 api_style/protocol 字段。as-one 只认三种 AI SDK 包名：
 *   - @ai-sdk/openai-compatible → Chat Completions
 *   - @ai-sdk/openai           → Responses（astudio 用它，index.mjs:579）
 *   - @ai-sdk/anthropic        → Messages（dclaw 用它，dclaw.mjs:14）
 * 未知/缺失返回 null：调用方按 `chat` 降级（与 as-one 既有硬编码
 * pluginChatUrl 一致，且大多数兼容插件都是 OpenAI 方言），不在这里猜。
 */
export function familyOfNpm(npm: string | undefined): PluginFamily | null {
  if (typeof npm !== "string") return null;
  const name = npm.trim().toLowerCase();
  if (name === "@ai-sdk/openai-compatible") return "chat";
  if (name === "@ai-sdk/openai") return "responses";
  if (name === "@ai-sdk/anthropic") return "anthropic";
  return null;
}

/**
 * 按线族给出 chat completions 端点后缀（对齐 magpie gateway 的 pathOf）。
 * 证据：docs §2.2 第 3 条、gateway.go:12802-12815。
 * 注意 anthropic 用 `/v1/messages`（不是 `/messages`）——magpie 的 Messages
 * 方言端点带 v1 前缀；as-one 的 createPluginFetch 拼 baseURL 时要带上。
 */
export function pathOfFamily(family: PluginFamily): string {
  switch (family) {
    case "chat":
      return "/chat/completions";
    case "responses":
      return "/responses";
    case "anthropic":
      return "/v1/messages";
  }
}

/** config hook 执行后的 provider descriptor（docs §2.1 的 as-one 内部结构）。 */
export interface PluginProviderDescriptor {
  id: string;
  /** 原始 npm 包名；缺失/坏类型给 null，调用方按 chat 降级。 */
  npm: string | null;
  /** 由 npm 推导的线族；未知 npm 为 null（调用方按 chat 降级）。 */
  family: PluginFamily | null;
  /** 静态模型 id 列表（config.models 或 provider.models 给）；收窄失败为空数组。 */
  models: readonly string[];
  /** passthrough:true 时把网关 stitch 好的字节原样交插件 fetch。 */
  passthrough: boolean;
  /**
   * **模型级**方言覆盖（2026-12-13，缺口 B）。
   *
   * 为什么需要：workbuddy 插件把 Claude 系列挂在 Anthropic Messages 端点、
   * 其余模型仍走 chat（`nativeOf()`，插件 `index.mjs:208-210`），并在
   * `config.provider[id].models[<model>].provider.npm` 里逐模型声明
   * （`index.mjs:5617-5619`）。只按 provider 选方言会把这两种模型混为一谈：
   * Claude 模型被发去 `/chat/completions` 直接 500。
   *
   * 收窄规则与 provider 级一致：只保留能映射成已知线族的项，未知 npm 不进表
   * （调用方回落到 provider 级/chat），绝不猜。
   */
  modelFamilies: Readonly<Record<string, PluginFamily>>;
}

/**
 * 安全读对象属性（跨边界值一律 unknown，不信任原型链上的东西）。
 * 为什么不用 in：插件可能传 Object.create(null) 或带恶意 getter，取一次就够。
 */
function fieldOf(value: unknown, key: string): unknown {
  if (!value || typeof value !== "object") return undefined;
  try {
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** 把 config.models（静态表或字符串数组）收窄成 id 列表；坏数据给空数组。 */
function modelIdsOf(raw: unknown): readonly string[] {
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  }
  if (raw && typeof raw === "object") {
    // magpie config 的 models 是「模型 id → 元数据」对象（host.js:2707-2745）。
    return Object.keys(raw as Record<string, unknown>).filter((k) => k.trim().length > 0);
  }
  return [];
}

/**
 * 逐模型方言表：`config.provider[id].models[<id>].provider.npm`（缺口 B）。
 *
 * 为什么是 `models[m].provider.npm` 而不是 `models[m].npm`：workbuddy 插件
 * 明确按 OpenCode/magpie 的读法写在 `provider` 子对象里（`index.mjs:5617-5619`
 * 的注释「OpenCode (and magpie's host) read a config model's package and URL
 * from provider: { npm, api }, not api」）。两种写法都收，优先 `provider.npm`。
 *
 * 收窄：只保留能映射成已知线族的模型；认不出的 npm 不进表 —— 让调用方回落到
 * provider 级/chat，而不是塞一个「猜出来的方言」进去。
 */
function modelFamiliesOf(raw: unknown): Readonly<Record<string, PluginFamily>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, PluginFamily> = {};
  for (const [modelId, meta] of Object.entries(raw as Record<string, unknown>)) {
    if (!modelId.trim()) continue;
    const nested = fieldOf(fieldOf(meta, "provider"), "npm");
    const direct = fieldOf(meta, "npm");
    const npm = typeof nested === "string" ? nested : typeof direct === "string" ? direct : undefined;
    const family = familyOfNpm(npm);
    if (family !== null) out[modelId] = family;
  }
  return out;
}

/**
 * 把 config hook 执行后的 provider descriptor 收窄成 as-one 可用形状。
 *
 * cfgProvider 是 `cfg.provider[id]`（host.js:1871-1893），可能是任意插件写的
 * 任意对象。收窄规则：
 *   - id 由调用方传入（config 对象里没有 id），空 id 也照实保留（调用方负责校验）；
 *   - npm 只在是字符串时保留，未知包名由 familyOfNpm 给 null；
 *   - models 支持静态对象表与字符串数组（§0.4）；
 *   - modelFamilies 逐模型覆盖（缺口 B：workbuddy 的 Claude 模型走 Messages）；
 *   - passthrough 只有严格 true 才算，避免把 "true"/1 误当开关。
 */
export function descriptorOf(id: string, cfgProvider: unknown): PluginProviderDescriptor {
  const npmRaw = fieldOf(cfgProvider, "npm");
  const npm = typeof npmRaw === "string" && npmRaw.trim() ? npmRaw.trim() : null;
  return {
    id,
    npm,
    family: familyOfNpm(npm ?? undefined),
    models: modelIdsOf(fieldOf(cfgProvider, "models")),
    passthrough: fieldOf(cfgProvider, "passthrough") === true,
    modelFamilies: modelFamiliesOf(fieldOf(cfgProvider, "models")),
  };
}

/**
 * 收窄后的额度窗口：只保留 as-one 画进度条真正会用的字段（docs §0.3.3）。
 * 证据：host.js:4080-4131、4176-4221。scnet 明确说「没有 used 就只是文字，
 * 画不出条」——所以 used 允许 null（插件明确说不知道），但类型非法（NaN、
 * 越界）就整项剔除，宁可不显示也不画一条假的。
 */
export interface NormalizedWindow {
  name: string;
  used: number | null;
  amount?: number;
  limit?: number;
  unit?: string;
  /** ISO 串或毫秒时间戳；非法值直接丢掉，避免面板渲染 Invalid Date。 */
  resetsAt?: string | number;
  models?: readonly string[];
}

/**
 * 收窄 auth.usage 的 windows，剔除非法项（used 越界、name 空、非数组）。
 *
 * 为什么 used 允许 null 而不是丢弃：magpie 契约里 null 表示「插件没说百分比」，
 * 此时面板只显示文字额度；而 0-100 之外的数字是脏数据（比如把 token 数当百分比
 * 填进 used），画出来会溢出进度条，所以整项剔除。
 */
export function normalizeUsageWindows(raw: unknown): NormalizedWindow[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedWindow[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const name = fieldOf(item, "name");
    if (typeof name !== "string" || !name.trim()) continue;
    const usedRaw = fieldOf(item, "used");
    let used: number | null = null;
    if (usedRaw !== null && usedRaw !== undefined) {
      if (typeof usedRaw !== "number" || !Number.isFinite(usedRaw) || usedRaw < 0 || usedRaw > 100) {
        // 脏数据整项剔除：进度条宁缺勿错（见上面注释）。
        continue;
      }
      used = usedRaw;
    }
    const window: NormalizedWindow = { name: name.trim(), used };
    const amount = numberOrUndefined(fieldOf(item, "amount"));
    const limit = numberOrUndefined(fieldOf(item, "limit"));
    const unit = stringOrUndefined(fieldOf(item, "unit"));
    const resetsAt = fieldOf(item, "resetsAt");
    const models = fieldOf(item, "models");
    if (amount !== undefined) window.amount = amount;
    if (limit !== undefined) window.limit = limit;
    if (unit !== undefined) window.unit = unit;
    if (typeof resetsAt === "string" && resetsAt.trim()) window.resetsAt = resetsAt.trim();
    else if (typeof resetsAt === "number" && Number.isFinite(resetsAt)) window.resetsAt = resetsAt;
    if (Array.isArray(models)) {
      const ids = models.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
      if (ids.length) window.models = ids;
    }
    out.push(window);
  }
  return out;
}

/** 只接受有限数字；NaN/Infinity/字符串数字都当没给（插件常把数字写成字符串）。 */
function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
