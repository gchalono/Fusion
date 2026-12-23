// FNXC:AutonomousRunSandbox 2026-12-21-21:47: exercise actual TypeScript sources on Node 24 without a package install.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
export const src = new URL("../packages/engine/src/autonomous-run/", import.meta.url);
registerHooks({
  resolve(name, context, next) {
    if (name.startsWith(".") && name.endsWith(".js") && context.parentURL) {
      const url = new URL(name.slice(0, -3) + ".ts", context.parentURL);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(name, context);
  },
});
