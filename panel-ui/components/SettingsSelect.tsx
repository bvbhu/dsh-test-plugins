import React from "react";
import { PopoverField } from "./PopoverField.js";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** 选中值在紧凑按钮里可只显示主名，完整 label 仍在下拉与 title 中可见。 */
  shortLabel?: string;
  description?: string;
}

/** 设置页统一下拉（2026-11-30 用户「优化下拉框」）：
 *  原生 select 保留在 DOM 中承担值/禁用/表单语义，按钮只负责打开 portal 弹层。
 *  完整 label 不会被固定宽度或原生 option 的桌面样式截断；焦点留在 combobox 按钮，
 *  通过 aria-activedescendant 表达高亮项，支持 ↑/↓/Home/End/Enter/Space/Escape。 */
export function SettingsSelect(props: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  busy?: boolean;
  label: string;
  className?: string;
  /** portal 弹层根节点附加类名（弹层挂在 body，祖先作用域够不到它）。 */
  popoverClassName?: string;
  emptyLabel?: string;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const anchorRef = React.useRef<HTMLButtonElement>(null);
  const anchorContainerRef = React.useRef<HTMLSpanElement>(null);
  const id = React.useId();
  const optionsId = `${id}-options`;
  const disabled = props.disabled === true || props.busy === true;
  const selectedIndex = props.options.findIndex((option) => option.value === props.value);
  const selected = props.options[selectedIndex];
  const display = selected === undefined
    ? props.value || props.emptyLabel || props.label
    : selected.shortLabel ?? selected.label;
  const listOptionId = (index: number): string => `${optionsId}-option-${index}`;
  const close = React.useCallback((): void => setOpen(false), []);
  const openAt = (index: number): void => {
    setActiveIndex(index);
    setOpen(true);
  };
  const commit = (option: SelectOption | undefined): void => {
    if (option === undefined || option.disabled === true || disabled) return;
    props.onChange(option.value);
    setOpen(false);
    anchorRef.current?.focus();
  };
  const moveActive = (key: string): void => {
    const count = props.options.length;
    if (count === 0) return;
    setActiveIndex((index) => {
      if (key === "Home") return 0;
      if (key === "End") return count - 1;
      if (key === "ArrowDown") return index < 0 ? 0 : (index + 1) % count;
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    });
  };

  return (
    <span ref={anchorContainerRef} className={`settings-select${props.className ? ` ${props.className}` : ""}`}>
      <select
        className="input selectInput settings-select-native"
        aria-label={props.label}
        value={props.value}
        disabled={disabled}
        onChange={(event) => props.onChange(event.target.value)}
        tabIndex={-1}
        aria-hidden="true"
      >
        {props.emptyLabel !== undefined ? <option value="">{props.emptyLabel}</option> : null}
        {props.options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <button
        ref={anchorRef}
        type="button"
        className="input selectInput settings-select-trigger"
        role="combobox"
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? optionsId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? listOptionId(activeIndex) : undefined}
        disabled={disabled}
        title={selected?.label ?? display}
        onClick={() => open ? close() : openAt(selectedIndex >= 0 ? selectedIndex : 0)}
        onKeyDown={(event) => {
          if (disabled) return;
          if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            if (!open) {
              const index = event.key === "End"
                ? props.options.length - 1
                : event.key === "Home"
                  ? 0
                  : selectedIndex >= 0 ? selectedIndex : 0;
              openAt(index);
            } else {
              moveActive(event.key);
            }
          } else if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!open) openAt(selectedIndex >= 0 ? selectedIndex : 0);
            else commit(props.options[activeIndex] ?? selected);
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            close();
          }
        }}
      >
        <span className="settings-select-value">{display}</span>
        <svg className="settings-select-caret" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <PopoverField
        open={open}
        anchorRef={anchorRef}
        anchorContainerRef={anchorContainerRef}
        labelId={optionsId}
        ariaLabel={props.label}
        onClose={close}
        className={`settings-select-popover${props.popoverClassName ? ` ${props.popoverClassName}` : ""}`}
        presentation
      >
        <div id={optionsId} role="listbox" aria-label={props.label}>
          {props.options.map((option, index) => (
            <div
              key={option.value}
              id={listOptionId(index)}
              role="option"
              aria-selected={option.value === props.value}
              aria-disabled={option.disabled === true}
              className={`settings-select-option${option.value === props.value ? " is-selected" : ""}${index === activeIndex ? " is-active" : ""}`}
              onPointerMove={() => setActiveIndex(index)}
              onClick={() => commit(option)}
            >
              <span className="settings-select-option-main">
                <span className="settings-select-option-label">{option.label}</span>
                {option.description !== undefined ? <span className="settings-select-option-desc">{option.description}</span> : null}
              </span>
              {option.value === props.value ? (
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="m3.5 8 3 3 6-6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : null}
            </div>
          ))}
        </div>
      </PopoverField>
    </span>
  );
}

export interface SuggestionOption {
  value: string;
  label: string;
}

/**
 * 候选值 → 可播放 URL 的解析（与服务端 chimeSoundOf 同口径，见 src/bot-notify-row.ts:502-514）：
 * 内置音名 → /as-one/chime/sounds/<file>；http(s) URL 直接用；~/绝对路径交给服务端
 * /as-one/chime/external 代播（expandHome 在服务端做，客户端只编码原文）；
 * none/空/其它无法识别的值 → null（不出试听按钮）。
 * ⚠️ 内置名→文件名映射与服务端 BUILTIN_SOUNDS（src/bot-notify-row.ts:71-79）同源，
 * 服务端增删内置音时需同步此处。
 */
const BUILTIN_PREVIEW_SOUNDS: Record<string, string> = {
  done: "chime-done.mp3",
  question: "chime-question.mp3",
  error: "chime-error.mp3",
  bubble: "bubble-chime.wav",
  ringtone: "turn-music-ringtone.mp3",
  "notify-turn": "sound-notify-turn.wav",
  "notify-intervention": "sound-notify-intervention.wav",
};

export function previewUrlOf(value: string): string | null {
  const raw = value.trim();
  if (raw === "") return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const builtin = BUILTIN_PREVIEW_SOUNDS[raw.toLowerCase()];
  if (builtin !== undefined) return `/as-one/chime/sounds/${builtin}`;
  // 绝对路径（含 ~ 开头与 Windows 盘符）：服务端 external 路由代播。
  if (raw.startsWith("/") || raw.startsWith("~") || /^[a-zA-Z]:[\\/]/.test(raw)) {
    return `/as-one/chime/external?path=${encodeURIComponent(raw)}`;
  }
  return null;
}

/** 可手填候选输入：取代原生 datalist。关闭态显示完整候选名，点击后进入编辑并允许任意
 *  路径；箭头/↓ 打开可搜索 portal 列表。存储始终使用 option.value（如 done），显示使用
 *  option.label（如「完成音 (opencode bip-bop)」，不会把显示文案写回配置。 */
export function SuggestionInput(props: {
  value: string;
  suggestions: SuggestionOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  busy?: boolean;
  label: string;
  placeholder?: string;
  /** portal 弹层根节点附加类名（弹层挂在 body，祖先作用域够不到它）。 */
  popoverClassName?: string;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const anchorRef = React.useRef<HTMLInputElement>(null);
  const anchorContainerRef = React.useRef<HTMLSpanElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const optionsRef = React.useRef<HTMLDivElement>(null);
  const popoverId = React.useId();
  const optionsId = `${popoverId}-options`;
  const disabled = props.disabled === true || props.busy === true;
  const close = React.useCallback((): void => setOpen(false), []);
  const [playingValue, setPlayingValue] = React.useState<string | null>(null);
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  /** 全局单 audio（模块级懒建）：多个字段弹窗共用，保证同时只允许一个在播。 */
  const previewAudioRef = React.useRef<HTMLAudioElement | null>(null);
  const stopPreview = React.useCallback((): void => {
    const audio = previewAudioRef.current;
    if (audio !== null) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    previewAudioRef.current = null;
    setPlayingValue(null);
  }, []);
  const togglePreview = React.useCallback((option: SuggestionOption): void => {
    const url = previewUrlOf(option.value);
    if (url === null) return;
    stopPreview();
    setPreviewError(null);
    const audio = new Audio(url);
    previewAudioRef.current = audio;
    setPlayingValue(option.value);
    const settle = (): void => {
      if (previewAudioRef.current === audio) previewAudioRef.current = null;
      setPlayingValue((current) => (current === option.value ? null : current));
    };
    audio.addEventListener("ended", settle);
    audio.addEventListener("error", () => {
      settle();
      setPreviewError(`无法试听: ${option.label}`);
    });
    void audio.play().catch((error: unknown) => {
      settle();
      setPreviewError(`无法试听: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, [stopPreview]);
  // 离开弹窗（Esc/遮罩/切换字段）一律停播并把 src 置空；组件卸载同样兜底。
  React.useEffect(() => {
    if (!open) stopPreview();
  }, [open, stopPreview]);
  React.useEffect(() => () => stopPreview(), [stopPreview]);
  const selectedOption = props.suggestions.find((option) => option.value === props.value);
  const selectedIndex = props.suggestions.findIndex((option) => option.value === props.value);
  const display = selectedOption?.label ?? props.value;
  const filtered = React.useMemo(() => {
    const term = query.trim().toLowerCase();
    if (term === "") return props.suggestions;
    const options = props.suggestions.filter((option) => `${option.value} ${option.label}`.toLowerCase().includes(term));
    const selected = props.suggestions[selectedIndex];
    if (selected !== undefined && !options.some((option) => option.value === selected.value)) options.push(selected);
    return options;
  }, [props.suggestions, props.value, query, selectedIndex]);
  const listOptionId = (index: number): string => `${optionsId}-option-${index}`;
  const activeOption = filtered[activeIndex];
  React.useEffect(() => {
    setActiveIndex(0);
  }, [query]);
  React.useLayoutEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  React.useEffect(() => {
    if (!open || activeIndex < 0) return;
    const container = optionsRef.current;
    const option = document.getElementById(listOptionId(activeIndex));
    if (container === null || option === null) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < container.scrollTop) container.scrollTop = top;
    else if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight;
  }, [activeIndex, open]);

  const beginEdit = (): void => {
    if (disabled) return;
    setDraft(display);
    setEditing(true);
    window.requestAnimationFrame(() => anchorRef.current?.select());
  };
  const choose = (option: SuggestionOption): void => {
    props.onChange(option.value);
    setDraft(option.label);
    setEditing(false);
    setOpen(false);
    anchorRef.current?.focus();
  };
  const moveActive = (key: string): void => {
    const count = filtered.length;
    if (count === 0) return;
    setActiveIndex((index) => {
      if (key === "Home") return 0;
      if (key === "End") return count - 1;
      if (key === "ArrowDown") return index < 0 ? 0 : (index + 1) % count;
      return index < 0 ? count - 1 : (index - 1 + count) % count;
    });
  };

  return (
    <span ref={anchorContainerRef} className={`settings-suggestion${open ? " is-open" : ""}${editing ? " is-editing" : ""}${disabled ? " is-disabled" : ""}`}>
      <input
        ref={anchorRef}
        className="input"
        role="combobox"
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? optionsId : undefined}
        aria-autocomplete="list"
        aria-readonly={false}
        placeholder={props.placeholder}
        title={display}
        value={editing ? draft : display}
        disabled={disabled}
        onClick={beginEdit}
        onFocus={() => setEditing(false)}
        onChange={(event) => {
          setDraft(event.target.value);
          props.onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === "Enter" && editing) {
            event.preventDefault();
            setEditing(false);
            setOpen(false);
          } else if (!editing && (event.key === "Enter" || event.key === "F2")) {
            event.preventDefault();
            beginEdit();
          } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            if (!open) {
              setQuery("");
              openAtSuggestion(event.key === "End" ? filtered.length - 1 : event.key === "Home" ? 0 : 0);
            } else {
              moveActive(event.key);
            }
          } else if (event.key === "Escape" && open) {
            event.preventDefault();
            close();
          }
        }}
      />
      <span className="settings-suggestion-value" aria-hidden="true">{display}</span>
      <button
        type="button"
        className="settings-suggestion-trigger settings-suggestion-chevron"
        aria-label={open ? "收起候选列表" : "浏览候选列表"}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        tabIndex={-1}
        onClick={() => {
          if (open) close();
          else {
            setQuery("");
            setActiveIndex(0);
            setOpen(true);
          }
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <PopoverField
        open={open}
        anchorRef={anchorRef}
        anchorContainerRef={anchorContainerRef}
        labelId={optionsId}
        ariaLabel={props.label}
        onClose={close}
        className={`settings-suggestion-popover${props.popoverClassName ? ` ${props.popoverClassName}` : ""}`}
        minWidth={340}        maxHeight={360}
        presentation
      >
        <div className="target-popover-search">
          <input
            ref={searchRef}
            className="input settings-suggestion-search"
            role="combobox"
            aria-label={`搜索${props.label}`}
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={optionsId}
            aria-activedescendant={activeOption === undefined ? undefined : listOptionId(activeIndex)}
            placeholder="搜索名称 / 内容 / 路径"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                moveActive(event.key);
              } else if (event.key === "Enter" && activeOption !== undefined) {
                event.preventDefault();
                choose(activeOption);
              }
            }}
          />
          <span className="target-popover-count">{filtered.length} 项</span>
        </div>
        <div ref={optionsRef} id={optionsId} className="settings-picker-options" role="listbox" aria-label={props.label}>
          {filtered.map((option, index) => (
            <div
              key={option.value}
              id={listOptionId(index)}
              role="option"
              aria-selected={option.value === props.value}
              className={`settings-select-option settings-suggestion-option${index === activeIndex ? " is-active" : ""}${option.value === props.value ? " is-selected" : ""}`}
              onPointerMove={() => setActiveIndex(index)}
              onClick={() => choose(option)}
            >
              <span className="settings-select-option-main">
                <span className="settings-select-option-label">{option.label}</span>
                {option.label !== option.value ? <span className="settings-select-option-desc">{option.value}</span> : null}
              </span>
              {option.value === props.value ? <span className="settings-suggestion-current">当前</span> : null}
              {previewUrlOf(option.value) === null ? null : (
                <button
                  type="button"
                  className={`settings-suggestion-preview${playingValue === option.value ? " is-playing" : ""}`}
                  aria-label={`试听 ${option.label}`}
                  aria-pressed={playingValue === option.value}
                  title={playingValue === option.value ? "停止试听" : "试听"}
                  onClick={(event) => {
                    event.stopPropagation();
                    togglePreview(option);
                  }}
                  onKeyDown={(event) => {
                    // Space 触发试听且不冒泡（preventDefault 后不会触发原生 click，避免双触发与滚动）。
                    if (event.key === " ") {
                      event.preventDefault();
                      event.stopPropagation();
                      togglePreview(option);
                    }
                  }}
                >
                  {playingValue === option.value ? "⏸" : "▶"}
                </button>
              )}
            </div>
          ))}
        </div>
        {filtered.length === 0 ? <div className="picker-status">没有匹配项；关闭弹层后点击输入框即可输入或粘贴任意路径。</div> : null}
        <div className="picker-status">↑↓ 选择 · Enter 填入 · Esc 关闭；点击字段可编辑任意路径</div>
        {previewError === null ? null : <div className="picker-status is-error">{previewError}</div>}
      </PopoverField>
    </span>
  );

  function openAtSuggestion(index: number): void {
    setActiveIndex(index);
    setOpen(true);
  }
}

/** 输入型候选选择器共用的「可手填文本 + 浏览」外观；键盘焦点留在真实 input 上。 */
export function PickerButton(props: {
  open: boolean;
  loading?: boolean;
  disabled?: boolean;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="rowBtn settings-picker-trigger"
      aria-label={props.open ? "收起候选列表" : "浏览候选列表"}
      aria-haspopup="listbox"
      aria-expanded={props.open}
      disabled={props.disabled}
      tabIndex={-1}
      onClick={props.onClick}
    >
      {props.loading === true ? <span className="settings-picker-spinner" aria-hidden="true" /> : null}
      {props.loading === true ? "读取中" : props.open ? "收起" : "浏览"}
    </button>
  );
}
