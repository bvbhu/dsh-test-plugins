/**
 * 渠道子组件设置页 —— 六个渠道行(Trae / WorkBuddy / SenseNova / MiniMax /
 * Qoder / CodeArts)各自总开关(`channel.enabled.<provider>`)的**独立**设置页。
 *
 * 为什么独立成页(2026-11-29 用户定案):子组件的配置项不属于网关核心的调度 /
 * 策略 / 界面那套设置语义,混在网关设置页里会让两个关注点互相干扰;独立页
 * 只读写 setting 表的 `channel.enabled.<provider>` 键(值 "1"/"0",默认启用),
 * 不碰渠道行任何逻辑(镜像写入在 src/channel-row-factory.ts,本页只读这一键)。
 *
 * 挂载与回退:
 * - 默认挂在网关设置页上(SettingsPage 页首入口卡 → 本页,「← 返回设置」回退);
 * - 网关核心未启用(面板路由未挂载、rendererApi 不可用)时,本页无从渲染,
 *   开关由 DSH 组件设置页管理 —— 六个渠道行各自导出的 Config
 *   (`enabled: z.boolean().default(true).volatile()`)在 DSH 设置页上就是
 *   各自的开关,行为一致(见 src/channel-row-factory.ts 头注释)。
 *
 * 数据契约:rendererApi.getSettings()/saveSettings()(与网关设置页同一套
 * 草稿/diff/保存栏模式,字段契约见 panel/constants.ts 的 SETTING_FIELDS)。
 */
import React from "react";
import { rendererApi } from "../api";
import type { SettingSpec, SettingsRead } from "../api";

/** 渠道子组件的 provider 列表(与 src/channel-*-row.ts 一一对应)。 */
const CHANNEL_PROVIDERS = ["trae", "workbuddy", "sensenova", "minimax", "qoder", "codearts"] as const;

/** 错误文案提取(与 SettingsPage 的 errText 同款)。 */
function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

export interface ChannelSettingsPageProps {
  /** 返回网关设置页(挂载点回退)。 */
  onBack: () => void;
}

export default function ChannelSettingsPage({ onBack }: ChannelSettingsPageProps): React.JSX.Element {
  const [data, setData] = React.useState<SettingsRead | null>(null);
  const [draft, setDraft] = React.useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [err, setErr] = React.useState("");

  /* ── 数据加载 ── */

  async function load(): Promise<void> {
    setBusy(true);
    setErr("");
    try {
      const r = await rendererApi.getSettings();
      // 草稿直接取 sections 当前值(值都是字符串,浅拷贝即可)。
      const s: Record<string, Record<string, string>> = {};
      for (const [section, values] of Object.entries(r.sections)) s[section] = { ...values };
      setData(r);
      setDraft(s);
    } catch (e) {
      setErr(`读取失败:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  React.useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── 草稿 / 保存 ── */

  /** 只提交与初始值不同的字段,避免无谓写盘(与 SettingsPage 的 changedPayload 同款)。 */
  function changedPayload(): Record<string, Record<string, string>> {
    const out: Record<string, Record<string, string>> = {};
    if (!data) return out;
    for (const key of CHANNEL_PROVIDERS) {
      const specKey = `channel.enabled.${key}`;
      const section = "channel";
      const cur = draft[section]?.[specKey];
      const orig = data.sections[section]?.[specKey];
      if (cur !== undefined && cur !== orig) (out[section] ??= {})[specKey] = cur;
    }
    return out;
  }

  function totalChanged(): number {
    if (!data) return 0;
    let n = 0;
    for (const key of CHANNEL_PROVIDERS) {
      const specKey = `channel.enabled.${key}`;
      if (draft.channel?.[specKey] !== data.sections.channel?.[specKey]) n += 1;
    }
    return n;
  }

  async function save(): Promise<void> {
    const payload = changedPayload();
    if (Object.keys(payload).length === 0) return;
    setBusy(true);
    setMsg("");
    try {
      const r = await rendererApi.saveSettings(payload);
      setMsg(r.message ?? "已保存");
      await load();
    } catch (e) {
      setMsg(`保存失败:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  function discard(): void {
    if (!data) return;
    const s: Record<string, Record<string, string>> = {};
    for (const [section, values] of Object.entries(data.sections)) s[section] = { ...values };
    setDraft(s);
    setMsg("");
  }

  /* ── 渲染 ── */

  // 六个开关的 spec(label 来自 SETTING_FIELDS;缺 spec 时退化用 provider 名)。
  const specs: SettingSpec[] = (data?.specs ?? []).filter((s) => s.key.startsWith("channel.enabled."));

  return (
    <div className="settings-page">
      <button type="button" className="hint back-link" onClick={onBack}>
        ← 返回设置
      </button>
      <h1 className="page-title">渠道子组件设置</h1>
      {busy ? <p className="hint">加载中…</p> : null}
      {err ? <p className="ov-err">{err}</p> : null}

      {data ? (
        <>
          <section className="card setting-card">
            <div className="card-head">
              <h2>渠道子组件</h2>
            </div>
            <div className="kv-grid">
              {CHANNEL_PROVIDERS.map((provider) => {
                const spec = specs.find((s) => s.key === `channel.enabled.${provider}`);
                const label = spec?.label ?? provider;
                const value = draft.channel?.[`channel.enabled.${provider}`] ?? "";
                const on = value === "true" || value === "1";
                return (
                  <React.Fragment key={provider}>
                    <span className="k">{label}</span>
                    <span className="v">
                      <label className="setting-check">
                        <input
                          type="checkbox"
                          className="checkInput"
                          checked={on}
                          disabled={busy}
                          onChange={(ev) =>
                            setDraft((d) => ({
                              ...d,
                              channel: {
                                ...(d.channel ?? {}),
                                [`channel.enabled.${provider}`]: ev.target.checked ? "true" : "false",
                              },
                            }))
                          }
                        />
                        {on ? "已启用" : "已关闭"}
                      </label>
                    </span>
                  </React.Fragment>
                );
              })}
            </div>
            <p className="hint">
              网关核心未启用时本页不可达,开关在 DSH 设置页的各渠道子组件(enabled)里管理。
            </p>
          </section>

          {/* 底部保存栏:与网关设置页同款(.setting-savebar)。 */}
          <div className="setting-savebar">
            <span className="setting-savebar-count">
              {totalChanged() > 0 ? (
                <>
                  <span className="setting-savebar-dot" />
                  {totalChanged()} 项未保存
                </>
              ) : (
                "没有未保存的改动"
              )}
            </span>
            {msg ? <span className="setting-savebar-msg">{msg}</span> : null}
            <span className="setting-savebar-btns">
              <button type="button" className="secondaryButton" disabled={busy} onClick={discard}>
                放弃改动
              </button>
              <button
                type="button"
                className="primaryButton"
                disabled={busy || totalChanged() === 0}
                onClick={() => void save()}
              >
                保存设置
              </button>
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}
