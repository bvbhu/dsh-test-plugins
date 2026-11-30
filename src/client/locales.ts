/**
 * client 半 —— 面板 locale 字典(locale service 注册用)。
 * 侧栏行 label 走 locale;页面正文沿用 Electron 版中文文案,
 * 故字典主要含导航键 + plugins.row.config 行配置页键(用户 m02265/m02331
 * 定案:插件页行配置入口常驻,文案也走字典)。
 */

export const LOCALE_NS = "asOne";

export type AsOneKey =
	| "nav"
	| "rowConfig.externalPort"
	| "rowConfig.botMhy"
	| "rowConfig.gatewayPort"
	| "rowConfig.gatewayPortHint"
	| "rowConfig.yunzaiAutoStart"
	| "rowConfig.yunzaiPort"
	| "rowConfig.yunzaiDir"
	| "rowConfig.yunzaiHeartbeat"
	| "rowConfig.signinEnabled"
	| "rowConfig.signinTime"
	| "rowConfig.signinOwnerQQ"
	| "rowConfig.loadFailed"
	| "rowConfig.saveFailed"
	| "rowConfig.saving"
	| "rowConfig.save";

export const zh: Record<AsOneKey, string> = {
	nav: "As One · 合一",
	"rowConfig.externalPort": "对外网关端口",
	"rowConfig.botMhy": "云崽签到",
	"rowConfig.gatewayPort": "网关端口(1-65535)",
	"rowConfig.gatewayPortHint": "保存后需重载插件(或重启)才生效 —— 端口在启动时监听。",
	"rowConfig.yunzaiAutoStart": "自动启动云崽",
	"rowConfig.yunzaiPort": "云崽端口",
	"rowConfig.yunzaiDir": "云崽目录",
	"rowConfig.yunzaiHeartbeat": "云崽心跳间隔(ms)",
	"rowConfig.signinEnabled": "启用每日签到",
	"rowConfig.signinTime": "签到时间(如 08:30)",
	"rowConfig.signinOwnerQQ": "通知接收 QQ",
	"rowConfig.loadFailed": "读取配置失败",
	"rowConfig.saveFailed": "保存失败",
	"rowConfig.saving": "保存中…",
	"rowConfig.save": "保存",
};

export const en: Record<AsOneKey, string> = {
	nav: "As One · Unity",
	"rowConfig.externalPort": "External gateway port",
	"rowConfig.botMhy": "Yunzai sign-in",
	"rowConfig.gatewayPort": "Gateway port (1-65535)",
	"rowConfig.gatewayPortHint":
		"Takes effect after reloading the plugin (or restart) — the port listens at startup.",
	"rowConfig.yunzaiAutoStart": "Auto-start Yunzai",
	"rowConfig.yunzaiPort": "Yunzai port",
	"rowConfig.yunzaiDir": "Yunzai directory",
	"rowConfig.yunzaiHeartbeat": "Yunzai heartbeat interval (ms)",
	"rowConfig.signinEnabled": "Enable daily sign-in",
	"rowConfig.signinTime": "Sign-in time (e.g. 08:30)",
	"rowConfig.signinOwnerQQ": "Notification recipient QQ",
	"rowConfig.loadFailed": "Failed to load settings",
	"rowConfig.saveFailed": "Save failed",
	"rowConfig.saving": "Saving…",
	"rowConfig.save": "Save",
};
