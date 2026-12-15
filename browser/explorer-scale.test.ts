import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLadybug, type QueryResult } from "../src/ladybug.js";
import { chromium, type Page } from "playwright";
import type { MultiDirectedGraph } from "graphology";
import type Sigma from "sigma";
import { GraphStore } from "../src/store.js";
import { SharedGraphStore } from "../src/shared-store.js";
import { startTestService, stopService } from "../test/service-helpers.js";

const lbug = loadLadybug();

declare const graphView: { graph: MultiDirectedGraph; renderer: Sigma };
process.env.MNEMOS_PORT = "0";
delete process.env.MNEMOS_EXPLORER;

async function seed(path: string) {
  const store = new GraphStore(path);
  try { await store.snapshot(); } finally { await store.close(); }
  // Use native bulk queries to prepare the fixture; the browser reads via the
  // normal HTTP endpoint and a separate service process, with no route stubs.
  const db = new lbug.Database(path, 256 * 1024 * 1024);
  const conn = new lbug.Connection(db);
  const run = async (query: string) => (await conn.query(query) as QueryResult).close();
  try {
    for (const [type, prefix, attrs] of [["Project", "project", ""], ["Repo", "repo", ", kind: 'generic'"],
      ["Environment", "environment", ", stage: 'nonproduction'"], ["K8sContext", "context", ""], ["AzureSubscription", "subscription", ""]]) {
      await run(`UNWIND range(0, 3999) AS i CREATE (:${type} {id: '${prefix}-' + CAST(i AS STRING), name: '${prefix} ' + CAST(i AS STRING)${attrs}})`);
    }
    for (const [from, fromPrefix, edge, to, toPrefix] of [["Project", "project", "HAS_REPO", "Repo", "repo"],
      ["Repo", "repo", "TARGETS", "Environment", "environment"], ["K8sContext", "context", "IN_ENVIRONMENT", "Environment", "environment"],
      ["AzureSubscription", "subscription", "IN_ENVIRONMENT", "Environment", "environment"]]) {
      await run(`UNWIND range(0, 3999) AS i MATCH (a:${from}), (b:${to})
        WHERE a.id = '${fromPrefix}-' + CAST(i AS STRING) AND b.id = '${toPrefix}-' + CAST(i AS STRING)
        CREATE (a)-[:${edge} {source: 'scale fixture'}]->(b)`);
    }
    await run(`MATCH (a:Project {id: 'project-0'}), (b:Repo) WHERE b.id <> 'repo-0'
      CREATE (a)-[:HAS_REPO {source: 'scale fixture'}]->(b)`);
    await run(`MATCH (a:Project {id: 'project-1'}), (b:Repo {id: 'repo-0'})
      CREATE (a)-[:HAS_REPO {source: 'scale fixture'}]->(b)`);
  } finally { await conn.close(); await db.close(); }
}

const nextPaint = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

test("explorer loads 20,000 nodes and 20,000 edges and clusters by type by default", { timeout: 150_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-scale-"));
  const store = new SharedGraphStore(join(dir, "graph.lbug"));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const seedStart = performance.now();
    await seed(store.path);
    const seedMs = performance.now() - seedStart;
    await startTestService(store.path);
    const url = new URL("overview.html", await store.url()).href;
    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ["--enable-unsafe-swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const started = performance.now();
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("20000 total relationships"));
    await nextPaint(page);
    const initialMs = performance.now() - started;
    const clusters = await page.evaluate(() => {
      const { graph, renderer } = graphView;
      if (!renderer || renderer.getWebGLContext().isContextLost()) throw new Error("Expected a working Sigma.js WebGL renderer");
      const groups = new Map<string, { minX: number; maxX: number; minY: number; maxY: number; count: number }>();
      renderer.getGraph().forEachNode((_id, { type, x, y }) => {
        const box = groups.get(type) ?? { minX: x, maxX: x, minY: y, maxY: y, count: 0 };
        box.minX = Math.min(box.minX, x); box.maxX = Math.max(box.maxX, x);
        box.minY = Math.min(box.minY, y); box.maxY = Math.max(box.maxY, y);
        box.count++;
        groups.set(type, box);
      });
      return { nodes: graph.order, edges: graph.size, boxes: [...groups.values()] };
    });
    assert.equal(clusters.nodes, 20_000);
    assert.equal(clusters.edges, 20_000);
    assert.equal(clusters.boxes.length, 5);
    for (const [i, a] of clusters.boxes.entries()) {
      assert.equal(a.count, 4000);
      for (const b of clusters.boxes.slice(i + 1)) {
        assert.ok(a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY, "type clusters must not overlap");
      }
    }
    assert.equal(await page.getByLabel("Graph layout").inputValue(), "type");
    assert.doesNotMatch(await page.locator("#status").innerText(), /SNAPSHOT LIMITED/);
    assert.equal(await page.locator(".entity").count(), 100);
    if (process.env.PI_KG_SCALE_SCREENSHOT) await page.screenshot({ path: process.env.PI_KG_SCALE_SCREENSHOT });
    await page.getByRole("button", { name: "Next results page" }).press("Enter");
    assert.equal(await page.locator("#range").innerText(), "101–200 of 20000");
    assert.equal(await page.locator(".entity").count(), 100);
    await page.getByRole("button", { name: "Zoom in" }).press("Enter");
    assert.ok(await page.evaluate(() => graphView.renderer.getCamera().ratio) < 1);
    await page.getByRole("button", { name: "Fit graph" }).click();
    assert.equal(await page.evaluate(() => graphView.renderer.getCamera().ratio), 1);

    await page.locator("#context").uncheck();
    const searchStart = performance.now();
    await page.locator("#entity-search").fill("project 3999");
    await page.waitForFunction(() => document.querySelectorAll(".entity").length === 1);
    await nextPaint(page);
    const searchMs = performance.now() - searchStart;
    await page.locator(".entity").click();
    assert.equal(await page.locator("#inspector-content h2").innerText(), "project 3999");
    await page.getByRole("button", { name: "Inspect HAS_REPO evidence" }).click();
    assert.match(await page.locator("#inspector-content").innerText(), /scale fixture/);
    await page.locator("#entity-search").fill("project-0");
    await page.getByRole("option", { name: "project 0 Project", exact: true }).click();
    assert.match(await page.locator("#inspector-content").innerText(), /Outgoing \(4000\)/);
    assert.equal(await page.locator("#inspector-content .relation-row").count(), 50);
    await page.getByRole("button", { name: "Next outgoing relationships" }).press("Enter");
    assert.match(await page.locator(".relation-pages").innerText(), /51–100 of 4000/);

    await store.execute({ action: "upsert_entity", entity_type: "Project", name: "Beyond limit", id: "zzz" });
    await store.execute({ action: "upsert_edge", edge_type: "HAS_REPO", from: "zzz", to: "repo-0" });
    await store.execute({ action: "upsert_edge", edge_type: "HAS_REPO", from: "project-1", to: "repo-2" });
    await page.locator("#reload").click();
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("20002 total relationships"));
    await page.locator("#reset").click();
    await nextPaint(page);
    assert.match(await page.locator("#status").innerText(), /20000 loaded \/ 20001 total entities · 20000 shown \/ 20002 total relationships · SNAPSHOT LIMITED/);
    assert.equal(await page.evaluate(() => graphView.graph.hasNode("n:zzz")), false);
    const clientSnapshot = await store.snapshot();
    assert.equal(clientSnapshot.nodes.length, 1000);
    assert.ok(clientSnapshot.edges.length <= 4000);
    assert.equal(clientSnapshot.truncated, true);
    assert.deepEqual(errors, []);
    // Timing is diagnostic only; avoid hardware-dependent performance gates.
    t.diagnostic(`Fixture seed: ${Math.round(seedMs)} ms; initial load and paint: ${Math.round(initialMs)} ms; search and paint: ${Math.round(searchMs)} ms (headless Chromium, software WebGL)`);
  } finally { await browser?.close(); await store.close(); await stopService(store.path); await rm(dir, { recursive: true, force: true }); }
});
