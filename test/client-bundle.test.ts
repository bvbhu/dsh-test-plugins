/**
 * client bundle 卫生检查 —— 保证 `lib/client.js` 里没有 node 专有的运行时依赖。
 *
 * ## 为什么必须锁这条（2026-12-02 事故）
 *
 * `panel-ui/pages/SettingsPanel.tsx` 从 `panel/constants.ts` import 了
 * `BOT_SETTING_FIELDS` / `sanitizeBoundedInt`。而 `panel/constants.ts` 原本只在
 * 宿主/node 侧被 import，里面有一行模块级的
 * `export const LDRIVE = process.env.AS_ONE_CLIENT_DRIVE || "L:";`。
 * 于是 esbuild 把它原样内联进了 `lib/client.js`：
 *
 *     var LDRIVE = process.env.AS_ONE_CLIENT_DRIVE || "L:";
 *
 * 浏览器与 Electron 渲染进程都没有 node 的 `process` 全局，这一行在**模块求值
 * 阶段**就抛 `ReferenceError: process is not defined`，导致整个 as-one client 包
 * 注册失败 —— 表现为侧栏 as-one 入口、面板页、subagent 模型选择、输入框模型徽标
 * **四个挂载点同时消失**，而宿主半与所有单测都是绿的（node 环境里有 process）。
 *
 * ## 判定口径
 *
 * 不能简单断言「不含 `process`」：修复后的写法是**惰性探测**
 *
 *     var LDRIVE = typeof process !== "undefined" && process.env && ... ? ... : "L:";
 *
 * `typeof process` 对未声明标识符是安全的（返回 `"undefined"`，不抛错），所以这条
 * 才是浏览器里的正确写法。于是本测试的判据是：
 *
 * 1. 含 `process` 的赋值右值，在**没有 process 的 vm 沙箱**里求值不抛错；
 * 2. 每次 `process.env` 出现，都必须在同一表达式里被 `typeof process !== "undefined"`
 *    守卫在前面；
 * 3. 不含任何 node 内置模块导入（`node:` 前缀 / `require("node:`）；
 * 4. 常量表确实被打进去了（证明不是靠删 import 蒙混过关）。
 *
 * 第 1 条比字符串匹配更贴近浏览器里实际发生的事：它真的跑了一遍那段代码。
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

import { describe, expect, it } from "vitest";

/** 事故说明，挂在每条断言上，失败时直接告诉后来者后果是什么。 */
const WHY =
  "client bundle 混入了 node 全局，浏览器会在 import 时抛 ReferenceError，" +
  "导致 as-one 所有客户端挂载点消失（2026-12-02 事故）";

const BUNDLE_PATH = join(process.cwd(), "lib", "client.js");

function readBundle(): string {
  return readFileSync(BUNDLE_PATH, "utf8");
}

/**
 * 抽出 bundle 里所有「含 process 的赋值右值表达式」。
 *
 * 为什么要切到如此细：`lib/client.js` 是 esbuild 输出的单个长文件，语句边界只能靠
 * `;` 粗切，切出来的片段开头常残留上一条语句的 `}`、结尾也可能被拦腰截断 —— 直接
 * 丢进 vm 会得到 SyntaxError，把真正的 ReferenceError 掩盖掉。
 *
 * 而事故的形态非常固定：**模块级 `var X = <表达式>` 在求值时抛错**。所以只取 `=`
 * 右边到语句末尾那一段求值。这一段的语义与浏览器里真正执行的代码是同一份。
 */
function processExpressions(code: string): string[] {
  return code
    .split(";")
    .map((s) => s.replace(/\/\/[^\n]*/g, "").trim())
    .filter((s) => s.includes("process"))
    .map((s) => {
      const eq = s.indexOf("=");
      return eq >= 0 ? s.slice(eq + 1).trim() : s;
    })
    .filter((s) => s.length > 0);
}

describe("lib/client.js 卫生（浏览器可加载）", () => {
  it("产物存在", () => {
    const code = readBundle();
    expect(code.length, `lib/client.js 不存在或为空：${BUNDLE_PATH}`).toBeGreaterThan(0);
  });

  it("不含任何 node: 前缀导入", () => {
    const code = readBundle();
    expect(code.includes('from "node:'), `含 from "node: —— ${WHY}`).toBe(false);
    expect(code.includes('require("node:'), `含 require("node: —— ${WHY}`).toBe(false);
    expect(code.includes("from 'node:"), `含 from 'node: —— ${WHY}`).toBe(false);
    expect(code.includes("require('node:"), `含 require('node: —— ${WHY}`).toBe(false);
  });

  it("所有 process 求值在没有 process 的环境里不抛错", () => {
    const exprs = processExpressions(readBundle());
    for (const expr of exprs) {
      // 沙箱里**故意不放** process，模拟浏览器 / Electron 渲染进程。
      const sandbox = createContext({});
      expect(
        () => runInContext(expr, sandbox),
        `这段代码在没有 process 的环境里会抛错：${WHY}\n<<<${expr.slice(0, 300)}>>>`,
      ).not.toThrow();
    }
  });

  it("不含裸的模块级 process.env 读取（须有 typeof 守卫在前）", () => {
    for (const expr of processExpressions(readBundle())) {
      if (!expr.includes("process.env")) continue;
      // 允许的唯一形态：`typeof process !== "undefined"` 出现在 `process.env` 之前。
      const guard = expr.indexOf('typeof process !== "undefined"');
      const firstUse = expr.indexOf("process.env");
      expect(
        guard >= 0 && guard < firstUse,
        `裸的 process.env 读取（无 typeof 守卫）：${WHY}\n<<<${expr.slice(0, 300)}>>>`,
      ).toBe(true);
    }
  });

  it("常量表确实被打进 client（不是靠删 import 规避）", () => {
    const code = readBundle();
    expect(
      code.includes("BOT_SETTING_FIELDS"),
      "client bundle 里找不到 BOT_SETTING_FIELDS —— 设置页读不到常量表，或 import 被悄悄去掉了",
    ).toBe(true);
  });
});
