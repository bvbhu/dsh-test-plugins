import { describe, expect, it } from "vitest";
import {
  frameRoute,
  isBindingCredentialValid,
  parseBindingCommand,
  parseStoredNotifyTargets,
  renderNotifyTargets,
  resolveNotifyOpenId,
  resolveNotifyRoutes,
  splitSessionRef,
} from "./bot-notify-binding.js";

describe("/通知 指令解析（用户 m20822 定案：通知目标彻底解耦）", () => {
  it("/通知 /notify 查看，兼容全角 ／（2026-12-16 后 # 前缀已退出识别）", () => {
    expect(parseBindingCommand("/通知")).toEqual({ kind: "notify", action: "list" });
    expect(parseBindingCommand("/notify")).toEqual({ kind: "notify", action: "list" });
    expect(parseBindingCommand("／通知")).toEqual({ kind: "notify", action: "list" });
    expect(parseBindingCommand("#通知")).toEqual({ kind: "none" });
    expect(parseBindingCommand("＃通知")).toEqual({ kind: "none" });
  });

  it("/通知 开 / 关仍能解析（task-102 E 之后由调用方回「已停用」，不再写库）", () => {
    expect(parseBindingCommand("/通知 开")).toEqual({ kind: "notify", action: "on" });
    expect(parseBindingCommand("／通知　关")).toEqual({ kind: "notify", action: "off" });
    expect(parseBindingCommand("/notify on")).toEqual({ kind: "notify", action: "on" });
    expect(parseBindingCommand("/notify:off")).toEqual({ kind: "notify", action: "off" });
    expect(parseBindingCommand("#通知 开")).toEqual({ kind: "none" });
  });

  it("未知 /通知 参数仍回落 none，不吞普通聊天", () => {
    expect(parseBindingCommand("/通知 开启")).toEqual({ kind: "none" });
    expect(parseBindingCommand("/通知 some/group")).toEqual({ kind: "none" });
    // task-115（用户 m21123 定案）：**只认带 `/` 的写法**，不做无斜杠兼容。
    // 客户端从指令面板点击后填入输入框的文本本身就带 `/`（用户实测确认），
    // 所以「通知」这类裸词一律普通聊天，照常进 LLM。
    expect(parseBindingCommand("通知")).toEqual({ kind: "none" });
    expect(parseBindingCommand("通知 开启")).toEqual({ kind: "none" });
  });
});

// ---------------------------------------------------------------------------
// task-102（用户 m25000 定案）：新增 /list（按钮卡片）与 /投递（一次性投递）。
// task-115（用户 m21111 / m21115 / m21123 定案）：`/list` 改名 `/列表`、`/投递` 改名 `/追问`，
// 旧词不再接受；解析**只认带 `/` 的写法**（无斜杠兼容已按 m21123 撤销）。
// ---------------------------------------------------------------------------
describe("task-115：/列表 与 /追问 指令解析（只认带 `/` 的写法）", () => {
  it("/列表 页码缺省 1；全角 ／ 同样识别；`/list` 与 `#列表` 不再接受", () => {
    expect(parseBindingCommand("/列表")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("／列表")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("#列表")).toEqual({ kind: "none" });
    expect(parseBindingCommand("/LIST")).toEqual({ kind: "none" });
    expect(parseBindingCommand("/list")).toEqual({ kind: "none" });
  });

  it("/列表 <页码>：数字页码生效，非法/<=0 一律回落 1（不报错）", () => {
    expect(parseBindingCommand("/列表 3")).toEqual({ kind: "list", page: 3 });
    expect(parseBindingCommand("/列表：2")).toEqual({ kind: "list", page: 2 });
    expect(parseBindingCommand("/列表 abc")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("/列表 0")).toEqual({ kind: "list", page: 1 });
    expect(parseBindingCommand("/列表 -2")).toEqual({ kind: "list", page: 1 });
    // `/list` 已下线：连带页码也不再解析。
    expect(parseBindingCommand("/list 3")).toEqual({ kind: "none" });
  });

  it("/追问 <sessionId> 解析出 sessionRef（`/投递` / `/deliver` / `/send` 均不再接受）", () => {
    // 用户 2026-12-05 定案后：只有完整 uuid（可带 session- 前缀）才算合法 id，
    // `session-1` 这种短标识会被 splitSessionRef 判为非法 → id 空串，由调用方报「未找到」。
    const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
    expect(parseBindingCommand(`/追问 ${uuid}`)).toEqual({ kind: "deliver", sessionRef: uuid, rest: "" });
    expect(parseBindingCommand(`/追问：session-${uuid}`)).toEqual({ kind: "deliver", sessionRef: `session-${uuid}`, rest: "" });
    expect(parseBindingCommand(`／追问　${uuid}`)).toEqual({ kind: "deliver", sessionRef: uuid, rest: "" });
    expect(parseBindingCommand(`#追问 session-${uuid}`)).toEqual({ kind: "none" });
    expect(parseBindingCommand("/追问 session-1")).toEqual({ kind: "deliver", sessionRef: "", rest: "session-1" });
    // 不带参 → 回用法提示（由调用方回「未找到该完整 session id」）。
    expect(parseBindingCommand("/追问")).toEqual({ kind: "deliver", sessionRef: "", rest: "" });
    // 旧词全部下线（用户 m21115 定案：两套文案并存只会让人以为坏了）。
    expect(parseBindingCommand("/投递 session-1")).toEqual({ kind: "none" });
    expect(parseBindingCommand("/deliver session-1")).toEqual({ kind: "none" });
    expect(parseBindingCommand("/send session-1")).toEqual({ kind: "none" });
    expect(parseBindingCommand("/投递")).toEqual({ kind: "none" });
  });

  it("用户 2026-12-05 定案：id 后跟内容也合法，切出 rest 原样保留（不改写用户的话）", () => {
    const id = "session-8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
    expect(parseBindingCommand(`/追问 ${id} 我已重启，测试子代理，然后处理trae`)).toEqual({
      kind: "deliver",
      sessionRef: id,
      rest: "我已重启，测试子代理，然后处理trae",
    });
    // 紧邻 id 的空白/冒号全部剥掉，之后原文保留（含末尾标点与全角空格）。
    expect(parseBindingCommand(`/追问 ${id}：  继续　看看`)).toEqual({
      kind: "deliver",
      sessionRef: id,
      rest: "继续　看看",
    });
    // 裸 uuid 同样识别。
    expect(parseBindingCommand(`/追问 8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f 后续`)).toEqual({
      kind: "deliver",
      sessionRef: "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f",
      rest: "后续",
    });
  });

  it("无斜杠写法一律不识别（m21123）：普通聊天不能被当成指令吞掉", () => {
    expect(parseBindingCommand("列表")).toEqual({ kind: "none" });
    expect(parseBindingCommand("列表 3")).toEqual({ kind: "none" });
    expect(parseBindingCommand("追问 session-1")).toEqual({ kind: "none" });
    expect(parseBindingCommand("追问：session-1")).toEqual({ kind: "none" });
    expect(parseBindingCommand("投递 session-1")).toEqual({ kind: "none" });
    // 真正的误伤防线：「列表里的第三个」这类普通聊天照常进 LLM。
    expect(parseBindingCommand("列表里的第三个")).toEqual({ kind: "none" });
    expect(parseBindingCommand("check the list")).toEqual({ kind: "none" });
    expect(parseBindingCommand("这个要投递到哪里")).toEqual({ kind: "none" });
    // `/home/user/list` 是路径不是指令。
    expect(parseBindingCommand("/home/user/list")).toEqual({ kind: "none" });
  });
});

describe("parseBindingCommand（用户 2026-12-01 12:03 定案 D）", () => {
	it("旧 # 前缀不再识别（2026-12-16 定案）：全部按普通聊天返回 none", () => {
		expect(parseBindingCommand("#绑定 会话")).toEqual({ kind: "none" });
		expect(parseBindingCommand("＃绑定　「标题」")).toEqual({ kind: "none" });
		expect(parseBindingCommand("#BIND abc")).toEqual({ kind: "none" });
		expect(parseBindingCommand("#绑定")).toEqual({ kind: "none" });
	});

  it("非指令帧返回 none（含普通文字与未知指令）", () => {
    expect(parseBindingCommand("111")).toEqual({ kind: "none" });
    expect(parseBindingCommand("#别的")).toEqual({ kind: "none" });
  });

  it("认主指令带 key / 带完整 session id（用户 2026-12-01 12:50 定案 ask A）", () => {
    expect(parseBindingCommand("/绑定 sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("/绑定:sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("/绑定：sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("/bind sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("／绑定　sk-abc123")).toEqual({ kind: "bind", sessionRef: "sk-abc123" });
    expect(parseBindingCommand("/绑定 session-abcdef")).toEqual({ kind: "bind", sessionRef: "session-abcdef" });
  });

  it("无 / 前缀的 bind 写法一律 none：普通聊天不能被当成指令吞掉", () => {
    // 2026-12-16 定案：解析**只认带 `/`（或全角 `／`）前缀的写法**，
    // 无前缀一律普通聊天。这同时天然消除了误伤风险 —— 「bind me a coffee」
    // 不会被当指令吞掉，所以也不需要任何「词后必须跟空白」的额外收紧。
    expect(parseBindingCommand("unbind 一下")).toEqual({ kind: "none" });
    expect(parseBindingCommand("status")).toEqual({ kind: "none" });
    expect(parseBindingCommand("bind")).toEqual({ kind: "none" });
    expect(parseBindingCommand("bind sk-abc123")).toEqual({ kind: "none" });
    expect(parseBindingCommand("bind me a coffee")).toEqual({ kind: "none" });
  });

  // 用户 m19811 定案（2026-12-03 23:xx）：前缀改 `/`，对齐 QQ 客户端 `/` 指令菜单；
  // 2026-12-16 定案：旧 `#` 写法已整体退出识别，保留用例是为了防止它被重新启用。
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
      // 注意：带前缀的 `/bind ...` 一定按指令处理——这正是强制前缀的意义；
      // 无前缀的「bind me a coffee」一律 none 照常进 LLM（见上方用例）。
    });

    it("/解绑 与 /状态 已移除（m18681），一律 none", () => {
      expect(parseBindingCommand("/解绑")).toEqual({ kind: "none" });
      expect(parseBindingCommand("/状态")).toEqual({ kind: "none" });
      expect(parseBindingCommand("#解绑")).toEqual({ kind: "none" });
      expect(parseBindingCommand("#状态")).toEqual({ kind: "none" });
    });
  });
});

/**
 * 用户 2026-12-16 定案：「只有显式 `/` 开头的指令才解析指令」。
 * 这组用例把前缀边界钉死：非 / 前缀（含旧 #、裸命令名）一律普通聊天。
 */
describe("只有显式 / 开头才解析指令（用户 2026-12-16 定案）", () => {
  it("带 / 的指令照常解析（执行逻辑不变）", () => {
    expect(parseBindingCommand("/总结")).toEqual({ kind: "summary", ref: "" });
    expect(parseBindingCommand("／绑定　「标题」")).toEqual({ kind: "bind", sessionRef: "标题" });
    expect(parseBindingCommand("/列表 2")).toEqual({ kind: "list", page: 2 });
  });

  it("旧 # / 全角 ＃ 前缀的同类文字全部回落 none（不再隐式触发）", () => {
    for (const text of ["#总结", "#绑定 会话", "＃通知", "#列表", "#追问 session-1", "＃总结"]) {
      expect(parseBindingCommand(text)).toEqual({ kind: "none" });
    }
  });

  it("裸命令名（总结/绑定/通知/列表/bind）一律 none", () => {
    for (const text of ["总结", "绑定 sk-abc123", "通知", "列表 3", "bind me a coffee", "总结一下这段代码"]) {
      expect(parseBindingCommand(text)).toEqual({ kind: "none" });
    }
  });

  it("前导空白/换行：trim 后仍按行首 / 判定；斜杠不在行首则不识别", () => {
    expect(parseBindingCommand("  /总结  ")).toEqual({ kind: "summary", ref: "" });
    expect(parseBindingCommand("\n／列表 3\n")).toEqual({ kind: "list", page: 3 });
    expect(parseBindingCommand("你好 /总结")).toEqual({ kind: "none" });
    expect(parseBindingCommand("先说一句\n/总结")).toEqual({ kind: "none" });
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

/**
 * 用户 2026-12-05 定案：id 后跟内容也合法 —— 切分必须把 id 和「剩余正文」分开，
 * 不能再把整串当 id 做全等比对（那是 `/追问 <id> 后面的话` 失配的根因）。
 */
describe("splitSessionRef（用户 2026-12-05 定案：id 后跟内容也合法）", () => {
  const UUID = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";

  it("识别 session-<uuid> 与裸 <uuid>，id 后紧邻的空白/冒号剥掉，其余原样保留", () => {
    expect(splitSessionRef(`session-${UUID}`)).toEqual({ id: `session-${UUID}`, rest: "" });
    expect(splitSessionRef(UUID)).toEqual({ id: UUID, rest: "" });
    expect(splitSessionRef(`  session-${UUID}  `)).toEqual({ id: `session-${UUID}`, rest: "" });
    expect(splitSessionRef(`session-${UUID}：  `)).toEqual({ id: `session-${UUID}`, rest: "" });
    expect(splitSessionRef(`session-${UUID} 我已重启，测试子代理，然后处理trae`)).toEqual({
      id: `session-${UUID}`,
      rest: "我已重启，测试子代理，然后处理trae",
    });
    // 用户的话里末尾标点保留，不改写。
    expect(splitSessionRef(`${UUID}。`)).toEqual({ id: UUID, rest: "。" });
  });

  it("非法/前缀相近 id 一律不识别（rest 返回原文，交给调用方报错）", () => {
    expect(splitSessionRef("session-1")).toEqual({ id: "", rest: "session-1" });
    expect(splitSessionRef("session-8cdfd4d8")).toEqual({ id: "", rest: "session-8cdfd4d8" });
    expect(splitSessionRef(`${UUID}x`)).toEqual({ id: "", rest: `${UUID}x` });
    expect(splitSessionRef(`session-${UUID}_suffix`)).toEqual({ id: "", rest: `session-${UUID}_suffix` });
    expect(splitSessionRef("")).toEqual({ id: "", rest: "" });
  });
});
