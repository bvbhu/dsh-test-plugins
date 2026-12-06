/**
 * 渠道页可见性判据(纯函数)的单测 —— 2026-12-06 用户定案「qoder 关闭后渠道页仍显示」。
 *
 * panel-ui 没有前端渲染测基建(无 jsdom / React 测试),所以把这条判据抽成纯函数
 * (panel-ui/pages/models/channel-card-visibility.ts)再就地单测:静态读源码钉不住
 * 逻辑,这里直接问「这张卡该不该画」。
 */

import { describe, expect, it } from "vitest";
import { isChannelCardVisible } from "../panel-ui/pages/models/channel-card-visibility.js";

const accounts = [{ label: "u1" }];

describe("isChannelCardVisible(渠道页卡片可见性)", () => {
  it("渠道开着(子组件行装载、enabled=true)且有凭据 → 显示", () => {
    expect(isChannelCardVisible({ enabled: true, accounts })).toBe(true);
  });

  it("渠道被关(子组件行没装载 → enabled:false) → 即使有凭据也不显示", () => {
    // 这就是 qoder 的 bug:账号是真有的,但用户把 channel-qoder 子组件关了。
    expect(isChannelCardVisible({ enabled: false, accounts })).toBe(false);
  });

  it("没有凭据 → 不显示空卡(2026-11-13 定案:0 账号的渠道对用户不存在)", () => {
    expect(isChannelCardVisible({ enabled: true, accounts: [] })).toBe(false);
    expect(isChannelCardVisible({ enabled: false, accounts: [] })).toBe(false);
  });

  it("首帧没有卡片数据 → 不显示(宁可空白,也别闪出空卡)", () => {
    expect(isChannelCardVisible(undefined)).toBe(false);
  });

  it("老后端/旧缓存没有 enabled 字段 → 按开启处理(只挡明确的 false)", () => {
    expect(isChannelCardVisible({ accounts })).toBe(true);
  });
});