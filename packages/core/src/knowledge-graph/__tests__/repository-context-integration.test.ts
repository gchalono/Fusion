import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildKnowledgeGraph } from "../graph-builder.js";
import { loadArtifacts } from "../graph-store.js";
import { buildRepositoryContext } from "../repository-context.js";

describe("repository context with real graph extraction", () => {
  it("discovers a multi-file implementation, dependency and reverse importer, and respects a refresh", async () => {
    const root = await mkdtemp(join(tmpdir(), "fusion-context-fixture-"));
    try {
      const dir = join(root, ".graph");
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src/checkout.ts"), 'import { tax } from "./tax.js";\nexport const checkout = (price: number) => price + tax(price);\n');
      await writeFile(join(root, "src/tax.ts"), 'export const tax = (price: number) => price / 10;\n');
      await writeFile(join(root, "src/receipt.ts"), 'import { checkout } from "./checkout.js";\nexport const receipt = checkout;\n');
      await writeFile(join(root, "src/unrelated.ts"), 'export const unrelated = 0;\n');
      const options = { projectRoot: root, graphDir: dir, discovery: { sourceRoots: ["src"] } };
      await buildKnowledgeGraph(options);
      const loaded = await loadArtifacts(dir);
      if (!loaded.ok) throw new Error(loaded.recoveryReason);
      const contextOptions = { objective: "checkout", allowedPaths: ["src/checkout.ts", "src/tax.ts", "src/receipt.ts", "src/unrelated.ts"] };
      const first = buildRepositoryContext(loaded.graph, contextOptions);
      expect(first.files.map(item => item.path)).toEqual(["src/checkout.ts", "src/receipt.ts", "src/tax.ts"]);
      expect(first.files[0]?.symbols).toContainEqual({ name: "checkout", line: 2, kind: "variable" });
      await writeFile(join(root, "src/checkout.ts"), 'export const checkout = (price: number) => price;\n');
      const refreshed = await buildKnowledgeGraph(options);
      expect(buildRepositoryContext(refreshed.graph, contextOptions).files.map(item => item.path)).toEqual(["src/checkout.ts", "src/receipt.ts"]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
