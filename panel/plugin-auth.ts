/**
 * 插件登录域（magpie auth.methods，Phase 1）—— 面板数据层。
 *
 * 只做**转调**：五个方法全部转发给 `ctx.pluginAuth`（宿主半的
 * src/plugin-login-host.ts 注入的窄槽），本文件不碰 IO、不持有状态 —— 与
 * botTargets/commandPanel 同款「宿主注入能力，面板只投影」的设计。
 * 宿主未注入时如实返回「能力不可用」，不抛错（面板路由 500 只会让人
 * 以为是服务坏了，明确的 ok:false 才能定位「插件半没接上」）。
 *
 * 命名风格对齐既有面板方法（sensenovaLogin/qoderCheckin 的动词后缀式）。
 */

import type {
  PluginLoginResult,
  PluginMethodsResult,
  PluginModelsResult,
  PluginReloadResult,
} from "@as-one/core/src/plugin-protocol/login.js";
import type { PanelContext } from "./context.js";

/** 「能力不可用」的统一文案（宿主半未注入 pluginAuth 槽时）。 */
const UNAVAILABLE =
  "插件登录能力不可用：宿主未注入 pluginAuth（插件行未加载或版本过旧）";

export interface PluginAuthMethods {
  /** 列该插件的登录方法元数据（前端渲染登录表单）。 */
  pluginMethods(providerId: string): Promise<PluginMethodsResult>;
  /** 开始登录；返回会话视图（含 url/instructions/要不要 code）。 */
  pluginLogin(
    providerId: string,
    methodIndex: number,
    inputs: Record<string, unknown>,
  ): Promise<PluginLoginResult>;
  /** 提交 code（method:"code" 流程）。 */
  pluginLoginCallback(sessionId: string, code: string | undefined): Promise<PluginLoginResult>;
  /** 取消登录会话（abort 在途插件调用）。 */
  pluginLoginCancel(sessionId: string): Promise<PluginLoginResult>;
  /** 调 provider.models 列模型。 */
  pluginModels(providerId: string): Promise<PluginModelsResult>;
  /** 重读 plugin.providers 并重载插件（不重启 DSH）。 */
  pluginReload(): Promise<PluginReloadResult>;
}

/** 建插件登录域：转发 ctx.pluginAuth；未注入时如实报「能力不可用」。 */
export function createPluginAuthDomain(ctx: PanelContext): { methods: PluginAuthMethods } {
  return {
    methods: {
      async pluginMethods(providerId: string): Promise<PluginMethodsResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginMethods(providerId);
      },
      async pluginLogin(
        providerId: string,
        methodIndex: number,
        inputs: Record<string, unknown>,
      ): Promise<PluginLoginResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLogin(providerId, methodIndex, inputs);
      },
      async pluginLoginCallback(
        sessionId: string,
        code: string | undefined,
      ): Promise<PluginLoginResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLoginCallback(sessionId, code);
      },
      async pluginLoginCancel(sessionId: string): Promise<PluginLoginResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLoginCancel(sessionId);
      },
      async pluginModels(providerId: string): Promise<PluginModelsResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginModels(providerId);
      },
      async pluginReload(): Promise<PluginReloadResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginReload();
      },
    },
  };
}
