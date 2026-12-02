/**
 * v7 各表的 TypeScript 行类型(camelCase),与库里的 snake_case 列一一对应。
 *
 * 约定:
 *  - provider.id / real_model.provider / credential.provider / stats_daily.provider → "provider";
 *  - 所有 *_at / *_ms / 计数列在 SQLite 中存数字,读回后映射到 number;
 *  - credential.expires_at 单位为秒(epoch seconds);
 *  - logical_model.members 与 credential.raw_json 是 JSON 字符串。
 */

/** provider 表:一个 OpenAI 兼容上游。 */
export interface ProviderRow {
	/** 上游服务商 id:'workbuddy'/'trae'/'sensenova'… */
	id: string;
	/** OpenAI 兼容端点 api_base */
	base_url: string | null;
	/** openai | workbuddy | trae | sensenova */
	protocol: string;
	/** 账号密钥的环境变量前缀,如 WORKBUDDY_TOKEN */
	env_prefix: string | null;
}

/** credential 表:某个 provider 下的用户名/密钥对(复合主键 provider+username)。 */
export interface CredentialRow {
	provider: string;
	username: string;
	secret: string | null;
	refresh_secret: string | null;
	/** ⚠️ 单位是秒(epoch seconds),而非毫秒 */
	expires_at: number | null;
	/** 原始 JSON 凭据负载(透传) */
	raw_json: string | null;
}

/**
 * real_model 表:一个 provider 实际提供、可被路由的具体模型。
 * 列序即 v5→v6 迁移后声明的规范列序。
 */
export interface RealModelRow {
	provider: string;
	model: string;
	/** 展示名,可为 NULL */
	name: string | null;
	supports_vision: number;
	max_input_tokens: number | null;
	max_output_tokens: number | null;
	hidden: number;
	concurrency: number;
	/**
	 * 该模型**支持**的思考强度档位(上游目录给的,如 `["low","high","max"]`),
	 * JSON 数组字符串;**NULL = 上游没给 / 还没回源**。
	 *
	 * 语义(2026-10-24 用户定案 m09328):**空(NULL 或 `[]`)⇒ 不传
	 * `reasoning_effort`**;非空 ⇒ 只放行名单里的值。上游报「不支持该思考强度」
	 * 时网关丢参重试,重试成功即把本列清空(学习结果)。
	 *
	 * ⚠️ 可选:这是后加的列,老调用点(手工登记、测试夹具)不写就是 NULL
	 * (= 不拦,网关照上游的来),不必逐处补。
	 */
	supported_reasoning_efforts?: string | null;
	/**
	 * 是否允许**关闭思考**(`off`):`true`/`false`,或 `null`(上游没说)。
	 *
	 * 实测只有 workbuddy 的 `reasoning.canDisableThinking` 给这个信号;
	 * 其余目录没有 → `null`,由网关按「允许」处理(交给上游自己拒)。
	 *
	 * ⚠️ 可选:后加的列,老调用点不写就是 NULL。
	 */
	reasoning_allows_off?: boolean | null;
}

/** logical_model 表:路由层的逻辑模型名,strategy 决定成员选择策略。 */
export interface LogicalModelRow {
	name: string;
	/** 'random'(缺省,2026-10-26 起)等路由策略名 */
	strategy: string;
	/** JSON 数组字符串,顺序即优先级 */
	members: string;
	/**
	 * 人话显示名(用户 m44638,2026-11-01)。`null` / 省略 = 直接用 `name`。
	 * `name` 是调用标识(客户端请求串),不为了好看而改;显示层的事归这一列。
	 */
	display_name?: string | null;
}

/**
 * stats_daily 表:按天聚合的用量统计。
 * logical_model 为 NULL 的行表示"任何 logical_model"聚合;*_ms 列是毫秒累加值。
 */
export interface StatsDailyRow {
	/** 'YYYY-MM-DD' */
	day: string;
	/** NULL = 任意逻辑模型聚合行 */
	logical_model: string | null;
	provider: string;
	model: string;
	requests: number;
	fails: number;
	prompt_tokens: number;
	cached_tokens: number;
	completion_tokens: number;
	latency_sum_ms: number;
	ttft_sum_ms: number;
	ttft_requests: number;
}

/**
 * stats_external_daily:网关外(DSH 直连其它 provider)的按天用量。
 *
 * ⚠️ 没有 logical_model / 账号 / 延迟 —— 这些观测网关根本看不到,留空列只会诱使
 * 上层把它们和网关行混进同一个分母。
 */
export interface StatsExternalRow {
	/** 'YYYY-MM-DD' */
	day: string;
	provider: string;
	model: string;
	/** 上游调用次数(step/start + llm/retry-started),**不是**客户端请求数。 */
	calls: number;
	/** 含 cached,与 stats_daily.prompt_tokens 同口径。 */
	prompt_tokens: number;
	cached_tokens: number;
	completion_tokens: number;
	/** epoch ms */
	last_seen: number;
}

/** setting 表:键值配置,k 为主键。 */
export interface SettingRow {
	k: string;
	v: string | null;
}

/** bot_setting 表:bot 组配置专用键值表(与 setting 同形;用户 m02265/m02331 定案)。 */
export interface BotSettingRow {
	k: string;
	v: string | null;
}

/**
 * subagent_model_pending 表:休眠子代理的待切换模型(as-one 自有扩展)。
 *
 * 切换当刻写入本表,UI 立即显示目标模型;真正 `model/selection` 事件延迟到
 * 下次真实 agent/created 时 drain(见 src/subagent-model-api.ts)。重启不丢。
 */
export interface SubagentModelPendingRow {
	session_id: string;
	provider: string;
	model: string;
	/** NULL = 用 provider 默认思考档。 */
	reasoning_effort: string | null;
	/** epoch ms(不用 updated_at:D1 幽灵列回归防护禁止) */
	changed_at: number;
}

/**
 * bot_identity 表:openid → 昵称/群名本地缓存(用户 2026-12-02 23:24 定案)。
 *
 * 界面凡是出现 openid 的位置都读这张表渲染昵称;拿不到才回落
 * 「好友 8069C8」/「群 B07027」后 6 位短标识。updated_at 是本表时间真源
 * (IdentityStore 每次登记/刷新写入,不是没人写的幽灵列)。
 */
export interface BotIdentityRow {
	/** 'private' / 'group'。 */
	kind: "private" | "group";
	/** 平台 openid(不是 QQ 号——官方明确该 ID 仅机器人场景流通)。 */
	openid: string;
	/** private=username;group=群名。 */
	nickname: string | null;
	/** 头像 URL(群为 NULL)。 */
	avatar: string | null;
	/** 0/1;群为 NULL。 */
	allow_proactive_msg: number | null;
	/** ok / no_friend(40184001 无好友关系) / unknown。 */
	state: "ok" | "no_friend" | "unknown";
	/** event(入站登记) / api(面板刷新)。 */
	source: "event" | "api";
	/** epoch ms。 */
	updated_at: number;
}

/** 各表行类型的联合(用于泛型 CRUD 装配)。 */
export type AnyRow =
	| ProviderRow
	| CredentialRow
	| RealModelRow
	| LogicalModelRow
	| StatsDailyRow
	| StatsExternalRow
	| SettingRow
	| BotSettingRow
	| SubagentModelPendingRow;
