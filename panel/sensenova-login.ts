/**
 * SenseNova「是否登录」开关 —— 设置键 ↔ `SENSENOVA_LOGIN_STATE.frozen` 的同步（纯逻辑）。
 *
 * 用户 2026-12-21 定案：「sensenova的是否登录做成开关放在渠道页」。
 *
 * ## 现状与真源
 * 冻结真源是 `core/config/credentials.ts` 的 `SENSENOVA_LOGIN_STATE.frozen`（默认
 * `true`，2026-12-18 用户定案「整渠道冻结，直到网页可以登录」）。面板原生三处读它
 * （`panel/sensenova.ts` 的 snQuotaFetch 冻结闸 / JWT 续期闸 / snLogin 手动入口）。
 * 迁移后的 magpie-sensenova 插件在加载时把 `options.sensenovaLoginFrozen` 固化成
 * bool（`src/plugin-host.ts` 加载快照，不在本包写作用域内）。
 *
 * 这里只做一件事：把设置键 `sensenova.login_enabled` 同步成进程内的 `frozen`：
 *   - 值 `"1"` ⇒ **允许登录**（`frozen = false`）
 *   - 缺省 / `"0"` / 其它 ⇒ **冻结登录**（`frozen = true`）
 * 缺省保持冻结，是 2026-12-18 定案的延续（不能因为新增开关就把风控闸默认打开）。
 *
 * ⚠️ 为什么放在 panel 半而不是把真源改成 setting：`core/` 是纯逻辑层，不读
 * `as-one.db` 的 setting 表；`src/plugin-host.ts` 与面板共用同一个进程内可变对象，
 * 由宿主装配时调用 {@link applySensenovaLoginSetting} 即可让原生与插件看到同一状态。
 * 设置键登记在 `panel/constants.ts` 的 `SETTING_FIELDS`（`hidden: true`，设置页不渲染，
 * 只供渠道页开关 / API 读写）。
 */
import { SENSENOVA_LOGIN_STATE } from "@as-one/core/src/config/credentials.js";
import type { PanelContext } from "./context.js";

/** 设置键（`panel/constants.ts` 的 SETTING_FIELDS 与渠道页开关共用这一份）。 */
export const SENSENOVA_LOGIN_ENABLED_SETTING = "sensenova.login_enabled";

/**
 * 设置值 → 是否冻结登录。
 *
 * 只有明确 `"1"`（bool 规范的「开」）才解冻；缺省 / 空 / `"0"` / 脏值一律冻结 ——
 * 宁可多冻一轮，也不能因为设置表里有脏数据就意外放开登录（风控风险）。
 */
export function sensenovaLoginFrozenOf(setting: string | null | undefined): boolean {
  return String(setting ?? "").trim() !== "1";
}

/**
 * 把设置值同步到进程内的 `SENSENOVA_LOGIN_STATE.frozen`，返回同步后的冻结态。
 *
 * 供 `getSettings` 用：它已经一次性把 setting 表读进 Map，不能再逐键 `get()`
 * （见 `panel/settings-readwrite.test.ts` 的「getSettings 一次性读」约束）。
 */
export function syncSensenovaLoginFrozen(setting: string | null | undefined): boolean {
  const frozen = sensenovaLoginFrozenOf(setting);
  SENSENOVA_LOGIN_STATE.frozen = frozen;
  return frozen;
}

/**
 * 把库里存的开关同步到进程内的 `SENSENOVA_LOGIN_STATE.frozen`，返回同步后的冻结态。
 *
 * 调用点：`createPanel`（重启后按库里的值恢复）、`getSettings`（顺带播种缺键后同步）、
 * `saveSettings`（写库后立即生效）。
 */
export function applySensenovaLoginSetting(ctx: Pick<PanelContext, "db">): boolean {
  return syncSensenovaLoginFrozen(ctx.db.setting.get(SENSENOVA_LOGIN_ENABLED_SETTING)?.v);
}
