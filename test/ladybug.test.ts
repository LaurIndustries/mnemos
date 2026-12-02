import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ladybugPackageFor } from "../src/ladybug.js";

test("all supported targets select the pinned official LadybugDB packages", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const expected = [["linux", "x64"], ["linux", "arm64"], ["darwin", "x64"], ["darwin", "arm64"], ["win32", "x64"]];
  const packages = expected.map(([platform, arch]) => {
    const name = ladybugPackageFor(platform!, arch!);
    assert.equal(name, `@ladybugdb/core-${platform}-${arch}`);
    assert.equal(manifest.optionalDependencies[name], "0.22.3");
    return name;
  });
  assert.deepEqual(Object.keys(manifest.optionalDependencies).filter(name => name.startsWith("@ladybugdb/")).sort(), packages.sort());
  assert.throws(() => ladybugPackageFor("freebsd", "x64"), /no prebuilt Mnemos package for freebsd-x64/);
});

test("loading the module without optional packages is lazy and gives a useful error when opened", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-no-native-"));
  const isolated = join(dir, "ladybug.mts");
  try {
    await copyFile(new URL("../src/ladybug.ts", import.meta.url), isolated);
    // An empty install shadows any real package in a parent node_modules when
    // TMPDIR is inside the working tree. Resolution fails without loading code.
    const pkg = join(dir, "node_modules", ladybugPackageFor(process.platform, process.arch));
    await mkdir(pkg, { recursive: true });
    await writeFile(join(pkg, "package.json"), JSON.stringify({ main: "./missing.js", exports: "./missing.js" }));
    // Crashes or eager binary loading would fail the import before the assertion.
    const { loadLadybug } = await import(pathToFileURL(isolated).href);
    assert.throws(() => loadLadybug(), /is missing.*--include=optional/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
