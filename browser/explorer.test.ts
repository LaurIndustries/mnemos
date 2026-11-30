import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { SharedGraphStore } from "../src/shared-store.js";
import { stopService } from "../test/service-helpers.js";

process.env.PI_KNOWLEDGE_GRAPH_PORT = "0";
process.env.PI_KNOWLEDGE_GRAPH_EXPLORER = "1";

test("browser can search, filter, inspect, traverse, focus, refresh, and resize the graph", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-browser-"));
  const store = new SharedGraphStore(join(dir, "graph.lbug"));
  const explorer = { url: await store.url() };
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
    await store.execute({ action: "upsert_entity", id: "p", entity_type: "Project", name: "Platform" });
    await store.execute({ action: "upsert_entity", id: "live", entity_type: "Repo", kind: "terragrunt", name: "Live infrastructure", localPath: "/work/live" });
    await store.execute({ action: "upsert_entity", id: "module", entity_type: "Repo", kind: "terraform-module", name: "VPC module", description: "<img src=x onerror=alert(1)>" });
    await store.execute({ action: "upsert_entity", id: "prod", entity_type: "Environment", name: "Production", stage: "production" });
    await store.execute({ action: "upsert_edge", from: "p", to: "live", edge_type: "HAS_REPO" });
    await store.execute({ action: "upsert_edge", from: "live", to: "module", edge_type: "CALLS", source: "terragrunt.hcl:2" });
    await store.execute({ action: "upsert_edge", from: "live", to: "prod", edge_type: "TARGETS", source: "inventory" });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    const external: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => { if (!request.url().startsWith(new URL(explorer.url).origin)) external.push(request.url()); });
    await page.goto(explorer.url);
    assert.equal(await page.title(), "Mnemos · Knowledge Graph");
    assert.equal(await page.getByRole("heading", { level: 1, name: "Mnemos" }).count(), 1);
    await page.waitForFunction(() => {
      const logo = document.querySelector<HTMLImageElement>(".brand img");
      return logo?.complete && logo.naturalWidth > 0;
    });
    assert.equal(await page.locator('link[rel=icon][type="image/svg+xml"]').getAttribute("href"), "mnemos-icon.svg");
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("4 total entities"));
    assert.equal(await page.locator(".entity").count(), 4);
    await page.locator("#search").fill("vpc");
    assert.equal(await page.locator(".entity").count(), 2); // Match plus its caller.
    await page.locator("#context").uncheck();
    assert.equal(await page.locator(".entity").count(), 1);
    await page.locator(".entity").click();
    assert.match(await page.locator("#details").innerText(), /<img src=x onerror=alert\(1\)>/);
    assert.equal(await page.locator("#details img").count(), 0);
    await page.locator("#reset").click();
    await page.locator("#kind").selectOption("terragrunt");
    assert.equal(await page.locator(".entity").count(), 1);
    await page.locator("#reset").click();
    await page.locator("#stage").selectOption("production");
    await page.locator(".entity").click();
    assert.match(await page.locator("#details").innerText(), /Incoming \(1\)/);
    await page.locator("#details .relation").filter({ hasText: "Live infrastructure" }).click();
    assert.match(await page.locator("#details h2").innerText(), /Live infrastructure/);
    await page.getByRole("button", { name: "Inspect CALLS evidence" }).click();
    assert.match(await page.locator("#details").innerText(), /terragrunt.hcl:2/);
    await page.getByRole("button", { name: "From: Live infrastructure" }).click();
    assert.equal(await page.locator("#stage").inputValue(), "");
    await page.getByRole("button", { name: "Focus neighborhood" }).click();
    assert.equal(await page.locator(".entity").count(), 4);
    await page.locator("#edge").selectOption("CALLS");
    assert.equal(await page.locator(".entity").count(), 2);
    await page.locator("#schema").click();
    assert.match(await page.locator("#details").innerText(), /Schema v5/);
    assert.match(await page.locator("#details").innerText(), /K8sContext \/ AzureSubscription → Environment/);
    await page.locator("#reset").click();
    await store.execute({ action: "upsert_entity", id: "context", entity_type: "K8sContext", name: "Platform Kubernetes", source: "confirmed inventory" });
    await store.execute({ action: "upsert_entity", id: "subscription", entity_type: "AzureSubscription", name: "Platform Subscription", source: "confirmed inventory" });
    for (const from of ["context", "subscription"]) {
      await store.execute({ action: "upsert_edge", from, to: "prod", edge_type: "IN_ENVIRONMENT", source: "verified association" });
    }
    await page.locator("#refresh").click();
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("6 total entities"));
    for (const type of ["K8sContext", "AzureSubscription"]) {
      await page.locator("#type").selectOption(type);
      assert.equal(await page.locator(".entity").count(), 1);
      await page.locator(".entity").click();
      assert.match(await page.locator("#details").innerText(), /IN_ENVIRONMENT/);
      await page.locator("#details .relation").filter({ hasText: "Production" }).click();
      assert.equal(await page.locator("#details h2").innerText(), "Production");
      await page.locator("#reset").click();
    }
    await store.execute({ action: "upsert_entity", id: "dev", entity_type: "Environment", name: "Development", stage: "nonproduction" });
    await page.locator("#refresh").click();
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("7 total entities"));
    assert.equal(await page.locator(".entity").count(), 7);
    if (process.env.PI_KG_SCREENSHOT) await page.screenshot({ path: process.env.PI_KG_SCREENSHOT });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#fit").click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    await stopService(store.path);
    await page.locator("#refresh").click();
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("Cannot refresh"));
  } finally { await browser?.close(); await store.close(); await stopService(store.path); await rm(dir, { recursive: true, force: true }); }
});
