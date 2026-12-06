import { describe, expect, it } from "vitest";
import { canPreviewSound, shouldShowPreviewButton } from "../panel-ui/components/SettingsSelect.js";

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

// 用户 2026-12-06 报「字体路径候选里每个字体文件都冒出『▶ 试听』按钮」：
// canPreviewSound 是「值像音源路径」的启发式判断，字体绝对路径同样命中。
// 改成显式开关 soundPreview：只有真音源字段传 true，字体路径不传 → 不出按钮。
describe("shouldShowPreviewButton", () => {
  it("显式打开且值可播时才出试听按钮", () => {
    expect(shouldShowPreviewButton(true, "done")).toBe(true);
    expect(shouldShowPreviewButton(true, "C:\\Sounds\\a.mp3")).toBe(true);
    expect(shouldShowPreviewButton(true, "~/Music/song.mp3")).toBe(true);
  });

  it("未显式打开（soundPreview=false）一律不出按钮，字体路径即此情形", () => {
    expect(shouldShowPreviewButton(false, "C:\\Windows\\Fonts\\a.ttf")).toBe(false);
    expect(shouldShowPreviewButton(false, "done")).toBe(false);
    expect(shouldShowPreviewButton(false, "")).toBe(false);
  });

  it("显式打开但值不可播时也不出按钮", () => {
    expect(shouldShowPreviewButton(true, "")).toBe(false);
    expect(shouldShowPreviewButton(true, "none")).toBe(false);
    expect(shouldShowPreviewButton(true, "随便写的音效名")).toBe(false);
  });
});
