import { connect as netConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { randomBytes } from "node:crypto";
import type { Socket } from "node:net";

/** 解析后的 WS 连接参数（供 MiniWebSocket 与单测共用）。 */
export interface WsUrlParts {
  /** wss:// → true（走 node:tls），ws:// → false（走 node:net）。 */
  secure: boolean;
  host: string;
  port: number;
  /** path + query（SnowLuma OneBot 的 access_token 走 query，丢了握手会被拒）。 */
  path: string;
}

/**
 * 解析 ws:// / wss:// URL。
 *
 * 用户 m11099 定案（2026-12-01，QQ 官方机器人迁移）：官方网关是
 * `wss://api.sgroup.qq.com/websocket`，MiniWebSocket 原来只认 `ws://`，
 * 这里把 scheme/默认端口（ws→80 / wss→443）解析独立成纯函数，TLS 分支
 * 在 connect() 里按 secure 选 node:tls；ws:// 行为不变。
 */
export function parseWsUrl(url: string): WsUrlParts {
  const m = /^(wss?):\/\/([^/:]+)(?::(\d+))?([^?]*)(?:\?(.*))?$/.exec(url.trim());
  if (!m) throw new Error(`MiniWebSocket: bad url ${url}`);
  const secure = m[1] === "wss";
  const port = m[3] ? Number(m[3]) : secure ? 443 : 80;
  return { secure, host: m[2], port, path: m[4] + (m[5] ? `?${m[5]}` : "") };
}

/**
 * 极简 OneBot WS 客户端（RFC 6455 客户端侧子集）：纯 node:net/node:tls 实现，不引 ws 包。
 * 原因：引 CJS 依赖会让 esbuild 产物带上 __require shim，宿主按 ESM import
 * 加载行模块时 "Dynamic require of ... is not supported" 直接炸（重启后整行
 * 加载失败，SL 永远拉不起来）。覆盖：握手、文本帧收发（分片重组）、
 * ping→pong、close、断线 error。
 */
class MiniWebSocket {
  private sock: Socket | null = null;
  private state = 0; // 0 CONNECTING 1 OPEN 2 CLOSING 3 CLOSED
  private buf: Buffer = Buffer.alloc(0);
  private handshaking = true;
  private fragments: Buffer[] = [];
  private readonly listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
  private readonly host: string;
  private readonly port: number;
  private readonly path: string;
  private readonly secure: boolean;

  constructor(url: string) {
    const parts = parseWsUrl(url);
    this.host = parts.host;
    this.port = parts.port;
    this.path = parts.path;
    this.secure = parts.secure;
    this.connect();
  }

  get readyState(): number {
    return this.state;
  }

  on(event: string, fn: (...args: unknown[]) => void): this {
    (this.listeners[event] ??= []).push(fn);
    return this;
  }

  off(event: string, fn: (...args: unknown[]) => void): this {
    const arr = this.listeners[event];
    if (arr) this.listeners[event] = arr.filter((f) => f !== fn);
    return this;
  }

  send(data: string): void {
    this.writeFrame(0x1, Buffer.from(data, "utf8"));
  }

  close(): void {
    if (this.state === 2 || this.state === 3) return;
    this.state = 2;
    try {
      this.writeFrame(0x8, Buffer.alloc(0));
    } catch {}
    this.destroy();
  }

  private connect(): void {
    // wss:// 走 TLS（servername=host，SNI 必需）；ws:// 保持原样。
    const sock = this.secure
      ? tlsConnect({ host: this.host, port: this.port, servername: this.host })
      : netConnect({ host: this.host, port: this.port });
    this.sock = sock;
    sock.on("error", (err: Error) => {
      this.state = 3;
      this.emit("error", err);
      this.destroy();
    });
    sock.on("data", (chunk: Buffer) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
      if (this.handshaking) this.parseHandshake();
      else this.parseFrames();
    });
    sock.on("close", () => {
      this.state = 3;
      this.emit("close");
      this.destroy();
    });
    sock.on("secureConnect", () => {
      if (this.secure) this.sendHandshake();
    });
    sock.on("connect", () => {
      if (!this.secure) this.sendHandshake();
    });
  }

  /** 发 RFC 6455 升级请求（ws/wss 共用；TLS 在 secureConnect 后才发）。 */
  private sendHandshake(): void {
    const sock = this.sock;
    if (!sock) return;
    const hostHeader =
      (this.secure && this.port === 443) || (!this.secure && this.port === 80)
        ? this.host
        : `${this.host}:${this.port}`;
    const key = randomBytes(16).toString("base64");
    sock.write(
      `GET ${this.path} HTTP/1.1\r\nHost: ${hostHeader}\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
  }

  private parseHandshake(): void {
    const idx = this.buf.indexOf("\r\n\r\n");
    if (idx === -1) {
      if (this.buf.length > 16 * 1024) this.fail(new Error("handshake header too long"));
      return;
    }
    const head = this.buf.subarray(0, idx).toString();
    this.buf = this.buf.subarray(idx + 4);
    this.handshaking = false;
    if (!/^HTTP\/1\.1 101/.test(head)) {
      this.fail(new Error(`handshake rejected: ${head.split("\r\n")[0]}`));
      return;
    }
    this.state = 1;
    this.emit("open");
    this.parseFrames();
  }

  private parseFrames(): void {
    while (this.buf.length >= 2) {
      const fin = (this.buf[0] & 0x80) !== 0;
      const opcode = this.buf[0] & 0x0f;
      const lenByte = this.buf[1];
      let payloadLen = lenByte & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (this.buf.length < 4) return;
        payloadLen = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) return;
        payloadLen = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.buf.length < offset + payloadLen) return;
      const payload = this.buf.subarray(offset, offset + payloadLen);
      this.buf = this.buf.subarray(offset + payloadLen);
      this.handleFrame(fin, opcode, payload);
    }
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 0x9) {
      this.writeFrame(0xa, payload); // ping → pong
      return;
    }
    if (opcode === 0xa) return; // pong
    if (opcode === 0x8) {
      if (this.state !== 2) {
        this.writeFrame(0x8, payload);
        this.state = 3;
        this.emit("close");
      }
      this.destroy();
      return;
    }
    if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
      this.fragments.push(payload);
      if (fin) {
        const text = Buffer.concat(this.fragments).toString("utf8");
        this.fragments = [];
        this.state = 1;
        this.emit("message", { data: text });
      }
    }
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    if (!this.sock || this.state === 3) return;
    const mask = randomBytes(4);
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
    let header: Buffer;
    if (payload.length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    this.sock.write(Buffer.concat([header, mask, masked]));
  }

  private fail(err: Error): void {
    this.state = 3;
    this.emit("error", err);
    this.destroy();
  }

  private destroy(): void {
    this.sock?.destroy();
    this.sock = null;
  }

  private emit(event: string, ...args: unknown[]): void {
    for (const fn of this.listeners[event] ?? []) fn(...args);
  }
}


export { MiniWebSocket };
