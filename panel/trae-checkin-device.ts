/**
 * Trae 签到「多账号独立设备号」—— 面板原生路径的公共接线。
 *
 * ## 背景（2026-12-16 用户需求原话）
 *
 * > 「Trae 按设备号每天发放一次签到奖励，所以本机共用的多个账号每天只有一个
 * > 能领到。打开后，插件仅为签到接口按『本机号 + 账号』派生一个稳定且互不相同
 * > 的 16 位纯数字设备号，与桌面客户端真实设备号同形。默认关闭，关闭时行为
 * > 与原来完全一致。」
 *
 * 上游按**设备**放行每日签到（9095「本设备今日已签」）：同机多账号共享真机
 * 指纹时每天只有第一个能领。开关开启后，签到接口改用按「本机号 + 账号」派生的
 * 互异设备号 → 上游视为不同设备 → 各账号都能领。
 *
 * ## 职责边界
 *
 * - 派生算法本体在 `core/connectors/trae.ts` 的 `deriveTraeCheckinDeviceId`
 *   （纯逻辑，无 IO）；本文件只做「读开关 + 取本机号」的面板侧装配，
 *   供原生签到两条路径共用（`channels.ts` 的 claim、`channels-methods.ts`
 *   的 status），两处各写一份必然口径漂移。
 * - 插件路径（自带 trae 插件的 `checkinOf`）**不 import 本文件**：插件是自
 *   包含 bundle，只依赖 core/ 与 node: 内置，设置经由 `options.settingOf`
 *   （plugin-host 注入）送达 —— 同一键、同一算法，通道不同。
 * - 模型/额度/目录请求**一律不换号**：上游对 chat 按真机指纹建有会话画像，
 *   换号只会平添风控面。本开关只影响签到（status/claim）。
 */

import {
  TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY,
  deriveTraeCheckinDeviceId,
} from "@as-one/core/src/connectors/trae.js";

/**
 * 开关是否开启：setting 表当前值为 `"1"`。
 *
 * `settingOf` 是 `(key) => 当前值 | null` 的只读视图 —— 缺值/未注册/宿主没接
 * 读函数时一律视为**关闭**（默认关闭语义，行为与原实现逐字一致）。
 */
export function traeDerivedCheckinOn(
  settingOf: (key: string) => string | null | undefined,
): boolean {
  return settingOf(TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY) === "1";
}

/**
 * 派生该账号的签到设备号；**开关关闭时返回 null**（调用方保持原有设备号与
 * 原有行为，不做任何替换）。
 *
 * 本机号取值链：凭据 raw 的 `device_id`（真机指纹，同机多账号共享）→
 * `machine_id` → 空串。⚠️ **刻意不用 token**：token 会轮换（续期/重登），
 * 用它做种子会让设备号漂移，上游视角 = 每天换设备。
 * 账号用 `username`（vault 键，跨 token 轮换稳定）。
 */
export function traeDerivedCheckinDeviceOf(
  settingOf: (key: string) => string | null | undefined,
  extra: Record<string, unknown> | null | undefined,
  username: string,
): string | null {
  if (!traeDerivedCheckinOn(settingOf)) return null;
  const raw = extra ?? {};
  const fingerprint =
    typeof raw["device_id"] === "string" && raw["device_id"].trim() !== ""
      ? raw["device_id"].trim()
      : typeof raw["machine_id"] === "string" && raw["machine_id"].trim() !== ""
        ? raw["machine_id"].trim()
        : "";
  return deriveTraeCheckinDeviceId(fingerprint, username);
}
