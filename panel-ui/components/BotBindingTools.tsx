/**
 * Bot 文件库管理（人设卡 / 提示音 两栏展示：导入、重命名、删除）。
 *
 * 历史：这里曾有绑定级人设/模式说明四态选择器与一键新建 DSH 会话按钮；会话绑定改为
 * 只读展示 + 每行「解除绑定」后（用户 2026-12-01 批 2 / 追加需求 m06908）两者都成了
 * 无人引用的死代码，已删除。
 * 一键建会话的后端契约仍在 panel/overview.ts（rendererApi 上），
 * 只是设置页不再有入口。
 *
 * 全部走 rendererApi（panel/overview.ts 实现）；不绕过面板数据层。
 */
import React from "react";
import type { BotFileEntry, BotFileKind } from "../api";

/* ── 文件库管理卡 ────────────────────────────────────────────────────── */

/** 两类文件库的展示元数据（用户 2026-12-01 批 2 定案：人设卡 / 提示音 两栏并排，
 *  不再用「类型」下拉切换）。`prompt` 类仍在 botFiles 契约里，只是不展示。 */
const BOT_FILE_GROUPS: ReadonlyArray<{
  kind: "persona" | "audio";
  title: string;
  accept: string;
  uploadLabel: string;
}> = [
  { kind: "persona", title: "人设卡", accept: ".md,.markdown,.txt", uploadLabel: "上传人设" },
  { kind: "audio", title: "提示音", accept: ".mp3,.wav,.ogg,.m4a,.flac", uploadLabel: "上传音频" },
];

export function BotFileLibraryCard(props: {
  files: Record<BotFileKind, BotFileEntry[]>;
  busy?: boolean;
  onRefresh: (kind: BotFileKind) => void;
  onUpload: (kind: BotFileKind, file: File) => void;
  onRename: (kind: BotFileKind, oldName: string, newName: string) => void;
  onDelete: (kind: BotFileKind, name: string) => void;
  message: string;
}): React.JSX.Element {
  const [renameFor, setRenameFor] = React.useState<{ kind: BotFileKind; name: string } | null>(null);
  const [renameValue, setRenameValue] = React.useState("");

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
        {/* 用户 2026-12-01 批 2（EditHere round-003 页 5）：标题不再叫「文件库」，
            右上角的文件计数 pill 一并去掉；两类文件改为左右两栏同时展示。 */}
        <h2>人设卡 / 提示音</h2>
      </div>
      <p className="setting-card-intro">
        库目录：<code>~/.as-one/personas</code> · <code>~/.as-one/audio</code>。
        人设在模式卡/机器人账号卡里选「库文件」引用；库里存的是相对名，重命名会同步更新引用。
      </p>
      <div className="bot-file-groups">
        {BOT_FILE_GROUPS.map((group) => (
          <BotFileGroupColumn
            key={group.kind}
            group={group}
            files={props.files[group.kind]}
            busy={props.busy}
            onUpload={props.onUpload}
            onStartRename={startRename}
            onDelete={props.onDelete}
          />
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

/** 单栏（人设卡 / 提示音）：标题 + 文件数 → 上传按钮 → 文件列表。
 *  用户 2026-12-01 批 2 定案「其余内容全部移除」：上传说明灰字不再渲染。 */
function BotFileGroupColumn(props: {
  group: (typeof BOT_FILE_GROUPS)[number];
  files: BotFileEntry[];
  busy?: boolean;
  onUpload: (kind: BotFileKind, file: File) => void;
  onStartRename: (kind: BotFileKind, name: string) => void;
  onDelete: (kind: BotFileKind, name: string) => void;
}): React.JSX.Element {
  const uploadRef = React.useRef<HTMLInputElement>(null);
  return (
    <div className="bot-file-group" data-kind={props.group.kind}>
      <div className="bot-file-group-head">
        <h3>{props.group.title}</h3>
        <span className="bot-file-group-count">{props.files.length} 个</span>
      </div>
      <input
        ref={uploadRef}
        type="file"
        className="visually-hidden"
        accept={props.group.accept}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) props.onUpload(props.group.kind, file);
          e.target.value = "";
        }}
      />
      <div className="bot-file-library-toolbar">
        <button type="button" className="primaryButton" disabled={props.busy} onClick={() => uploadRef.current?.click()}>
          {props.group.uploadLabel}
        </button>
      </div>
      <div className="bot-file-library-list">
        {props.files.length === 0 ? <div className="hint">暂无文件。</div> : null}
        {props.files.map((file) => (
          <div className="bot-file-row" key={file.name}>
            <div className="bot-file-name" title={file.name}>
              <span className="bot-file-title">{file.name}</span>
              <span className="bot-file-meta">{formatBytes(file.sizeBytes)} · {new Date(file.mtimeMs).toLocaleString()}</span>
            </div>
            <div className="bot-file-actions">
              <button
                type="button"
                className="rowBtn"
                disabled={props.busy}
                onClick={() => props.onStartRename(props.group.kind, file.name)}
              >
                重命名
              </button>
              <button
                type="button"
                className="rowBtn danger"
                disabled={props.busy}
                onClick={() => props.onDelete(props.group.kind, file.name)}
              >
                删除
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}


