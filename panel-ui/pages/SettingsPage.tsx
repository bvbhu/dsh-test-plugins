/**
 * 设置页薄包装 —— 实际实现已抽成可复用的 SettingsPanel(用户 m02265/m02331 定案)。
 *
 * App.tsx 的「设置」tab 照旧渲染 <SettingsPage />,契约不变;
 * 外部若要在别处嵌设置面板(如子组件的插件页),直接 import SettingsPanel 并传 filter。
 */
import React from "react";
import { SettingsPanel } from "./SettingsPanel";

export default function SettingsPage(): React.JSX.Element {
  return <SettingsPanel />;
}

export { SettingsPage };
