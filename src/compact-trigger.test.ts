/**
 * compact-trigger 单测：内部换档触发宿主压缩的门控（auto 开关）。
 *
 * 背景：宿主 compaction-basic 的 `compactIfNeeded()` 本身不检查 `auto`，
 * `auto=false` 只让宿主不注册自动压缩监听；网关替它触发就等于把用户关闭的
 * 自动压缩重新打开，所以调用前必须检查 `autoEnabled`。
 */
import { describe, it, expect } from "vitest";
import {
  createCompactTrigger,
  readHostAutoEnabled,
  type CompactTriggerAgent,
  type CompactTriggerCompaction,
  type CompactTriggerHost,
} from "./compact-trigger.js";

function makeAgent(sessionId: string): CompactTriggerAgent {
  return { session: { sessionId } };
}

function makeCompaction(autoEnabled: boolean): CompactTriggerCompaction & { calls: string[] } {
  const calls: string[] = [];
  return {
    autoEnabled,
    compactIfNeeded: async (agent, trigger) => {
      calls.push(`${agent.session?.sessionId}:${trigger}`);
      return null;
    },
    calls,
  };
}

function makeHost(compaction?: CompactTriggerCompaction): CompactTriggerHost & { debugs: string[] } {
  const debugs: string[] = [];
  return {
    compaction,
    debug: (message) => debugs.push(message),
    debugs,
  };
}

describe("createCompactTrigger 的 auto 门控", () => {
  it("autoEnabled=true 时触发一次宿主压缩", async () => {
    const compaction = makeCompaction(true);
    const host = makeHost(compaction);
    const trigger = createCompactTrigger(() => host);

    trigger.noteInternalSwitch("s1");
    const config = await trigger.onAgentRequest(
      { agent: makeAgent("s1"), signal: new AbortController().signal },
      async () => "cfg",
    );

    expect(config).toBe("cfg");
    expect(compaction.calls).toEqual(["s1:pressure"]);
    expect(host.debugs).toEqual([]);
  });

  it("autoEnabled=false 时跳过压缩并留 debug 日志", async () => {
    const compaction = makeCompaction(false);
    const host = makeHost(compaction);
    const trigger = createCompactTrigger(() => host);

    trigger.noteInternalSwitch("s1");
    const config = await trigger.onAgentRequest(
      { agent: makeAgent("s1"), signal: new AbortController().signal },
      async () => "cfg",
    );

    expect(config).toBe("cfg");
    expect(compaction.calls).toEqual([]);
    expect(host.debugs).toEqual([
      "[as-one] host compaction disabled (auto=false), skipping internal-switch compaction",
    ]);
  });

  it("autoEnabled=false 且宿主无 debug 通道时不崩", async () => {
    const compaction = makeCompaction(false);
    const trigger = createCompactTrigger(() => ({ compaction }));

    trigger.noteInternalSwitch("s1");
    const config = await trigger.onAgentRequest(
      { agent: makeAgent("s1"), signal: new AbortController().signal },
      async () => "cfg",
    );

    expect(config).toBe("cfg");
    expect(compaction.calls).toEqual([]);
  });

  it("无 compaction 服务时整体静默", async () => {
    const host = makeHost(undefined);
    const trigger = createCompactTrigger(() => host);

    trigger.noteInternalSwitch("s1");
    const config = await trigger.onAgentRequest(
      { agent: makeAgent("s1"), signal: new AbortController().signal },
      async () => "cfg",
    );

    expect(config).toBe("cfg");
    expect(host.debugs).toEqual([]);
  });

  it("未登记换档的会话不触发", async () => {
    const compaction = makeCompaction(true);
    const host = makeHost(compaction);
    const trigger = createCompactTrigger(() => host);

    const config = await trigger.onAgentRequest(
      { agent: makeAgent("s2"), signal: new AbortController().signal },
      async () => "cfg",
    );

    expect(config).toBe("cfg");
    expect(compaction.calls).toEqual([]);
  });

  it("防重入：压缩事务内嵌套请求不再触发第二次", async () => {
    const compaction = makeCompaction(true);
    const host = makeHost(compaction);
    const trigger = createCompactTrigger(() => host);
    let nested: Promise<unknown> | undefined;

    compaction.compactIfNeeded = async (agent, trg) => {
      compaction.calls.push(`${agent.session?.sessionId}:${trg}`);
      // 模拟摘要请求重新进入同一 adapter 并再次登记换档：真正考验 inflight
      // —— pending 已重新登记，若无 inflight 就会触发第二次压缩。
      trigger.noteInternalSwitch("s3");
      nested = trigger.onAgentRequest(
        { agent: makeAgent("s3"), signal: new AbortController().signal },
        async () => "nested",
      );
      return null;
    };

    trigger.noteInternalSwitch("s3");
    await trigger.onAgentRequest(
      { agent: makeAgent("s3"), signal: new AbortController().signal },
      async () => "cfg",
    );
    const nestedConfig = await nested;

    // 嵌套请求只透传 waterfall 配置，不再次触发压缩（防重入）。
    expect(nestedConfig).toBe("nested");
    expect(compaction.calls).toEqual(["s3:pressure"]);
  });

  it("signal 已中止时不触发", async () => {
    const compaction = makeCompaction(true);
    const host = makeHost(compaction);
    const trigger = createCompactTrigger(() => host);
    const controller = new AbortController();
    controller.abort();

    trigger.noteInternalSwitch("s4");
    const config = await trigger.onAgentRequest(
      { agent: makeAgent("s4"), signal: controller.signal },
      async () => "cfg",
    );

    expect(config).toBe("cfg");
    expect(compaction.calls).toEqual([]);
  });
});

describe("readHostAutoEnabled 的 auto 解析收窄", () => {
  const base = { autoEnabled: true, compactIfNeeded: async () => null };

  it("config.auto 是 boolean 时原样返回", () => {
    expect(readHostAutoEnabled({ ...base, config: { auto: false } } as unknown as CompactTriggerCompaction)).toBe(false);
    expect(readHostAutoEnabled({ ...base, config: { auto: true } } as unknown as CompactTriggerCompaction)).toBe(true);
  });

  it("config 缺失 / auto 非 boolean 时返回 undefined（调用方兜底 true）", () => {
    expect(readHostAutoEnabled(base)).toBeUndefined();
    expect(readHostAutoEnabled({ ...base, config: {} } as unknown as CompactTriggerCompaction)).toBeUndefined();
    expect(readHostAutoEnabled({ ...base, config: { auto: undefined } } as unknown as CompactTriggerCompaction)).toBeUndefined();
    expect(readHostAutoEnabled({ ...base, config: { auto: "true" } } as unknown as CompactTriggerCompaction)).toBeUndefined();
  });
});
