import { describe, expect, it } from "vitest";
import { parseWebSocketRequestTarget } from "../ws-request-target.js";

describe("WebSocket origin-form request target", () => {
  it("parses legitimate terminal, badge, and CLI-session routes without a Host header", () => {
    expect(parseWebSocketRequestTarget("/api/terminal/ws?sessionId=s%2F1")?.searchParams.get("sessionId")).toBe("s/1");
    expect(parseWebSocketRequestTarget("/api/ws?projectId=demo")?.searchParams.get("projectId")).toBe("demo");
    const url = parseWebSocketRequestTarget("/api/cli-sessions/ws?sessionId=abc&ticket=def");
    expect(url?.pathname).toBe("/api/cli-sessions/ws");
    expect(url?.searchParams.get("ticket")).toBe("def");
    expect(url?.origin).toBe("http://localhost");
    expect(parseWebSocketRequestTarget(undefined)?.pathname).toBe("/");
  });

  it("rejects absolute, protocol-relative, backslash, control and overlong targets", () => {
    for (const invalid of [
      "https://elsewhere.example/api/ws",
      "//elsewhere.example/api/ws",
      "/\\elsewhere.example/api/ws",
      "\\evil.example\\api\\ws",
      "api/ws",
      "/api/ws\r\nInjected: yes",
      "/api/ws\u0000",
      "/" + "x".repeat(65_537),
    ]) expect(parseWebSocketRequestTarget(invalid)).toBeUndefined();
  });

  it("does not change the target authority when parsing an ordinary path", () => {
    for (const target of ["/api/ws", "/api/terminal/ws", "/api/cli-sessions/ws"]) {
      const parsed = parseWebSocketRequestTarget(target);
      expect(parsed?.origin).toBe("http://localhost");
      expect(parsed?.pathname).toBe(target);
    }
  });
});
