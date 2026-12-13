/**
 * 插件渠道的「接入账号」区 —— **通用**组件（2026-12-13 L1）。
 *
 * ⚠️ 为什么必须通用：插件渠道的 provider id 是运行期才知道的（magpie plugin 协议
 * 的 provider 由插件自己声明），写死某个工作名（workrally…）的专用页等于把
 * 「接大量渠道」这条路线堵死 —— 每加一个插件就要改一次前端。
 *
 * 流程（全部走已有的插件登录域，前端不碰插件实现）：
 *   ① 进页面调 `pluginMethods(provider)` → 拿登录方式元数据；
 *   ② 每种方式一行；点「接入」→ `pluginLogin(provider, methodIndex, inputs)`；
 *   ③ 会话状态由后端给（success / awaiting_code / polling / failed）：
 *      - awaiting_code → 显示授权链接 + code 输入框 → `pluginLoginCallback`；
 *      - success → 显示已接入的用户名 → 刷新账号列表；
 *      - failed → 显示插件给的失败原因；
 *      随时可「取消」→ `pluginLoginCancel`。
 *
 * 组件不猜状态、不编文案：判定逻辑都在 `plugin-login-view.ts`（纯函数，可单测）。
 *
 * ⚠️ 样式纪律：只用**既有**类名（.chan-card / .chan-head / .rows / .rowCard /
 * .input / .chipSelect / .btn / .pill …），不引入新类 —— 本任务的写入范围不含
 * panel-ui/styles.css，加新类会让样式改动落在范围外。
 */
import React from "react";
import { rendererApi } from "../api";
import type { PluginAuthMethod, PluginLoginSession } from "../api";
import {
  pluginLoginInputs,
  pluginMethodLabel,
  pluginSessionUi,
} from "./plugin-login-view";

export interface PluginAccountAccessProps {
  /** 插件 provider id（如 "workrally"）。 */
  providerId: string;
  /** 接入成功后回调（父组件据此重读账号列表）。 */
  onChanged?: () => void;
}

export default function PluginAccountAccess({
  providerId,
  onChanged,
}: PluginAccountAccessProps): React.JSX.Element {
  const [methods, setMethods] = React.useState<PluginAuthMethod[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState("");
  /** 正在填表的方式下标；null = 没在填表。 */
  const [formIndex, setFormIndex] = React.useState<number | null>(null);
  /** 表单值（key = prompt.key）。 */
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [session, setSession] = React.useState<PluginLoginSession | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  /** oauth+code 流程里用户粘回来的 code。 */
  const [code, setCode] = React.useState("");

  const loadMethods = React.useCallback(async () => {
    setLoading(true);
    try {
      const r = await rendererApi.pluginMethods(providerId);
      if (r.ok) {
        setMethods(r.methods ?? []);
        setLoadError("");
      } else {
        setMethods([]);
        setLoadError(r.error ?? "读不到插件的登录方式");
      }
    } catch (e) {
      setMethods([]);
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [providerId]);

  React.useEffect(() => {
    void loadMethods();
  }, [loadMethods]);

  /** 发起登录。 */
  const begin = React.useCallback(
    async (method: PluginAuthMethod) => {
      setBusy(true);
      setError("");
      try {
        const r = await rendererApi.pluginLogin(
          providerId,
          method.index,
          pluginLoginInputs(method, values),
        );
        if (!r.ok) {
          setError(r.error ?? "发起登录失败");
          return;
        }
        setSession(r.session ?? null);
        setCode("");
        // 一次就成功（api 型登录常见）→ 直接刷新账号列表。
        if (r.session?.state === "success") onChanged?.();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [providerId, values, onChanged],
  );

  /** 提交授权码（oauth+code 流程）。 */
  const submitCode = React.useCallback(async () => {
    if (!session) return;
    setBusy(true);
    setError("");
    try {
      const r = await rendererApi.pluginLoginCallback(session.sessionId, code);
      if (!r.ok) {
        setError(r.error ?? "提交授权码失败");
        return;
      }
      setSession(r.session ?? null);
      if (r.session?.state === "success") onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [session, code, onChanged]);

  /** 取消登录会话。 */
  const cancel = React.useCallback(async () => {
    if (!session) return;
    setBusy(true);
    try {
      await rendererApi.pluginLoginCancel(session.sessionId);
    } catch {
      /* 取消失败不打扰：会话本来就作废了 */
    } finally {
      setSession(null);
      setFormIndex(null);
      setValues({});
      setCode("");
      setBusy(false);
    }
  }, [session]);

  const ui = pluginSessionUi(session, error || loadError || null);
  const formMethod = methods.find((m) => m.index === formIndex);

  return (
    <article className="chan-card">
      <header className="chan-head">
        <h3>接入账号</h3>
      </header>
      {loading ? (
        <p className="chan-empty">读取登录方式…</p>
      ) : methods.length === 0 ? (
        <p className="chan-empty">{loadError || "该插件没有可用的登录方式"}</p>
      ) : (
        <>
          <ul className="rows">
            {methods.map((m) => (
              <li key={m.index} className="rowCard">
                <div className="rowHead">
                  <span className="rowName">{pluginMethodLabel(m)}</span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => {
                      if (formIndex === m.index) {
                        setFormIndex(null);
                        setValues({});
                        return;
                      }
                      setFormIndex(m.index);
                      setValues({});
                      setSession(null);
                      setError("");
                    }}
                  >
                    {formIndex === m.index ? "收起" : "接入"}
                  </button>
                </div>
                {formIndex === m.index ? (
                  <LoginForm
                    method={m}
                    values={values}
                    busy={busy}
                    onChange={(key, v) => setValues((prev) => ({ ...prev, [key]: v }))}
                    onSubmit={() => void begin(m)}
                  />
                ) : null}
              </li>
            ))}
          </ul>

          {session ? (
            <div className="rowCard" style={{ marginTop: 10 }}>
              <div className="rowHead">
                <span className="rowName">{ui.title}</span>
              </div>
              {ui.detail ? <p className="chan-hint">{ui.detail}</p> : null}
              {ui.hasUrl && session.url ? (
                <p className="chan-hint">
                  <a href={session.url} target="_blank" rel="noreferrer">
                    打开授权页面
                  </a>
                </p>
              ) : null}
              {ui.needCode ? (
                <label className="rowHead">
                  <span className="chipLabel">授权码</span>
                  <input
                    className="input"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="授权完成后把码粘回来"
                  />
                </label>
              ) : null}
              <div className="rowHead">
                {ui.canCallback ? (
                  <button
                    type="button"
                    className="btn btn-sm primary"
                    disabled={busy}
                    onClick={() => void submitCode()}
                  >
                    {busy ? "提交中…" : "已完成授权"}
                  </button>
                ) : null}
                {ui.canCancel ? (
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void cancel()}>
                    取消
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}

/** 登录表单（按 method.prompts 逐项渲染）。 */
function LoginForm({
  method,
  values,
  busy,
  onChange,
  onSubmit,
}: {
  method: PluginAuthMethod;
  values: Record<string, string>;
  busy: boolean;
  onChange: (key: string, value: string) => void;
  onSubmit: () => void;
}): React.JSX.Element {
  return (
    <>
      {method.prompts.length > 0 ? (
        method.prompts.map((p) => (
          <label key={p.key} className="rowHead">
            <span className="chipLabel">{p.message}</span>
            {p.type === "select" ? (
              <select
                className="chipSelect"
                value={values[p.key] ?? ""}
                onChange={(e) => onChange(p.key, e.target.value)}
              >
                <option value="">— 请选择 —</option>
                {(p.options ?? []).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="input"
                type={p.type === "password" ? "password" : "text"}
                value={values[p.key] ?? ""}
                placeholder={p.placeholder ?? method.placeholder ?? ""}
                onChange={(e) => onChange(p.key, e.target.value)}
              />
            )}
          </label>
        ))
      ) : (
        <p className="chan-hint">该方式不需要填写信息，直接登录。</p>
      )}
      <div className="rowHead">
        <button type="button" className="btn btn-sm primary" disabled={busy} onClick={onSubmit}>
          {busy ? "登录中…" : "确认登录"}
        </button>
      </div>
    </>
  );
}

export { PluginAccountAccess };
