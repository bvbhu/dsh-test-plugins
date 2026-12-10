/**
 * 思考开关闭环单测（纯函数链路，**不打上游、不发网络**）。
 *
 * 用户 m19037：网关要接受三种协议的标准写法，并且「关思考」必须真的落到报文里。
 * 这里把四段纯函数串起来验一遍，任何一段退化都会在这里断掉：
 *
 *   入站解析 (wire.toUpstreamRequest)
 *     → 档位钳制 (resolveReasoningEffort)
 *     → 方言取值 (offWireValue)
 *     → 出站报文 (bodyForProtocol)
 */
import { describe, expect, it } from "vitest";

import { resolveReasoningEffort } from "@as-one/core/src/gateway/reasoning-effort.js";
import { offWireValue } from "@as-one/core/src/gateway/reasoning-wire.js";

import { bodyForProtocol } from "./gateway-upstream-body.js";
import { toUpstreamRequest } from "./wire.js";

/** hyperai 的档位表（已写入 real_model，与库里一致）。 */
const HYPERAI_LEVELS = ["low", "medium", "high", "max"];
const HYPERAI_ALLOWS_OFF = true;

/** 走完整条链路：入站 body → 出站上游报文。 */
function upstreamBodyOf(body: Record<string, unknown>): Record<string, unknown> {
  const req = toUpstreamRequest(body, false);
  // 网关侧的选择逻辑（src/gateway-upstream.ts 的两个分支同款）。
  const plan = resolveReasoningEffort(
    req.reasoning_effort,
    HYPERAI_LEVELS,
    HYPERAI_ALLOWS_OFF,
  );
  const wanted = plan.off ? offWireValue("openai") : plan.value;
  const withEffort = { ...req, ...(wanted === undefined ? {} : { reasoning_effort: wanted }) };
  if (wanted === undefined) delete (withEffort as { reasoning_effort?: string }).reasoning_effort;
  return bodyForProtocol("hyperai", "openai", withEffort, {});
}

describe("思考开关闭环：三种协议 → hyperai 上游报文", () => {
  it("OpenAI 写法 thinking.disabled → 报文带 reasoning_effort:'none'", () => {
    const body = upstreamBodyOf({
      model: "deepseek-v4.1-flash",
      messages: [{ role: "user", content: "hi" }],
      thinking: { type: "disabled" },
    });
    expect(body.reasoning_effort).toBe("none");
  });

  it("Responses 写法 reasoning.effort='none' → 同样关掉", () => {
    const body = upstreamBodyOf({
      model: "deepseek-v4.1-flash",
      messages: [],
      reasoning: { effort: "none" },
    });
    expect(body.reasoning_effort).toBe("none");
  });

  it("Anthropic 写法 output_config.effort='high' → 报文带 reasoning_effort:'high'", () => {
    const body = upstreamBodyOf({
      model: "deepseek-v4.1-flash",
      messages: [],
      output_config: { effort: "high" },
    });
    expect(body.reasoning_effort).toBe("high");
  });

  it("OpenAI 写法 reasoning_effort:'low' → 报文带 'low'", () => {
    const body = upstreamBodyOf({
      model: "deepseek-v4.1-flash",
      messages: [],
      reasoning_effort: "low",
    });
    expect(body.reasoning_effort).toBe("low");
  });

  it("thinking.enabled(无档位) → 不带该字段，交上游默认", () => {
    const body = upstreamBodyOf({
      model: "deepseek-v4.1-flash",
      messages: [],
      thinking: { type: "enabled", budget_tokens: 2048 },
    });
    expect("reasoning_effort" in body).toBe(false);
  });

  it("什么都不发 → 不带该字段（不得凭空多一个键）", () => {
    const body = upstreamBodyOf({ model: "deepseek-v4.1-flash", messages: [] });
    expect("reasoning_effort" in body).toBe(false);
  });

  it("档位表外的取值按最近档钳制后仍落原文（max 存在时 xhigh → max）", () => {
    const body = upstreamBodyOf({
      model: "deepseek-v4.1-flash",
      messages: [],
      reasoning_effort: "xhigh",
    });
    expect(body.reasoning_effort).toBe("max");
  });
});
