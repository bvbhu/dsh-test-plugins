/**
 * 子代理模型映射卡「父会话模型」两级选择的纯函数。
 *
 * 用户 2026-12-03 19:10 定案：左列（父会话模型）改成 Provider + Model 两级下拉，
 * 右列（子代理模型）不动。存储格式仍是单个字符串 `from`：
 *   - Provider = 任意 → from = 逻辑模型名（后端 parentModelKeysOf 的裸键命中逻辑名）；
 *   - Provider = 具体 → from = "provider/model"（后端双键查，命中 provider/model 键）。
 * 匹配口径见 src/components/subagent-limit.ts 的 parentModelKeysOf（纯字符串全等，
 * 无归一化），所以这里产出的形态必须与之一致，不能自由发挥。
 */

/** 一行映射在编辑器里的两级状态。 */
export interface MapRowEdit {
	provider: string;
	model: string;
}

/** 把存储的 from 拆成 (provider, model)：无 "/" 视为逻辑名（provider 任意）。 */
export function splitMapFrom(from: string): MapRowEdit {
	const raw = String(from ?? "");
	const idx = raw.indexOf("/");
	if (idx === -1) return { provider: "", model: raw };
	return { provider: raw.slice(0, idx), model: raw.slice(idx + 1) };
}

/** 由两级选择合成 from：provider 为空 → 逻辑名；否则 provider/model。 */
export function composeMapFrom(provider: string, model: string): string {
	return provider === "" ? model : `${provider}/${model}`;
}

/**
 * Provider 候选：照抄页面既有 deployments 去重口径（:1748），历史 provider 并入末尾。
 * 历史值必须留在选项里，否则下拉框显示空项，用户一保存就把配置抹了（同 miscSchedCard）。
 */
export function mapProviderOptions(from: string, base: readonly string[]): string[] {
	const { provider } = splitMapFrom(from);
	const opts = [...new Set(base)].sort();
	return provider !== "" && !opts.includes(provider) ? [...opts, provider] : opts;
}

/**
 * Model 候选：provider 任意 → 逻辑模型名；具体 provider → 该 provider 真实模型。
 * 历史 model 并入末尾（口径同上）。
 */
export function mapModelOptions(
	from: string,
	logicalNames: readonly string[],
	modelsOfProvider: readonly string[],
): string[] {
	const { provider, model } = splitMapFrom(from);
	const base = provider === "" ? logicalNames : modelsOfProvider;
	const opts = [...new Set(base)].sort();
	return model !== "" && !opts.includes(model) ? [...opts, model] : opts;
}

/**
 * 用户改 Provider → Model 自动置空（旧 model 不属于新 provider，留着就是错配）。
 * 回填（渲染）不走这里，所以老值不会被清掉。选回当前 provider 时原样返回（不触发置空）。
 */
export function changeMapProvider(from: string, nextProvider: string): string {
	if (splitMapFrom(from).provider === nextProvider) return from;
	return nextProvider === "" ? "" : `${nextProvider}/`;
}

/** 用户改 Model：按当前 provider 合成 from（任意 → 逻辑名；具体 → provider/model）。 */
export function changeMapModel(from: string, nextModel: string): string {
	const { provider } = splitMapFrom(from);
	return composeMapFrom(provider, nextModel);
}

/**
 * 保存前校验（lead m13018）：返回第一条「只选了 Provider 没选模型」的行号（1-based），
 * 无问题返回 0。这类行（from="openai/"）永远匹配不上父会话键，留着等于配置静默失效，
 * 前端在保存这一刻拦下并明确指出行号；后端 parseModelMap 再兜一层（手改 JSON 也能堵）。
 * 只在保存时校验，不阻断编辑——用户切完 Provider 可能马上去选模型。
 * JSON 解析失败按无问题放行：非法内容由后端 parseModelMap 丢弃并 warn。
 */
export function findHalfFromRow(raw: string): number {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw.trim() === "" ? "[]" : raw);
	} catch {
		return 0;
	}
	if (!Array.isArray(parsed)) return 0;
	for (let i = 0; i < parsed.length; i++) {
		const item = parsed[i];
		if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
		const row = item as Record<string, unknown>;
		const from = typeof row["from"] === "string" ? row["from"] : "";
		const { provider, model } = splitMapFrom(from);
		if (provider !== "" && model === "") return i + 1;
	}
	return 0;
}
