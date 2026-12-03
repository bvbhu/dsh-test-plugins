/**
 * plugins.row.config 行配置页(用户 m02265/m02331 定案)。
 *
 * DSH 插件页给每个组件行一个 **Configure** 入口(README 契约:
 * `ctx.slots.register({ name: 'plugins.row.config', key: '<包名>#<行 id>' }, ({ t, view }) => …)`),
 * 点开是这一行自己的配置页。本插件为 external-port 与 bot 组两行注册,
 * 入口常驻不可关 —— 侧栏面板隐藏时,设置仍从插件页可达。
 *
 * 内容与 As One 设置页同源(同一张 setting / bot_setting 表,同一套校验),
 * 只是渲染在插件页的行详情里。保存后:
 * - gateway.port:对外网关端口,**重载插件后生效**(启动时 listen);
 * - bot.*:bot 行每次 apply 读表,保存即生效。
 */

import React, { useEffect, useState } from "react";
import {
  fetchBotSettings,
  fetchPanelSettings,
  saveBotSettings,
  savePanelSettings,
  type PanelBotSettingsRead,
  type PanelSettingsRead,
} from "./api.js";

/** 槽位注入的翻译函数(locale ns 由注册时的 locale 字段绑定)。 */
type T = (key: string) => string;

type RowProps = { t: T; view: "page" | "summary" };

interface EditingState {
  values: Record<string, string>;
  saving: boolean;
  error: string | null;
}

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "6px 10px",
  fontSize: "13px",
  background: "var(--dsw-alias-bg-primary, #fff)",
  color: "var(--dsw-alias-text-primary, inherit)",
  border: "1px solid var(--dsw-alias-border-l2, #ccc)",
  borderRadius: "6px",
};

/** 行配置页通用骨架:字段渲染 + 保存。 */
function RowConfigForm({
  t,
  fields,
  load,
  save,
  applyHint,
}: {
  t: T;
  fields: Array<{ key: string; label: string; kind: "text" | "int" | "bool" | "textarea" }>;
  load: () => Promise<{ values: Record<string, string> }>;
  save: (values: Record<string, string>) => Promise<unknown>;
  applyHint?: string;
}): React.JSX.Element {
  const [state, setState] = useState<EditingState>({ values: {}, saving: false, error: null });

  useEffect(() => {
    let alive = true;
    void load()
      .then((read) => {
        if (alive) setState({ values: { ...read.values }, saving: false, error: null });
      })
      .catch(() => {
        if (alive) setState({ values: {}, saving: false, error: t("rowConfig.loadFailed") });
      });
    return () => {
      alive = false;
    };
  }, [load, t]);

  function setField(key: string, value: string): void {
    setState((s) => ({ ...s, values: { ...s.values, [key]: value } }));
  }

  async function onSave(): Promise<void> {
    setState((s) => ({ ...s, saving: true, error: null }));
    try {
      await save(state.values);
      setState((s) => ({ ...s, saving: false, error: null }));
    } catch (err) {
      setState((s) => ({
        ...s,
        saving: false,
        error: err instanceof Error ? err.message : t("rowConfig.saveFailed"),
      }));
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px", maxWidth: "460px" }}>
      {state.error !== null && (
        <div style={{ color: "var(--dsw-alias-state-failed, #d33)", fontSize: "12px" }}>
          {state.error}
        </div>
      )}
      {fields.map((f) => (
        <label key={f.key} style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "13px" }}>
          {f.label}
          {f.kind === "bool" ? (
            <input
              type="checkbox"
              checked={state.values[f.key] === "1"}
              onChange={(e) => setField(f.key, e.target.checked ? "1" : "0")}
            />
          ) : f.kind === "textarea" ? (
            <textarea
              rows={7}
              style={{ ...inputStyle, resize: "vertical", fontFamily: "monospace", lineHeight: 1.5 }}
              value={state.values[f.key] ?? ""}
              onChange={(e) => setField(f.key, e.target.value)}
            />
          ) : (
            <input
              type={f.kind === "int" ? "number" : "text"}
              value={state.values[f.key] ?? ""}
              onChange={(e) => setField(f.key, e.target.value)}
            />
          )}
        </label>
      ))}
      {applyHint !== undefined && (
        <div style={{ fontSize: "12px", color: "var(--dsw-alias-text-tertiary, #888)" }}>{applyHint}</div>
      )}
      <button
        type="button"
        disabled={state.saving}
        onClick={() => void onSave()}
        style={{
          alignSelf: "flex-start",
          padding: "6px 16px",
          fontSize: "13px",
          borderRadius: "6px",
          border: "1px solid var(--dsw-alias-border-l2, #ccc)",
          background: "var(--dsw-alias-bg-primary, #fff)",
          cursor: state.saving ? "wait" : "pointer",
        }}
      >
        {state.saving ? t("rowConfig.saving") : t("rowConfig.save")}
      </button>
    </div>
  );
}

/** external-port 行:对外网关端口(setting 表 gateway.port)。 */
export function ExternalPortRowConfig({ t, view }: RowProps): React.JSX.Element {
  if (view === "summary") return <>{t("rowConfig.externalPort")}</>;
  return (
    <RowConfigForm
      t={t}
      load={fetchPanelSettings}
      save={(v) => savePanelSettings({ "gateway.port": v["gateway.port"] ?? "" })}
      fields={[{ key: "gateway.port", label: t("rowConfig.gatewayPort"), kind: "int" }]}
      applyHint={t("rowConfig.gatewayPortHint")}
    />
  );
}

/** subagent 行:子代理模型映射 + 默认/兜底模型（主设置表 setting，lead m10639 定位：
 *  三个键登记在 SETTING_FIELDS，早期误走 fetchBotSettings/saveBotSettings 写进
 *  bot_setting，后端 runtime.getSetting 读不到，配置无效；改主设置通道，与
 *  ExternalPortRowConfig 同款）。 */
export function SubagentRowConfig({ t, view }: RowProps): React.JSX.Element {
  if (view === "summary") return <>{t("rowConfig.subagent")}</>;
  const load = (): Promise<PanelSettingsRead> => fetchPanelSettings();
  return (
    <RowConfigForm
      t={t}
      load={load}
      save={(v) => savePanelSettings({
        "subagent.model_map": v["subagent.model_map"] ?? "",
        "subagent.default_model": v["subagent.default_model"] ?? "",
        "subagent.fallback_model": v["subagent.fallback_model"] ?? "",
      })}
      fields={[
        { key: "subagent.model_map", label: t("rowConfig.modelMap"), kind: "textarea" },
        { key: "subagent.default_model", label: t("rowConfig.defaultModel"), kind: "text" },
        { key: "subagent.fallback_model", label: t("rowConfig.fallbackModel"), kind: "text" },
      ]}
      applyHint={t("rowConfig.modelMapHint")}
    />
  );
}

/** bot-mhy 行:云崽签到配置(bot_setting 表)。 */
export function BotMhyRowConfig({ t, view }: RowProps): React.JSX.Element {
  if (view === "summary") return <>{t("rowConfig.botMhy")}</>;
  const load = (): Promise<PanelBotSettingsRead> => fetchBotSettings();
  return (
    <RowConfigForm
      t={t}
      load={load}
      save={saveBotSettings}
      fields={[
        { key: "bot.mhy.yunzai.autoStart", label: t("rowConfig.yunzaiAutoStart"), kind: "bool" },
        { key: "bot.mhy.yunzai.port", label: t("rowConfig.yunzaiPort"), kind: "int" },
        { key: "bot.mhy.yunzai.dir", label: t("rowConfig.yunzaiDir"), kind: "text" },
        { key: "bot.mhy.yunzai.heartbeatMs", label: t("rowConfig.yunzaiHeartbeat"), kind: "int" },
        { key: "bot.mhy.signin.enabled", label: t("rowConfig.signinEnabled"), kind: "bool" },
        { key: "bot.mhy.signin.time", label: t("rowConfig.signinTime"), kind: "text" },
        { key: "bot.mhy.signin.ownerQQ", label: t("rowConfig.signinOwnerQQ"), kind: "text" },
      ]}
    />
  );
}
