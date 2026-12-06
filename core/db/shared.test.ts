/**
 * 共享句柄 + 引用计数(用户 2026-12-06 定案,方案 B)的用例。
 *
 * 目标:锁住「同路径只保留一个真连接、dispose 只是 release、归零才真关」,
 * 以及 `:memory:` 不共享(否则测试互相污染)。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireDatabase } from "./shared.js";

/** 本用例建过的临时目录;afterEach 统一删(删不掉说明句柄没真关,会抛出来)。 */
const dirs = new Set<string>();

function tempDb(): { dir: string; file: string } {
	const dir = mkdtempSync(join(tmpdir(), "as-one-db-shared-"));
	dirs.add(dir);
	return { dir, file: join(dir, "as-one.db") };
}

/** 手动删目录(模拟「临时目录可删」),成功后从待清理表里摘掉。 */
function removeDir(dir: string): void {
	rmSync(dir, { recursive: true, force: true });
	dirs.delete(dir);
}

afterEach(() => {
	for (const dir of [...dirs]) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} finally {
			dirs.delete(dir);
		}
	}
});

describe("acquireDatabase(文件库):同路径共享 + 引用计数", () => {
	it("同路径两次 acquire 是同一对象、写入互相可见;release 一次仍可读写", () => {
		const { file } = tempDb();
		const a = acquireDatabase(file);
		const b = acquireDatabase(file);
		try {
			expect(b).toBe(a); // 同一个对象,不是两条连接
			a.setting.set("k1", "v1");
			expect(b.setting.get("k1")?.v).toBe("v1");
			b.setting.set("k2", "v2");
			expect(a.setting.get("k2")?.v).toBe("v2");

			a.close(); // refs 2 → 1,还没真关
			expect(b.setting.get("k1")?.v).toBe("v1");
			b.setting.set("k3", "v3");
			expect(a.setting.get("k3")?.v).toBe("v3");
		} finally {
			a.close();
			b.close();
		}
	});

	it("release 到 0 后再次 acquire:复用同一条目、数据仍在(自愈重开接住)", () => {
		const { file } = tempDb();
		const a = acquireDatabase(file);
		const b = acquireDatabase(file);
		a.setting.set("k", "v");
		a.close();
		b.close(); // refs 0 → 真关

		const c = acquireDatabase(file);
		try {
			expect(c).toBe(a); // 条目保留而非新建,避免孤儿连接
			expect(c.setting.get("k")?.v).toBe("v"); // 关后自愈重开,读到同一份磁盘数据
		} finally {
			c.close();
		}
	});

	it("release 到 0 后底连接真的关闭(Windows 下临时目录能删掉)", () => {
		const { dir, file } = tempDb();
		const db = acquireDatabase(file);
		db.setting.set("k", "v");
		db.close(); // refs 1 → 0 = 真关
		// 句柄没真关的话,Windows 上 rmSync 会抛 EBUSY/EPERM
		removeDir(dir);
	});

	it("close(即 release)幂等:多 release 一次不抛,也不会把引用数打到负数", () => {
		const { file } = tempDb();
		const db = acquireDatabase(file);
		expect(() => {
			db.close();
			db.close(); // 多余的 release:不抛,顺手关掉可能的自愈连接
		}).not.toThrow();
		// 之后仍然能用(自愈重开),说明既没抛也没把对象弄死
		db.setting.set("k", "v");
		expect(db.setting.get("k")?.v).toBe("v");
		db.close();
	});

	it("共享连接下 dataVersion 仍能看见本路径的提交(只读观察连接)", () => {
		// 回归:共享连接后主连接的 data_version 对「同进程另一实例的提交」不变,
		// 账号启停覆盖会读到旧值(test/account-overlay.test.ts 锁的那条语义)。
		const { file } = tempDb();
		const a = acquireDatabase(file);
		const b = acquireDatabase(file);
		try {
			const before = a.dataVersion();
			b.setting.set("k", "v"); // 同一连接上的提交
			expect(a.dataVersion()).not.toBe(before);
			// 再读一次不再变化(观察连接已追平)
			const after = a.dataVersion();
			expect(a.dataVersion()).toBe(after);
		} finally {
			a.close();
			b.close();
		}
	});

	it("不同路径互不共享:两个库的数据互不可见", () => {
		const { file: fileA } = tempDb();
		const { file: fileB } = tempDb();
		const a = acquireDatabase(fileA);
		const b = acquireDatabase(fileB);
		try {
			expect(a).not.toBe(b);
			a.setting.set("k", "va");
			expect(b.setting.get("k")).toBeUndefined();
			b.setting.set("k", "vb");
			expect(a.setting.get("k")?.v).toBe("va");
		} finally {
			a.close();
			b.close();
		}
	});
});

describe("acquireDatabase(:memory:):不共享", () => {
	it("两次 acquire 是两个独立空库", () => {
		const a = acquireDatabase(":memory:");
		const b = acquireDatabase(":memory:");
		try {
			expect(a).not.toBe(b);
			a.setting.set("k", "v");
			expect(a.setting.get("k")?.v).toBe("v");
			expect(b.setting.get("k")).toBeUndefined();
		} finally {
			a.close();
			b.close();
		}
	});
});
