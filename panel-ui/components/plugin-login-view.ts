/**
 * 插件渠道「接入账号」的**纯逻辑** —— 会话视图 → 界面提示、表单值 → 提交入参。
 *
 * 为什么单独成文件：登录状态机（core/plugin-protocol/login.ts）决定「会话在哪一步」，
 * 这一层只决定「这一步界面上该显示什么」。两者都是纯函数，拆开才能单测 —— 组件本身
 * 依赖 React 与 rendererApi，单测成本高（panel-ui 不在 vitest 的测试落点内，
 * 测试统一放 test/ 跨模块装配）。
 *
 * ⚠️ 口径纪律（用户 2026-12-13 定案）：
 *   - **不编造状态**：后端返回什么 state 就显示什么，不在前端猜「大概成功了」。
 *   - **空字符串是合法输入**：core 的 validatePrompts 判「有没有回答过」而不是
 *     「答案非空」，所以每个 prompt 都必须出现在提交入参里（没填就交空串）。
 */

/** 插件登录方式（与 api.ts 的局部镜像同形；此处按需取字段，避免多份定义漂移）。 */
export interface PluginAuthMethodLike {
  index: number;
  type: "oauth" | "api";
  label: string;
  placeholder?: string;
  prompts: Array<{
    type: "text" | "password" | "select";
    key: string;
    message: string;
    placeholder?: string;
    options?: string[];
  }>;
}

/** 登录会话视图（字段取用见 plugin-login-view.ts 顶部说明）。 */
export interface PluginLoginSessionLike {
  sessionId: string;
  providerId: string;
  methodIndex: number;
  state:
    | "awaiting_input"
    | "awaiting_code"
    | "polling"
    | "success"
    | "failed";
  needsCode: boolean;
  url?: string;
  instructions?: string;
  opened?: boolean;
  error?: string;
  username?: string;
}

/** 一个会话在界面上的呈现（全部字段都必给，组件不写分支判断）。 */
export interface PluginSessionUi {
  /** 主文案（标题行）。 */
  title: string;
  /** 补充说明（授权说明 / 失败原因）；null = 不显示。 */
  detail: string | null;
  /** 要不要显示 code 输入框。 */
  needCode: boolean;
  /** 要不要显示「已完成授权」按钮（点了调 pluginLoginCallback）。 */
  canCallback: boolean;
  /** 要不要显示「取消」按钮（点了调 pluginLoginCancel）。 */
  canCancel: boolean;
  /** 要不要显示授权链接。 */
  hasUrl: boolean;
  /**
   * 授权链接前的显著提示（2026-12-15：用户没意识到要自己点链接 / 等网页里
   * 确认）。null = 不显示。polling 且带 url 时给「若浏览器没有自动弹开…」。
   */
  urlHint: string | null;
  /** 是不是终态（成功/失败）—— 终态不再显示「进行中」。 */
  done: boolean;
}

/**
 * 会话视图 → 界面提示。
 *
 * ⚠️ `error` 优先于状态：调用方拿到的 `PluginLoginResult.error`（整体失败，比如
 * 插件未加载）与会话内的 `session.error` 是两处来源，都要显示出来 —— 用户看到的
 * 必须是最贴近失败原因的那句。
 */
export function pluginSessionUi(
  session: PluginLoginSessionLike | undefined | null,
  error?: string | null,
): PluginSessionUi {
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
      done: outer !== null,
    };
  }
  const inner = session.error && session.error.trim() !== "" ? session.error.trim() : null;
  const detail = inner ?? outer;
  switch (session.state) {
    case "success":
      return {
        title: session.username ? `已接入：${session.username}` : "已接入",
        detail,
        needCode: false,
        canCallback: false,
        canCancel: false,
        hasUrl: false,
        urlHint: null,
        done: true,
      };
    case "failed":
      return {
        title: "接入失败",
        detail: detail ?? "插件没有给出原因",
        needCode: false,
        canCallback: false,
        canCancel: false,
        hasUrl: false,
        urlHint: null,
        done: true,
      };
    case "awaiting_code":
      return {
        title: "等待授权码",
        detail: detail ?? session.instructions ?? null,
        needCode: true,
        canCallback: true,
        canCancel: true,
        hasUrl: session.url !== undefined,
        urlHint: session.url !== undefined ? "请在授权页完成授权后，点下面链接（若未自动打开）：" : null,
        done: false,
      };
    case "polling":
      return {
        title: "进行中…",
        detail: detail ?? session.instructions ?? null,
        needCode: false,
        canCallback: false,
        canCancel: true,
        hasUrl: session.url !== undefined,
        urlHint:
          session.url !== undefined
            ? "若浏览器没有自动弹出授权页，请点这里打开并在页面里确认登录："
            : null,
        done: false,
      };
    case "awaiting_input":
    default:
      return {
        title: "请填写登录信息",
        detail: detail ?? session.instructions ?? null,
        needCode: false,
        canCallback: false,
        canCancel: true,
        hasUrl: session.url !== undefined,
        urlHint: session.url !== undefined ? "请点下面链接打开授权页：" : null,
        done: false,
      };
  }
}

/**
 * 表单值 → 提交入参。
 *
 * ⚠️ 每个 prompt 的 key **都必须出现**（没填交空串）：core 的 validatePrompts
 * 判「这个字段有没有被回答过」，缺字段直接报错「请填写「X」」；空串是合法值
 * （插件自己决定空串是什么意思，如「留空=用最新账号」）。
 */
export function pluginLoginInputs(
  method: PluginAuthMethodLike | undefined,
  values: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of method?.prompts ?? []) {
    out[p.key] = values[p.key] ?? "";
  }
  return out;
}

/** 登录方式的一行标题：`标签（类型）`，类型给用户一个预期（api=填 key，oauth=走浏览器）。 */
export function pluginMethodLabel(method: PluginAuthMethodLike): string {
  const kind = method.type === "api" ? "API Key" : "浏览器授权";
  return `${method.label}（${kind}）`;
}

/** 该方式是否需要填表（没有 prompt = 点一下就登录）。 */
export function pluginMethodNeedsForm(method: PluginAuthMethodLike): boolean {
  return method.prompts.length > 0;
}
