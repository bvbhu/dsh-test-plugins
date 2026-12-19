/**
 * Trae 签到「多账号独立设备号」面板接线测试（2026-12-16 用户需求）。
 *
 * 判据（panel/trae-checkin-device.ts 的契约）：
 * 1. 开关关闭（setting 值 "0"/null/undefined）→ 返回 null —— 原生签到路径
 *    保持原有设备号与行为（默认关闭语义，逐字不变）；
 * 2. 开启（"1"）→ 按「本机号(device_id→machine_id fallback)+账号」派生
 *    16 位纯数字、稳定、互异的设备号；
 * 3. SETTING_FIELDS 里登记的键与 core 常量一字不差、def 是 "0"（关闭）、
 *    kind 是 bool；2026-12-19 用户定案「放到 trae 渠道页」后归属改为
 *    hidden（设置页不渲染，Trae 渠道卡渲染，读写仍认它）。
 *
 * 纪律：零网络 —— 纯逻辑测试，不构造 fetch。
 */

import { describe, expect, it } from "vitest";

import {
  TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY,
} from "@as-one/core/src/connectors/trae.js";
import { SETTING_FIELDS } from "./constants.js";
import { traeDerivedCheckinDeviceOf, traeDerivedCheckinOn } from "./trae-checkin-device.js";

/** setting 表行的极简替身：键 → 值（null = 缺行）。 */
const storeOf = (rows: Record<string, string | null>): ((key: string) => string | null) => {
  return (key) => {
    const v = rows[key];
    return v === undefined ? null : v;
  };
};

describe("traeDerivedCheckinOn(开关语义)", () => {
  it("值 \"1\" → 开", () => {
    expect(traeDerivedCheckinOn(storeOf({ [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "1" }))).toBe(true);
  });

  it("值 \"0\" / 缺行 / 其它任意值 → 关(默认关闭,行为与原来一致)", () => {
    // 缺行 = 老库(键还没播种)、空串 = 别的语义:一律按关,绝不含糊。
    expect(traeDerivedCheckinOn(storeOf({ [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "0" }))).toBe(false);
    expect(traeDerivedCheckinOn(storeOf({}))).toBe(false);
    expect(traeDerivedCheckinOn(storeOf({ [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "" }))).toBe(false);
    expect(traeDerivedCheckinOn(storeOf({ [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "true" }))).toBe(false);
  });
});

describe("traeDerivedCheckinDeviceOf(派生 + 默认关闭)", () => {
  const EXTRA = {
    device_id: "1580244703019",
    machine_id: "d5f2c8c9f1b0a3e77c4d2a1f0b9e8d7c6a5b4e3f2d1c0b9a8e7f6d5c4b3a2",
    user_id: "933907710869817",
    region: "cn",
  };

  it("关闭(缺行)→ null:原生路径保持原设备号,行为逐字不变", () => {
    expect(traeDerivedCheckinDeviceOf(storeOf({}), EXTRA, "bvbhu1118")).toBeNull();
  });

  it("关闭(值 \"0\")→ null", () => {
    expect(
      traeDerivedCheckinDeviceOf(
        storeOf({ [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "0" }),
        EXTRA,
        "bvbhu1118",
      ),
    ).toBeNull();
  });

  it("开启 → 16 位纯数字,且不等于真机指纹(换号才有意义)", () => {
    const one = traeDerivedCheckinDeviceOf(
      storeOf({ [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "1" }),
      EXTRA,
      "bvbhu1118",
    );
    expect(one).toMatch(/^\d{16}$/);
    expect(one).not.toBe(EXTRA["device_id"]);
  });

  it("稳定:同账号多次计算结果一致(不随机漂移)", () => {
    const rows = { [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "1" };
    const first = traeDerivedCheckinDeviceOf(storeOf(rows), EXTRA, "bvbhu1118");
    for (let i = 0; i < 50; i++) {
      expect(traeDerivedCheckinDeviceOf(storeOf(rows), EXTRA, "bvbhu1118")).toBe(first);
    }
  });

  it("互异:同机不同账号 → 不同设备号(否则还是只有一个能领)", () => {
    const rows = { [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "1" };
    const a = traeDerivedCheckinDeviceOf(storeOf(rows), EXTRA, "bvbhu1118");
    const b = traeDerivedCheckinDeviceOf(storeOf(rows), EXTRA, "bvbhu7565");
    const c = traeDerivedCheckinDeviceOf(storeOf(rows), EXTRA, "用户2767");
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it("本机号 fallback:extra 无 device_id 时用 machine_id 派生", () => {
    const rows = { [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "1" };
    const noDevice = { ...EXTRA } as Record<string, unknown>;
    delete noDevice["device_id"];
    expect(traeDerivedCheckinDeviceOf(storeOf(rows), noDevice, "bvbhu1118")).toMatch(/^\d{16}$/);
  });

  it("extra 为 null / 空对象(极简凭据)时仍给出稳定 16 位数字(空本机号兜底)", () => {
    const rows = { [TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY]: "1" };
    const one = traeDerivedCheckinDeviceOf(storeOf(rows), null, "bvbhu1118");
    expect(one).toMatch(/^\d{16}$/);
    expect(traeDerivedCheckinDeviceOf(storeOf(rows), {}, "bvbhu1118")).toBe(one);
  });
});

describe("设置项登记(SETTING_FIELDS 与 core 键名一致性)", () => {
  it("键存在:def=\"0\"(默认关闭)、kind=bool、hidden(2026-12-19 起设置页不渲染,渠道页渲染)", () => {
    const spec = SETTING_FIELDS.find((f) => f.key === "trae.checkin.derived_device_id");
    expect(spec).toBeTruthy();
    expect(spec!.key).toBe(TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY);
    expect(spec!.def).toBe("0");
    expect(spec!.kind).toBe("bool");
    // 归属变化(2026-12-19 用户定案「放到 trae 渠道页」):不再挂设置页任何段,
    // 改 hidden —— getSettings/saveSettings 仍认它(读写照旧),渲染入口在
    // panel-ui/pages/models/ChannelPage.tsx(仅 provider === "trae")。
    expect(spec!.section).toBeUndefined();
    expect(spec!.hidden).toBe(true);
  });
});
