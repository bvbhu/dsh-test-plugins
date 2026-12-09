#!/usr/bin/env node
/**
 * 上游 TTFT 三段探针（诊断用，不参与构建/发布）
 *
 * 用途：绕开 as-one 网关与任何压缩代理，直接用 as-one 库里该 provider 的
 * base_url + 凭据打上游，测量同一提示规模下的：
 *   响应头  = fetch resolve（收到 HTTP 响应头）
 *   首帧    = 第一个响应体分片（通常 role/meta）
 *   首正文  = 第一个非空 delta.content
 *
 * 为什么需要它：面板「首字」、as-one 日志 ttft、会话统计三项口径互不一致，
 * 根因是起点/终点不同。用一个外部探针把「上游本身的真实下限」钉住，才能判断
 * 网关/压缩代理/客户端各自贡献了多少。
 *
 * 用法：
 *   node scripts/probe-upstream-ttft.mjs --provider hyperai --model deepseek-v4.1-flash --tokens 21000 --reps 3
 *   node scripts/probe-upstream-ttft.mjs --provider maas --model spark-x2.6-4b --tokens 60000
 *
 * 只读 as-one.db（provider.base_url / credential.secret），不写任何数据。
 */
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";

function arg(name, fallback) {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const provider = arg("provider", "hyperai");
const model = arg("model", "deepseek-v4.1-flash");
const tokens = Number(arg("tokens", "21000"));
const reps = Number(arg("reps", "3"));
const dbPath = arg("db", join(homedir(), ".as-one", "as-one.db"));

const db = new DatabaseSync(`file:${dbPath.replace(/\\/g, "/")}?mode=ro`, { readOnly: true });
const prov = db.prepare("SELECT base_url FROM provider WHERE id = ?").get(provider);
const cred = db.prepare("SELECT secret FROM credential WHERE provider = ? LIMIT 1").get(provider);
db.close();
if (!prov?.base_url) throw new Error(`provider ${provider} 没有 base_url（非 openai-compatible？）`);
if (!cred?.secret) throw new Error(`provider ${provider} 没有凭据`);

const base = String(prov.base_url).replace(/\/+$/, "");
const unit = "这是一段用于测量响应头与首帧差异的填充文本。";

async function once() {
	const filler = unit.repeat(Math.ceil(tokens / unit.length));
	const t0 = Date.now();
	const res = await fetch(`${base}/chat/completions`, {
		method: "POST",
		headers: { Authorization: `Bearer ${cred.secret}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			model,
			stream: true,
			max_tokens: 24,
			messages: [{ role: "user", content: `${filler}\n只回两个字：好的` }],
		}),
		signal: AbortSignal.timeout(300_000),
	});
	const tHeaders = Date.now() - t0;
	if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
	const reader = res.body.getReader();
	const dec = new TextDecoder();
	let tFirstChunk = null;
	let tFirstContent = null;
	let buf = "";
	while (true) {
		const { done, value } = await reader.read();
		const now = Date.now();
		if (done) break;
		if (tFirstChunk === null) tFirstChunk = now - t0;
		buf += dec.decode(value, { stream: true });
		if (tFirstContent === null && /"content"\s*:\s*"[^"]/.test(buf)) tFirstContent = now - t0;
		if (tFirstContent !== null && now - t0 > tFirstContent + 800) break;
	}
	return { tHeaders, tFirstChunk, tFirstContent };
}

const med = (a) => (a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
const rows = [];
for (let i = 0; i < reps; i++) {
	try {
		const r = await once();
		rows.push(r);
		console.log(`#${i + 1}  响应头=${r.tHeaders}ms  首帧=${r.tFirstChunk}ms  首正文=${r.tFirstContent}ms`);
	} catch (err) {
		console.log(`#${i + 1}  FAILED: ${err.message}`);
	}
}
console.log(
	`\n中位数（${provider}/${model} ~${tokens} tok, n=${rows.length}）: 响应头=${med(rows.map((r) => r.tHeaders))}ms ` +
		`首帧=${med(rows.map((r) => r.tFirstChunk))}ms 首正文=${med(rows.map((r) => r.tFirstContent))}ms`,
);
