import React from "react";
import { createPortal } from "react-dom";

/** 下拉定位结果：靠近视口边缘时自动换边并限制高度，避免卡片裁切或超出屏幕。 */
interface PopoverPosition {
  side: "top" | "bottom";
  left: number;
  width: number;
  maxHeight: number;
  top: number;
}

function reposition(
  anchor: HTMLElement,
  panel: HTMLElement,
  gap: number,
  viewportPadding: number,
  minWidth: number,
  maxHeight: number,
): PopoverPosition | null {
  const rect = anchor.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const width = Math.min(
    Math.max(rect.width, minWidth),
    Math.max(viewportPadding * 2, viewportWidth - viewportPadding * 2),
  );
  const left = Math.max(viewportPadding, Math.min(rect.left, viewportWidth - width - viewportPadding));
  const availableBelow = Math.max(0, viewportHeight - rect.bottom - gap - viewportPadding);
  const availableAbove = Math.max(0, rect.top - gap - viewportPadding);
  // 常态向下；下方明显不够、上方更宽裕时翻到上方。
  const side: "top" | "bottom" = availableAbove > 160 && availableAbove > availableBelow + 48 ? "top" : "bottom";
  const height = Math.max(120, Math.min(maxHeight, side === "bottom" ? availableBelow : availableAbove) - 8);
  if (height <= 8) return null;
  const top = side === "bottom" ? rect.bottom + gap : rect.top - gap - Math.min(height, panel.scrollHeight || height);
  return { side, left, width, maxHeight: height, top };
}

/** 设置控件共用的视口弹层：portal 挂在 body，祖先 overflow/transform 不再截断长选项。
 *  Escape/Tab/点外关闭；滚动、缩放和内容尺寸变化时重新定位。 */
export function PopoverField(props: {
  open: boolean;
  /** React 19 起 useRef<T>() 返回 RefObject<T | null>（可空），故类型放宽为可空。 */
  anchorRef: React.RefObject<HTMLElement | null>;
  /** 输入框与浏览按钮组成的完整热区；否则点自己的箭头会先被当作外点关闭，再被 click 重开。 */
  anchorContainerRef?: React.RefObject<HTMLElement | null>;
  labelId: string;
  labelledBy?: string;
  ariaLabel?: string;
  onClose: () => void;
  className?: string;
  presentation?: boolean;
  /** 弹层语义：默认 listbox；表单弹层传 dialog，避免把表单误标为选项列表。 */
  role?: "listbox" | "dialog";
  /** true（默认）时 Tab 关闭弹层；表单弹层传 false，让 Tab 在字段间移动。 */
  closeOnTab?: boolean;
  /** 打开后聚焦的标题/首个字段；表单弹层用于保证键盘可达。 */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  minWidth?: number;
  maxHeight?: number;
  children: React.ReactNode;
}): React.JSX.Element | null {
  const panelRef = React.useRef<HTMLDivElement>(null);
  const [position, setPosition] = React.useState<PopoverPosition | null>(null);
  const {
    anchorRef,
    anchorContainerRef,
    className,
    labelId,
    labelledBy,
    ariaLabel,
    role = "listbox",
    closeOnTab = true,
    initialFocusRef,
    minWidth = 260,
    maxHeight = 320,
    onClose,
    open,
  } = props;

  React.useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    let disposed = false;
    const update = (): void => {
      if (disposed) return;
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (anchor === null || panel === null) return;
      const next = reposition(anchor, panel, 6, 12, minWidth, maxHeight);
      if (next === null) {
        onClose();
        return;
      }
      setPosition(next);
    };
    update();
    const panel = panelRef.current;
    if (panel === null) return;
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    if (anchorRef.current !== null) observer.observe(anchorRef.current);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorRef, maxHeight, minWidth, onClose, open]);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        anchorRef.current?.focus();
      } else if (event.key === "Tab" && closeOnTab) {
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) === true || anchorRef.current?.contains(target) === true || anchorContainerRef?.current?.contains(target) === true) return;
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [anchorContainerRef, anchorRef, onClose, open]);

  React.useEffect(() => {
    if (!open || initialFocusRef?.current === undefined) return;
    // 表单弹层聚焦标题，保证打开后键盘从首个可编辑字段开始；普通下拉仍聚焦触发按钮。
    initialFocusRef.current?.focus();
  }, [initialFocusRef, open]);

  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={panelRef}
      id={props.presentation === true ? undefined : labelId}
      className={`settings-popover${className ? ` ${className}` : ""}`}
      data-side={position?.side ?? "bottom"}
      role={props.presentation === true ? "presentation" : role}
      aria-label={props.presentation === true ? undefined : ariaLabel}
      aria-labelledby={props.presentation === true || ariaLabel !== undefined || role === "dialog" ? undefined : labelledBy ?? labelId}
      style={
        position === null
          ? { left: -10000, top: -10000, width: minWidth, maxHeight: 0 }
          : {
              left: position.left,
              top: position.top,
              width: position.width,
              maxHeight: position.maxHeight,
            }
      }
    >
      {props.children}
    </div>,
    document.body,
  );
}
