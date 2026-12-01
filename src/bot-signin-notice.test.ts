/**
 * batch5 §B2/B3：签到通知格式与统计口径测试（用户 2026-12-01 晚间定案）。
 */
import { describe, expect, it } from "vitest";
import {
	buildSigninAccounts,
	classifySigninStatus,
	formatSigninNotice,
	parseSigninMessage,
	signinOverallOk,
	signinStatusLabel,
} from "./bot-signin-notice.js";

const MSG_OK = [
	"**崩坏3**",
	"石英的石英块-624943013：签到功能维护中，请耐心等待！",
	"**原神**",
	"石英的石英块-290815432：签到成功",
	"**崩坏2**",
	"石英的石英块-61189684：签到成功",
	"**崩坏星穹铁道**",
	"石英的石英块-112024883：已签到",
].join("\n");

const MSG_UNBOUND_ONLY = [
	"**崩坏3**",
	"签到: 未绑定崩坏3信息",
	"**原神**",
	"签到: 未绑定原神信息",
].join("\n");

const MSG_TAIL = "**崩坏星穹铁道**\n孤星-173892370：今日已签到~\n";

describe("parseSigninMessage（B2 解析规则）", () => {
	it("按 **游戏** 分段解析 `昵称-UID：状态`，状态三分类", () => {
		const games = parseSigninMessage(MSG_OK);
		expect(games.map((g) => [g.game, g.uid, g.nick, g.status])).toEqual([
			["崩坏3", "624943013", "石英的石英块", "failed"],
			["原神", "290815432", "石英的石英块", "success"],
			["崩坏2", "61189684", "石英的石英块", "success"],
			["崩坏星穹铁道", "112024883", "石英的石英块", "success"],
		]);
	});

	it("「今日已签到~」这类带尾巴的算成功（含 ~ 也匹配）", () => {
		const games = parseSigninMessage(MSG_TAIL);
		expect(games[0]!.status).toBe("success");
		expect(signinStatusLabel(games[0]!.text)).toBe("今日已签到");
	});

	it("未绑定 → unbound（既不算成功也不算失败）", () => {
		expect(classifySigninStatus("签到: 未绑定原神信息")).toBe("unbound");
	});

	it("状态优先级：失败文本里出现「未绑定」按未绑定处理", () => {
		expect(classifySigninStatus("未绑定崩坏星穹铁道信息")).toBe("unbound");
	});
});

describe("formatSigninNotice（B2 逐字格式）", () => {
	it("只列成功游戏；账号之间空一行；失败游戏不显示", () => {
		const accounts = buildSigninAccounts([{ ltuid: "309046837", message: MSG_OK }]);
		expect(formatSigninNotice(accounts)).toBe(
			[
				"米游社 309046837（石英的石英块）",
				"  原神 290815432  ✅ 签到成功",
				"  崩坏2 61189684  ✅ 签到成功",
				"  崩坏星穹铁道 112024883  ✅ 已签到",
			].join("\n"),
		);
	});

	it("账号下所有游戏都失败 → 只显示 ⚠️ 签到失败", () => {
		const accounts = buildSigninAccounts([
			{ ltuid: "99999999", message: "**原神**\n某用户-1：签到失败\n" },
		]);
		expect(formatSigninNotice(accounts)).toBe("米游社 99999999（某用户）\n ⚠️ 签到失败");
	});

	it("多账号之间空一行；未绑定账号不产生任何行（全未绑定 → ⚠️ 失败）", () => {
		const accounts = buildSigninAccounts([
			{ ltuid: "309046837", message: MSG_OK },
			{ ltuid: "470965129", message: MSG_TAIL },
			{ ltuid: "11111111", message: MSG_UNBOUND_ONLY },
		]);
		const text = formatSigninNotice(accounts);
		expect(text.split("\n\n")).toHaveLength(3);
		expect(text).toContain("米游社 470965129（孤星）\n  崩坏星穹铁道 173892370  ✅ 今日已签到");
		expect(text).toContain("米游社 11111111\n ⚠️ 签到失败");
		// 未绑定条目不出现在通知里
		expect(text).not.toContain("未绑定");
	});

	it("结构化 games[]（C3 输出）优先于 message 解析", () => {
		const accounts = buildSigninAccounts([
			{
				ltuid: "309046837",
				message: "（旧文本不可解析）",
				games: [
					{ game: "原神", uid: "290815432", nick: "石英的石英块", status: "success", text: "签到成功" },
					{ game: "崩坏3", uid: "624943013", nick: "石英的石英块", status: "failed", text: "维护中" },
				],
			},
		]);
		expect(accounts[0]!.ok).toBe(true);
		expect(formatSigninNotice(accounts)).toBe("米游社 309046837（石英的石英块）\n  原神 290815432  ✅ 签到成功");
	});
});

describe("B3 统计口径：一个游戏成功 = 账号成功", () => {
	it("账号内只要一个游戏成功 → 账号 ok，顶层 ok", () => {
		const accounts = buildSigninAccounts([
			{ ltuid: "309046837", message: MSG_OK },
			{ ltuid: "470965129", message: MSG_TAIL },
		]);
		expect(accounts.map((a) => a.ok)).toEqual([true, true]);
		expect(signinOverallOk(accounts)).toBe(true);
	});

	it("全部账号无成功游戏 → 顶层 ok=false", () => {
		const accounts = buildSigninAccounts([{ ltuid: "309046837", message: MSG_UNBOUND_ONLY }]);
		expect(accounts[0]!.ok).toBe(false);
		expect(signinOverallOk(accounts)).toBe(false);
	});

	it("一个账号失败不拉低另一个账号：顶层 ok 仍为 true", () => {
		const accounts = buildSigninAccounts([
			{ ltuid: "1", message: "**原神**\n甲-1：签到失败\n" },
			{ ltuid: "2", message: "**原神**\n乙-2：签到成功\n" },
		]);
		expect(accounts.map((a) => a.ok)).toEqual([false, true]);
		expect(signinOverallOk(accounts)).toBe(true);
	});
});
