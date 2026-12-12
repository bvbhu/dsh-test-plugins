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
 * 边界：只覆盖 provider 插件的 loader/fetch；`usage/refresh/checkin` 等 magpie
 * 专有钩子、credit 流控、多账号 scope 暂未实现（见回报的未覆盖清单）。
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
  return !!value && typeof value === "object" && "auth" in value;
}

async function resolveHooks(mod, options) {
  const call = async (fn) => {
    const h = await fn(input, options);
    return isHooks(h) ? h : null;
  };
  if (typeof mod === "function") {
    const h = await call(mod);
    if (h) return h;
  } else if (mod && typeof mod === "object") {
    if (isHooks(mod)) return mod;
    const candidates = [mod.default, mod.server, ...Object.values(mod).filter((v) => typeof v === "function")];
    for (const fn of candidates) {
      if (typeof fn !== "function") continue;
      const h = await call(fn);
      if (h) return h;
    }
  }
  throw new Error("plugin exports no auth hooks");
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

async function handle(msg) {
  const { id, method, params } = msg;
  try {
    if (method === "init") {
      const mod = await import(pathToFileURL(params.spec).href);
      hooks = await resolveHooks(mod, params.options ?? {});
      send({ id, result: { ok: true } });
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
      const c = inflight.get(params.id);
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
