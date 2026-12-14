/**
 * Bun stdio 插件宿主（用户 m02230 定案「都做」）。
 *
 * 为什么需要它：magpie 插件里有一类必须跑在 Bun 上（用了 `Bun.*`、或
 * `import "@opencode-ai/plugin"`），Node 动态 import 会直接失败。本模块用
 * Bun 子进程加载插件，并按 magpie 的 stdio 协议（每行一条 JSON）转发：
 *   init  → 加载插件模块、调工厂拿 hooks
 *   load  → 调 auth.loader 拿 baseURL/headers
 *   fetch → 调插件 fetch，先发 head，再发 base64 chunk，最后 result:null
 *   abort → 取消某个在途 fetch
 *
 * 边界：loader/fetch 覆盖请求路径；登录（authMethods/authorize/callback）与
 * provider.models 是 Phase 1 扩展（magpie-host-design.md §3）——方法条目（含
 * authorize/callback 函数）**只活在子进程里**，父进程按 methodIndex 发 RPC，
 * 只把 JSON 安全的形状过 stdio。oauth+auto 的回调在子进程里立刻执行（无需
 * 用户填 code）；oauth+code 的回调闭包暂存子进程，等 callback RPC 来取。
 * 子进程的宿主脚本内联在本文件里，运行时写到系统临时目录 —— **不改构建入口**、
 * 不往仓库写文件。
 */

import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

/** 在系统里找 Bun：优先环境变量，其次 PATH 的 where/which，Windows 下落到 npm 全局的真实 exe。 */
export function findBunExecutable(): string | null {
  const fromEnv = process.env.AS_ONE_BUN || process.env.BUN_BIN;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  try {
    const out = execFileSync(process.platform === "win32" ? "where.exe" : "which", ["bun"], {
      encoding: "utf8",
      windowsHide: true,
    });
    const lines = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const line of lines) {
      if (process.platform === "win32" && line.toLowerCase().endsWith(".exe") && existsSync(line)) return line;
    }
    for (const line of lines) {
      // where 通常返回 bun / bun.cmd；真实 exe 在 node_global/node_modules/bun/bin。
      const exe = join(dirname(line), "node_modules", "bun", "bin", process.platform === "win32" ? "bun.exe" : "bun");
      if (existsSync(exe)) return exe;
      if (!line.toLowerCase().endsWith(".cmd") && !line.toLowerCase().endsWith(".ps1") && existsSync(line)) return line;
    }
    return null;
  } catch {
    return null;
  }
}

export interface BunPluginHostOptions {
  /** Bun 可执行文件；缺省自动查找。 */
  bunPath?: string;
  /** 插件入口绝对路径（plugin-host 已解析好）。 */
  spec: string;
  /** 插件工厂第二参（plugins.json 的 options）。 */
  options?: Record<string, unknown>;
  /** 子进程 cwd（缺省系统临时目录）。 */
  cwd?: string;
}

export interface BunPluginLoadResult {
  baseURL: string;
  headers: Record<string, string>;
  hasFetch: boolean;
}

/**
 * 登录/模型 RPC 的宿主侧端口 —— `PluginLoginHost`（src/plugin-login-host.ts）
 * 经它调子进程里的 auth.methods[i].authorize / callback 与 provider.models。
 * 方法条目（含函数）只活在子进程里，父进程只按 methodIndex 编排。
 */
export interface BunPluginRpcPort {
  /** auth.methods 元数据投影（函数已剥离；父进程据此渲染登录表单/做结构校验）。 */
  authMethods(): Promise<unknown>;
  /**
   * 发起 authorize：api 型/ oauth+auto 直接回最终 outcome；oauth+code 回重定向元数据
   * （url/instructions/method/opened，callback 闭包留在子进程）。
   */
  authorize(methodIndex: number, inputs: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  /** 提交 code：调 authorize 暂存的闭包（或方法条目自己的 callback 钩子）。 */
  callback(methodIndex: number, code: string | undefined, signal?: AbortSignal): Promise<unknown>;
  /** 列模型：调 provider.models（函数或静态表）。 */
  models(provider: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown> | null>;
}

// 登录 RPC 的超时（与 plugin-login-host 的宿主级超时同量级；这里再兜一层，
// 防止「父进程先超时、子进程回复永远不来」把宿主挂死）。
const RPC_AUTH_METHODS_TIMEOUT_MS = 10_000;
const RPC_AUTHORIZE_TIMEOUT_MS = 120_000;
const RPC_CALLBACK_TIMEOUT_MS = 180_000;
const RPC_MODELS_TIMEOUT_MS = 30_000;

/**
 * 宿主脚本（Bun 里执行）。协议与 magpie host.js 的 provider 子集一致：
 * 请求 {id,method,params}，回复 {id,result} / {id,error:{message}}；
 * fetch 额外发 {id,event:"head"...} / {id,event:"chunk",data(base64)}。
 */
const HOST_SCRIPT = String.raw`
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const loaders = new Map();
const inflight = new Map();
// 登录/模型 RPC 的 AbortController(键 = RPC id)——与 fetch 的 inflight 共用 abort
// 语义:父进程对某个请求 id 发 abort,两边的 controller 都会被触发。
const aborters = new Map();
// oauth+code 的 callback 闭包:authorize 时暂存,等父进程的 callback RPC 来取。
// (函数过不了 stdio,只能留在子进程;会话重登 = 新 authorize 覆盖旧闭包。)
const authCallbacks = new Map();
let hooks = null;

const input = {
  client: {
    auth: {
      set: async () => {},
      get: async () => undefined,
      lock: async (_args, fn) => fn(),
    },
    config: { get: async () => undefined },
  },
  project: {},
  directory: process.cwd(),
  worktree: process.cwd(),
  serverUrl: "",
  experimental_workspace: {},
  $: globalThis.Bun && Bun.$ ? Bun.$ : undefined,
};

function isHooks(value) {
  // 为什么同时认 auth/provider/config:magpie 把「返回其中任一」的函数当插件
  // (host.js:1764-1781);只有 config(静态模型表)的插件也要能加载。
  // 与 Node 路径 core/connectors/plugin-bridge.ts 的 isHooks 同口径。
  return !!value && typeof value === "object"
    && ("auth" in value || "provider" in value || "config" in value);
}

async function resolveHooks(mod, options) {
  const call = async (fn) => {
    const h = await fn(input, options);
    if (isHooks(h)) return h;
    // 不是钩子形状、却带 close 句柄 ⇒ 这是 page 宿主(真的起了 HTTP 服务)。
    // 当场关掉:否则等于把第三方服务留在 as-one 进程里(close 句柄被丢掉),
    // 与 docs/magpie-host-design.md §6 第 1 条「不做 page 插件宿主」冲突。
    const closer = h && typeof h === "object" ? h.close : undefined;
    if (typeof closer === "function") {
      try {
        closer();
      } catch {
        // 关不掉也不能盖掉真正的加载失败:这里吞掉,由上层报「找不到钩子」。
      }
    }
    return null;
  };
  if (typeof mod === "function") {
    const h = await call(mod);
    if (h) return h;
  } else if (mod && typeof mod === "object") {
    if (mod.auth && typeof mod.auth === "object") return mod;
    // 候选顺序对齐 magpie 的找函数规则(host.js:1764-1781),与 Node 路径同款:
    //   ① default 是函数 → 当工厂
    //   ② default 是含 server/id/tui 的对象 → 用 default.server 当工厂
    //      (magpie-workrally 实测形态:export default { id, server })
    //   ③ 其余具名导出函数
    //   ④ 其余具名导出对象里的 server
    // **顶层 server 永不调用**:magpie 的顶层 server 是 page 插件的 HTTP 宿主
    // (host.js:1830-1835,1866-1868),调用它会真的起一个服务 —— as-one 不做
    // page 插件宿主(docs §6 第 1 条),所以不能调它。
    // 口径反转说明:另一代理提交 da0a784 引入的「调了再看返回值形状」被本次改回合 ——
    // 顶层 server 根本不进候选,形状判定只发生在「已调过某个非 page 工厂之后」。
    const candidates = [];
    const def = mod.default;
    if (typeof def === "function") {
      candidates.push(def);
    } else if (def && typeof def === "object" && !Array.isArray(def)) {
      const inner = def.server;
      if (typeof inner === "function") candidates.push(inner);
    }
    for (const [key, value] of Object.entries(mod)) {
      // server 是 page 宿主(跳过);default 已按 ①② 单独处理。
      if (key === "default" || key === "server") continue;
      if (typeof value === "function") {
        candidates.push(value);
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        // magpie 规则:具名导出是 {server} 对象时,把它当插件(host.js:1764-1781)。
        const inner = value.server;
        if (typeof inner === "function") candidates.push(inner);
      }
    }
    for (const fn of candidates) {
      const h = await call(fn);
      if (h) return h;
    }
  }
  throw new Error("plugin exports no auth/provider/config hooks");
}

const accountKey = (account) => JSON.stringify(account ?? {});

async function optionsOf(account, provider) {
  const key = accountKey(account);
  if (loaders.has(key)) return loaders.get(key);
  const getAuth = async () => account;
  const opts = (await hooks.auth.loader(getAuth, provider ?? {})) ?? {};
  if (!opts.apiKey && account && account.type === "api") opts.apiKey = account.key ?? account.apiKey;
  loaders.set(key, opts);
  return opts;
}

/**
 * 从方法条目里剥掉函数字段,产出 JSON 安全的元数据(父进程渲染登录表单用)。
 * prompts 里的 validate 也是函数 —— 一并剥离(结构校验在父进程,自定义校验
 * 在子进程的 authorize 里跑)。
 */
function projectMethod(m) {
  const out = {};
  if (!m || typeof m !== "object") return out;
  for (const [k, v] of Object.entries(m)) {
    if (typeof v === "function") continue;
    if (k === "prompts") {
      out.prompts = (Array.isArray(v) ? v : []).map((p) => {
        const pp = {};
        if (p && typeof p === "object") {
          for (const [pk, pv] of Object.entries(p)) if (typeof pv !== "function") pp[pk] = pv;
        }
        return pp;
      });
      continue;
    }
    out[k] = v;
  }
  return out;
}

async function handle(msg) {
  const { id, method, params } = msg;
  try {
    if (method === "init") {
      const mod = await import(pathToFileURL(params.spec).href);
      hooks = await resolveHooks(mod, params.options ?? {});
      send({ id, result: { ok: true } });
      return;
    }
    if (method === "authMethods") {
      // auth.methods 的元数据投影(函数剥离;结构校验在父进程做)。
      const methods = hooks && hooks.auth && Array.isArray(hooks.auth.methods) ? hooks.auth.methods : [];
      send({ id, result: { methods: methods.map(projectMethod) } });
      return;
    }
    if (method === "authorize") {
      const methods = hooks && hooks.auth && Array.isArray(hooks.auth.methods) ? hooks.auth.methods : [];
      const m = methods[params.methodIndex];
      if (!m || typeof m !== "object") throw new Error("auth.methods[" + params.methodIndex + "] 不存在");
      if (typeof m.authorize !== "function") throw new Error("auth.methods[" + params.methodIndex + "] 没有 authorize 钩子");
      const controller = new AbortController();
      aborters.set(id, controller);
      try {
        const r = (await m.authorize(params.inputs ?? {}, { signal: controller.signal })) ?? {};
        if (r.type === "success" || r.type === "failed") {
          // api 型直接成功/失败(免浏览器)——原样回(函数字段剥掉,防意外泄漏)。
          send({ id, result: { outcome: r } });
          return;
        }
        if (r.method === "auto" && typeof r.callback === "function") {
          // oauth+auto:子进程里**立刻**完成回调,面板无需用户填 code
          // (magpie host.js:3547 的语义;回调闭包不过线)。
          const final = await r.callback(undefined, { signal: controller.signal });
          authCallbacks.delete(params.methodIndex);
          send({ id, result: { outcome: final ?? {} } });
          return;
        }
        if (r.method === "code" && typeof r.callback === "function") {
          // oauth+code:闭包留在子进程,把重定向元数据回给父进程。
          authCallbacks.set(params.methodIndex, r.callback);
          const meta = {};
          for (const [k, v] of Object.entries(r)) if (k !== "callback") meta[k] = v;
          send({ id, result: { redirect: meta } });
          return;
        }
        // 形状不规范(重定向没带闭包):剥函数后原样回,父进程的收窄函数会如实报
        // "无法识别/缺 callback" —— 不替插件圆谎。
        const meta = {};
        for (const [k, v] of Object.entries(r)) if (typeof v !== "function") meta[k] = v;
        send({ id, result: { redirect: meta } });
      } finally {
        aborters.delete(id);
      }
      return;
    }
    if (method === "callback") {
      // 优先用 authorize 暂存的闭包;其次方法条目自己的 callback 钩子。
      const methods = hooks && hooks.auth && Array.isArray(hooks.auth.methods) ? hooks.auth.methods : [];
      const m = methods[params.methodIndex];
      const cb =
        authCallbacks.get(params.methodIndex) ??
        (m && typeof m.callback === "function" ? m.callback : null);
      if (!cb) throw new Error("该登录方法没有待处理的回调(未 authorize 或已消费),请重新发起登录");
      const controller = new AbortController();
      aborters.set(id, controller);
      try {
        const result = await cb(params.code === undefined ? undefined : String(params.code), {
          signal: controller.signal,
        });
        authCallbacks.delete(params.methodIndex);
        send({ id, result: { outcome: result ?? {} } });
      } finally {
        aborters.delete(id);
      }
      return;
    }
    if (method === "models") {
      // provider.models(provider, {signal})——静态对象形态(非函数)也接(§0.4:
      // models 可为函数或静态表;插件把静态表挂在 hooks.provider.models 上时原样回)。
      const modelsFn = hooks && hooks.provider && typeof hooks.provider.models === "function" ? hooks.provider.models : null;
      if (!modelsFn) {
        const staticTable = hooks && hooks.provider ? hooks.provider.models : null;
        send({ id, result: { models: staticTable && typeof staticTable === "object" ? staticTable : null } });
        return;
      }
      const controller = new AbortController();
      aborters.set(id, controller);
      try {
        const result = await modelsFn(params.provider ?? {}, { signal: controller.signal });
        send({ id, result: { models: result ?? null } });
      } finally {
        aborters.delete(id);
      }
      return;
    }
    if (method === "load") {
      const opts = await optionsOf(params.account, params.provider);
      send({
        id,
        result: {
          baseURL: typeof opts.baseURL === "string" ? opts.baseURL : "",
          headers: opts.headers && typeof opts.headers === "object" ? opts.headers : {},
          hasFetch: typeof opts.fetch === "function",
        },
      });
      return;
    }
    if (method === "fetch") {
      const opts = await optionsOf(params.account, params.provider);
      const controller = new AbortController();
      inflight.set(id, controller);
      const headers = new Headers();
      if (opts.apiKey) headers.set("authorization", "Bearer " + String(opts.apiKey));
      if (opts.headers && typeof opts.headers === "object") {
        for (const [k, v] of Object.entries(opts.headers)) headers.set(k, String(v));
      }
      const init = params.init ?? {};
      if (init.headers) {
        const given = new Headers(init.headers);
        given.forEach((v, k) => headers.set(k, v));
      }
      const fetchFn = typeof opts.fetch === "function" ? opts.fetch : globalThis.fetch;
      const res = await fetchFn(params.input, { ...init, headers, signal: controller.signal });
      send({
        id,
        event: "head",
        status: res.status,
        statusText: res.statusText,
        headers: Object.fromEntries(res.headers.entries()),
      });
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length) {
            send({ id, event: "chunk", data: Buffer.from(value).toString("base64") });
          }
        }
      }
      inflight.delete(id);
      send({ id, result: null });
      return;
    }
    if (method === "abort") {
      // fetch 的 inflight 与登录/模型的 aborters 共用同一套语义(按请求 id 中断)。
      const c = inflight.get(params.id) ?? aborters.get(params.id);
      if (c) c.abort();
      send({ id, result: null });
      return;
    }
    throw new Error("unknown method " + method);
  } catch (err) {
    inflight.delete(id);
    send({ id, error: { message: err && err.message ? String(err.message) : String(err) } });
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  void handle(msg);
});
`;

interface PendingRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

interface StreamState {
  head: boolean;
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
  stream: ReadableStream<Uint8Array>;
  controller: ReadableStreamDefaultController<Uint8Array>;
}

function serializeInit(init: RequestInit | undefined): Record<string, unknown> {
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => {
    headers[key] = value;
  });
  return {
    method: init?.method ?? "GET",
    headers,
    ...(typeof init?.body === "string" ? { body: init.body } : {}),
  };
}

/**
 * Bun 子进程宿主。`create()` 会 spawn + init；之后 `load/fetch` 可并发。
 * ⚠️ 不暴露密钥：load 只回 baseURL/headers/hasFetch，apiKey 留在子进程里。
 */
export class BunPluginHost {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly tmpDir: string;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly streams = new Map<number, StreamState>();
  private nextId = 1;
  private closed = false;

  private constructor(opts: BunPluginHostOptions, bunPath: string) {
    this.tmpDir = mkdtempSync(join(tmpdir(), "as-one-bun-plugin-"));
    const script = join(this.tmpDir, "host.mjs");
    writeFileSync(script, HOST_SCRIPT, "utf8");
    this.child = spawn(bunPath, [script], {
      cwd: opts.cwd ?? tmpdir(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const rl = createInterface({ input: this.child.stdout });
    rl.on("line", (line) => this.onLine(line));
    this.child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) console.warn("[as-one] bun 插件宿主 stderr:", text.slice(0, 500));
    });
    this.child.on("exit", (code, signal) => {
      const err = new Error(`bun 插件宿主退出(code=${code ?? "null"}, signal=${signal ?? "null"})`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      for (const s of this.streams.values()) s.reject(err);
      this.streams.clear();
    });
  }

  static async create(opts: BunPluginHostOptions): Promise<BunPluginHost> {
    const bunPath = opts.bunPath ?? findBunExecutable();
    if (!bunPath) throw new Error("本机找不到 bun 可执行文件，无法加载 Bun 专属插件");
    const host = new BunPluginHost(opts, bunPath);
    try {
      await host.request("init", { spec: opts.spec, options: opts.options ?? {} });
    } catch (err) {
      host.close();
      throw err;
    }
    return host;
  }

  private write(msg: Record<string, unknown>): void {
    if (this.closed) return;
    this.child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  private onLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const id = typeof msg.id === "number" ? msg.id : -1;
    if (msg.event === "head") {
      const state = this.streams.get(id);
      if (!state || state.head) return;
      state.head = true;
      const headers = new Headers();
      const raw = msg.headers;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) headers.set(k, String(v));
      }
      state.resolve(
        new Response(state.stream, {
          status: typeof msg.status === "number" ? msg.status : 200,
          statusText: typeof msg.statusText === "string" ? msg.statusText : undefined,
          headers,
        }),
      );
      return;
    }
    if (msg.event === "chunk") {
      const state = this.streams.get(id);
      if (!state || typeof msg.data !== "string") return;
      state.controller.enqueue(new Uint8Array(Buffer.from(msg.data, "base64")));
      return;
    }
    const err = msg.error;
    if (err && typeof err === "object") {
      const message = String((err as Record<string, unknown>).message ?? "bun 插件宿主错误");
      const state = this.streams.get(id);
      if (state) {
        this.streams.delete(id);
        if (!state.head) state.reject(new Error(message));
        else state.controller.error(new Error(message));
      }
      const pending = this.pending.get(id);
      if (pending) {
        this.pending.delete(id);
        pending.reject(new Error(message));
      }
      return;
    }
    if ("result" in msg) {
      const state = this.streams.get(id);
      if (state) {
        this.streams.delete(id);
        state.controller.close();
        return;
      }
      const pending = this.pending.get(id);
      if (pending) {
        this.pending.delete(id);
        pending.resolve((msg.result ?? {}) as Record<string, unknown>);
      }
    }
  }

  private request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  /**
   * 带超时 + AbortSignal 的 RPC（登录/模型用）。
   *
   * 与既有 request 的差别：①超时先 abort 子进程侧的在途调用（插件支持 signal
   * 时能省掉无谓等待）再 reject；②调用方取消（面板的「取消登录」）同样传播。
   * 超时/取消后子进程的迟到回复找不到 pending，自然被忽略 —— 不会串话。
   */
  private rpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const fail = (err: Error): void => {
        this.pending.delete(id);
        cleanup();
        // 中断子进程侧的在途调用（消息 id 是新的，回复会被忽略，不会串话）。
        this.write({ id: this.nextId++, method: "abort", params: { id } });
        reject(err);
      };
      const onAbort = (): void => fail(new Error("已取消"));
      timer = setTimeout(() => fail(new Error(`bun 插件宿主 ${method} 超时（${Math.round(timeoutMs / 1000)}s）`)), timeoutMs);
      (timer as ReturnType<typeof setTimeout>).unref?.();
      if (signal) {
        if (signal.aborted) {
          fail(new Error("已取消"));
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      const entry = this.pending.get(id)!;
      this.pending.set(id, {
        resolve: (value) => {
          cleanup();
          entry.resolve(value);
        },
        reject: (err) => {
          cleanup();
          entry.reject(err);
        },
      });
      this.write({ id, method, params });
    });
  }

  /** auth.methods 元数据投影（子进程剥离函数字段后的 JSON 安全形状）。 */
  async authMethods(): Promise<unknown> {
    const result = await this.rpc("authMethods", {}, RPC_AUTH_METHODS_TIMEOUT_MS);
    return result.methods ?? [];
  }

  /** 发起 authorize（api/oauth 两型；重定向的 callback 闭包留在子进程）。 */
  async authorize(
    methodIndex: number,
    inputs: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const result = await this.rpc("authorize", { methodIndex, inputs }, RPC_AUTHORIZE_TIMEOUT_MS, signal);
    // 子进程回 {outcome: 最终结果}（api 成功 / oauth+auto 已回调）或
    // {redirect: 重定向元数据}（oauth+code）—— 两种都直接喂父侧状态机收窄。
    return result.outcome ?? result.redirect ?? null;
  }

  /** 提交 code：调子进程里暂存的回调闭包（或方法条目自己的 callback 钩子）。 */
  async callback(methodIndex: number, code: string | undefined, signal?: AbortSignal): Promise<unknown> {
    const result = await this.rpc(
      "callback",
      { methodIndex, code: code ?? null },
      RPC_CALLBACK_TIMEOUT_MS,
      signal,
    );
    return result.outcome ?? null;
  }

  /** 调 provider.models 列模型（函数或静态表都接）。 */
  async models(
    provider: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    const result = await this.rpc("models", { provider }, RPC_MODELS_TIMEOUT_MS, signal);
    const models = result.models;
    return models && typeof models === "object" && !Array.isArray(models)
      ? (models as Record<string, unknown>)
      : null;
  }

  /** 调插件 auth.loader，拿 baseURL/headers（不把 apiKey 带回父进程）。 */
  async load(account: Record<string, unknown>, provider: Record<string, unknown>): Promise<BunPluginLoadResult> {
    const result = await this.request("load", { account, provider });
    return {
      baseURL: typeof result.baseURL === "string" ? result.baseURL : "",
      headers:
        result.headers && typeof result.headers === "object" && !Array.isArray(result.headers)
          ? (result.headers as Record<string, string>)
          : {},
      hasFetch: result.hasFetch === true,
    };
  }

  /** 委托一次请求；返回可流式读取的 Response。 */
  fetch(account: Record<string, unknown>, provider: Record<string, unknown>, input: string, init?: RequestInit): Promise<Response> {
    const id = this.nextId++;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      cancel: () => {
        this.write({ id, method: "abort", params: { id } });
      },
    });
    return new Promise<Response>((resolve, reject) => {
      this.streams.set(id, { head: false, resolve, reject, stream, controller });
      const abort = (): void => {
        this.write({ id, method: "abort", params: { id } });
      };
      if (init?.signal) {
        if (init.signal.aborted) abort();
        else init.signal.addEventListener("abort", abort, { once: true });
      }
      this.write({
        id,
        method: "fetch",
        params: { account, provider, input, init: serializeInit(init) },
      });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.child.kill();
    } catch {
      /* 已退出 */
    }
    try {
      rmSync(this.tmpDir, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败不影响主流程 */
    }
  }
}
