import { describe, expect, it } from "vitest";
import { assertAuthorizedModel } from "../model-authorization.js";

describe("provider model authorization", () => {
  it("allows only a complete identity matching the priced model", () => {
    expect(assertAuthorizedModel("openai/gpt-4.1", { provider: "openai", id: "gpt-4.1" })).toBe("openai/gpt-4.1");
    expect(() => assertAuthorizedModel("openai/gpt-4.1", { provider: "anthropic", id: "claude-sonnet" })).toThrow(/unpriced model/);
    expect(() => assertAuthorizedModel("openai/gpt-4.1", { provider: "openai" })).toThrow(/incomplete model identity/);
    expect(() => assertAuthorizedModel("openai/gpt-4.1", undefined)).toThrow(/without model identity/);
  });
});
