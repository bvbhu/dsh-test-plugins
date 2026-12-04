import { describe, expect, it } from "vitest";
import {
  frameRoute,
  isBindingCredentialValid,
  parseBindingCommand,
  parseStoredNotifyTargets,
  renderNotifyTargets,
  resolveNotifyOpenId,
  resolveNotifyRoutes,
} from "./bot-notify-binding.js";

describe("/通知 指令解析（用户 m20822 定案：通知目标彻底解耦）", () => {
  it("/通知 /notify 查看，兼容全角 ／ 与旧 # 前缀", () => {
    expect(parseBindingCommand("/通知")).toEqual({ kind: "notify", action: "list" });
    expect(parseBindingCommand("/notify")).toEqual({ kind: "notify", action: "list" });
    expect(parseBindingCommand("／通知")).toEqual({ kind: "notify", action: "list" });
    expect(parseBindingCommand("#通知")).toEqual({ kind: "notify", action: "list" });
  });

  it("/通知 开 / 关仍能解析（task-102 E 之后由调用方回「已停用」，不再写库）", () => {
    expect(parseBindingCommand("/通知 开")).toEqual({ kind: "notify", action: "on" });
    expect(parseBindingCommand("／通知　关")).toEqual({ kind: "notify", action: "off" });
    expect(parseBindingCommand("/notify on")).toEqual({ kind: "notify", action: "on" });
    expect(parseBindingCommand("/notify:off")).toEqual({ kind: "notify", action: "off" });
    expect(parseBindingCommand("#通知 开")).toEqual({ kind: "notify", action: "on" });
  });

  it("未知 /通知 参数仍回落 none，不吞普通聊天", () => {
    expect(parseBindingCommand("/通知 开启")).toEqual({ kind: "none" });
    expect(parseBindingCommand("/通知 some/group")).toEqual({ kind: "none" });
    expect(parseBindingCommand("通知 开")).toEqual({ kind: "none" });
  });
});

// ---------------------------------------------------------------------------
// task-102（用户 m25000 定案）：新增 /list（按钮卡片）与 /投递（一次性投递）。
// ---------------------------------------------------------------------------
describe("task-102：/list 与 /投递 指令解析", () => {
  it("/list 与 /列表 等价，页码缺省 1", () => {
    expect(parseBindingCommand("/list")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("/列表")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("/LIST")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("／list")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("#list")).toEqual({ kind: "list", page: 1 });
  });

  it("/list <页码>：数字页码生效，非法/<=0 一律回落 1（不报错）", () => {
    expect(parseBindingCommand("/list 3")).toEqual({ kind: "list", page: 3 });
    expect(parseBindingCommand("/列表：2")).toEqual({ kind: "list", page: 2 });
    expect(parseBindingCommand("/list abc")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("/list 0")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("/list -2")).toEqual({ kind: "list", page: 1 });
  });

  it("/投递 <sessionId> 解析出 sessionRef（兼容 /deliver / /send）", () => {
    expect(parseBindingCommand("/投递 session-1")).toEqual({ kind: "deliver", sessionRef: "session-1" });
    expect(parseBindingCommand("/投递：session-1")).toEqual({ kind: "deliver", sessionRef: "session-1" });
    expect(parseBindingCommand("/deliver session-1")).toEqual({ kind: "deliver", sessionRef: "session-1" });
    expect(parseBindingCommand("／投递　session-1")).toEqual({ kind: "deliver", sessionRef: "session-1" });
    expect(parseBindingCommand("#投递 session-1")).toEqual({ kind: "deliver", sessionRef: "session-1" });
  });

  it("/投递 不带参 → 回落 none（避免把「投递」两字当指令吞掉普通聊天）", () => {
    expect(parseBindingCommand("/投递")).toEqual({ kind: "none" });
    expect(parseBindingCommand("投递 session-1")).toEqual({ kind: "none" });
  });

  it("普通聊天里出现 list / 投递 字样不被误判（必须行首带前缀）", () => {
    expect(parseBindingCommand("check the list")).toEqual({ kind: "none" });
    expect(parseBindingCommand("这个要投递到哪里")).toEqual({ kind: "none" });
    expect(parseBindingCommand("/home/user/list")).toEqual({ kind: "none" });
  });
});

describe("parseBindingCommand（用户 2026-12-01 12:03 定案 D）", () => {
	it("识别 #绑定（全角空格、大小写、引号）", () => {
		expect(parseBindingCommand("#绑定 会话")).toEqual({ kind: "bind", sessionRef: "会话" });
		expect(parseBindingCommand("＃绑定　「标题」")).toEqual({ kind: "bind", sessionRef: "标题" });
		expect(parseBindingCommand("#BIND abc")).toEqual({ kind: "bind", sessionRef: "abc" });
		expect(parseBindingCommand("#绑定")).toEqual({ kind: "bind", sessionRef: "" });
	});

  it("非指令帧返回 none（含普通文字与未知指令）", () => {
    expect(parseBindingCommand("111")).toEqual({ kind: "none" });
    expect(parseBindingCommand("#别的")).toEqual({ kind: "none" });
  });

  it("认主指令带 key / 带完整 session id（用户 2026-12-01 12:50 定案 ask A）", () => {
    expect(parseBindingCommand("#绑定 sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("#绑定:sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("#绑定：sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("#bind sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("＃绑定　sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("#绑定 session-abcdef")).toEqual({ kind: "bind", sessionRef: "session-abcdef" });
  });

  it("无 # 前缀的 bind 写法一律 none：普通聊天不能被当成指令吞掉", () => {
    expect(parseBindingCommand("bind sk-abc123")).toEqual({ kind: "none" });
    expect(parseBindingCommand("bind:sk-abc123")).toEqual({ kind: "none" });
    expect(parseBindingCommand("bind me a coffee")).toEqual({ kind: "none" });
    expect(parseBindingCommand("bind 一下这个")).toEqual({ kind: "none" });
    expect(parseBindingCommand("BIND sk-abc123")).toEqual({ kind: "none" });
    expect(parseBindingCommand("unbind 一下")).toEqual({ kind: "none" });
    expect(parseBindingCommand("status")).toEqual({ kind: "none" });
  });

  // 用户 m19811 定案（2026-12-03 23:xx）：前缀改 `/`，对齐 QQ 客户端 `/` 指令菜单；
  // 上面整组 `#` 用例即旧写法兼容回归，不要删。
  describe("/ 前缀（用户 m19811 定案）", () => {
    it("识别 /绑定（全角 ／、全角空格、大小写、引号）", () => {
      expect(parseBindingCommand("/绑定 会话")).toEqual({ kind: "bind", sessionRef: "会话" });
      expect(parseBindingCommand("／绑定　「标题」")).toEqual({ kind: "bind", sessionRef: "标题" });
      expect(parseBindingCommand("/BIND abc")).toEqual({ kind: "bind", sessionRef: "abc" });
      expect(parseBindingCommand("/绑定")).toEqual({ kind: "bind", sessionRef: "" });
    });

    it("带参形态：空格 / 半角冒号 / 全角冒号 / 完整 session id", () => {
      expect(parseBindingCommand("/绑定 sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
      expect(parseBindingCommand("/绑定:sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
      expect(parseBindingCommand("/绑定：sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
      expect(parseBindingCommand("/bind sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
      expect(parseBindingCommand("/绑定 session-abcdef")).toEqual({ kind: "bind", sessionRef: "session-abcdef" });
    });

    it("/总结 与带参 /总结（全角冒号 / 引用路由）", () => {
      expect(parseBindingCommand("/总结")).toEqual({ kind: "summary", ref: "" });
      expect(parseBindingCommand("/SUMMARY")).toEqual({ kind: "summary", ref: "" });
      expect(parseBindingCommand("/总结 session-1")).toEqual({ kind: "summary", ref: "session-1" });
      expect(parseBindingCommand("/总结：session-1")).toEqual({ kind: "summary", ref: "session-1" });
    });

    it("/ 不是指令头的一律 none：路径、斜杠排版、未知指令都不吞普通聊天", () => {
      // `/home/user/x` 这类路径、未知指令、无斜杠前缀的 bind 都必须回落 none 照常进 LLM。
      expect(parseBindingCommand("/home/user/x")).toEqual({ kind: "none" });
      // `/ 总结`（斜杠后带空格）是容错：按「/总结」识别（对应 bot-qqbot-protocol.test.ts:293
      // 「客户端插入指令自动补空格」的真实报文形态）。
      expect(parseBindingCommand("/ 总结")).toEqual({ kind: "summary", ref: "" });
      expect(parseBindingCommand("/")).toEqual({ kind: "none" });
      expect(parseBindingCommand("/别的")).toEqual({ kind: "none" });
      // 注意：带前缀的 `/bind ...` 一定按指令处理——这正是强制前缀的意义，
      // 无前缀的「bind me a coffee」才照常进 LLM（见上方兼容用例）。
    });

    it("/解绑 与 /状态 已移除（m18681），一律 none", () => {
      expect(parseBindingCommand("/解绑")).toEqual({ kind: "none" });
      expect(parseBindingCommand("/状态")).toEqual({ kind: "none" });
      expect(parseBindingCommand("#解绑")).toEqual({ kind: "none" });
      expect(parseBindingCommand("#状态")).toEqual({ kind: "none" });
    });
  });
});

describe("isBindingCredentialValid（首次认主凭证，ask A）", () => {
  it("env 未配置/空值一律 false，绝不无条件放行", () => {
    expect(isBindingCredentialValid("anything", {})).toBe(false);
    expect(isBindingCredentialValid("anything", { one_api_key: "  " })).toBe(false);
    expect(isBindingCredentialValid("  ", { one_api_key: "sk-key" })).toBe(false);
  });

  it("trim 后精确匹配才 true；错误/前缀/大小写不一致都 false", () => {
    const env = { one_api_key: "  sk-key-123  " };
    expect(isBindingCredentialValid("  sk-key-123  ", env)).toBe(true);
    expect(isBindingCredentialValid("sk-key-123", env)).toBe(true);
    expect(isBindingCredentialValid("wrong", env)).toBe(false);
    expect(isBindingCredentialValid("sk-key-12", env)).toBe(false);
    expect(isBindingCredentialValid("SK-KEY-123", env)).toBe(false);
  });

  it("只设大写 ONE_API_KEY（网关既有名）也能通过；小写优先", () => {
    expect(isBindingCredentialValid("sk-upper", { ONE_API_KEY: "sk-upper" })).toBe(true);
    expect(isBindingCredentialValid("wrong", { ONE_API_KEY: "sk-upper" })).toBe(false);
    // 两个都设时以小写（用户定案键名）为准。
    expect(
      isBindingCredentialValid("sk-lower", { one_api_key: "sk-lower", ONE_API_KEY: "sk-upper" }),
    ).toBe(true);
    expect(
      isBindingCredentialValid("sk-upper", { one_api_key: "sk-lower", ONE_API_KEY: "sk-upper" }),
    ).toBe(false);
  });
});

describe("resolveNotifyRoutes / resolveNotifyOpenId（A 节）", () => {
  it("openid 直用；纯数字 QQ 号查映射；无映射跳过；显式空数组不发；群条目被丢弃（2026-12-04 定案）", () => {
    expect(
      resolveNotifyRoutes(
        JSON.stringify([
          { kind: "private", id: "openid-abc" },
          { kind: "private", id: "3187192488" },
          { kind: "group", id: "group-openid" },
        ]),
        undefined,
        undefined,
        { "3187192488": "mapped-openid" },
      ),
      // 群不作为通知目标（QQ 群主动消息 40034105），群条目读入即丢。
    ).toEqual(["private:openid-abc", "private:mapped-openid"]);
    expect(
      resolveNotifyRoutes(JSON.stringify([{ kind: "private", id: "3187192488" }]), undefined, undefined, {}),
    ).toEqual([]);
    expect(resolveNotifyRoutes("[]", undefined, undefined, {})).toEqual([]);
  });

  it("单个目标解析：空白 QQ 映射视为没有", () => {
    expect(resolveNotifyOpenId({ kind: "private", id: "abc" }, {})).toBe("abc");
    expect(resolveNotifyOpenId({ kind: "private", id: "123" }, { "123": "  " })).toBeNull();
    expect(resolveNotifyOpenId({ kind: "private", id: "123" }, { "123": "xyz" })).toBe("xyz");
  });
});

describe("parseStoredNotifyTargets（首次绑定判定用，不套缺省回落）", () => {
  it("缺失/空串/坏 JSON/非数组 → null（视为还没写过）", () => {
    expect(parseStoredNotifyTargets(undefined)).toBeNull();
    expect(parseStoredNotifyTargets(null)).toBeNull();
    expect(parseStoredNotifyTargets("   ")).toBeNull();
    expect(parseStoredNotifyTargets("{bad")).toBeNull();
    expect(parseStoredNotifyTargets('{"a":1}')).toBeNull();
  });

  it("合法数组原样（含显式 []），非法元素丢弃", () => {
    expect(parseStoredNotifyTargets("[]")).toEqual([]);
    expect(
      parseStoredNotifyTargets(
        JSON.stringify([{ kind: "private", id: " openid " }, { kind: "bad", id: "x" }, { kind: "group", id: "" }]),
      ),
    ).toEqual([{ kind: "private", id: "openid" }]);
  });
});

describe("frameRoute / renderNotifyTargets", () => {
  it("私聊用 userId，群用 targetId；渲染保留 remark", () => {
    expect(frameRoute("private", "u-openid", "u-openid")).toBe("private:u-openid");
    expect(frameRoute("group", "g-openid", "member-openid")).toBe("group:g-openid");
    expect(renderNotifyTargets([{ kind: "private", id: "openid", remark: " 主人 " }])).toBe(
      JSON.stringify([{ kind: "private", id: "openid", remark: "主人" }]),
    );
  });
});

/**
 * 用户 2026-12-04 定案：群不作为通知目标（QQ 群主动消息无权限，实测 40034105）。
 * 群聊对话本身不受影响 —— 这里只管「通知 / 推送目标」。
 */
describe("群不作为通知目标（2026-12-04 定案）", () => {
  it("parseStoredNotifyTargets：历史配置里的群条目被丢弃，读出来只剩 private", () => {
    expect(
      parseStoredNotifyTargets(
        JSON.stringify([
          { kind: "group", id: "group-openid", remark: "老群" },
          { kind: "private", id: "owner-openid" },
        ]),
      ),
    ).toEqual([{ kind: "private", id: "owner-openid" }]);
  });

  it("parseStoredNotifyTargets：整份只剩群 → 空列表（写过，但没有可用目标）", () => {
    expect(parseStoredNotifyTargets(JSON.stringify([{ kind: "group", id: "group-openid" }]))).toEqual([]);
  });

  it("renderNotifyTargets：只落私聊（群条目写库即丢，顺带自愈旧残留）", () => {
    expect(
      renderNotifyTargets([
        { kind: "group", id: "group-openid" },
        { kind: "private", id: "owner-openid" },
      ]),
    ).toBe(JSON.stringify([{ kind: "private", id: "owner-openid" }]));
  });
});
