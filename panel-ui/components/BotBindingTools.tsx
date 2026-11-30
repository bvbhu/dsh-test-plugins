/**
 * Bot 绑定行的扩展控件（task-15）：
 * - 绑定级人设 / 模式说明选择器（四态：继承默认 / 不注入 / 库文件 / 自定义路径）+ 上传入口；
 * - 文件库管理（persona / audio / prompt，导入、重命名、删除）；
 * - SL / Yunzai 迁移说明卡（默认扫描 / --execute 手动执行，纯命令展示）；
 * - 一键新建 DSH 会话（createAndBindBotSession 原子返回真实 ID 与当前 route 绑定结果）。
 *
 * 全部走 rendererApi（panel/overview.ts 实现）；不绕过面板数据层。
 */
import React from "react";
import { PopoverField } from "./PopoverField.js";
import { SettingsSelect, SuggestionInput } from "./SettingsSelect.js";
import { rendererApi } from "../api";
import type {
  BotFileEntry,
  BotFileKind,
  BotMigrationKind,
  BotSessionMode,
  BotBindingView,
} from "../api";

/* ── 人设 / 模式说明四态选择器 ─────────────────────────────────────────── */

type PickState = "inherit" | "none" | "builtin" | "file" | "custom";
const MODE_PROMPT_KEYS = ["mode:chat", "mode:group-assistant", "mode:personal-assistant"] as const;

function stateOf(value: string | undefined, files: BotFileEntry[], kind: BotFileKind): PickState {
  if (value === undefined) return "inherit";
  if (value === "") return "none";
  if (kind === "prompt" && MODE_PROMPT_KEYS.includes(value as typeof MODE_PROMPT_KEYS[number])) return "builtin";
  if (files.some((file) => file.name === value)) return "file";
  return "custom";
}

export function BotFileStatePicker(props: {
  kind: BotFileKind;
  label: string;
  value: string | undefined;
  files: BotFileEntry[];
  busy?: boolean;
  onUploadFile: (file: File) => Promise<{ ok: boolean; message?: string }>;
  onChange: (value: string | undefined) => void;
}): React.JSX.Element {
  const [state, setState] = React.useState<PickState>(() => stateOf(props.value, props.files, props.kind));
  const [filePick, setFilePick] = React.useState<string>(
    props.value !== undefined && props.value !== ""
      ? props.value
      : "",
  );
  const [customPath, setCustomPath] = React.useState<string>(props.value ?? "");
  const [uploading, setUploading] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  // 外部值变化（库文件刷新/绑定重载）时同步派生状态，避免选择器停在旧值。
  React.useEffect(() => {
    setState(stateOf(props.value, props.files, props.kind));
    setFilePick(
      props.value !== undefined && props.value !== "" && !MODE_PROMPT_KEYS.includes(props.value as typeof MODE_PROMPT_KEYS[number])
        ? props.value
        : "",
    );
    setCustomPath(props.value ?? "");
  }, [props.value, props.files, props.kind]);

  function commit(next: PickState): void {
    setState(next);
    if (next === "inherit") props.onChange(undefined);
    else if (next === "none") props.onChange("");
    else if (next === "builtin") {
      const current = props.value;
      props.onChange(
        current !== undefined && MODE_PROMPT_KEYS.includes(current as typeof MODE_PROMPT_KEYS[number])
          ? current
          : MODE_PROMPT_KEYS[0],
      );
    }
    else if (next === "file") {
      // 库文件态必须已选具体文件；空选择不提交 undefined，避免“显示库文件却保存继承”。
      if (filePick !== "") props.onChange(filePick);
    } else if (customPath.trim() !== "") props.onChange(customPath.trim());
  }

  async function handleUpload(file: File): Promise<void> {
    setUploading(true);
    try {
      const reader = new FileReader();
      const base64 = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const r = await rendererApi.importBotFile(props.kind, file.name, base64);
      if (!r.ok) throw new Error(r.message || "导入失败");
      // 上传成功后自动选中新文件；库列表由调用方刷新，避免重复导入同一文件。
      props.onChange(file.name);
      const imported = await props.onUploadFile(file);
      if (!imported.ok) alert(`${props.label}文件已导入，但刷新文件库失败：${imported.message ?? "请稍后重试"}`);
      setFilePick(file.name);
      setState("file");
    } catch (e) {
      alert(`${props.label}文件导入失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="bot-file-picker">
      <SettingsSelect
        label={`${props.label}状态`}
        value={state}
        busy={props.busy || uploading}
        options={[
          { value: "inherit", label: "继承默认", description: props.kind === "persona" ? "用全局人设" : "用内置模式说明" },
          { value: "none", label: "不注入", description: "本绑定显式留空" },
          ...(props.kind === "prompt"
            ? [{ value: "builtin" as PickState, label: "内置模式", description: "使用稳定 mode:* 键" }]
            : []),
          { value: "file", label: "库文件", description: "从 ~/.as-one 文件库选择" },
          { value: "custom", label: "自定义路径", description: "库内相对名或绝对路径" },
        ]}
        onChange={(next) => commit(next as PickState)}
      />
      {state === "builtin" ? (
        <div className="bot-file-picker-file">
          <SettingsSelect
            label="内置模式"
            value={props.value ?? MODE_PROMPT_KEYS[0]}
            busy={props.busy || uploading}
            options={MODE_PROMPT_KEYS.map((key) => ({
              value: key,
              label: key === "mode:chat" ? "内置：聊天" : key === "mode:group-assistant" ? "内置：助理" : "内置：超级助理",
              description: key,
            }))}
            onChange={(key) => props.onChange(key)}
          />
        </div>
      ) : null}
      {state === "file" ? (
        <div className="bot-file-picker-file">
          <SettingsSelect
            label="选择文件"
            value={filePick}
            busy={props.busy || uploading}
            options={props.files.map((file) => ({ value: file.name, label: file.name }))}
            onChange={(name) => {
              setFilePick(name);
              props.onChange(name);
            }}
          />
          {filePick === "" ? <span className="picker-status">请选择具体文件；未选择前不会保存</span> : null}
        </div>
      ) : null}
      {state === "custom" ? (
        <input
          className="input"
          value={customPath}
          disabled={props.busy || uploading}
          placeholder="文件名或绝对路径"
          onChange={(e) => {
            const next = e.target.value;
            setCustomPath(next);
            // 空自定义路径不提交：避免输入清空瞬间被父级回写为“不注入/继承”。
            if (next.trim() !== "") props.onChange(next.trim());
          }}
        />
      ) : null}
      {props.kind === "prompt" ? (
        <div className="hint">内置模式以稳定键 mode:chat / mode:group-assistant / mode:personal-assistant 保存，不会存长正文。</div>
      ) : null}
      <input
        ref={inputRef}
        type="file"
        className="visually-hidden"
        accept={props.kind === "audio" ? ".mp3,.wav,.ogg,.m4a,.flac" : ".md,.markdown,.txt"}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleUpload(file);
          e.target.value = "";
        }}
      />
      <button type="button" className="rowBtn" disabled={props.busy || uploading} onClick={() => inputRef.current?.click()}>
        {uploading ? "导入中…" : "上传"}
      </button>
    </div>
  );
}

/* ── 文件库管理卡 ─────────────────────────────────────────────────────── */

export function BotFileLibraryCard(props: {
  files: Record<BotFileKind, BotFileEntry[]>;
  busy?: boolean;
  onRefresh: (kind: BotFileKind) => void;
  onUpload: (kind: BotFileKind, file: File) => void;
  onRename: (kind: BotFileKind, oldName: string, newName: string) => void;
  onDelete: (kind: BotFileKind, name: string) => void;
  message: string;
}): React.JSX.Element {
  const [tab, setTab] = React.useState<BotFileKind>("persona");
  const [renameFor, setRenameFor] = React.useState<{ kind: BotFileKind; name: string } | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const uploadRef = React.useRef<HTMLInputElement>(null);
  const list = props.files[tab];

  function startRename(kind: BotFileKind, name: string): void {
    setRenameFor({ kind, name });
    setRenameValue(name);
  }

  function confirmRename(): void {
    if (renameFor === null) return;
    const next = renameValue.trim();
    if (next && next !== renameFor.name) props.onRename(renameFor.kind, renameFor.name, next);
    setRenameFor(null);
    setRenameValue("");
  }

  return (
    <section className="card setting-card" id="bot-file-library">
      <div className="card-head">
        <h2>人设 / 提示词文件库</h2>
        <span className="card-count-pill">{list.length} 个文件</span>
      </div>
      <p className="setting-card-intro">
        库目录：<code>~/.as-one/personas</code> · <code>~/.as-one/audio</code> · <code>~/.as-one/prompts</code>。
        人设/模式说明在绑定行里选「库文件」即可引用；绑定里存的是库内相对名，重命名会同步更新引用。
      </p>
      <div className="kv-grid">
        <span className="k">类型</span>
        <span className="v">
          <SettingsSelect
            label="文件类型"
            value={tab}
            busy={props.busy}
            options={[
              { value: "persona", label: "人设", description: ".md / .txt" },
              { value: "audio", label: "提示音", description: ".mp3 / .wav / .ogg / .m4a / .flac" },
              { value: "prompt", label: "模式说明", description: ".md / .txt" },
            ]}
            onChange={(next) => setTab(next as BotFileKind)}
          />
        </span>
      </div>
      <input
        ref={uploadRef}
        type="file"
        className="visually-hidden"
        accept={tab === "audio" ? ".mp3,.wav,.ogg,.m4a,.flac" : ".md,.markdown,.txt"}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) props.onUpload(tab, file);
          e.target.value = "";
        }}
      />
      <div className="bot-file-library-toolbar">
        <button type="button" className="primaryButton" disabled={props.busy} onClick={() => uploadRef.current?.click()}>
          上传{tab === "audio" ? "音频" : "文件"}
        </button>
        <span className="hint">同名不覆盖；请先重命名或换名。</span>
      </div>
      <div className="bot-file-library-list">
        {list.length === 0 ? <div className="hint">此类型暂无文件。</div> : null}
        {list.map((file) => (
          <div className="bot-file-row" key={file.name}>
            <div className="bot-file-name" title={file.name}>
              <span className="bot-file-title">{file.name}</span>
              <span className="bot-file-meta">{formatBytes(file.sizeBytes)} · {new Date(file.mtimeMs).toLocaleString()}</span>
            </div>
            <div className="bot-file-actions">
              <button type="button" className="rowBtn" disabled={props.busy} onClick={() => startRename(tab, file.name)}>
                重命名
              </button>
              <button type="button" className="rowBtn danger" disabled={props.busy} onClick={() => props.onDelete(tab, file.name)}>
                删除
              </button>
            </div>
          </div>
        ))}
      </div>
      {renameFor !== null ? (
        <div className="bot-file-rename">
          <span className="k">重命名</span>
          <span className="v">
            <input
              className="input"
              autoFocus
              value={renameValue}
              disabled={props.busy}
              placeholder={renameFor.name}
              title={renameValue || renameFor.name}
              onChange={(e) => setRenameValue(e.target.value)}
            />
            <button type="button" className="primaryButton" disabled={props.busy || renameValue.trim() === ""} onClick={confirmRename}>
              确认
            </button>
            <button type="button" className="secondaryButton" disabled={props.busy} onClick={() => setRenameFor(null)}>
              取消
            </button>
          </span>
        </div>
      ) : null}
      {props.message ? <div className="ui-err" title={props.message}>{props.message}</div> : null}
    </section>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/* ── SL / Yunzai 整目录迁移卡 ─────────────────────────────────────────── */

export function BotMigrationCard(): React.JSX.Element {
  const commandFor = (kind: BotMigrationKind, execute: boolean): string =>
    `node scripts/migrate-bot-runtimes.mjs --kind ${kind} --source "D:\\path\\to\\${kind === "yunzai" ? "Yunzai\\app" : "SnowLuma"}"${execute ? " --execute" : ""}`;

  return (
    <section className="card setting-card" id="bot-dir-migration">
      <div className="card-head">
        <h2>SL / Yunzai 迁移脚本</h2>
      </div>
      <p className="setting-card-intro">
        迁移由仓库脚本 <code>scripts/migrate-bot-runtimes.mjs</code> 完成，请在 DSH 运行环境中手动执行。
        默认只扫描；显式加 <code>--execute</code> 才复制。目标为 <code>~/.as-one/runtimes/{`{snowluma|yunzai}`}/</code>，
        逐文件大小 + SHA256 校验通过后才更新配置；任何复制/校验失败都不更新配置。
      </p>
      <div className="hint">
        执行前必须正常停止 DSH、SnowLuma、Yunzai 与 Redis，并确认端口 63716、63717、2536、6379 全部释放。
        脚本发现相关进程或任一端口占用会拒绝执行，不会 stop/kill，也不会自动启动或重启。
      </div>
      <div className="hint">
        Yunzai 源目录应指向含 <code>app.js</code> 的 <code>app</code>；目标为 <code>~/.as-one/runtimes/yunzai/app</code>，
        同级 <code>redis</code>、<code>login</code>、顶层启动/登录脚本会一并复制。硬链接会展开为独立文件，相对符号链接递归复制、越界链接报错；
        <code>node_modules</code> 等目录默认也会复制；如需排除，请显式加 <code>--exclude-dir</code> / <code>--exclude-file</code>。
      </div>
      {(["yunzai", "snowluma"] as BotMigrationKind[]).map((kind) => (
        <div className="bot-migration-block" key={kind}>
          <div className="k">{kind === "yunzai" ? "Yunzai" : "SnowLuma"} 默认扫描</div>
          <pre className="bot-migration-command"><code>{commandFor(kind, false)}</code></pre>
          <div className="k">停止相关服务并确认端口释放后，显式执行</div>
          <pre className="bot-migration-command"><code>{commandFor(kind, true)}</code></pre>
        </div>
      ))}
      <div className="hint">页面不提供复制执行入口；请从上述命令开始，先看扫描结果，再决定是否加 --execute。</div>
    </section>
  );
}

/* ── 一键新建会话表单 ─────────────────────────────────────────────────── */

export function SessionCreateButton(props: {
  mode: BotSessionMode;
  binding: BotBindingView;
  busy?: boolean;
  onCreated: (result: { sessionId: string; bindSaved: boolean; error?: string }) => Promise<{ ok: boolean; message?: string }>;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const anchorRef = React.useRef<HTMLButtonElement>(null);
  const [title, setTitle] = React.useState("");
  const [kind, setKind] = React.useState<"workspace" | "cwd">(props.mode === "group-assistant" ? "workspace" : "cwd");
  const [path, setPath] = React.useState("");
  const [workspaces, setWorkspaces] = React.useState<Array<{ id: string; name: string; path: string }>>([]);
  const [loadingWorkspaces, setLoadingWorkspaces] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [error, setError] = React.useState("");
  const titleRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    setKind(props.mode === "group-assistant" ? "workspace" : "cwd");
  }, [props.mode]);

  async function loadWorkspaces(): Promise<void> {
    if (workspaces.length > 0 || loadingWorkspaces) return;
    setLoadingWorkspaces(true);
    try {
      setWorkspaces(await rendererApi.listBotWorkspaces());
    } catch (e) {
      setError(`读取工作区列表失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoadingWorkspaces(false);
    }
  }

  React.useEffect(() => {
    if (open) void loadWorkspaces();
  }, [open]);

  async function create(): Promise<void> {
    const cleanPath = path.trim();
    if (cleanPath === "") {
      setError("请填写会话目录");
      return;
    }
    setCreating(true);
    setError("");
    try {
      const workspaceEntry = kind === "workspace" ? workspaces.find((entry) => entry.path === cleanPath) : undefined;
      const result = await rendererApi.createAndBindBotSession({
        title: title.trim() || undefined,
        mode: props.mode,
        location: { kind, path: cleanPath, ...(workspaceEntry ? { workspaceId: workspaceEntry.id } : {}) },
        binding: props.binding,
        route: props.binding.route,
      });
      if (!result.ok || result.sessionId === undefined) {
        setError(result.error || "创建失败");
        return;
      }
      // 真实 ID 必须交给调用方记录；bindSaved=false 由调用方只重试绑定，不重复创建会话。
      const outcome = await props.onCreated({ sessionId: result.sessionId, bindSaved: result.bindSaved === true, error: result.error });
      if (!outcome.ok) {
        setError(outcome.message || result.error || `会话 ${result.sessionId} 已创建，但绑定保存失败；请在绑定卡点「重试绑定」`);
        return;
      }
      setOpen(false);
      setTitle("");
      setPath("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="rowBtn session-create-trigger"
        disabled={props.busy || creating}
        onClick={() => setOpen((v) => !v)}
        title="新建 DSH 会话"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {creating ? "创建中…" : "新建"}
      </button>
      <PopoverField
        open={open}
        anchorRef={anchorRef}
        labelId="session-create-options"
        ariaLabel="新建会话"
        role="dialog"
        closeOnTab={false}
        initialFocusRef={titleRef}
        onClose={() => setOpen(false)}
        minWidth={360}
        maxHeight={420}
      >
        <div className="settings-picker-options">
          <label className="picker-field">
            <span>标题（可选）</span>
            <input ref={titleRef} className="input" value={title} disabled={creating} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="picker-field">
            <span>目录类型</span>
            {props.mode === "group-assistant" ? (
              <>
                <input type="hidden" value="workspace" readOnly />
                <div className="hint">助理模式固定使用真实 DSH 工作区，不能选择普通 cwd。</div>
              </>
            ) : (
              <SettingsSelect
                label="目录类型"
                value={kind}
                busy={creating}
                options={[
                  { value: "workspace", label: "DSH 工作区", description: "使用真实工作区目录" },
                  { value: "cwd", label: "普通目录", description: "聊天 / 超级助理可任选" },
                ]}
                onChange={(next) => setKind(next as "workspace" | "cwd")}
              />
            )}
          </label>
          <label className="picker-field">
            <span>{kind === "workspace" ? "工作区目录" : "会话目录"}</span>
            <SuggestionInput
              value={path}
              suggestions={workspaces.map((entry) => ({ value: entry.path, label: `${entry.name}（${entry.id}）` }))}
              onChange={(next) => {
                setPath(next);
                setError("");
              }}
              disabled={creating}
              busy={loadingWorkspaces}
              label="会话目录"
              placeholder={props.mode === "group-assistant" ? "从工作区选择" : "已有目录绝对路径或 ~/…"}
            />
            {loadingWorkspaces ? <span className="picker-status">工作区加载中…</span> : null}
          </label>
          {error ? <div className="picker-status is-error">{error}</div> : null}
          <button
            type="button"
            className="primaryButton"
            disabled={creating || path.trim() === "" || (props.mode === "group-assistant" && !workspaces.some((entry) => entry.path === path.trim()))}
            onClick={() => void create()}
          >
            创建并绑定
          </button>
          {props.mode === "group-assistant" && path.trim() !== "" && !workspaces.some((entry) => entry.path === path.trim()) ? (
            <div className="picker-status is-error">该路径不在真实 DSH 工作区列表中，请从候选项选择。</div>
          ) : null}
        </div>
      </PopoverField>
    </>
  );
}
