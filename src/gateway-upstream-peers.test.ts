import { describe, expect, it } from "vitest";
import { preparePeer } from "./gateway-upstream-peers.js";

describe("preparePeer: 通用 responses 协议", () => {
  const vault = {
    secret: async () => "sk-test",
    get: async () => ({ raw: {} }),
  };

  it("base_url 填到 /v1 时拼出 /responses（不沿用 chat/completions）", async () => {
    const peer = await preparePeer(
      {
        endpoint: {
          protocol: "responses",
          provider: "acme",
          baseUrl: "https://api.example.com/v1/",
          credentialKey: ["acme", "u1"],
        },
      } as never,
      vault as never,
    );
    expect(peer.url).toBe("https://api.example.com/v1/responses");
    expect(peer.headers.Authorization).toBe("Bearer sk-test");
  });

  it("base_url 已含 /responses 时不重复追加", async () => {
    const peer = await preparePeer(
      {
        endpoint: {
          protocol: "responses",
          provider: "acme",
          baseUrl: "https://api.example.com/v1/responses",
          credentialKey: ["acme", "u1"],
        },
      } as never,
      vault as never,
    );
    expect(peer.url).toBe("https://api.example.com/v1/responses");
  });
});
