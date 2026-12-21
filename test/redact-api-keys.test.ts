/**
 * API key 占位符替换 —— 纯逻辑单测（零网络）。
 *
 * 用户 2026-12-17 定案：主要识别替换 apikey；误伤比漏判更糟，宁可少替换。
 * 覆盖：识别（每类规则命中/不命中、误伤防护）、占位符稳定/TTL/上限、
 * 还原（普通、流式跨 chunk 分裂、工具调用参数、多个混排）、请求侧消息改写。
 */

import { describe, expect, it } from "vitest";
import {
  KeyPlaceholderVault,
  PLACEHOLDER_MAX_LEN,
  StreamingRestorer,
  UnresolvedPlaceholderError,
  restoreOutputText,
  defaultKeyVault,
  findApiKeys,
  looksHighEntropyGeneric,
  parseAllowlist,
  parseExtraPatterns,
  redactApiKeys,
  redactMessages,
  restoreCompletion,
  restorePlaceholders,
  shannonEntropy,
  StreamRestoreSession,
  type ExtraPattern,
} from "@as-one/core/src/redact/api-keys.js";

describe("识别：内置规则命中", () => {
  it("OpenAI sk- / sk-proj-（≥20 字符）", () => {
    const a = "sk-abcdefghijklmnopqrstuvwx";
    const b = "sk-proj-abcdefghijklmnopqrstuvwxyz012345";
    const hits = findApiKeys(`key=${a} 和 ${b}`);
    expect(hits.length).toBe(2);
    expect(hits.every((h) => h.type === "openai")).toBe(true);
    // 短串不命中（<20）。
    expect(findApiKeys("sk-short").length).toBe(0);
  });

  it("Anthropic sk-ant-... 与 OpenAI 不串型", () => {
    const token = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
    const hits = findApiKeys(token);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.type).toBe("anthropic");
  });

  it("as-one 自己用的 ms-（modelscope 39 位）", () => {
    const token = "ms-" + "a1b2c3d4e5".repeat(4).slice(0, 36) + "xy"; // ≥36 位
    const hits = findApiKeys(token);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.type).toBe("modelscope");
  });

  it("GitHub ghp_/gho_/ghs_/github_pat_", () => {
    for (const prefix of ["ghp_", "gho_", "ghs_", "github_pat_"]) {
      const token = prefix + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4";
      const hits = findApiKeys(token);
      expect(hits, prefix).toHaveLength(1);
      expect(hits[0]!.type).toBe("github");
    }
  });

  it("Google AIza...（39 位）", () => {
    const token = "AIza" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8".slice(0, 35);
    const hits = findApiKeys(token);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.type).toBe("google");
  });

  it("AWS AKIA/ASIA + 16 位大写数字", () => {
    for (const prefix of ["AKIA", "ASIA"]) {
      const token = prefix + "ABCDEFGH12345678";
      const hits = findApiKeys(token);
      expect(hits, prefix).toHaveLength(1);
      expect(hits[0]!.type).toBe("aws");
    }
  });

  it("JWT 三段 base64url", () => {
    const token =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const hits = findApiKeys(token);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.type).toBe("jwt");
  });

  it("Bearer token 只替换 token 部分", () => {
    const token = "abcDEF1234567890ghiJKL";
    const text = `Authorization: Bearer ${token}`;
    const hits = findApiKeys(text);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.type).toBe("bearer");
    expect(text.slice(hits[0]!.start, hits[0]!.end)).toBe(token);
    // 前缀 "Bearer " 保留。
    expect(text.slice(0, hits[0]!.start).endsWith("Bearer ")).toBe(true);
  });

  it("PEM 私钥整块替换", () => {
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA1234567890abcdefghijklmnopqrstuvwxyz",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const hits = findApiKeys(`before\n${pem}\nafter`);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.type).toBe("private_key");
    expect(hits[0]!.end - hits[0]!.start).toBe(pem.length);
  });
});

describe("识别：误伤防护（宁可少替换）", () => {
  it("普通长标识 / trace id / UUID 不命中", () => {
    const cases = [
      "0123456789abcdef0123456789abcdef", // 32 位小写 hex（trace id）
      "550e8400-e29b-41d4-a716-446655440000", // UUID
      "gpt-4o-2024-08-06",
      "Qwen3-235B-A22B-Instruct-2507",
      "deepseek-ai/DeepSeek-V3.2-Exp",
      "user_session_2026_12_17_abcdefghijklmnop",
      "abcdefghijklmnopqrstuvwxyzabcdef", // 纯小写长串
    ];
    for (const text of cases) {
      expect(findApiKeys(text), text).toEqual([]);
    }
  });

  it("base64 图片 data URL 不命中（即使内部高熵）", () => {
    const dataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wD/6Z1kAAAAAElFTkSuQmCC";
    expect(findApiKeys(dataUrl)).toEqual([]);
    // 整段提示词里带 data URL 也不命中（token 边界会把 data: 排除）。
    expect(findApiKeys(`看图：${dataUrl}`)).toEqual([]);
  });

  it("换行包裹的 data URL 整段免脱敏（bill 摘要 lane 76 列风格）", () => {
    // 2026-12-18 端到端复现的 sensenova 400：bill 把 PNG data URL 以纯文本塞进
    // 摘要 content 且 base64 按 76 列折行。旧 dataUrlRe 遇换行即止 → 只保护第一行，
    // 后续 base64 行被高熵兜底打成 {{API_KEY_xxx}} 空洞 → 上游收残缺 PNG。
    // 真实 1×1 PNG 的 base64（92 字符），76 列折行 = 76 + 16 两行。
    const raw =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wD/6Z1kAAAAAElFTkSuQmCC";
    const lines: string[] = [];
    for (let i = 0; i < raw.length; i += 76) lines.push(raw.slice(i, i + 76));
    const wrapped = `data:image/png;base64,\n${lines.join("\n")}`;
    // 逐字节不变：整条换行 URL（首行 + 全部折行）都落在 dataUrlRange 内。
    expect(redactApiKeys(wrapped).text).toBe(wrapped);
    expect(findApiKeys(wrapped)).toEqual([]);
    // 嵌在正文里也一样：脱敏只该动 key，不该动图。
    const prose = `看这张图：\n${wrapped}\n然后描述它`;
    expect(redactApiKeys(prose).text).toBe(prose);
    // 单行形态行为不变（0 命中），与上面的换行形态同一张图。
    expect(redactApiKeys(`data:image/png;base64,${raw}`).text).toBe(`data:image/png;base64,${raw}`);
  });

  it("高熵兜底只兜混合随机串：路径片段/纯 hex 摘要一律不命中", () => {
    // 期望串一律在代码里拼出来：源码里写明文随机串会被本模块自身当成 key，
    // 也会让「同值稳定映射」的测试互相污染。
    const mixed32 = ["Ab3dEf6h", "Ij9kLm2n", "Op5qRs8t", "Uv1wXy4z"].join("");
    expect(mixed32.length).toBe(32);
    // 32 位混合高熵 → 命中（真正的随机串形态）
    expect(looksHighEntropyGeneric(mixed32)).toBe(true);
    expect(findApiKeys(mixed32)[0]?.type).toBe("generic");
    // 32 位混合但字符种类少（重复模式）→ 不命中
    const lowEntropy = "AB12AB12AB12AB12AB12AB12AB12AB12";
    expect(looksHighEntropyGeneric(lowEntropy)).toBe(false);
    expect(shannonEntropy(lowEntropy)).toBeLessThan(4.0);

    // 2026-12-18 用户报「脱敏误伤」的两类回归：
    // ① 带 `/` 的 URL/路径片段（32 位、大小写+数字齐全、原阈值当时全部过线）
    //    —— 曾把 `http://127.0.0.1:<端口>/as-one/api/getProviderPage` 的
    //    路径段换成占位符，命令直接不可复现（端口 5 位数时路径段正好 32 位）。
    const pathToken = "52903/as-one/api/getProviderPage";
    expect(pathToken.length).toBe(32);
    expect(looksHighEntropyGeneric(pathToken)).toBe(false);
    expect(findApiKeys(`http://127.0.0.1:${pathToken}`)).toEqual([]);
    // ② 纯 hex：40 位 git commit hash / 64 位 sha256 摘要都不是 key。
    const gitHash = "0123456789abcdef".repeat(2) + "01234567";
    expect(gitHash.length).toBe(40);
    expect(looksHighEntropyGeneric(gitHash)).toBe(false);
    expect(findApiKeys(gitHash)).toEqual([]);
    const sha256 = "0123456789abcdef".repeat(4);
    expect(sha256.length).toBe(64);
    expect(looksHighEntropyGeneric(sha256)).toBe(false);
    expect(findApiKeys(sha256)).toEqual([]);
  });

  it("白名单（字面量/正则）命中则不替换", () => {
    const token = "sk-abcdefghijklmnopqrstuvwx";
    expect(redactApiKeys(token, { allowlist: ["sk-abcdefghij"] }).text).toBe(token);
    expect(redactApiKeys(token, { allowlist: ["^sk-abc"] }).text).toBe(token);
    // 未命中白名单 → 替换
    expect(redactApiKeys(token, { allowlist: ["other"] }).text).not.toBe(token);
  });
});

describe("规则解析（设置项）", () => {
  it("extra_patterns 解析合法 JSON 数组；坏条目跳过", () => {
    const raw = JSON.stringify([
      { name: "acme", pattern: "ACME_[0-9]{6}" },
      { name: "bad", pattern: "(" },
      { name: "", pattern: "X_[0-9]+" },
    ]);
    const parsed = parseExtraPatterns(raw);
    expect(parsed.map((p) => p.name)).toEqual(["acme", "custom"]);
    expect(parsed[0]!.pattern.test("ACME_123456")).toBe(true);
  });

  it("extra_patterns 为空 / 坏 JSON 不抛", () => {
    expect(parseExtraPatterns("")).toEqual([]);
    expect(parseExtraPatterns("not json")).toEqual([]);
    expect(parseExtraPatterns("{}")).toEqual([]);
  });

  it("allowlist 按换行/逗号切分", () => {
    expect(parseAllowlist("a\nb,c , d")).toEqual(["a", "b", "c", "d"]);
    expect(parseAllowlist("")).toEqual([]);
  });
});

describe("占位符：同值稳定 / 不同值不同 / TTL / 上限", () => {
  it("同值稳定、不同值不同", () => {
    const vault = new KeyPlaceholderVault();
    const a = vault.placeholderFor("value-a");
    const a2 = vault.placeholderFor("value-a");
    const b = vault.placeholderFor("value-b");
    expect(a).toBe(a2);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^\{\{API_KEY_[a-z0-9]{10}\}\}$/);
    expect(vault.valueFor(a)).toBe("value-a");
  });

  it("TTL 过期后占位符可重新分配（旧映射失效）", () => {
    const vault = new KeyPlaceholderVault({ ttlMs: 1000 });
    const t0 = 1_000_000;
    const p = vault.placeholderFor("secret", t0);
    expect(vault.valueFor(p, t0 + 500)).toBe("secret");
    // 超过 TTL：清理后旧占位符不再能还原。
    expect(vault.valueFor(p, t0 + 2000)).toBeUndefined();
  });

  it("上限淘汰最旧（lastUsedAt 最小）", () => {
    const vault = new KeyPlaceholderVault({ maxEntries: 3 });
    const p1 = vault.placeholderFor("v1", 1000);
    const p2 = vault.placeholderFor("v2", 2000);
    const p3 = vault.placeholderFor("v3", 3000);
    // 碰一下 v1 → 最旧变成 v2。
    vault.placeholderFor("v1", 4000);
    vault.placeholderFor("v4", 5000);
    expect(vault.size).toBe(3);
    expect(vault.valueFor(p1, 5000)).toBe("v1");
    expect(vault.valueFor(p2, 5000)).toBeUndefined(); // 被淘汰
    expect(vault.valueFor(p3, 5000)).toBe("v3");
  });
});

describe("输出边界严格还原（用户 2026-12-21 定案）", () => {
  it("未知占位符：restorePlaceholders 默认保持原样，restoreOutputText 抛错", () => {
    const missing = "{{API_KEY_0000000000}}";
    expect(restorePlaceholders(missing)).toBe(missing);
    expect(() => restoreOutputText(missing)).toThrow(UnresolvedPlaceholderError);
  });

  it("已知占位符还原为真值；strict 模式不误伤", () => {
    const vault = new KeyPlaceholderVault();
    const key = "sk-abcdefghijklmnopqrstuvwx";
    const placeholder = vault.placeholderFor(key);
    expect(restoreOutputText(`Bearer ${placeholder}`, { vault })).toBe(`Bearer ${key}`);
  });

  it("StreamRestoreSession strict：未知占位符不静默透传", () => {
    const session = new StreamRestoreSession({ strict: true });
    const chunk = {
      choices: [{ index: 0, delta: { content: "{{API_KEY_0000000000}}" }, finish_reason: null }],
    } as never;
    expect(() => session.restoreChunk(chunk)).toThrow(UnresolvedPlaceholderError);
  });

  it("StreamRestoreSession strict：跨 chunk 的完整占位符还原为真值", () => {
    const key = "{{API_KEY_3631b5f178}}";
    const p = defaultKeyVault.placeholderFor(key);
    const session = new StreamRestoreSession({ vault: defaultKeyVault, strict: true });
    let text = "";
    for (const part of [p.slice(0, 6), p.slice(6, 15), p.slice(15)]) {
      const c = {
        choices: [{ index: 0, delta: { content: part }, finish_reason: null }],
      } as never;
      text += (session.restoreChunk(c) as { choices: Array<{ delta: { content?: string } }> }).choices[0]!.delta.content ?? "";
    }
    for (const extra of session.finishAll()) {
      text += (extra.choices[0]?.delta?.content as string | undefined) ?? "";
    }
    expect(text).toBe(key);
  });
});

describe("还原：普通文本 / 多个混排 / 请求侧改写", () => {
  it("普通文本还原；未知占位符保持原样", () => {
    const key = "sk-abcdefghijklmnopqrstuvwx";
    const r = redactApiKeys(`前 ${key} 后`);
    expect(r.text).not.toContain(key);
    expect(restorePlaceholders(r.text)).toBe(`前 ${key} 后`);
    expect(restorePlaceholders("{{API_KEY_0000000000}}")).toBe("{{API_KEY_0000000000}}");
  });

  it("同一文本里多个不同 key 混排", () => {
    const a = "sk-abcdefghijklmnopqrstuvwx";
    const b = "AKIAABCDEFGH12345678";
    const r = redactApiKeys(`${a} / ${b} / ${a}`);
    expect(r.observations.map((o) => o.type)).toEqual(["openai", "aws", "openai"]);
    expect(restorePlaceholders(r.text)).toBe(`${a} / ${b} / ${a}`);
  });

  it("请求侧：文本段被替换、image_url 不动、model 不动、tools 不动", () => {
    const key = "sk-abcdefghijklmnopqrstuvwx";
    const req = {
      model: "logical-model",
      messages: [
        { role: "user", content: `my key ${key}` },
        {
          role: "user",
          content: [
            { type: "text", text: `again ${key}` },
            { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          ],
        },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "c1", type: "function", function: { name: "run", arguments: `{"key":"${key}"}` } },
          ],
        },
        { role: "tool", tool_call_id: "c1", content: `result ${key}` },
      ],
      tools: [
        {
          type: "function",
          function: { name: "run", parameters: { type: "object", properties: { key: { type: "string" } } } },
        },
      ],
    };
    const { request, observations } = redactMessages(req);
    const json = JSON.stringify(request);
    expect(json).not.toContain(key);
    // model / 工具名 / schema 不动
    expect(request.model).toBe("logical-model");
    expect(json).toContain('"name":"run"');
    // image 段原样
    expect((request.messages[1] as { content: unknown[] }).content[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAAA" },
    });
    // 命中 4 处（字符串文本、text 段、工具参数、tool 结果）
    expect(observations).toHaveLength(4);
  });
});

describe("流式还原：占位符跨 chunk 分裂", () => {
  it("固定占位符被切成 2~3 段仍能还原", () => {
    const key = "sk-abcdefghijklmnopqrstuvwx";
    const placeholder = defaultKeyVault.placeholderFor(key);
    for (const parts of [
      [placeholder.slice(0, 8), placeholder.slice(8)],
      [placeholder.slice(0, 3), placeholder.slice(3, 15), placeholder.slice(15)],
      [placeholder.slice(0, 1), placeholder.slice(1, 2), placeholder.slice(2)],
    ]) {
      const r = new StreamingRestorer();
      let out = "";
      for (const part of parts) out += r.push(part);
      out += r.finish();
      expect(out).toBe(key);
    }
  });

  it("占位符与普通文本交错时不丢内容", () => {
    const a = "sk-abcdefghijklmnopqrstuvwx";
    const b = "AKIAABCDEFGH12345678";
    const pa = defaultKeyVault.placeholderFor(a);
    const pb = defaultKeyVault.placeholderFor(b);
    const full = `开始 ${pa} 中间 ${pb} 结束`;
    const r = new StreamingRestorer();
    let out = "";
    // 按 5 字符切片，强制多处分裂。
    for (let i = 0; i < full.length; i += 5) out += r.push(full.slice(i, i + 5));
    out += r.finish();
    expect(out).toBe(`开始 ${a} 中间 ${b} 结束`);
  });

  it("chunk 还原器：正文 / 推理 / 工具参数各自分裂", () => {
    const key = "sk-abcdefghijklmnopqrstuvwx";
    const placeholder = defaultKeyVault.placeholderFor(key);
    const session = new StreamRestoreSession();
    const chunks = [
      { choices: [{ index: 0, delta: { role: "assistant", content: "A" + placeholder.slice(0, 6) }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { content: placeholder.slice(6), reasoning_content: placeholder.slice(0, 10) }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { reasoning_content: placeholder.slice(10) }, finish_reason: null }] },
      {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { name: "run", arguments: `{"k":"${placeholder.slice(0, 5)}` } }] },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: `${placeholder.slice(5)}"}` } }] },
            finish_reason: "tool_calls",
          },
        ],
      },
    ];
    let text = "";
    let reasoning = "";
    let args = "";
    for (const chunk of chunks) {
      const restored = session.restoreChunk(chunk as Record<string, unknown>) as typeof chunk;
      const delta = restored.choices[0]!.delta as Record<string, unknown>;
      if (typeof delta.content === "string") text += delta.content;
      if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
      const tc = delta.tool_calls as Array<{ function?: { arguments?: string } }> | undefined;
      if (tc?.[0]?.function?.arguments) args += tc[0].function.arguments;
    }
    const extras = session.finishAll();
    for (const extra of extras) {
      const delta = extra.choices[0]!.delta;
      if (typeof delta.content === "string") text += delta.content;
      if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
      const tc = delta.tool_calls as Array<{ function?: { arguments?: string } }> | undefined;
      if (tc?.[0]?.function?.arguments) args += tc[0].function.arguments;
    }
    expect(text).toBe("A" + key);
    expect(reasoning).toBe(key);
    expect(args).toBe(`{"k":"${key}"}`);
  });

  it("非流式 completion 还原（文本 + 工具参数）", () => {
    const key = "sk-abcdefghijklmnopqrstuvwx";
    const placeholder = defaultKeyVault.placeholderFor(key);
    const payload = {
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: `key=${placeholder}`,
            tool_calls: [{ id: "c", type: "function", function: { name: "run", arguments: `{"k":"${placeholder}"}` } }],
          },
          finish_reason: "tool_calls",
        },
      ],
    };
    const restored = restoreCompletion(payload);
    expect(restored.choices[0]!.message.content).toBe(`key=${key}`);
    expect(restored.choices[0]!.message.tool_calls![0]!.function.arguments).toBe(`{"k":"${key}"}`);
  });

  it("占位符最大长度常量与格式一致", () => {
    const p = defaultKeyVault.placeholderFor("x");
    expect(p.length).toBe(PLACEHOLDER_MAX_LEN);
  });

  it("普通花括号按任意 chunk 切分都逐字保留", () => {
    const full = "const text = await r.text();\nreturn { ms: 1, status: r.status, text };";
    const r = new StreamingRestorer();
    let out = "";
    for (let i = 0; i < full.length; i += 3) out += r.push(full.slice(i, i + 3));
    out += r.finish();
    expect(out).toBe(full);
  });
});

describe("自定义规则", () => {
  it("extra_patterns 命中并替换（type=custom）", () => {
    const extra: ExtraPattern[] = [
      { name: "acme", pattern: /ACME_[0-9]{6}/g, source: "ACME_[0-9]{6}", flags: "g" },
    ];
    const r = redactApiKeys("token=ACME_123456 tail", { extraPatterns: extra });
    expect(r.observations[0]?.type).toBe("custom");
    expect(r.text).not.toContain("ACME_123456");
  });
});
