import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import type { MultiDirectedGraph } from "graphology";
import type Sigma from "sigma";

declare const graphView: { graph: MultiDirectedGraph; renderer: Sigma }; // Loaded explorer script.
import { SharedGraphStore } from "../src/shared-store.js";
import { startTestService, stopService } from "../test/service-helpers.js";
import { deferred } from "../test/async-helpers.js";

process.env.MNEMOS_PORT = "0";
delete process.env.MNEMOS_EXPLORER;

test("browser can search, filter, inspect, traverse, focus, refresh, and resize the graph", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-kg-browser-"));
  const store = new SharedGraphStore(join(dir, "graph.lbug"));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await startTestService(store.path);
    const explorer = { url: new URL("overview.html", await store.url()).href };
    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ["--enable-unsafe-swiftshader"] });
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
    assert.equal(await page.getByRole("link", { name: "Mnemos home" }).count(), 1);
    await page.waitForFunction(() => {
      const logo = document.querySelector<HTMLImageElement>(".identity img");
      return logo?.complete && logo.naturalWidth > 0;
    });
    assert.equal(await page.locator('link[rel=icon][type="image/svg+xml"]').getAttribute("href"), "mnemos-icon.svg");
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("4 total entities"));
    assert.equal(await page.locator(".entity").count(), 4);
    assert.equal(await page.getByLabel("Graph layout").inputValue(), "type");
    const position = () => page.evaluate(() => graphView.graph.getNodeAttributes("n:live").x);
    const clusteredX = await position();
    await page.getByLabel("Graph layout").selectOption("links");
    assert.notEqual(await position(), clusteredX);
    await page.getByLabel("Graph layout").selectOption("type");
    assert.equal(await position(), clusteredX);
    await page.locator("#entity-search").fill("module terraform"); // Tokens can match across attributes.
    assert.deepEqual(await page.locator(".entity strong").allTextContents(), ["VPC module", "Live infrastructure"]);
    assert.deepEqual(await page.locator(".catalog-group").allTextContents(), ["Matches (1)", "Context (1)"]);
    await page.locator("#entity-search").fill("no such entity");
    assert.match(await page.locator("#search-note").innerText(), /Try a shorter search/);
    await page.locator("#entity-search").fill("vpc");
    assert.equal(await page.locator(".entity").count(), 2); // Match plus its caller.
    const contextRow = page.locator(".entity.context");
    const checkContrast = async (state: string) => {
      const [text, row, panel, opacity] = await contextRow.locator("small").evaluate(small => {
        const button = getComputedStyle(small.closest("button")!);
        return [getComputedStyle(small).color, button.backgroundColor,
          getComputedStyle(small.closest("aside")!).backgroundColor, Number(button.opacity)] as const;
      });
      const rgba = (css: string) => css.match(/[\d.]+/g)!.map(Number);
      const blend = (front: number[], back: number[], alpha = front[3] ?? 1) =>
        back.slice(0, 3).map((c, i) => front[i]! * alpha + c * (1 - alpha));
      const rowFill = blend(rgba(row), rgba(panel));
      const background = blend(rowFill, rgba(panel), opacity);
      const foreground = blend(blend(rgba(text), rowFill), rgba(panel), opacity);
      const luminance = (channels: number[]) => channels.map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
        .reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i]!, 0);
      const levels = [luminance(foreground), luminance(background)];
      const contrast = (Math.max(...levels) + .05) / (Math.min(...levels) + .05);
      assert.ok(contrast >= 4.5, `${state} context metadata contrast is ${contrast}:1`);
    };
    await checkContrast("plain");
    await contextRow.hover();
    assert.equal(await contextRow.evaluate(row => row.matches(":hover")), true);
    await checkContrast("hovered");
    await contextRow.click();
    await page.mouse.move(0, 0);
    assert.equal(await contextRow.evaluate(row => row.matches(".selected:not(:hover)")), true);
    await checkContrast("selected");
    await page.locator("#context").uncheck();
    assert.equal(await page.locator(".entity").count(), 1);
    await page.locator(".entity").click();
    assert.match(await page.locator("#inspector-content").innerText(), /<img src=x onerror=alert\(1\)>/);
    assert.equal(await page.locator("#inspector-content img").count(), 0);
    await page.locator("#reset").click();
    await page.locator("#kind").selectOption("terragrunt");
    assert.equal(await page.locator(".entity").count(), 1);
    await page.locator("#reset").click();
    await page.locator("#stage").selectOption("production");
    await page.locator(".entity").click();
    assert.match(await page.locator("#inspector-content").innerText(), /Incoming \(1\)/);
    const panelFocused = () => page.evaluate(() => document.activeElement?.id === "inspector-content");
    await page.keyboard.press("Tab"); // Focus neighborhood
    await page.keyboard.press("Tab"); // Show dependents
    await page.keyboard.press("Tab"); // Incoming relation
    assert.match(await page.locator(":focus").innerText(), /Live infrastructure/);
    await page.keyboard.press("Enter");
    assert.equal(await panelFocused(), true);
    assert.match(await page.locator("#inspector-content h2").innerText(), /Live infrastructure/);
    for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
    assert.equal(await page.locator(":focus").getAttribute("aria-label"), "Inspect CALLS evidence");
    await page.keyboard.press("Enter");
    assert.equal(await panelFocused(), true);
    assert.match(await page.locator("#inspector-content").innerText(), /terragrunt.hcl:2/);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(":focus").innerText(), "From: Live infrastructure");
    await page.keyboard.press("Enter");
    assert.equal(await panelFocused(), true);
    assert.equal(await page.locator("#stage").inputValue(), "production");
    assert.match(await page.locator("#focus-scope").innerText(), /Outside current view: Live infrastructure/);
    assert.equal(await page.locator('.entity[aria-current="true"] strong').innerText(), "Live infrastructure");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await page.locator("#inspector-content h2").innerText(), "CALLS");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await page.locator("#inspector-content h2").innerText(), "Live infrastructure");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    assert.equal(await page.locator("#inspector-content h2").innerText(), "Production");
    assert.equal(await page.locator(".entity").count(), 1);
    await page.getByRole("button", { name: "Forward", exact: true }).click();
    assert.equal(await page.locator("#inspector-content h2").innerText(), "Live infrastructure");
    await page.getByRole("button", { name: "Focus entity" }).click();
    assert.equal(await page.locator(".entity").count(), 2); // Anchor plus the filtered neighbor.
    await page.getByRole("button", { name: "← All entities" }).click();
    assert.equal(await page.locator("#stage").inputValue(), "production");
    assert.equal(await page.locator(".entity").count(), 1);
    await page.locator("#reset").click();
    await page.getByRole("button", { name: "Focus entity" }).click();
    assert.equal(await page.locator(".entity").count(), 4);
    await page.getByRole("checkbox", { name: "calls", exact: true }).check();
    assert.equal(await page.locator(".entity").count(), 2);
    await page.locator("#entity-search").fill("VPC");
    await page.locator("#reload").click();
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#reload")?.disabled);
    assert.equal(await page.locator("#entity-search").inputValue(), "VPC");
    assert.equal(await page.getByRole("checkbox", { name: "calls", exact: true }).isChecked(), true);
    assert.equal(await page.locator(".entity").count(), 2); // Match plus the neighborhood anchor.
    assert.equal(await page.locator("#inspector-content h2").innerText(), "Live infrastructure");
    await page.locator("#entity-search").clear();
    assert.equal(await page.locator(".entity").count(), 2); // Neighborhood focus survived.
    await page.locator("#schema").click();
    assert.match(await page.locator("#inspector-content").innerText(), /Schema v5/);
    assert.match(await page.locator("#inspector-content").innerText(), /K8sContext \/ AzureSubscription → Environment/);
    await page.locator("#reset").click();
    await store.execute({ action: "upsert_entity", id: "context", entity_type: "K8sContext", name: "Platform Kubernetes", source: "confirmed inventory" });
    await store.execute({ action: "upsert_entity", id: "subscription", entity_type: "AzureSubscription", name: "Platform Subscription", source: "confirmed inventory" });
    for (const from of ["context", "subscription"]) {
      await store.execute({ action: "upsert_edge", from, to: "prod", edge_type: "IN_ENVIRONMENT", source: "verified association" });
    }
    await page.locator("#reload").click();
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("6 total entities"));
    assert.equal(await page.locator("#inspector-content h2").innerText(), "Schema v5");
    for (const type of ["K8sContext", "AzureSubscription"]) {
      await page.locator("#entity-type").selectOption(type);
      assert.equal(await page.locator(".entity").count(), 1);
      await page.locator(".entity").click();
      assert.match(await page.locator("#inspector-content").innerText(), /IN_ENVIRONMENT/);
      await page.locator("#inspector-content .relation").filter({ hasText: "Production" }).click();
      assert.equal(await page.locator("#inspector-content h2").innerText(), "Production");
      await page.locator("#reset").click();
    }
    await store.execute({ action: "upsert_entity", id: "dev", entity_type: "Environment", name: "Development", stage: "nonproduction" });
    await page.locator("#reload").click();
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("7 total entities"));
    assert.equal(await page.locator(".entity").count(), 7);
    if (process.env.PI_KG_SCREENSHOT) await page.screenshot({ path: process.env.PI_KG_SCREENSHOT });
    await page.setViewportSize({ width: 375, height: 844 });
    await page.locator("#fit").click();
    const ratio = await page.evaluate(() => graphView.renderer.getCamera().ratio);
    await page.getByRole("button", { name: "Zoom in" }).press("Enter");
    assert.ok(await page.evaluate(() => graphView.renderer.getCamera().ratio) < ratio);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.getByRole("button", { name: "Filters & search" }).click();
    await page.getByRole("option", { name: /^Production Environment/ }).click();
    assert.equal(await panelFocused(), true);
    assert.equal(await page.locator("#inspector-content h2").innerText(), "Production");
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    await page.locator("#close-inspector").click();
    // Simulate a lost connection without waiting for Chromium's speculative
    // sockets to close. The owner is shut down after the browser in finally.
    await page.route("**/api/graph", route => route.abort("connectionrefused"), { times: 1 });
    await page.locator("#reload").click();
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("Cannot refresh"));
    await page.locator("#entity-search").fill("production");
    assert.match(await page.locator("#status").innerText(), /Cannot refresh/);
    assert.equal(await page.locator("#status.error").count(), 1);

    const fallback = await browser.newPage();
    await fallback.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
        return args[0] === "webgl2" ? null : Reflect.apply(getContext, this, args);
      } as typeof getContext;
    });
    await fallback.goto(explorer.url);
    await fallback.locator("#graph-message").waitFor({ state: "visible" });
    await fallback.locator(".entity").filter({ hasText: "Live infrastructure" }).click();
    await fallback.getByRole("button", { name: "Inspect CALLS evidence" }).click();
    assert.match(await fallback.locator("#inspector-content").innerText(), /terragrunt.hcl:2/);
  } finally { await browser?.close(); await store.close(); await stopService(store.path); await rm(dir, { recursive: true, force: true }); }
});

test("rendered canvas taps inspect a directed edge and node; refresh tracks evidence without a node selection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-canvas-"));
  const store = new SharedGraphStore(join(dir, "graph.lbug"));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await startTestService(store.path);
    const url = new URL("overview.html", await store.url()).href;
    await store.execute({ action: "upsert_entity", id: "p", entity_type: "Project", name: "Project" });
    await store.execute({ action: "upsert_entity", id: "r", entity_type: "Repo", name: "Repo", kind: "generic" });
    const edge = { action: "upsert_edge", from: "p", to: "r", edge_type: "HAS_REPO", source: "original evidence" } as const;
    await store.execute(edge);
    browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ["--enable-unsafe-swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("status")?.textContent?.includes("2 total entities"));
    const graph = await page.locator("#map").boundingBox();
    assert.ok(graph);
    const point = await page.evaluate(() => {
      const { graph, renderer } = graphView;
      const start = renderer.graphToViewport(graph.getNodeAttributes("n:p") as { x: number; y: number });
      const end = renderer.graphToViewport(graph.getNodeAttributes("n:r") as { x: number; y: number });
      return { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
    });
    await page.mouse.click(graph.x + point.x, graph.y + point.y);
    assert.equal(await page.locator("#inspector-content h2").innerText(), "HAS_REPO");
    assert.match(await page.locator("#inspector-content").innerText(), /From: Project\s+To: Repo/);
    assert.equal(await page.locator(".entity.selected").count(), 0);
    const selectedEdges = () => page.evaluate(() => graphView.graph.filterEdges((_id, attrs) => attrs.selected).map(key => JSON.parse(key)));
    assert.deepEqual(await selectedEdges(), [["p", "HAS_REPO", "r"]]);
    assert.equal(await page.evaluate(() => document.activeElement?.id === "inspector-content"), false);

    const refresh = async () => {
      await page.locator("#reload").click();
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#reload")?.disabled);
    };
    await store.execute({ action: "upsert_entity", id: "a", entity_type: "Project", name: "Another project" });
    await store.execute({ ...edge, from: "a", source: "different relationship before p" });
    await store.execute({ ...edge, source: "updated evidence" });
    const release = deferred<void>();
    const requested = deferred<void>();
    await page.route("**/api/graph", async route => {
      requested.resolve();
      await release.promise;
      await route.continue();
    }, { times: 1 });
    await page.locator("#inspector-content .relation").filter({ hasText: "To: Repo" }).focus();
    await page.locator("#reload").evaluate(button => (button as HTMLButtonElement).click());
    try {
      await requested.promise;
      await page.locator("#entity-search").evaluate(input => input.dispatchEvent(new Event("input")));
      assert.match(await page.locator("#status").innerText(), /Reading local graph/);
    } finally { release.resolve(); }
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#reload")?.disabled);
    assert.equal(await page.locator(":focus").innerText(), "To: Repo");
    assert.deepEqual(await selectedEdges(), [["p", "HAS_REPO", "r"]]);
    assert.match(await page.locator("#inspector-content").innerText(), /updated evidence/);
    assert.doesNotMatch(await page.locator("#inspector-content").innerText(), /different relationship/);
    await store.execute({ action: "delete_edge", from: "p", to: "r", edge_type: "HAS_REPO" });
    await refresh();
    assert.match(await page.locator("#inspector-content").innerText(), /relationship is no longer present/);
    assert.deepEqual(await selectedEdges(), []);
    await page.locator(".entity").filter({ hasText: "Another project" }).click();
    await page.getByRole("button", { name: "Inspect HAS_REPO evidence" }).click();
    await page.route("**/api/graph", async route => {
      const response = await route.fetch();
      const graph = await response.json();
      await route.fulfill({ response, json: { ...graph, edges: [], truncated: true } });
    }, { times: 1 });
    await refresh();
    assert.match(await page.locator("#inspector-content").innerText(), /relationship is not in the refreshed snapshot/);
    assert.deepEqual(await selectedEdges(), []);
    const node = await page.evaluate(() => graphView.renderer.graphToViewport(graphView.graph.getNodeAttributes("n:r") as { x: number; y: number }));
    await page.mouse.click(graph.x + node.x, graph.y + node.y);
    assert.equal(await page.locator("#inspector-content h2").innerText(), "Repo");
  } finally { await browser?.close(); await store.close(); await stopService(store.path); await rm(dir, { recursive: true, force: true }); }
});
