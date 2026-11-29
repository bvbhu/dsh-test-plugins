// Scope the shared panel stylesheet (@as-one/panel-ui/src/styles.css) so it can
// be inlined into the DSH client bundle without leaking into the host shell.
//
// Rules:
//   - every selector gets the `.asone-panel` ancestor prefix
//   - `:root` becomes `.asone-panel` (CSS variables live on the panel root)
//   - `html` / `body` / `#root` parts are rewritten to `.asone-panel`
//   - `@keyframes` bodies are left untouched
//   - portal 弹层（PopoverField createPortal 到 document.body，脱离 .asone-panel 祖先）：
//     白名单类保持全局，不加前缀（lead 契约：只对明确 portal 类白名单放开，不整体放开）
//   - `:root` 变量块额外追加一份全局副本：portal 在面板外，取不到面板作用域的
//     --surface/--border/--text/--shadow/--accent-soft 等变量（lead m02239 定案）
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** Resolve postcss from the workspace .pnpm store (it is a vite transitive dep). */
function loadPostcss() {
  const candidates = [
    "../node_modules/postcss/lib/postcss.js",
    "../../../node_modules/.pnpm/postcss@8.5.30/node_modules/postcss/lib/postcss.js",
    "../../node_modules/.pnpm/postcss@8.5.30/node_modules/postcss/lib/postcss.js",
    "../../../node_modules/postcss/lib/postcss.js",
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {}
  }
  throw new Error("postcss not found — run pnpm install at the workspace root first");
}

const postcss = loadPostcss();

/**
 * portal 弹层类白名单（PopoverField.tsx 把弹层 portal 到 document.body，脱离
 * .asone-panel 祖先；凡首复合选择器命中白名单的规则必须保持全局，否则弹层
 * computed position=static、内容不可见）。
 * 白名单只收「弹层本体 + 弹层内容」类，不整体放开：面板内普通类仍照旧加前缀。
 */
const PORTAL_SELECTOR_TOKENS = new Set([
  // 弹层本体与变体（settings-popover 是 portal 根节点）
  ".settings-popover",
  ".settings-picker-popover",
  ".settings-select-popover",
  ".settings-suggestion-popover",
  ".settings-session-popover",
  // 弹层内容与结构
  ".settings-picker-options",
  ".settings-select-option",
  ".settings-select-option-main",
  ".settings-select-option-label",
  ".settings-select-option-desc",
  ".settings-target-option",
  ".target-kind-icon",
  ".settings-session-silent",
  ".settings-session-id",
  ".settings-suggestion-current",
  ".settings-suggestion-option",
  ".settings-suggestion-search",
  ".picker-status",
  ".target-popover-search",
  ".target-popover-count",
  ".target-popover-help",
  ".settings-picker-spinner",
  ".session-picker-toolbar",
  ".session-workspace-filter",
]);

/** 首复合选择器是否命中 portal 白名单（复合选择器如 .settings-select-option.is-selected）。 */
function isPortalSelector(selector) {
  const compound = selector.trim().split(/\s*[>+~]\s*|\s+/)[0];
  if (compound === "") return false;
  return [...PORTAL_SELECTOR_TOKENS].some(
    (token) =>
      compound === token ||
      compound.startsWith(token + ".") ||
      compound.startsWith(token + "[") ||
      compound.startsWith(token + ":"),
  );
}

function scopeSelector(selector, scope) {
  const s = selector.trim();
  if (s === "") return null;
  if (s === ":root") return scope;
  const head = /^(html|body|#root)\b/.exec(s);
  if (head !== null) {
    const rest = s.slice(head[0].length).trim();
    return rest === "" ? scope : `${scope} ${rest}`;
  }
  // portal 弹层白名单：保持全局不加前缀（body portal 不在 .asone-panel 之下）。
  if (isPortalSelector(s)) return s;
  if (s.startsWith(scope)) return s;
  return `${scope} ${s}`;
}

/**
 * @param {string} css raw stylesheet text
 * @param {string} [scope] ancestor class, default `.asone-panel`
 * @returns {string} scoped stylesheet
 */
export function scopePanelCss(css, scope = ".asone-panel") {
  const root = postcss.parse(css);
  // 先捕获原始 :root 变量块（walkRules 会就地改写选择器，副本必须在改写前克隆）。
  const rootVarRules = root.nodes.filter((n) => n.type === "rule" && n.selector.trim() === ":root");
  root.walkRules((rule) => {
    const parent = rule.parent;
    if (parent !== undefined && parent.type === "atrule" && /keyframes$/i.test(parent.name)) {
      return;
    }
    const scoped = rule.selectors
      .map((sel) => scopeSelector(sel, scope))
      .filter((sel) => sel !== null);
    if (scoped.length === 0) {
      rule.remove();
      return;
    }
    rule.selectors = scoped;
  });
  // portal 在面板外取不到面板作用域变量：追加 :root 全局副本（值同源，仅作用域不同）。
  for (const rule of rootVarRules) {
    const copy = rule.clone();
    copy.selector = ":root";
    root.append(copy);
  }
  return root.toString();
}
