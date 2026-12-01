/**
 * 自动签到名单展示数据的纯函数测试（用户 2026-12-01 定案 batch5 §C2）。
 *
 * 关键口径：
 * - ltuids 是真源（JSON 数组字符串），空数组 = 不签到；
 * - 昵称与游戏 UID 只从 sign-all-last.json 最近一次结果补，有则显示、无则不显示；
 * - C3 的 `games[]` 结构化字段优先，缺了才回退解析 `message`；
 * - `未绑定` 条目不算游戏（B2 口径：既非成功也非失败，不显示）。
 */
import { describe, expect, it } from "vitest";
import { buildSigninAccounts, gamesFromMessage, parseSigninLtuids } from "./bot-signin-accounts.js";

describe("parseSigninLtuids", () => {
  it("JSON 数组字符串 → 去空白、去重、保序", () => {
    expect(parseSigninLtuids('["309046837"," 470965129 ","309046837"]')).toEqual(["309046837", "470965129"]);
  });

  it("空数组 / 空串 / 坏 JSON / 非数组 → 空列表（= 不签到）", () => {
    expect(parseSigninLtuids("[]")).toEqual([]);
    expect(parseSigninLtuids("")).toEqual([]);
    expect(parseSigninLtuids("[不是 JSON")).toEqual([]);
    expect(parseSigninLtuids('{"a":1}')).toEqual([]);
    expect(parseSigninLtuids(undefined)).toEqual([]);
  });

  it("已是数组时直接收（面板端可能拿到未序列化的值）", () => {
    expect(parseSigninLtuids(["1", 2, null, "1"])).toEqual(["1", "2"]);
  });
});

describe("gamesFromMessage（C3 之前只有 message 的回退解析）", () => {
  it("按 **游戏名** 分段，逐行「昵称-UID：状态」抽 UID", () => {
    const message = [
      "**原神**",
      "原神共计1个账号",
      "我不玩原神-290815432：签到成功",
      "**崩坏2**",
      "崩坏2共计1个账号",
      "石英的石英块-61189684：今日已签到~",
      "**崩坏星穹铁道**",
      "崩坏星穹铁道共计1个账号",
      "石英的石英块-112024883：已签到",
    ].join("\n");
    expect(gamesFromMessage(message)).toEqual({
      nick: "我不玩原神",
      games: [
        { game: "原神", uid: "290815432" },
        { game: "崩坏2", uid: "61189684" },
        { game: "崩坏星穹铁道", uid: "112024883" },
      ],
    });
  });

  it("「签到: 未绑定…信息」这类没有 UID 的行跳过", () => {
    const message = ["**原神**", "签到: 未绑定原神信息", "**崩坏3**", "签到: 未绑定崩坏3信息"].join("\n");
    expect(gamesFromMessage(message)).toEqual({ nick: null, games: [] });
  });

  it("空文本 → 空结果（不抛）", () => {
    expect(gamesFromMessage("")).toEqual({ nick: null, games: [] });
  });
});

describe("buildSigninAccounts", () => {
  it("ltuids 决定展示哪几行；结果文件只补昵称与游戏 UID", () => {
    const raw = {
      time: "2026-12-01T15:54:42.620Z",
      ok: false,
      results: [
        {
          ltuid: "309046837",
          message: [
            "**原神**",
            "我不玩原神-290815432：签到成功",
            "**崩坏2**",
            "石英的石英块-61189684：今日已签到~",
            "**崩坏星穹铁道**",
            "石英的石英块-112024883：已签到",
          ].join("\n"),
        },
        { ltuid: "470965129", message: "**崩坏星穹铁道**\n孤星-173892370：签到成功" },
      ],
    };
    const built = buildSigninAccounts(["309046837", "470965129"], raw);
    expect(built.ltuids).toEqual(["309046837", "470965129"]);
    expect(built.resultTime).toBe("2026-12-01T15:54:42.620Z");
    expect(built.resultOk).toBe(false);
    expect(built.accounts).toHaveLength(2);
    expect(built.accounts[0]).toEqual({
      ltuid: "309046837",
      nick: "我不玩原神",
      games: [
        { game: "原神", uid: "290815432" },
        { game: "崩坏2", uid: "61189684" },
        { game: "崩坏星穹铁道", uid: "112024883" },
      ],
    });
    expect(built.accounts[1].nick).toBe("孤星");
  });

  it("C3 的 games[] 就绪时优先用它（status=unbound 不显示）", () => {
    const raw = {
      time: "2026-12-02T00:00:00.000Z",
      ok: true,
      results: [
        {
          ltuid: "309046837",
          message: "不该被解析的旧文本",
          games: [
            { game: "原神", uid: "290815432", nick: "石英的石英块", status: "success", text: "签到成功" },
            { game: "崩坏3", uid: "624943013", nick: "石英的石英块", status: "unbound", text: "未绑定" },
          ],
        },
      ],
    };
    const built = buildSigninAccounts(["309046837"], raw);
    expect(built.accounts[0]).toEqual({
      ltuid: "309046837",
      nick: "石英的石英块",
      games: [{ game: "原神", uid: "290815432" }],
    });
    expect(built.resultOk).toBe(true);
  });

  it("结果文件读不到（raw=null）：名单照常返回，昵称/游戏为空", () => {
    const built = buildSigninAccounts(["309046837"], null);
    expect(built.ltuids).toEqual(["309046837"]);
    expect(built.accounts).toEqual([{ ltuid: "309046837", nick: null, games: [] }]);
    expect(built.resultTime).toBeNull();
    expect(built.resultOk).toBeNull();
  });

  it("结果里有、ltuids 里没有的账号不展示（名单才是真源）", () => {
    const raw = { results: [{ ltuid: "99999999", message: "**原神**\n某人-123456：签到成功" }] };
    const built = buildSigninAccounts(["309046837"], raw);
    expect(built.accounts.map((a) => a.ltuid)).toEqual(["309046837"]);
    expect(built.accounts[0].games).toEqual([]);
  });
});
