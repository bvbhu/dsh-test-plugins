/**
 * 请求来源标记(2026-12-10 用户定案)单元测试。
 *
 * bill/billion-context 用 x-bili-plugin-* 头声明自己;压缩摘要请求的
 * purpose=compaction。header 缺失时必须靠文本特征兜底,并如实记录判定依据。
 */
import { describe, expect, it } from "vitest";

import { requestSourceOf } from "./chat.js";

describe("requestSourceOf", () => {
  it("purpose=compaction header → bill/compaction/header", () => {
    expect(requestSourceOf({ "x-bili-plugin-purpose": "compaction" }, {})).toEqual({
      origin: "bill",
      purpose: "compaction",
      agent: null,
      conversation: null,
      purpose_source: "header",
    });
  });

  it("只有 conversation → purpose=conversation,agent/conversation 原值保留", () => {
    expect(
      requestSourceOf(
        { "x-bili-plugin-purpose": "conversation", "x-bili-plugin-conversation": "conv-1" },
        {},
      ),
    ).toEqual({
      origin: "bill",
      purpose: "conversation",
      agent: null,
      conversation: "conv-1",
      purpose_source: "header",
    });
  });

  it("无 header 但最后一条文本含 scannable bullets → heuristic compaction", () => {
    expect(
      requestSourceOf({}, {
        messages: [
          { role: "user", content: "hi" },
          { role: "system", content: "Return compact summary as scannable bullets." },
        ],
      }),
    ).toEqual({
      origin: "bill",
      purpose: "compaction",
      agent: null,
      conversation: null,
      purpose_source: "heuristic",
    });
  });

  it("都没有 → direct", () => {
    expect(requestSourceOf({}, { messages: [{ role: "user", content: "hi" }] })).toEqual({
      origin: "direct",
      purpose: null,
      agent: null,
      conversation: null,
      purpose_source: null,
    });
  });

  it("未知 purpose 原样保留(不丢)", () => {
    expect(requestSourceOf({ "x-bili-plugin-purpose": "future-kind" }, {})).toEqual({
      origin: "bill",
      purpose: "future-kind",
      agent: null,
      conversation: null,
      purpose_source: "header",
    });
  });

  it("任一 x-bili-* 头(即使没有 purpose)也判 bill;header 名大小写不敏感", () => {
    expect(requestSourceOf({ "X-Bili-Plugin-Agent": "dsh" }, {})).toEqual({
      origin: "bill",
      purpose: null,
      agent: "dsh",
      conversation: null,
      purpose_source: null,
    });
  });
});
