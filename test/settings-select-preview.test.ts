import { describe, expect, it } from "vitest";
import { canPreviewSound } from "../panel-ui/components/SettingsSelect.js";

// 声音文件选择弹窗试听（用户 2026-12-02 报「桌面应用无法试听」修复）：
// 旧 previewUrlOf 拼根相对 URL（/as-one/chime/sounds/...），在 dsh-app://app/
// origin 下不转发 webServer 路由，必然 MEDIA_ERR_SRC_NOT_SUPPORTED；改走
// 面板 API readChimeAsset 取字节后 Blob 播放（异步路径，组件挂载测试不可行，
// 见 vitest.config.ts environment:"node"，故对纯函数做单测）。

describe("canPreviewSound", () => {
  it("内置音名可播（与服务端 BUILTIN_SOUNDS 同源映射）", () => {
    expect(canPreviewSound("done")).toBe(true);
    expect(canPreviewSound("question")).toBe(true);
    expect(canPreviewSound("error")).toBe(true);
    expect(canPreviewSound("bubble")).toBe(true);
    expect(canPreviewSound("ringtone")).toBe(true);
    expect(canPreviewSound("notify-turn")).toBe(true);
    expect(canPreviewSound("notify-intervention")).toBe(true);
    // 比较用小写，服务端同样小写匹配。
    expect(canPreviewSound("DONE")).toBe(true);
  });

  it("http(s) URL 可播", () => {
    expect(canPreviewSound("https://example.com/a.mp3")).toBe(true);
    expect(canPreviewSound("http://127.0.0.1:9/x.wav")).toBe(true);
  });

  it("绝对/~ 路径可播（走面板 API 取字节，expandHome 在服务端做）", () => {
    expect(canPreviewSound("/tmp/a.mp3")).toBe(true);
    expect(canPreviewSound("~/Music/song.mp3")).toBe(true);
    expect(canPreviewSound("C:\\Sounds\\a.mp3")).toBe(true);
    expect(canPreviewSound("D:/sounds/b.mp3")).toBe(true);
  });

  it("none/空/无法识别的值不可播（不出试听按钮）", () => {
    expect(canPreviewSound("none")).toBe(false);
    expect(canPreviewSound("")).toBe(false);
    expect(canPreviewSound("   ")).toBe(false);
    expect(canPreviewSound("随便写的音效名")).toBe(false);
    expect(canPreviewSound("chime-done.mp3")).toBe(false);
  });
});
