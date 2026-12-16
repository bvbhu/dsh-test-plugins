/**
 * 渠道页「重试与冷却」组件的草稿 ↔ JSON 往返单测(2026-12-16 用户定案)。
 *
 * 用户定案:
 * - 冷却下拉五项 + 「不冷却」 + 「从消息中读取」:
 *   默认 / 指定时长（秒）/ 指定时长（分钟）/ 指定时间（UTC）/
 *   指定时间（北京）/ 不冷却（不熔断）/ 从消息中读取
 * - 重试下拉只剩「重试 / 不重试」(没写 retry 的显示为「重试」,不动就不写键)
 * - 续期下拉移除(固定由插件处理;手写 refreshCredential 不被编辑抹掉)
 */
import { describe, expect, it } from "vitest";
import {
  cooldownProblem,
  parseHHMM,
  parseTimepointCooldown,
  ruleFromJson,
  ruleProblem,
  ruleToJson,
} from "../panel-ui/components/ProviderRetryCooldown";

type Draft = ReturnType<typeof ruleFromJson>;

/** 有 match 的草稿（避免「四项全空」校验挡住冷却断言）。 */
function withMatch(patch: Partial<Draft>): Draft {
  return {
    ...ruleFromJson({ match: { kind: "rate_limit", status: 429 }, action: {} }),
    ...patch,
  };
}

/** 草稿 → JSON 的 action 对象。 */
function actionOf(d: Draft): Record<string, unknown> {
  const j = ruleToJson(d) as { action?: Record<string, unknown> };
  return j.action ?? {};
}

/** JSON 的 action 对象 → 草稿。 */
function fromAction(action: Record<string, unknown>): Draft {
  return ruleFromJson({ match: { kind: "rate_limit", status: 429 }, action });
}

describe("冷却下拉的序列化（新选项 → 引擎值）", () => {
  it("默认 ⇒ 不写 action.cooldown", () => {
    const a = actionOf(withMatch({ cooldown: "" }));
    expect("cooldown" in a).toBe(false);
  });

  it("指定时长（秒）⇒ 数字秒", () => {
    const a = actionOf(withMatch({ cooldown: "seconds", cooldownSeconds: "90" }));
    expect(a.cooldown).toBe(90);
  });

  it("指定时长（分钟）⇒ 分钟 ×60 转秒存", () => {
    const a = actionOf(withMatch({ cooldown: "minutes", cooldownMinutes: "15" }));
    expect(a.cooldown).toBe(900);
  });

  it("指定时间（UTC）⇒ utc HH:MM（补零归一）", () => {
    const a = actionOf(withMatch({ cooldown: "time-utc", cooldownTime: "5:30" }));
    expect(a.cooldown).toBe("utc 05:30");
  });

  it("指定时间（北京）⇒ 裸 HH:MM", () => {
    const a = actionOf(withMatch({ cooldown: "time-beijing", cooldownTime: "8:00" }));
    expect(a.cooldown).toBe("08:00");
  });

  it('不冷却 ⇒ "none"', () => {
    const a = actionOf(withMatch({ cooldown: "none" }));
    expect(a.cooldown).toBe("none");
  });

  it("从消息中读取 ⇒ cooldownFromMessage:true,且不写 action.cooldown", () => {
    const a = actionOf(withMatch({ cooldown: "", cooldownFromMessage: true }));
    expect(a.cooldownFromMessage).toBe(true);
    expect("cooldown" in a).toBe(false);
  });

  it("从消息中读取 + 原档位值 ⇒ 两个字段都在（级联：消息解析失败回落到档位）", () => {
    const a = actionOf(
      withMatch({ cooldown: "seconds", cooldownSeconds: "60", cooldownFromMessage: true }),
    );
    expect(a.cooldownFromMessage).toBe(true);
    expect(a.cooldown).toBe(60);
  });
});

describe("冷却下拉的读回（库值 → 草稿）", () => {
  it('"00:00" ⇒ 指定时间（北京）', () => {
    const d = fromAction({ cooldown: "00:00" });
    expect(d.cooldown).toBe("time-beijing");
    expect(d.cooldownTime).toBe("00:00");
  });

  it('"utc 00:00" ⇒ 指定时间（UTC）', () => {
    const d = fromAction({ cooldown: "utc 00:00" });
    expect(d.cooldown).toBe("time-utc");
    expect(d.cooldownTime).toBe("00:00");
  });

  it('"beijing 08:30" 前缀写法也认 ⇒ 指定时间（北京）', () => {
    const d = fromAction({ cooldown: "beijing 08:30" });
    expect(d.cooldown).toBe("time-beijing");
    expect(d.cooldownTime).toBe("08:30");
  });

  it('"none" ⇒ 不冷却（不能被读成「默认」）', () => {
    expect(fromAction({ cooldown: "none" }).cooldown).toBe("none");
  });

  it("秒数整除 60 且 >0 ⇒ 显示为「指定时长（分钟）」", () => {
    const d = fromAction({ cooldown: 900 });
    expect(d.cooldown).toBe("minutes");
    expect(d.cooldownMinutes).toBe("15");
  });

  it("秒数不整除 60 ⇒ 显示为「指定时长（秒）」;0 特判为秒", () => {
    const d = fromAction({ cooldown: 90 });
    expect(d.cooldown).toBe("seconds");
    expect(d.cooldownSeconds).toBe("90");
    const z = fromAction({ cooldown: 0 });
    expect(z.cooldown).toBe("seconds");
    expect(z.cooldownSeconds).toBe("0");
  });

  it("cooldownFromMessage:true ⇒ 显示「从消息中读取」；档位草稿不丢", () => {
    const d = fromAction({ cooldownFromMessage: true, cooldown: 60 });
    expect(d.cooldownFromMessage).toBe(true);
    // 60 秒整除 60 ⇒ 显示形态回落到「分钟」(1 分钟);存档位草稿,切走再切回来还在。
    expect(d.cooldown).toBe("minutes");
    expect(d.cooldownMinutes).toBe("1");
  });

  it("旧档 short / long 读回保留（手写规则不丢）", () => {
    expect(fromAction({ cooldown: "short" }).cooldown).toBe("short");
    expect(fromAction({ cooldown: "long" }).cooldown).toBe("long");
  });

  it("认不出的 cooldown 字符串不冒充（引擎会整条丢弃该规则）", () => {
    expect(fromAction({ cooldown: "25:00" }).cooldown).toBe("");
    expect(fromAction({ cooldown: "15" }).cooldown).toBe("");
  });
});

describe("往返（草稿 → JSON → 草稿）", () => {
  const cases: Array<{ draft: Partial<Draft>; cd: unknown }> = [
    { draft: { cooldown: "seconds", cooldownSeconds: "90" }, cd: 90 },
    { draft: { cooldown: "minutes", cooldownMinutes: "15" }, cd: 900 },
    { draft: { cooldown: "time-utc", cooldownTime: "05:30" }, cd: "utc 05:30" },
    { draft: { cooldown: "time-beijing", cooldownTime: "08:00" }, cd: "08:00" },
    { draft: { cooldown: "none" }, cd: "none" },
    { draft: { cooldown: "", cooldownFromMessage: true }, cd: undefined },
  ];
  for (const c of cases) {
    it(`往返：${JSON.stringify(c.draft)} → ${JSON.stringify(c.cd)}`, () => {
      const a = actionOf(withMatch(c.draft));
      expect(a.cooldown).toBe(c.cd);
      const back = fromAction(a);
      expect(back.cooldown).toBe(c.draft.cooldown);
      if (c.draft.cooldownSeconds !== undefined) {
        expect(back.cooldownSeconds).toBe(c.draft.cooldownSeconds);
      }
      if (c.draft.cooldownMinutes !== undefined) {
        expect(back.cooldownMinutes).toBe(c.draft.cooldownMinutes);
      }
      if (c.draft.cooldownTime !== undefined) {
        expect(back.cooldownTime).toBe(c.draft.cooldownTime);
      }
      expect(back.cooldownFromMessage).toBe(c.draft.cooldownFromMessage === true);
    });
  }
});

describe("校验：非法值被拒", () => {
  it("指定时间 25:00 ⇒ 拒", () => {
    expect(ruleProblem(withMatch({ cooldown: "time-beijing", cooldownTime: "25:00" }))).not.toBeNull();
    expect(cooldownProblem(withMatch({ cooldown: "time-utc", cooldownTime: "25:00" }))).not.toBeNull();
  });

  it("指定时间空 ⇒ 拒", () => {
    expect(cooldownProblem(withMatch({ cooldown: "time-beijing", cooldownTime: "" }))).not.toBeNull();
  });

  it("指定时长（秒）空 / 负 ⇒ 拒", () => {
    expect(cooldownProblem(withMatch({ cooldown: "seconds", cooldownSeconds: "" }))).not.toBeNull();
    expect(cooldownProblem(withMatch({ cooldown: "seconds", cooldownSeconds: "-1" }))).not.toBeNull();
  });

  it("指定时长（分钟）空 / 0 ⇒ 拒(要 0 用秒)", () => {
    expect(cooldownProblem(withMatch({ cooldown: "minutes", cooldownMinutes: "" }))).not.toBeNull();
    expect(cooldownProblem(withMatch({ cooldown: "minutes", cooldownMinutes: "0" }))).not.toBeNull();
  });

  it("合法时间 / 时长不报", () => {
    expect(cooldownProblem(withMatch({ cooldown: "time-beijing", cooldownTime: "00:00" }))).toBeNull();
    expect(cooldownProblem(withMatch({ cooldown: "time-utc", cooldownTime: "23:59" }))).toBeNull();
    expect(cooldownProblem(withMatch({ cooldown: "seconds", cooldownSeconds: "0" }))).toBeNull();
    expect(cooldownProblem(withMatch({ cooldown: "minutes", cooldownMinutes: "1" }))).toBeNull();
  });
});

describe("重试三态不丢", () => {
  it('库里没写 retry ⇒ 草稿 retry 为 ""，保存时不写 retry 键', () => {
    const d = fromAction({ cooldown: 60 });
    expect(d.retry).toBe("");
    const a = actionOf(d);
    expect("retry" in a).toBe(false);
  });

  it('retry:false ⇒ "no" ⇒ 往返仍是 false', () => {
    const d = fromAction({ retry: false });
    expect(d.retry).toBe("no");
    expect(actionOf(d).retry).toBe(false);
  });

  it('retry:true ⇒ "yes"', () => {
    expect(fromAction({ retry: true }).retry).toBe("yes");
  });
});

describe("续期下拉移除后：refreshCredential 透传不丢", () => {
  it('手写 refreshCredential:false ⇒ 读回 "no" ⇒ 保存仍写 false', () => {
    const d = fromAction({ refreshCredential: false });
    expect(d.refreshCredential).toBe("no");
    expect(actionOf(d).refreshCredential).toBe(false);
  });

  it('refreshCredential:true ⇒ "yes" ⇒ 保存写 true', () => {
    const d = fromAction({ refreshCredential: true });
    expect(d.refreshCredential).toBe("yes");
    expect(actionOf(d).refreshCredential).toBe(true);
  });

  it('没写 refreshCredential ⇒ "" ⇒ 保存不写键', () => {
    const d = fromAction({ cooldown: 60 });
    expect(d.refreshCredential).toBe("");
    expect("refreshCredential" in actionOf(d)).toBe(false);
  });
});

describe("时间点解析辅助（与引擎 parseCooldownOverride 同口径）", () => {
  it("parseHHMM:8:00 / 08:00 都认；24:00 / 12:60 / abc 不认", () => {
    expect(parseHHMM("8:00")).toBe(480);
    expect(parseHHMM("08:00")).toBe(480);
    expect(parseHHMM("24:00")).toBeNull();
    expect(parseHHMM("12:60")).toBeNull();
    expect(parseHHMM("abc")).toBeNull();
  });

  it("parseTimepointCooldown:裸写=北京；utc 前缀=UTC；非法返回 null", () => {
    expect(parseTimepointCooldown("00:00")).toEqual({ tz: "beijing", at: "00:00" });
    expect(parseTimepointCooldown("utc 05:30")).toEqual({ tz: "utc", at: "05:30" });
    expect(parseTimepointCooldown("beijing 08:00")).toEqual({ tz: "beijing", at: "08:00" });
    expect(parseTimepointCooldown("25:00")).toBeNull();
    expect(parseTimepointCooldown("")).toBeNull();
  });
});
