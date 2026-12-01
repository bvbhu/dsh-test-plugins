/**
 * 米游社签到通知内容（按接收者区分）单测 —— 用户 2026-12-01 定案。
 * 能力拓展 §1：成员名单改为可异步（官方群成员接口）。
 */
import { describe, expect, it } from "vitest";
import {
  buildSigninDeliveries,
  entryLine,
  entryStatusText,
  friendMessage,
  groupMessage,
  masterMessage,
  normalizeSigninEntries,
  summaryLine,
} from "./bot-mhy-signin.js";

const entries = normalizeSigninEntries([
  { qq: "1001", ltuid: "111", ok: true, status: "ok", message: "**崩坏星穹铁道**\n已签到\n" },
  { qq: "1002", ltuid: "222", ok: false, status: "failed", message: "**崩坏3**\n签到功能维护中\n" },
]);

describe("normalizeSigninEntries", () => {
  it("投影 results[]：qq 缺失丢弃、数字字段转字符串", () => {
    expect(normalizeSigninEntries([{ qq: 1001, ltuid: 111, ok: true }, { ltuid: "x" }, null, 42])).toEqual([
      { qq: "1001", ltuid: "111", ok: true },
    ]);
    expect(normalizeSigninEntries("bad")).toEqual([]);
    expect(normalizeSigninEntries(undefined)).toEqual([]);
  });
});

describe("内容生成", () => {
  it("entryStatusText / entryLine", () => {
    expect(entryStatusText({ qq: "1", ok: true })).toBe("成功");
    expect(entryStatusText({ qq: "1", ok: false, message: "**崩坏3**\n维护中" })).toBe("失败：**崩坏3**");
    expect(entryStatusText({ qq: "1", ok: false })).toBe("失败");
    expect(entryLine({ qq: "1001", ltuid: "111", ok: true })).toBe("- QQ 1001 | 通行证 111 | 成功");
  });

  it("summaryLine 成功/部分失败/无记录", () => {
    expect(summaryLine("T", entries.filter((e) => e.ok))).toContain("1 个通行证已签到");
    expect(summaryLine("T", entries)).toContain("成功 1 个，失败 1 个");
    expect(summaryLine("T", [])).toContain("没有签到记录");
  });

  it("主人=全部名单；好友=本人；群=成员（成员由 members 过滤）", () => {
    const master = masterMessage("T", entries);
    expect(master).toContain("QQ 1001");
    expect(master).toContain("QQ 1002");

    expect(friendMessage("T", entries, "1001")).toContain("QQ 1001");
    expect(friendMessage("T", entries, "1001")).not.toContain("QQ 1002");
    expect(friendMessage("T", entries, "9999")).toBeNull(); // 无记录 → null（调用方跳过）

    const g = groupMessage("T", entries, ["1002"]);
    expect(g.filtered).toBe(true);
    expect(g.text).toContain("QQ 1002");
    expect(g.text).not.toContain("QQ 1001"); // 非群成员不列

    const noMembers = groupMessage("T", entries, null);
    expect(noMembers.filtered).toBe(false); // 成员不可得 → 只发汇总
    expect(noMembers.text).not.toContain("QQ 1001");
    expect(noMembers.text).toContain("米游社签到");
  });
});

describe("buildSigninDeliveries", () => {
  it("主人 + 好友 + 群；去重主人；同伴汇总口径；warn 不猜", async () => {
    const { deliveries, warnings } = await buildSigninDeliveries({
      stamp: "T",
      entries,
      masterQQ: "1001",
      targets: [
        { kind: "private", id: "1001" }, // 与主人重复 → 去重
        { kind: "private", id: "1002" },
        { kind: "private", id: "9999" }, // 无记录 → warn 跳过
        { kind: "group", id: "20002" }, // 成员不可得 → 汇总 + warn
      ],
      membersOf: () => null,
    });
    const keys = deliveries.map((d) => `${d.kind}:${d.id}`);
    expect(keys).toEqual(["private:1001", "private:1002", "group:20002"]);
    expect(deliveries[0]!.text).toContain("QQ 1002"); // 主人拿到全部名单
    expect(deliveries[1]!.text).not.toContain("QQ 1001");
    expect(warnings.some((w) => w.includes("9999"))).toBe(true);
    expect(warnings.some((w) => w.includes("20002") && w.includes("成员名单"))).toBe(true);
  });

  it("有成员名单 → 按成员过滤，不 warn", async () => {
    const { deliveries, warnings } = await buildSigninDeliveries({
      stamp: "T",
      entries,
      masterQQ: "",
      targets: [{ kind: "group", id: "20002" }],
      membersOf: (gid) => (gid === "20002" ? ["1002"] : null),
    });
    expect(deliveries[0]!.text).toContain("QQ 1002");
    expect(deliveries[0]!.text).not.toContain("QQ 1001");
    expect(warnings).toEqual([]);
  });

  it("异步成员名单（官方群成员接口）同样生效", async () => {
    const { deliveries, warnings } = await buildSigninDeliveries({
      stamp: "T",
      entries,
      masterQQ: "",
      targets: [{ kind: "group", id: "G1" }],
      membersOf: async (gid) => (gid === "G1" ? Promise.resolve(["1001"]) : null),
    });
    expect(deliveries[0]!.text).toContain("QQ 1001");
    expect(deliveries[0]!.text).not.toContain("QQ 1002");
    expect(warnings).toEqual([]);
  });
});
