// core/bot-identity.ts
var IDENTITY_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var IDENTITY_UNKNOWN_RETRY_MS = 30 * 60 * 1e3;
var IDENTITY_QPS_INTERVAL_MS = 100;
var IdentityNoFriendError = class extends Error {
};
function identityKeyOf(kind, openid) {
  return `${kind}:${openid}`;
}
function isIdentityUsable(row, now = Date.now()) {
  return row?.state === "ok" && now - row.updated_at < IDENTITY_TTL_MS;
}
function canRetryIdentity(row, now = Date.now()) {
  if (!row) return true;
  return row.state === "unknown" && now - row.updated_at >= IDENTITY_UNKNOWN_RETRY_MS;
}
function targetLabelOf(row) {
  const nickname = row?.nickname?.trim();
  if (nickname) return nickname;
  const openid = row?.openid;
  if (!openid) return "";
  const short = openid.slice(-6);
  return row?.kind === "group" ? `群 ${short}` : `好友 ${short}`;
}
var IdentityStore = class {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  queue = Promise.resolve();
  inflight = /* @__PURE__ */ new Map();
  warned = /* @__PURE__ */ new Set();
  /** 上次请求发出时刻(QPS 间隔用)。 */
  lastFetchAtMs = 0;
  /** 入站登记(fire-and-forget):ok 新鲜/no_friend/unknown 未到 30 分钟直接跳过。 */
  registerInbound(kind, openid) {
    const key = identityKeyOf(kind, openid);
    const existing = this.deps.db.botIdentity.get(kind, openid);
    if (isIdentityUsable(existing)) return;
    if (existing?.state === "no_friend") return;
    if (!canRetryIdentity(existing)) return;
    void this.enqueue(key, () => this.fetchOne(kind, openid)).catch((err) => {
      this.deps.logger?.warn?.(
        `[as-one] 身份登记队列异常（${kind}/${openid.slice(-6)}）：${err instanceof Error ? err.message : String(err)}`
      );
    });
  }
  /**
   * 面板「刷新昵称」:强制回查全部已知 openid(忽略 TTL,no_friend 也重试一次)。
   * knownOpenids:来自 bot_setting(主人 + 通知目标)+ 绑定表 route 的 openid
   * 列表——表里没有的也会登记并查询,避免表空时 refreshed=0(用户 m18681 反馈)。
   * 返回汇总:refreshed=成功更新行数,failed=失败行数(错误只在 warn 里)。
   */
  async refreshAll(knownOpenids) {
    const seen = /* @__PURE__ */ new Set();
    const targets = [];
    for (const row of this.deps.db.botIdentity.list()) {
      const key = identityKeyOf(row.kind, row.openid);
      if (!seen.has(key)) {
        seen.add(key);
        targets.push({ kind: row.kind, openid: row.openid });
      }
    }
    if (knownOpenids) {
      for (const item of knownOpenids) {
        const key = identityKeyOf(item.kind, item.openid);
        if (!seen.has(key)) {
          seen.add(key);
          targets.push({ kind: item.kind, openid: item.openid });
        }
      }
    }
    let refreshed = 0;
    let failed = 0;
    for (const item of targets) {
      const key = identityKeyOf(item.kind, item.openid);
      const updated = await this.enqueue(
        key,
        () => this.fetchOne(item.kind, item.openid, true)
      );
      if (updated) refreshed++;
      else failed++;
    }
    return { ok: failed === 0, refreshed, failed };
  }
  /**
   * 强制回查单个 openid(忽略 TTL,no_friend 也重试一次;用户 2026-12-03 m18599:
   * chat 自动会话标题后台补昵称)。返回 { nickname } 或 null(查询失败/no_friend/
   * 通道异常);不抛——调用方按拿不到处理。
   */
  async resolveOnce(kind, openid) {
    try {
      await this.enqueue(
        identityKeyOf(kind, openid),
        () => this.fetchOne(kind, openid, true)
      );
      const row = this.deps.db.botIdentity.get(kind, openid);
      const nickname = row?.nickname?.trim();
      return nickname ? { nickname } : null;
    } catch {
      return null;
    }
  }
  /** 串行 + 单飞:同 key 复用进行中的 promise;不同 key 也排队保序。 */
  enqueue(key, task) {
    const previous = this.queue;
    let release;
    const gate = new Promise((resolve) => release = resolve);
    this.queue = previous.then(() => gate);
    const existing = this.inflight.get(key);
    if (existing) {
      this.queue = this.queue.then(() => existing);
      return existing;
    }
    const run = (async () => {
      await previous;
      try {
        return await task();
      } finally {
        release();
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, run);
    return run;
  }
  /**
   * 回查一个 openid;ignoreTtl(面板刷新)时 no_friend/unknown 也重试。
   * 返回是否真的写库(跳过的不算)。
   */
  async fetchOne(kind, openid, ignoreTtl = false) {
    const row = this.deps.db.botIdentity.get(kind, openid);
    if (!ignoreTtl) {
      if (isIdentityUsable(row)) return false;
      if (row?.state === "no_friend") return false;
      if (!canRetryIdentity(row)) return false;
    }
    const wait = IDENTITY_QPS_INTERVAL_MS - (Date.now() - this.lastFetchAtMs);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastFetchAtMs = Date.now();
    try {
      const token = await this.deps.tokenProvider();
      const info = await this.deps.fetchInfo(kind, openid, token);
      this.deps.db.botIdentity.set({
        kind,
        openid,
        nickname: info.nickname,
        avatar: info.avatar,
        allow_proactive_msg: info.allowProactiveMsg,
        state: "ok",
        source: ignoreTtl ? "api" : "event",
        updated_at: Date.now()
      });
      return true;
    } catch (err) {
      if (err instanceof IdentityNoFriendError) {
        this.deps.db.botIdentity.set({
          kind,
          openid,
          nickname: row?.nickname ?? null,
          avatar: row?.avatar ?? null,
          allow_proactive_msg: row?.allow_proactive_msg ?? null,
          state: "no_friend",
          source: ignoreTtl ? "api" : "event",
          updated_at: Date.now()
        });
        return false;
      }
      const key = identityKeyOf(kind, openid);
      if (!this.warned.has(key)) {
        this.warned.add(key);
        this.deps.logger?.warn?.(
          `[as-one] bot_identity 回查失败(${kind} ${openid.slice(-6)}):${err instanceof Error ? err.message : String(err)}`
        );
      }
      this.deps.db.botIdentity.set({
        kind,
        openid,
        nickname: row?.nickname ?? null,
        avatar: row?.avatar ?? null,
        allow_proactive_msg: row?.allow_proactive_msg ?? null,
        state: "unknown",
        source: ignoreTtl ? "api" : "event",
        updated_at: Date.now()
      });
      return false;
    }
  }
};

export {
  IdentityNoFriendError,
  targetLabelOf,
  IdentityStore
};
//# sourceMappingURL=chunk-HHTQWLYB.js.map
