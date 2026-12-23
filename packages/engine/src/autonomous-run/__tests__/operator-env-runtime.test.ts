/** P-06/P-07: fail closed before running dependency installation when Node is unavailable. */
import { describe, expect, it } from "vitest";
import { operatorEnvironments, OperatorEnvError } from "../operator-env.js";

const common = {
  root: "/tmp/fusion-operator-runtime-check",
  installCommand: "npm ci --offline",
  env: { PATH: "/usr/bin:/bin" },
  hide: ["/tmp/fusion-operator-runtime-check"],
  timeoutMs: () => 1000,
};

describe("operator-controlled Node environment runtime authorization", () => {
  it("refuses a Node behavioral dependency install without approved runtime", () => {
    expect(() => operatorEnvironments({ ...common, nodeRuntime: true })).toThrow(OperatorEnvError);
    expect(() => operatorEnvironments({ ...common, nodeRuntime: true })).toThrow(/approved sandbox runtime/);
  });

  it("preserves the existing Python-only behavior when Node is not requested", () => {
    expect(operatorEnvironments({ ...common, nodeRuntime: false }).prepare).toBeTypeOf("function");
  });

  it("supports an explicitly approved runtime without host-distribution blanket mounts", () => {
    const runtime = {
      bin: "/tmp/fusion-runtime/bin",
      files: ["/opt/node/bin/node"],
      dirs: ["/tmp/fusion-runtime/bin"],
      env: { npm_config_offline: "true" },
      tools: { node: "v22.24.0" },
    };
    expect(operatorEnvironments({ ...common, nodeRuntime: true, runtime }).prepare).toBeTypeOf("function");
  });
});
