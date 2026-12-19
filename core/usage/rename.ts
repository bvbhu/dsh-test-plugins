/**
 * 用量统计归并表 —— 供应商名(与模型名)的「账号级叫法 → 厂商名」归一。
 *
 * ## 为什么在 core/ 而不是 src/
 * 这张表**两侧都要用**:
 *   - 写入侧(`src/usage-external.ts` 的采集器):落库前把账号级 provider 名归到厂商名;
 *   - 读取侧(`panel/overview.ts` 的 `getUsageHistory`):把库里**历史**的外部行
 *     (写入侧归并生效前就落库的行,provider 还是原始名)在页面并入时再归并一次。
 * panel/ 不能 import src/(分层),所以表与函数下沉到 core/,两侧都从这里引 ——
 * **同一份表**,绝不复制第二份(用户 2026-12-19 定案:trae 与 trae-cn 合并)。
 *
 * ## 纪律
 * **逐条核对,不做任何模糊匹配** —— 键必须完全相等。只看名字像不像会把两家
 * 不同的渠道并成一家,那是错账,比少记严重得多。
 */

/**
 * 会话里的账号级 provider 名 → 厂商名。
 *
 * 为什么需要:DSH 里同一家厂商开多把 key 时,用户会起 `sensenova-1` /
 * `sensenova-2` 这种名字(不同 key、不同额度)。`stats_external_daily` 没有
 * 账号维度,保留序号会让排名里同一家厂商散成好几行,跨期也没法对比
 * (8 月的历史行是 `sensenova`)。
 *
 * 依据来自 `~/.dsh/sessions` 的事件(`source.provider` + `source.model`):
 * - `sensenova-1/-2/-3`、`sensenova-token-plans`、`sensenova-vision` 跑的都是
 *   `deepseek-v4-flash` / `sensenova-6.8-flash-lite` / `glm-5.2` 这一套;
 * - `minmax` 是建 provider 时的笔误,与 `minimax2` 跑同一个 `minimax-m3.1-flash`;
 * - `yn` / `yn-deepseek` / `hyperai-deepseek` 的 baseURL 都是 `ai.hyperai.icu`,
 *   与已核对的 `hyperai` 同一个上游(见 `stats_daily` 里历史行的证据);
 * - `deepseek-official` 与 `deepseek-account` 是同一把 DeepSeek 官方 key 的
 *   两个叫法,统一取 `deepseek-account`(2026-11-14 用户定案,方向与最初那版相反);
 * - `trae-cn` 与 `trae` 是 DSH 侧同名渠道的两种命名(同一上游,2026-12-19
 *   用户定案合并):写入侧归并只治新数据,读取侧归并治历史 `trae-cn` 行。
 */
export const EXTERNAL_PROVIDER_RENAMES: Readonly<Record<string, string>> = {
	"sensenova-1": "sensenova",
	"sensenova-2": "sensenova",
	"sensenova-3": "sensenova",
	"sensenova-token-plans": "sensenova",
	"sensenova-vision": "sensenova",
	"tokenrhythm-1": "tokenrhythm",
	"tokenrhythm-2": "tokenrhythm",
	minmax: "minimax",
	minimax2: "minimax",
	yn: "hyperai",
	"yn-deepseek": "hyperai",
	"hyperai-deepseek": "hyperai",
	"deepseek-official": "deepseek-account",
	"trae-cn": "trae",
};

/** 把账号级 provider 名归到厂商名;没登记的原样返回(含空串)。 */
export function renameProviderWith(
	raw: string,
	table: Readonly<Record<string, string>>,
): string {
	const name = typeof raw === "string" ? raw.trim() : "";
	if (name === "") return "";
	return table[name] ?? name;
}

/**
 * 合成最终归并表：内置表打底，设置表覆盖同名键并可新增键。
 *
 * 设置项语义：空 `{}` = 完全用内置表（provider 侧的历史核对成果不丢）；
 * 用户 m01373 定案后，provider 与 model 两张表都走这里合成。
 * 设置 JSON 解析失败/非对象 → 回退内置表并 warn（坏 JSON 不让采集崩掉）。
 */
export function mergeRenames(
	builtin: Readonly<Record<string, string>>,
	override: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
	if (!override) return builtin;
	return { ...builtin, ...override };
}

/**
 * 把设置项里的 JSON 字符串洗成归并表。
 * 空串/null = 空对象（用户没配）；非对象、数组、值非字符串一律 warn 并回退空对象，
 * 让调用方拿空表去走内置表兜底，坏 JSON 不拖垮采集。
 */
export function parseRenameTable(
	raw: string | null | undefined,
	logger?: { warn?(message: string, error?: unknown): void },
): Readonly<Record<string, string>> {
	if (raw === null || raw === undefined || raw.trim() === "") return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			logger?.warn?.("[as-one] 统计归并映射不是 JSON 对象，忽略:", raw);
			return {};
		}
		const out: Record<string, string> = {};
		for (const [key, value] of Object.entries(parsed)) {
			if (typeof value !== "string") {
				logger?.warn?.(`[as-one] 统计归并映射 ${key} 的值不是字符串，忽略该项`);
				continue;
			}
			out[key.trim()] = value.trim();
		}
		return out;
	} catch (err) {
		logger?.warn?.("[as-one] 统计归并映射 JSON 解析失败，忽略:", err);
		return {};
	}
}
