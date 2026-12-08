import {
  onUserMessage,
  setReplyChannel
} from "./chunk-EDJVPMBH.js";
import "./chunk-DOFPR7X3.js";

// src/bot-session-tools.ts
var name = "@bvbhu/as-one/bot-session-tools";
var inject = ["tools"];
function apply(ctx) {
  const channelOf = () => ctx.get("asOneBotChannel");
  let replyChannelWarned = false;
  setReplyChannel(
    {
      send: async (route, text, opts) => {
        const ch = channelOf();
        if (!ch || typeof ch.send !== "function") {
          if (!replyChannelWarned) {
            replyChannelWarned = true;
            ctx.logger?.warn?.(
              "[as-one] asOneBotChannel 未就绪（bot-channel 行初始化失败），QQ 回复发送将失败；重启 DSH 恢复"
            );
          }
          throw new Error(
            "QQ 通道未就绪：as-one 的 bot-channel 行没提供 asOneBotChannel（通常是插件重载后初始化失败）。重启 DSH 即可恢复"
          );
        }
        return ch.send(route, text, opts);
      },
      // 用户 2026-12-03 09:24 定案：模型回复正文一律转图片。这里只做
      // 窄代理，不判绑定/权限；控制器回执不经本通道。
      sendImage: async (route, png) => {
        const ch = channelOf();
        if (!ch || typeof ch.sendImage !== "function") {
          throw new Error(
            "QQ 通道未就绪：as-one 的 bot-channel 行没提供 asOneBotChannel.sendImage（通常是插件重载后初始化失败）。重启 DSH 即可恢复"
          );
        }
        return ch.sendImage(route, png);
      }
    },
    {
      warn: (...args) => {
        const log = ctx.logger?.warn;
        if (!log) return;
        log(args[0], ...args.slice(1));
      }
    }
  );
  ctx.effect(() => {
    const offEvent = ctx.on("session/event", (session, event) => {
      const ev = event;
      if (ev?.type !== "user/message") return;
      const ref = session;
      const sessionId = typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
      if (sessionId === "") return;
      onUserMessage(sessionId, ev?.data?.message?.source?.rpcId);
    });
    return () => {
      offEvent();
    };
  });
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=bot-session-tools.js.map
