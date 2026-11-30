import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

test("Pi manifest and legacy wrapper each load one adapter per runtime", async () => {
  const root = new URL("../", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  assert.deepEqual(manifest.pi.extensions, ["./src/index.ts"]);
  const entry = fileURLToPath(new URL(manifest.pi.extensions[0], root));
  const fixture = await mkdtemp(join(tmpdir(), "kg-loader-"));
  try {
    await mkdir(join(fixture, "src"));
    await writeFile(join(fixture, "package.json"), JSON.stringify({ pi: { extensions: ["./src/loader.ts"] } }));
    await writeFile(join(fixture, "src/loader.ts"), `export { default } from ${JSON.stringify(entry)};\n`);
    const legacy = JSON.parse(await readFile(join(fixture, "package.json"), "utf8"));
    const load = createJiti(import.meta.url);
    for (const path of [entry, join(fixture, legacy.pi.extensions[0])]) {
      const { default: adapter } = await load.import(path) as any;
      for (let runtime = 0; runtime < 2; runtime++) {
        const tools: string[] = [], commands: string[] = [];
        let shutdown: any;
        adapter({ registerTool(t: any) { tools.push(t.name); }, registerCommand(n: string) { commands.push(n); }, on(n: string, fn: any) { if (n === "session_shutdown") shutdown = fn; } });
        assert.deepEqual(tools, ["knowledge_graph", "mnemos_edit_ontology"]);
        assert.deepEqual(commands, ["kg"]);
        await shutdown();
      }
    }
  } finally { await rm(fixture, { recursive: true, force: true }); }
});
