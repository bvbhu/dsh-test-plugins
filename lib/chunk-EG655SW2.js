// core/usage/rename.ts
var EXTERNAL_PROVIDER_RENAMES = {
  "sensenova-1": "sensenova",
  "sensenova-2": "sensenova",
  "sensenova-3": "sensenova",
  "sensenova-token-plans": "sensenova",
  "sensenova-vision": "sensenova",
  "tokenrhythm-1": "tokenrhythm",
  "tokenrhythm-2": "tokenrhythm",
  minmax: "minimax",
  minimax2: "minimax",
  yn: "hyperai",
  "yn-deepseek": "hyperai",
  "hyperai-deepseek": "hyperai",
  "deepseek-official": "deepseek-account",
  "trae-cn": "trae"
};
function renameProviderWith(raw, table) {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (name === "") return "";
  return table[name] ?? name;
}
function mergeRenames(builtin, override) {
  if (!override) return builtin;
  return { ...builtin, ...override };
}
function parseRenameTable(raw, logger) {
  if (raw === null || raw === void 0 || raw.trim() === "") return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      logger?.warn?.("[as-one] 统计归并映射不是 JSON 对象，忽略:", raw);
      return {};
    }
    const out = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "string") {
        logger?.warn?.(`[as-one] 统计归并映射 ${key} 的值不是字符串，忽略该项`);
        continue;
      }
      out[key.trim()] = value.trim();
    }
    return out;
  } catch (err) {
    logger?.warn?.("[as-one] 统计归并映射 JSON 解析失败，忽略:", err);
    return {};
  }
}

export {
  EXTERNAL_PROVIDER_RENAMES,
  renameProviderWith,
  mergeRenames,
  parseRenameTable
};
//# sourceMappingURL=chunk-EG655SW2.js.map
