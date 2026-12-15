import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import type Sigma from "sigma";
import { stringify } from "yaml";
import { ONTOLOGY } from "../src/ontology.js";
import { SharedGraphStore } from "../src/shared-store.js";
import { startTestService, stopService } from "../test/service-helpers.js";
declare const graphView: { renderer: Sigma };
process.env.MNEMOS_PORT = "0";
delete process.env.MNEMOS_EXPLORER;
test("browser renders and searches custom ontology attributes and directed constraints", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-custom-browser-")); const config = structuredClone(ONTOLOGY);
  config.entities.Service = {description: "An application", attributes: {role: {type: "string", enum: ["api", "worker"], required: true, immutable: true}, owner: {type: "string"}}};
  for (let i = 0; i < 10; i++) config.entities[`CustomType${i}`] = {description: `Custom type ${i}`, attributes: {}};
  config.relationships.SERVES = {description: "Configured for environment", from: {entity_type: "Service", role: "api"}, to: {entity_type: "Environment"}, attributes: {weight: {type: "number"}}};
  const path = join(dir, "ontology.yaml"); await writeFile(path, stringify(config));
  const graph = new SharedGraphStore(join(dir, "graph.lbug"), path); let browser;
  try {
    await startTestService(graph.path, path);
    await graph.execute({action: "upsert_entity", id: "api", entity_type: "Service", name: "API", attributes: {role: "api", owner: "Unique custom owner"}});
    await graph.execute({action: "upsert_entity", id: "env", entity_type: "Environment", name: "Test"});
    await graph.execute({action: "upsert_edge", from: "api", to: "env", edge_type: "SERVES", attributes: {weight: 0.75}});
    browser = await chromium.launch({headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ["--enable-unsafe-swiftshader"]});
    const page = await browser.newPage(); const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
    await page.goto(new URL("overview.html", await graph.url()).href); await page.waitForFunction(() => document.querySelector("#status")?.textContent?.includes("2 total entities"));
    const swatches = () => page.locator(".type-name").evaluateAll(items => items.map(item => [
      item.textContent!, (item as HTMLElement).style.getPropertyValue("--entity-color"),
    ] as const));
    const colors = new Map(await swatches());
    assert.equal(colors.size, Object.keys(config.entities).length);
    assert.equal(new Set(colors.values()).size, colors.size);
    for (const color of colors.values()) assert.match(color, /^#[0-9a-f]{6}$/);
    const serviceColor = colors.get("Service")!;
    await page.waitForFunction(() => !!graphView.renderer?.getNodeDisplayData("n:api"));
    assert.equal(await page.evaluate(() => graphView.renderer.getNodeDisplayData("n:api")?.color), serviceColor);
    const marker = (id: string) => page.locator(`.entity[data-entity-id="${id}"]`).evaluate(item => item.style.getPropertyValue("--entity-color"));
    assert.equal(await marker("api"), serviceColor);

    await graph.execute({action: "upsert_entity", id: "worker", entity_type: "Service", name: "Worker", attributes: {role: "worker"}});
    await page.getByRole("button", {name: "Refresh"}).click();
    await page.waitForFunction(() => document.querySelector("#status")?.textContent?.includes("3 total entities"));
    assert.deepEqual(new Map(await swatches()), colors);
    assert.equal(await marker("worker"), serviceColor);
    await page.locator("#context").uncheck(); await page.locator("#entity-search").fill("unique custom owner"); assert.equal(await page.locator(".entity").count(), 1);
    await page.locator(".entity").click(); assert.match(await page.locator("#inspector-content").innerText(), /Unique custom owner/);
    await page.getByRole("button", {name: "Inspect SERVES evidence"}).click(); assert.match(await page.locator("#inspector-content").innerText(), /0.75/);
    await page.locator("#schema").click(); assert.match(await page.locator("#inspector-content").innerText(), /Service \(role=api\) → Environment/);
    assert.match(await page.locator("#inspector-content").innerText(), /api, worker/); assert.deepEqual(errors, []);
  } finally { await browser?.close(); await graph.close(); await stopService(graph.path); await rm(dir, {recursive: true, force: true}); }
});
