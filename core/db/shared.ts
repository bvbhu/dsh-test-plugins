/**
 * 文件库的共享句柄 + 引用计数(用户 2026-12-06 定案,方案 B)。
 *
 * ## 为什么需要这一层
 *
 * 现象:宿主 volatile 配置同步 → as-one 行 fiber 重载 → `runtime.dispose()` →
 * `db.close()`,在飞 LLM 请求还握着旧句柄 → `ERR_INVALID_STATE: database is not open`
 * → 整轮 `code=UNKNOWN`(证据链见 docs/db-handle-lifecycle-task.md)。
 *
 * 方案 C(`openDatabase` 的关后自愈重开)是止血:旧句柄再被用也只是多开一个连接。
 * 方案 B 是治本:同一个库路径**只保留一个真连接**,行重载时 dispose 只是「少了一个
 * 使用者」,不是「把库关掉」;引用计数归零才真正关闭。
 *
 * ## 语义
 *
 * - 同一路径(按 `resolve()` 归一)的多次 `acquireDatabase` 返回**同一个对象**,
 *   `refs += 1`。
 * - 返回对象上的 `close()` 是 **release**:`refs -= 1`,归零才真正关底层连接。
 * - 归零后对象仍在共享表里(不删条目):再次 acquire 复用同一个对象,首次访问由
 *   方案 C 自愈重开,读到的仍是磁盘上同一份数据。这样既保证临时目录可删(句柄真的
 *   关了),又不会因为「旧持有者又用了一次」而在表外留下永不回收的孤儿连接。
 * - `:memory:` **不走共享表**:内存库每个连接都是独立的一份,共享会变成测试间互相
 *   污染,所以每次 acquire 都新建(与 `openDatabase(":memory:")` 等价)。
 * - `dataVersion()` 走一条**只读观察连接**(见 `SharedEntry.watcher`):共享连接后
 *   「本进程另一实例的提交」不会改变主连接的 data_version,而账号启停覆盖靠它做
 *   跨实例失效,所以必须换一个不写库的视角来观察提交。
 *
 * 纯逻辑、无宿主依赖:调用方只有生产打开点(src/setup.ts)。
 */

import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase, type AsOneDatabase } from "./database.js";

interface SharedEntry {
	/** 真正的连接对象(close 即真关)。 */
	db: AsOneDatabase;
	/** 当前引用数;0 = 底层已关闭,等待下一次 acquire 或自愈重开。 */
	refs: number;
	/** 对外返回的 release 语义对象(缓存,保证同一路径复用同一对象)。 */
	handle: AsOneDatabase;
	/** 归一后的绝对路径:重开 / 观察连接都要用它。 */
	path: string;
	/**
	 * `dataVersion()` 的**只读观察连接**(懒建)。
	 *
	 * 共享之后,「本进程另一实例」的提交就是本连接的提交,`PRAGMA data_version` 按
	 * SQLite 语义**不会变** —— 而 LiveAccountOverlay 正是靠它做跨实例失效
	 * (docs/multi-instance.md §2.2)。观察连接只读不写,任何别的连接(含主连接)提交
	 * 都会推进它的 data_version,语义就回到「别的实例提交了就变」。
	 */
	watcher: DatabaseSync | null;
}

/** 绝对路径 → 共享条目。module 级:同一进程内所有 acquire 共享。 */
const registry = new Map<string, SharedEntry>();

/**
 * 按路径取共享句柄;同路径复用、引用计数 +1。
 *
 * @param target ':memory:' 或磁盘路径(相对路径按当前工作目录归一)
 */
export function acquireDatabase(target: string | ":memory:"): AsOneDatabase {
	// 内存库不共享:两个连接就是两个独立空库,共享会让测试互相污染。
	if (target === ":memory:") return openDatabase(":memory:");

	const key = resolve(target);
	const hit = registry.get(key);
	if (hit !== undefined) {
		hit.refs += 1;
		return hit.handle;
	}

	const entry: SharedEntry = {
		db: openDatabase(key),
		refs: 1,
		// 占位,建好 handle 后回填 —— 闭包需要 entry 本体。
		handle: undefined as unknown as AsOneDatabase,
		path: key,
		watcher: null,
	};
	entry.handle = makeSharedHandle(entry, key);
	registry.set(key, entry);
	return entry.handle;
}

/**
 * 把底层连接包成「close = release」的对外对象。
 *
 * 所有成员都**每次转发**给 entry.db(而不是把属性拷一份):底层连接在 release 后可能
 * 被方案 C 重开,拷贝属性会拿到旧句柄 —— 那正是这次要修的 bug 形态。
 */
function makeSharedHandle(entry: SharedEntry, key: string): AsOneDatabase {
	return {
		get raw() {
			return entry.db.raw;
		},
		close() {
			release(key);
		},
		dataVersion() {
			// 见 SharedEntry.watcher 的注释:共享连接下必须用观察连接,否则「同进程
			// 另一实例写库」不会让本句柄的 data_version 变化,账号启停覆盖会读到旧值。
			if (entry.watcher === null) {
				const watcher = new DatabaseSync(entry.path);
				// 与主连接同款忙等待:观察连接也可能赶上 writer 持锁的瞬间。
				watcher.exec("PRAGMA busy_timeout = 5000;");
				entry.watcher = watcher;
			}
			const row = entry.watcher.prepare("PRAGMA data_version").get() as
				| { data_version?: unknown }
				| undefined;
			return Number(row?.data_version ?? 0);
		},
		provider: entry.db.provider,
		credential: entry.db.credential,
		realModel: entry.db.realModel,
		logicalModel: entry.db.logicalModel,
		statsDaily: entry.db.statsDaily,
		statsExternalDaily: entry.db.statsExternalDaily,
		setting: entry.db.setting,
		botSetting: entry.db.botSetting,
		subagentModelPending: entry.db.subagentModelPending,
		botIdentity: entry.db.botIdentity,
	};
}

/**
 * 释放一次引用;归零时真正关闭底层连接(条目保留,供后续 acquire 复用)。
 *
 * 多余的 release(已经归零 / 路径从未登记)是**空操作**、不抛 —— 对应
 * `close()` 的幂等要求:行重载可能重复 dispose,不能让收尾路径自己炸。
 *
 * 例外:已经归零后再 release,如果底层连接被「关后自愈」重新打开过(旧持有者又用了
 * 一次),这里顺手把它关掉 —— 不关就会在共享表外留一条永远回收不掉的孤儿连接。
 * `database.ts` 的 close 本身幂等,所以这条路径对已关闭的连接是空操作。
 */
function release(key: string): void {
	const entry = registry.get(key);
	if (entry === undefined) return;
	if (entry.refs > 0) entry.refs -= 1;
	if (entry.refs > 0) return;
	// 归零 = 真关(临时目录才能删、WAL 才会收尾)。之后若仍有旧持有者使用该对象,
	// 由 database.ts 的自愈重开接住 —— B 与 C 的分工。观察连接也一起关:它虽不写,
	// 但同样占着文件句柄(Windows 下会让临时目录删不掉)。
	entry.watcher?.close();
	entry.watcher = null;
	entry.db.close();
}
