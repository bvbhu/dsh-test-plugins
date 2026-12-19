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

  /**
   * 登录成功 → 强制刷一次额度，再通知父页重读（2026-12-19）。
   *
   * 为什么前端也要做：宿主侧「失效缓存 + 强制重探」是异步 fire-and-forget，
   * 父页若在登录成功的同一刻重读，仍可能读到旧快照（探测还没回来）。这里
   * await 完 syncChannelQuota(force=true) 再回调，页面才**立即**反映新额度。
   * 额度刷新失败不推翻登录成功（登录本身已落库）—— 静默忽略，父页照旧重读。
   */
  const refreshQuotaThenNotify = React.useCallback(async () => {
    try {
      await rendererApi.syncChannelQuota(providerId, true);
    } catch {
      /* 额度刷不到不打扰：登录已成功，父页重读照旧 */
    }
    onChanged?.();
  }, [providerId, onChanged]);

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
        // 一次就成功（api 型登录常见）→ 刷额度后刷新账号列表。
        if (r.session?.state === "success") void refreshQuotaThenNotify();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [providerId, values, onChanged, refreshQuotaThenNotify],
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
      if (r.session?.state === "success") void refreshQuotaThenNotify();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [session, code, onChanged, refreshQuotaThenNotify]);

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

  // ── 会话状态轮询（2026-12-15 修「扫码登录卡在『进行中…』」）──────────────
  // oauth+auto 的 callback 在宿主后台跑；面板拿到 polling 视图后**必须**定时
  // 查 `pluginLoginStatus`，否则用户完成授权后界面不会动（只能手动刷页面），
  // 失败原因也永远看不到。间隔 2s：对宿主只是读内存 Map，零上游请求。
  React.useEffect(() => {
    const sessionId = session?.sessionId;
    const state = session?.state;
    if (!sessionId || state !== "polling") return;
    let stop = false;
    let failures = 0;
    const timer = setInterval(() => {
      void (async () => {
        if (stop) return;
        try {
          const r = await rendererApi.pluginLoginStatus(sessionId);
          if (stop) return;
          failures = 0;
          if (r.session && r.session.state !== "polling") {
            setSession(r.session);
            if (r.session.state === "success") void refreshQuotaThenNotify();
            return;
          }
          // ok:false 且没有会话（被取消 / 终态过期被清扫）→ 停止轮询并显示原因，
          // 不能永远转圈。
          if (!r.session && !r.ok) {
            stop = true;
            setError(r.error ?? "登录会话已结束");
          }
        } catch (e) {
          failures += 1;
          // 连续 3 次（≈6s）连不上才报错停止：偶发抖动不该把正在进行的登录打断。
          if (failures >= 3) {
            stop = true;
            setError(e instanceof Error ? e.message : String(e));
          }
        }
      })();
    }, 2000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [session?.sessionId, session?.state, onChanged, refreshQuotaThenNotify]);

  // ── 自动打开授权页（2026-12-15）──────────────────────────────────────────
  // DSH 主窗口的 `setWindowOpenHandler` 把 http(s) 的 window.open 转给
  // `shell.openExternal`（系统浏览器）并拒绝应用内弹窗 —— 所以这里 window.open
  // 就是「自动弹出授权页」。`session.opened === true` 表示插件已自己开过，
  // 面板不重复开（magpie 契约）；链接仍保留在下方供用户手动再点一次。
  const openedSessionId = React.useRef<string | null>(null);
  React.useEffect(() => {
    const s = session;
    if (!s || !s.url || s.opened === true) return;
    if (s.state !== "polling" && s.state !== "awaiting_code") return;
    if (openedSessionId.current === s.sessionId) return;
    openedSessionId.current = s.sessionId;
    try {
      // 只认 http(s)：插件给的 URL 不该把别的协议交给系统（file: 等）。
      const target = new URL(s.url);
      if (target.protocol === "http:" || target.protocol === "https:") {
        window.open(s.url, "_blank", "noopener,noreferrer");
      }
    } catch {
      /* URL 解析不了就不自动开，下方手动链接仍可点 */
    }
  }, [session]);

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
                  {ui.urlHint ? <strong>{ui.urlHint} </strong> : null}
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
