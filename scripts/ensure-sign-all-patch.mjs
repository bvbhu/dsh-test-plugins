#!/usr/bin/env node
// 确保 xiaoyao-cvs-plugin/sign-all.mjs 带「数据文件白名单」读取段（用户 2026-12-02 定案）。
// 插件更新会覆盖该文件 → as-one 每次签到前自检，丢了就按模板重打补丁（幂等）。
// 用法：node scripts/ensure-sign-all-patch.mjs <yunzaiDir>
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const yunzaiDir = process.argv[2]
if (!yunzaiDir) {
	console.error('usage: node ensure-sign-all-patch.mjs <yunzaiDir>')
	process.exit(2)
}
const file = join(yunzaiDir, 'plugins', 'xiaoyao-cvs-plugin', 'sign-all.mjs')
let src
try {
	src = readFileSync(file, 'utf-8')
} catch (e) {
	console.error(`[ensure-patch] 读不到 ${file}: ${e.message}`)
	process.exit(1)
}
// 判定「已打补丁」= 代码里在读数据文件（readFileSync 出现且不再有 env 变量名）。
// 只匹配注释会误判（注释与代码是成套打的，但插件更新是整文件替换，注释不会残留）。
if (src.includes('signin-ltuids.json') && !src.includes('AS_ONE_SIGNIN_LTUUIDS')) {
	console.log('[ensure-patch] 已带数据文件白名单，无需补丁')
	process.exit(0)
}

// 1) 环境变量读取块 → 数据文件读取块（保持 tab 缩进与上游一致）
const ENV_DECL = 'const envLtuids = String(process.env.AS_ONE_SIGNIN_LTUUIDS || "")\n\t.split(/[,\\s]+/)\n\t.map(s => s.trim())\n\t.filter(Boolean)'
const FILE_READER = [
	'const _fs = await import(\'node:fs\')',
	'let fileLtuids = []',
	'try {',
	'\tconst _raw = JSON.parse(_fs.readFileSync(',
	'\t\t`${_path}/plugins/xiaoyao-cvs-plugin/data/signin-ltuids.json`, \'utf-8\'))',
	'\tconst _arr = Array.isArray(_raw) ? _raw : (_raw && Array.isArray(_raw.ltuids) ? _raw.ltuids : [])',
	'\tfileLtuids = _arr.map(v => String(v).trim()).filter(Boolean)',
	'} catch {}',
].join('\n')
if (!src.includes(ENV_DECL)) {
	console.error('[ensure-patch] 找不到环境变量读取块（上游格式已变？），补丁未应用')
	process.exit(1)
}
src = src.replace(ENV_DECL, FILE_READER)

// 2) envLtuids → fileLtuids（白名单过滤与日志）
src = src.replaceAll('envLtuids', 'fileLtuids')

// 3) 注释与日志标签
src = src.replace(
	'// - 优先环境变量 AS_ONE_SIGNIN_LTUUIDS（逗号分隔 ltuid；as-one 侧 bot.mhy.signin.ltuids 注入）；',
	'// - 优先数据文件 data/signin-ltuids.json（as-one 设置面板写；JSON 数组或 {ltuids:[...]}）；')
src = src.replace(
	'`[sign-all] ltuid白名单(env): ${fileLtuids.join(",")}`',
	'`[sign-all] ltuid白名单(文件): ${fileLtuids.join(",")}`')

if (!src.includes('signin-ltuids.json')) {
	console.error('[ensure-patch] 补丁后仍未找到标记，写入中止')
	process.exit(1)
}
writeFileSync(file, src)
console.log('[ensure-patch] 已重打数据文件白名单补丁')
