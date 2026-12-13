/**
 * bot-session-tools 行 —— 空壳兼容行（用户 2026-12-13 定案）。
 *
 * 原职责（setReplyChannel + 订阅 session/event 喂 bot-reply.onUserMessage）
 * 已按走法③并入 bot-dsh 行的 apply。本行**必须保留 export**：profile 的
 * preset-bot 插件列表仍引用 `@bvbhu/as-one/bot-session-tools`（m04768 定案），
 * 删掉会让预设激活失败 → QQ 侧全断。等用户在 profile 侧移除该引用后才能
 * 真正删除本行（见 docs/bot-reorg-task.md 第二节）。
 *
 * apply 故意不做任何事：桥接已在 bot-dsh 中完成，这里再跑一次会重复订阅、
 * 重复 setReplyChannel，破坏「每回合只发一次」的去重语义。
 */
import type { Context } from "./context-types.js";

export const name = "@bvbhu/as-one/bot-session-tools";
export const inject = ["tools"];

export function apply(_ctx: Context): void {
  // 桥接已并入 bot-dsh；本行仅为兼容 profile 的 preset-bot 引用而保留（可删）。
}
