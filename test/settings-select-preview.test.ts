import { describe, expect, it } from "vitest";
import { previewUrlOf } from "../panel-ui/components/SettingsSelect.js";

// 声音文件选择弹窗试听：候选值 → 可播放 URL 的解析（与服务端 chimeSoundOf 同口径，
// src/bot-notify-row.ts:502-514）。组件挂载测试不可行（vitest 无 jsdom 环境，
// 见 vitest.config.ts environment:"node"），故对纯函数做单测。

describe("previewUrlOf", () => {
  it("内置音名 → /as-one/chime/sounds/<文件名>（与服务端 BUILTIN_SOUNDS 同源）", () => {
    expect(previewUrlOf("done")).toBe("/as-one/chime/sounds/chime-done.mp3");
    expect(previewUrlOf("question")).toBe("/as-one/chime/sounds/chime-question.mp3");
    expect(previewUrlOf("error")).toBe("/as-one/chime/sounds/chime-error.mp3");
    expect(previewUrlOf("bubble")).toBe("/as-one/chime/sounds/bubble-chime.wav");
    expect(previewUrlOf("ringtone")).toBe("/as-one/chime/sounds/turn-music-ringtone.mp3");
    expect(previewUrlOf("notify-turn")).toBe("/as-one/chime/sounds/sound-notify-turn.wav");
    expect(previewUrlOf("notify-intervention")).toBe("/as-one/chime/sounds/sound-notify-intervention.wav");
    // 比较用小写，服务端同样小写匹配。
    expect(previewUrlOf("DONE")).toBe("/as-one/chime/sounds/chime-done.mp3");
  });

  it("http(s) URL 原样使用", () => {
    expect(previewUrlOf("https://example.com/a.mp3")).toBe("https://example.com/a.mp3");
    expect(previewUrlOf("http://127.0.0.1:9/x.wav")).toBe("http://127.0.0.1:9/x.wav");
  });

  it("绝对/~ 路径 → /as-one/chime/external?path=<编码原文>", () => {
    expect(previewUrlOf("/tmp/a.mp3")).toBe("/as-one/chime/external?path=%2Ftmp%2Fa.mp3");
    // encodeURIComponent 不编码 ~（unreserved mark），与服务端构造 URL 同口径。
    expect(previewUrlOf("~/Music/song.mp3")).toBe("/as-one/chime/external?path=~%2FMusic%2Fsong.mp3");
    expect(previewUrlOf("C:\\Sounds\\a.mp3")).toBe("/as-one/chime/external?path=C%3A%5CSounds%5Ca.mp3");
    expect(previewUrlOf("D:/sounds/b.mp3")).toBe("/as-one/chime/external?path=D%3A%2Fsounds%2Fb.mp3");
  });

  it("none/空/无法识别的值 → null（不出试听按钮）", () => {
    expect(previewUrlOf("none")).toBeNull();
    expect(previewUrlOf("")).toBeNull();
    expect(previewUrlOf("   ")).toBeNull();
    expect(previewUrlOf("随便写的音效名")).toBeNull();
    expect(previewUrlOf("chime-done.mp3")).toBeNull();
  });
});
