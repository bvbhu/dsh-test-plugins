/**
 * 自带 CodeArts 插件（task-26，2026-12-14）：把 as-one 已验证可用的原生
 * CodeArts wire（identity 头 + SDK-HMAC-SHA256 签名）包成 magpie 插件。
 *
 * 为什么自研而不是用第三方插件（用户 m79283 定案）：第三方插件模拟的客户端
 * 身份会被上游拒收（trae 的 4011 实证）；自研插件直接复刻原生请求形态，
 * 上游看到的就是它认识的那个客户端。
 *
 * 凭据：沿用 credential.provider='codearts' 的行（accessKey/secretKey/
 * securityToken/domainId 全在 raw_json），**不改 credential 表、不新增登录**。
 *
 * 方言：chat 族（`@ai-sdk/openai-compatible`）—— 推理端点是 OpenAI 兼容的
 * `/api/v2/chat/completions`，body 由桥原样透传，插件只改写 URL + 现算签名头。
 * 签名覆盖 URL + body 哈希，必须在 fetch 里现算（body 定稿后才知道签谁）。
 */

import {
  CODEARTS_BASE_CN,
  CODEARTS_CHAT_PATH,
  codeartsIdentityHeaders,
} from "@as-one/core/src/connectors/codearts.js";
import { signCodeartsRequest } from "@as-one/core/src/connectors/codearts-sign.js";
import { codeartsIdeCheckin } from "@as-one/core/src/connectors/codearts-ide.js";
import { probe_codearts_quota } from "@as-one/core/src/collector/quota.js";
import { resetsAtOf } from "@as-one/core/src/plugin-protocol/builtin-factory.js";

export const PLUGIN_ID = "codearts";

/**
 * CodeArts 凭据视图（从账号快照展开）。
 *
 * ⚠️ 快照形状是 magpie 的 auth 对象：`{ type, key, access, cookie, username, ...raw }`
 * —— raw 的字段**摊在顶层**、没有 `secret` 键（`src/plugin-login-host.ts:393-405`
 * 的 accountSnapshotOf：同一个 secret 同时塞进 key/access/cookie）。
 */
interface CodeartsView {
  accessKey: string;
  secretKey: string;
  securityToken?: string;
  domainId?: string;
}

function viewOf(snapshot: Record<string, unknown>): CodeartsView {
  const raw = (snapshot["raw"] && typeof snapshot["raw"] === "object" ? snapshot["raw"] : snapshot) as Record<string, unknown>;
  const accessKey = typeof raw["accessKey"] === "string" ? raw["accessKey"] : typeof snapshot["accessKey"] === "string" ? snapshot["accessKey"] : "";
  const secretKey = typeof raw["secretKey"] === "string" ? raw["secretKey"] : typeof snapshot["secretKey"] === "string" ? snapshot["secretKey"] : "";
  if (!accessKey || !secretKey) {
    throw new Error("[codearts-plugin] 凭据缺 accessKey/secretKey");
  }
  return {
    accessKey,
    secretKey,
    ...(typeof raw["securityToken"] === "string" && raw["securityToken"] !== "" ? { securityToken: raw["securityToken"] } : {}),
    ...(typeof raw["domainId"] === "string" ? { domainId: raw["domainId"] } : {}),
  };
}

function server(_input: unknown, options: Record<string, unknown> = {}): Record<string, unknown> {
  const hostFetch = typeof options.fetch === "function" ? options.fetch.bind(options) : fetch;

  return {
    config(cfg: Record<string, unknown>): void {
      const providers = (cfg["provider"] as Record<string, unknown>) ?? {};
      providers[PLUGIN_ID] = {
        name: "CodeArts",
        npm: "@ai-sdk/openai-compatible",
        api: CODEARTS_BASE_CN,
      };
      cfg["provider"] = providers;
    },

    auth: {
      /**
       * loader 在加载时就取凭据并校验（fail-fast，与通用工厂一致）：
       * 缺 AK/SK 在这里抛，而不是等到第一次请求才炸。
       */
      async loader(getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>) {
        const view = viewOf(await getAuth());
        const realUrl = `${CODEARTS_BASE_CN.replace(/\/+$/, "")}${CODEARTS_CHAT_PATH}`;
        const fetchFn = async (input: unknown, init?: RequestInit): Promise<Response> => {
          const bodyText = typeof init?.body === "string" ? init.body : "{}";
          let body: Record<string, unknown>;
          try {
            body = JSON.parse(bodyText) as Record<string, unknown>;
          } catch {
            body = {};
          }
          // ⚠️ model-id/model-name 必须与 body.model 逐字一致（尾随空格都报 406）。
          const model = typeof body["model"] === "string" ? body["model"] : "";
          const identity = codeartsIdentityHeaders({
            accessKey: view.accessKey,
            ...(model !== "" ? { model } : {}),
            ...(view.domainId ? { domainId: view.domainId } : {}),
          });
          const signed = signCodeartsRequest({
            accessKey: view.accessKey,
            secretKey: view.secretKey,
            ...(view.securityToken ? { securityToken: view.securityToken } : {}),
            method: "POST",
            url: realUrl,
            headers: identity,
            body: bodyText,
          });
          return hostFetch(realUrl, {
            method: "POST",
            headers: signed.headers,
            body: bodyText,
            ...(init?.signal ? { signal: init.signal } : {}),
          });
        };
        return { baseURL: realUrl, fetch: fetchFn as typeof fetch };
      },

      /**
       * 面板「额度」（2026-12-14 补）：复用 core 的 codearts 积分总览探针。
       *
       * ⚠️ 探针自己从 raw 取 AK/SK 构造签名请求（`extras` 传 raw 即可）。
       */
      async usage(
        getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
      ): Promise<Record<string, unknown>> {
        const snapshot = await getAuth();
        // ⚠️ raw 的字段摊在快照顶层（accountSnapshotOf 展开 row.raw）。
        const raw = snapshot as Record<string, unknown>;
        const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
        const result = await probe_codearts_quota(
          {
            credentialKey: `${PLUGIN_ID}/${username}`,
            provider: PLUGIN_ID,
            username,
            // ⚠️ codearts 的探针从 extras 取 AK/SK，token 槽只是占位。
            token:
              typeof snapshot["access"] === "string" && snapshot["access"] !== ""
                ? snapshot["access"]
                : typeof snapshot["key"] === "string"
                  ? snapshot["key"]
                  : typeof snapshot["cookie"] === "string"
                    ? snapshot["cookie"]
                    : "",
            extras: raw,
          },
          { fetchFn: hostFetch },
        );
        const limit = result.limit;
        const remaining = result.remaining;
        const used =
          limit !== null && limit > 0 && remaining !== null
            ? Math.max(0, Math.min(100, Math.round(((limit - remaining) / limit) * 100)))
            : null;
        // ⚠️ **必须带 resetsAt**（2026-12-14 修，task-28）：不带 → 面板额度快照
        // `expires_at` 恒 null → 「到期时间是必读项」判负 → 渠道页报「0/11 个账号
        // 成功」、due-first 排序键全并列。口径：probe 快照的 `expires_at` 是唯一来源。
        const resetsAt = resetsAtOf(result);
        return {
          windows: [
            {
              name: "额度",
              used,
              amount: remaining ?? undefined,
              limit: limit ?? undefined,
              ...(resetsAt !== undefined ? { resetsAt } : {}),
            },
          ],
          signIn: "kept",
        };
      },

      /**
       * 面板「签到」（2026-12-14 补）：CodeArts IDE 每日签到。
       *
       * ⚠️ 签到走 B 族网关的**另一组接口**（delivery/claim/confirm），
       * 复用 core 的 `codeartsIdeCheckin`（签名与推理同源）。
       */
      async checkin(
        getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
      ): Promise<Record<string, unknown>> {
        const view = viewOf(await getAuth());
        const result = await codeartsIdeCheckin(
          {
            accessKey: view.accessKey,
            secretKey: view.secretKey,
            ...(view.securityToken ? { securityToken: view.securityToken } : {}),
            ...(view.domainId ? { domainId: view.domainId } : {}),
          },
          { fetchFn: hostFetch, confirm: true },
        );
        if (result.already) {
          return { outcome: "done", credit: result.credit, message: result.message };
        }
        if (result.ok) {
          return { outcome: "claimed", credit: result.credit, message: result.message };
        }
        return { outcome: "failed", message: result.message };
      },
    },

    provider: {
      id: PLUGIN_ID,
      // ⚠️ **故意不实现 `provider.models`**（2026-12-15 用户报「CodeArts 无法刷新
      // 模型列表」）：
      //
      // codearts 有**真上游目录能力** —— `GET /v1/model/builtin`（AK/SK 签名，
      // 实测 200 / 9 个模型），原生路径 `core/collector/catalog.ts` 的
      // `fetch_codearts_catalog` 一直在、能拉到全部模型。
      //
      // 旧实现在这里**硬编码 1 条**（`deepseek-v4.1-flash-1017`），不拉上游 ——
      // 那是**假数据源**：用户点「刷新模型列表」只看到 1 个模型，还以为上游只有
      // 1 个；而 `chCatalogFetch` 的插件分支「成功即返回」，这条假名单把原生
      // 那条能拉 9 个模型的路径**完全遮住**（用户报「无法刷新」的直接来源）。
      //
      // 现在删掉：宿主 `pluginModels` 见「没有 provider.models」⇒ 如实报
      // 「无目录能力」⇒ `panel/channels-sync.ts` 的 `pluginCatalogResultOf`
      // 判定无能力 ⇒ **回落原生**目录（真拉 9 个）。插件不该用硬编码名单冒充
      // 上游目录 —— 有真能力就该让原生那条路说话。
    },
  };
}

export default { id: PLUGIN_ID, server };
