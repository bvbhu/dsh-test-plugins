/**
 * 多值输入控件(chip 形态) —— 2026-12-17 EditHere 批注:
 * 「使用输入框或优化下拉框，这里是多个值不是单个值」(`retry.codes`)。
 *
 * ## 存储形状不变
 * 对外仍输出**逗号拼接的字符串**(`retry.codes` 的既有格式,引擎
 * `core/scheduler/backoff.ts` 的 `splitCodes` 按逗号切开、trim、忽略空项)。
 * 本控件只改变**编辑体验**:逗号分隔值 → 可删除的小标签 + 一个输入框。
 *
 * ## 交互
 * - 回车 / 逗号 / 中文顿号 / 空格 → 提交当前输入为新标签(重复值忽略);
 * - 空输入时 `Backspace` → 删最后一个标签;
 * - 标签的 × → 删该标签;
 * - 候选弹层用与 `SuggestionInput` 同款的 portal(PopoverField)——
 *   **不用原生 datalist**(设置页哨兵:原生下拉长选项会被截断,2026-11-30 定案)。
 *
 * ## 为什么纯逻辑单独抽出来
 * 解析/序列化的边界(混排分隔符、去重、空项)最容易漂移,抽成纯函数由
 * `test/multi-value-input.test.ts` 直接锁死,不必渲染 React。
 */
import React from "react";
import { PopoverField } from "./PopoverField.js";

/** 分隔符:英文逗号 / 中文逗号 / 中文顿号 / 空白(用户可能从文档里粘一堆混排)。 */
const SEPARATOR_RE = /[,，、\s]+/;

/**
 * 逗号串 → 值数组(trim、去重保序、忽略空项)。
 *
 * 与引擎 `splitCodes` 同口径(它以逗号切 + trim + Set),这里多认中文逗号/
 * 顿号/空白 —— 引擎那边收到的是本控件序列化后的纯英文逗号串,不受影响。
 */
export function parseCodes(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of String(text ?? "").split(SEPARATOR_RE)) {
    const v = part.trim();
    if (v === "" || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/** 值数组 → 存储串(英文逗号,顺序保持)。 */
export function serializeCodes(values: readonly string[]): string {
  return values.join(",");
}

/** 输入里追加一个值(去重、忽略空项),返回新数组。 */
export function addCode(values: readonly string[], raw: string): string[] {
  const v = String(raw ?? "").trim();
  if (v === "" || values.includes(v)) return [...values];
  return [...values, v];
}

/** 删除下标处的值,返回新数组。 */
export function removeCode(values: readonly string[], index: number): string[] {
  return values.filter((_v, i) => i !== index);
}

/**
 * 多值输入框。
 *
 * props 刻意与 `SuggestionInput` 对齐(label / value / onChange / suggestions /
 * busy / disabled),调用方(`field()`)可以只按 `many` 分支换组件。
 */
export function MultiValueInput(props: {
  /** 存储值:逗号拼接串。 */
  value: string;
  /** 候选值(错误族 / 状态码)。 */
  suggestions: Array<{ value: string; label: string }>;
  /** 输出:仍是逗号拼接串(存储格式不变)。 */
  onChange: (value: string) => void;
  disabled?: boolean;
  busy?: boolean;
  label: string;
  placeholder?: string;
}): React.JSX.Element {
  const disabled = props.disabled === true || props.busy === true;
  const values = React.useMemo(() => parseCodes(props.value), [props.value]);
  const [draft, setDraft] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const boxRef = React.useRef<HTMLSpanElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const optionsRef = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const optionsId = `${id}-options`;

  const commit = (raw: string): void => {
    const next = addCode(values, raw);
    setDraft("");
    setQuery("");
    setOpen(false);
    if (next.length !== values.length) {
      props.onChange(serializeCodes(next));
      // 值变了 → 让父级重渲染后输入框仍聚焦(连续录入)。
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const remove = (index: number): void => {
    if (disabled) return;
    props.onChange(serializeCodes(removeCode(values, index)));
  };

  const filtered = React.useMemo(() => {
    const term = query.trim().toLowerCase();
    return props.suggestions.filter(
      (s) =>
        !values.includes(s.value) &&
        (term === "" || `${s.value} ${s.label}`.toLowerCase().includes(term)),
    );
  }, [props.suggestions, values, query]);

  React.useEffect(() => {
    if (!open || activeIndex < 0) return;
    const container = optionsRef.current;
    const option = document.getElementById(`${optionsId}-option-${activeIndex}`);
    if (container === null || option === null) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < container.scrollTop) container.scrollTop = top;
    else if (bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = bottom - container.clientHeight;
    }
  }, [activeIndex, open, optionsId]);

  const close = React.useCallback((): void => setOpen(false), []);

  return (
    <span
      ref={boxRef}
      className={`mv-input${open ? " is-open" : ""}${disabled ? " is-disabled" : ""}`}
      onClick={() => inputRef.current?.focus()}
    >
      {values.map((v, i) => (
        <span key={v} className="mv-chip" title={v}>
          <span className="mv-chip-text">{v}</span>
          <button
            type="button"
            className="mv-chip-del"
            aria-label={`删除 ${v}`}
            disabled={disabled}
            // 点 × 不把焦点交给外层(否则 onClick 又抢回输入框,删完还弹候选)。
            onClick={(ev) => {
              ev.stopPropagation();
              remove(i);
            }}
          >
            ×
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        className="mv-field"
        role="combobox"
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? optionsId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${optionsId}-option-${activeIndex}` : undefined}
        aria-autocomplete="list"
        placeholder={values.length === 0 ? (props.placeholder ?? "输入后回车") : ""}
        value={draft}
        disabled={disabled}
        onChange={(ev) => {
          const text = ev.target.value;
          // 粘一段带逗号的值 ⇒ 直接拆成多个标签,别让用户逐个回车。
          if (SEPARATOR_RE.test(text)) {
            const parts = parseCodes(text);
            let next = values;
            for (const p of parts) next = addCode(next, p);
            setDraft("");
            setQuery("");
            setOpen(false);
            if (next.length !== values.length) props.onChange(serializeCodes(next));
            return;
          }
          setDraft(text);
          setQuery(text);
          setOpen(true);
          setActiveIndex(0);
        }}
        onFocus={() => {
          if (!disabled) {
            setQuery("");
            setOpen(true);
            setActiveIndex(0);
          }
        }}
        onKeyDown={(ev) => {
          if (disabled) return;
          if (ev.key === "Enter") {
            ev.preventDefault();
            // 有高亮候选 ⇒ 选它;否则提交自由输入。
            const active = filtered[activeIndex];
            if (open && active !== undefined) commit(active.value);
            else commit(draft);
          } else if (ev.key === "," || ev.key === "，" || ev.key === "、") {
            ev.preventDefault();
            commit(draft);
          } else if (ev.key === "Backspace" && draft === "") {
            // 空输入 Backspace ⇒ 删最后一个(与大多数 chip 输入框一致)。
            if (values.length > 0) remove(values.length - 1);
          } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
            ev.preventDefault();
            if (!open) {
              setOpen(true);
              setActiveIndex(0);
              return;
            }
            const count = filtered.length;
            if (count === 0) return;
            setActiveIndex((i) =>
              ev.key === "ArrowDown" ? (i + 1) % count : (i - 1 + count) % count,
            );
          } else if (ev.key === "Escape" && open) {
            ev.preventDefault();
            close();
          }
        }}
      />
      <PopoverField
        open={open && filtered.length > 0}
        anchorRef={inputRef}
        anchorContainerRef={boxRef}
        labelId={optionsId}
        ariaLabel={props.label}
        onClose={close}
        className="settings-suggestion-popover mv-popover"
        minWidth={340}
        maxHeight={360}
        presentation
      >
        <div ref={optionsRef} id={optionsId} className="settings-picker-options" role="listbox" aria-label={props.label}>
          {filtered.map((option, index) => (
            <div
              key={option.value}
              id={`${optionsId}-option-${index}`}
              role="option"
              aria-selected={false}
              className={`settings-select-option${index === activeIndex ? " is-active" : ""}`}
              onPointerMove={() => setActiveIndex(index)}
              // mousedown 抢在 blur 之前提交,输入框不失焦。
              onMouseDown={(ev) => {
                ev.preventDefault();
                commit(option.value);
              }}
            >
              <span className="settings-select-option-main">
                <span className="settings-select-option-label">{option.label}</span>
              </span>
            </div>
          ))}
        </div>
      </PopoverField>
    </span>
  );
}
