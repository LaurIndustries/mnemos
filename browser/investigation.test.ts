import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GraphStore } from "../src/store.js";
import { chromium, type Page } from "playwright";
import { startExplorer } from "../src/explorer.js";
import { GRAPH_SCHEMA } from "../src/ontology.js";

const launch = () => chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ["--enable-unsafe-swiftshader"] });
const fixtureHost = () => startExplorer(async () => ({ database: "empty-test", nodes: [], edges: [], totalNodes: 0, totalEdges: 0, truncated: false, schema: GRAPH_SCHEMA }));
const afterPaint = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
async function openDependency(page: Page) {
  await page.locator(".node-card[data-entity='event-bus']").waitFor();
  await afterPaint(page);
  const point = await page.evaluate(() => {
    const from = document.querySelector<HTMLElement>(".node-card[data-entity='payments-api']")!;
    const to = document.querySelector<HTMLElement>(".node-card[data-entity='event-bus']")!;
    const canvas = document.querySelector("#canvas")!.getBoundingClientRect();
    return { x: canvas.x + (parseFloat(from.style.left) + parseFloat(to.style.left)) / 2,
      y: canvas.y + (parseFloat(from.style.top) + parseFloat(to.style.top)) / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await page.locator("#inspector-content h2").getByText("depends on", { exact: true }).waitFor();
}

test("workspace and catalog default to dark and remember theme changes", async () => {
  const host = await fixtureHost();
  const browser = await launch();
  try {
    const page = await browser.newPage();
    await page.goto(new URL("?workspace=payments-demo&view=all", host.url).href);
    const toggle = page.getByRole("button", { name: "Dark mode" });
    const theme = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
    assert.equal(await theme(), "dark");
    await toggle.click();
    assert.equal(await theme(), "light");
    await page.goto(new URL("overview.html", host.url).href);
    assert.equal(await page.locator("#tab-table").count(), 1);
    await page.getByRole("heading", { name: "Graph overview" }).waitFor();
    assert.equal(await theme(), "light");
    await toggle.click();
    assert.equal(await theme(), "dark");
    await page.reload();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  } finally { await browser.close(); await host.close(); }
});

test("overview, inspection and focus share filters and navigation", async () => {
  const host = await fixtureHost();
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(host.url);
    await page.getByRole("link", { name: /Explore demo/ }).click();
    await page.locator("#map canvas").first().waitFor();
    assert.match(await page.locator("#view-count").innerText(), /10 entities/);
    const card = page.locator("#map-cards").getByRole("button", { name: "Inspect payments-api", exact: true });
    await card.click();
    assert.equal(await page.locator("#inspector-content h2").innerText(), "payments-api");
    await page.locator("#zoom-in").click();
    await afterPaint(page);
    assert.equal(await card.getAttribute("aria-pressed"), "true");
    await page.locator("#fit").click();
    await page.getByLabel("Graph layout").selectOption("type");
    await page.getByLabel("Entity type", { exact: true }).selectOption("Service");
    await page.getByRole("combobox", { name: "Environment", exact: true }).selectOption("production");
    await page.getByRole("tab", { name: "Table" }).click();
    await page.getByRole("button", { name: "Inspect payments-api" }).first().click();
    await page.getByRole("button", { name: "Focus entity" }).click();
    assert.equal(await page.locator("#focus-heading").innerText(), "payments-api");
    await page.getByRole("button", { name: "← All entities" }).click();
    await page.reload();
    await page.getByRole("heading", { name: "Service network" }).waitFor();
    assert.equal(await page.locator("#environment").inputValue(), "production");
    assert.equal(await page.locator("#tab-table").getAttribute("aria-selected"), "true");
    await page.getByRole("tab", { name: "Graph" }).click();
    assert.equal(await page.locator("#layout").inputValue(), "type");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await host.close(); }
});

test("keyboard search opens payments-api and a real Sigma edge click opens source evidence", async () => {
  const host = await fixtureHost();
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const demo = new URL("?workspace=payments-demo", host.url).href;
    await page.goto(demo);
    await page.getByText("Demo data · synthetic claims and evidence").waitFor();
    await afterPaint(page);
    if (process.env.PI_MNEMOS_REFERENCE) await page.screenshot({ path: process.env.PI_MNEMOS_REFERENCE });
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
    const search = page.getByRole("combobox", { name: "Search entities" });
    assert.equal(await search.evaluate(input => input === document.activeElement), true);
    await search.fill("not a real entity");
    await search.press("Escape");
    assert.equal(await search.inputValue(), "");
    await search.fill("payments");
    await search.press("ArrowDown");
    await search.press("Enter");
    assert.equal(await page.locator("#focus-heading").innerText(), "payments-api");
    assert.equal(await page.locator("#inspector-content h2").innerText(), "payments-api");
    await openDependency(page);
    const inspector = page.locator("#inspector-content");
    assert.match(await inspector.innerText(), /Subject\s+payments-api\s+Object\s+event-bus/);
    assert.match(await inspector.innerText(), /Disputed/);
    assert.match(await inspector.innerText(), /deploy\/values-prod.yaml/);
    assert.match(await inspector.innerText(), /a4d19ef/);
    assert.match(await inspector.innerText(), /Lines 18–20/);
    await inspector.getByRole("button", { name: /Open source/ }).click();
    const preview = page.getByRole("dialog", { name: "deploy/values-prod.yaml" });
    await preview.waitFor();
    assert.deepEqual(await preview.locator(".source-highlight .line-number").allTextContents(), ["18", "19", "20"]);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await host.close(); }
});

test("expansion, production impact, historical table, timeline, and shared views use the same claims", async () => {
  const host = await fixtureHost();
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(new URL("?workspace=payments-demo", host.url).href);
    const environment = page.getByRole("combobox", { name: "Environment", exact: true });
    const inspector = page.locator("#inspector-content");
    const table = page.locator("#table-panel");
    await page.getByText("Demo data · synthetic claims and evidence").waitFor();
    await environment.selectOption("production");
    const coordinates = () => page.locator(".node-card").evaluateAll(items => Object.fromEntries(items.map(item => {
      const node = item as HTMLElement;
      return [node.dataset.entity!, [parseFloat(node.style.left), parseFloat(node.style.top)]] as const;
    })));
    await afterPaint(page);
    const before = await coordinates();
    assert.ok(before["payments-worker"]);
    await page.getByRole("button", { name: "Inspect payments-worker", exact: true }).click();
    await inspector.getByLabel("Relationship type").selectOption("depends_on");
    await inspector.getByRole("button", { name: "Expand", exact: true }).click();
    await afterPaint(page);
    const after = await coordinates();
    assert.ok(after["reconciliation-job"]);
    for (const [id, point] of Object.entries(before)) {
      assert.ok(Math.abs(point[0]! - after[id]![0]!) < 1 && Math.abs(point[1]! - after[id]![1]!) < 1, `${id} moved`);
    }
    assert.equal(await page.locator(".node-card[data-entity='reconciliation-job']").count(), 1);
    await page.getByRole("tab", { name: "Table" }).click();
    assert.equal(await table.getByRole("button", { name: /reconciliation-job depends on payments-worker/ }).count(), 1);
    assert.equal(await table.getByRole("button", { name: /payments-worker depends on event-bus/ }).count(), 0);
    await table.getByRole("button", { name: "Subject", exact: true }).click();
    assert.equal(await table.locator("th[aria-sort=ascending]").innerText(), "Subject ↑");
    await table.getByRole("button", { name: /payments-api depends on event-bus/ }).click();
    assert.equal(await inspector.locator("h2").innerText(), "depends on");
    await page.getByRole("checkbox", { name: "owns", exact: true }).check();
    assert.equal(await inspector.locator("h2").innerText(), "payments-api");
    assert.equal(new URL(page.url()).searchParams.has("edge"), false);
    await page.getByRole("button", { name: "Clear", exact: true }).click();

    const search = page.getByRole("combobox", { name: "Search entities" });
    await search.fill("message broker");
    await page.getByRole("option", { name: /event-bus/ }).click();
    await inspector.getByRole("button", { name: "Show dependents" }).click();
    await page.locator("#impact-results").getByRole("button", { name: /payments-worker/ }).first().click();
    assert.match(await inspector.innerText(), /payments-worker → payments-api[\s\S]*payments-api → event-bus/);
    await page.getByRole("tab", { name: "Graph" }).click();
    assert.deepEqual((await page.locator(".node-card.is-path .node-select").evaluateAll(items => items.map(item => item.getAttribute("aria-label")))).sort(),
      ["Inspect event-bus", "Inspect payments-api", "Inspect payments-worker"]);
    const traceUrl = new URL(page.url());
    assert.equal(traceUrl.searchParams.get("focus"), "event-bus");
    assert.equal(traceUrl.searchParams.get("env"), "production");
    assert.equal(traceUrl.searchParams.get("impact"), "payments-worker");
    await page.reload();
    await inspector.getByRole("heading", { name: "payments-worker" }).waitFor();
    await environment.selectOption("staging");
    assert.match(await page.locator("#impact-results").innerText(), /1 dependents · staging/);
    assert.equal(await page.locator("#impact-results").getByRole("button", { name: /reconciliation-job/ }).count(), 0);

    await search.fill("svc:pay-api");
    await search.press("Enter");
    await environment.selectOption("production");
    await page.getByRole("tab", { name: "Table" }).click();
    await page.getByLabel("Effective time").selectOption("historical");
    await page.getByLabel("As of date (UTC)").fill("2025-03-04");
    await table.getByRole("button", { name: /platform-core owns payments-api/ }).waitFor();
    assert.equal(await table.getByRole("button", { name: /platform-payments owns payments-api/ }).count(), 0);
    await page.getByLabel("As of date (UTC)").fill("2025-03-05");
    await table.getByRole("button", { name: /platform-payments owns payments-api/ }).waitFor();
    assert.equal(await table.getByRole("button", { name: /platform-core owns payments-api/ }).count(), 0);

    await page.getByRole("checkbox", { name: "owns", exact: true }).check();
    await page.getByRole("tab", { name: "Timeline" }).click();
    const timeline = page.locator("#timeline-panel");
    const old = timeline.locator(".timeline li").filter({ hasText: "Ownership superseded" });
    assert.match(await old.innerText(), /Superseded[\s\S]*Effective\s+2025-03-05 00:00:00 UTC[\s\S]*Recorded\s+2025-03-07 11:24:00 UTC/);
    await old.getByRole("button", { name: /platform-core owns payments-api/ }).click();
    await inspector.getByText("77da730").waitFor();
    const shared = new URL(page.url());
    assert.equal(shared.searchParams.get("workspace"), "payments-demo");
    assert.equal(shared.searchParams.get("focus"), "payments-api");
    assert.equal(shared.searchParams.get("edge"), "own-old");
    assert.equal(shared.searchParams.get("env"), "production");
    assert.equal(shared.searchParams.get("predicate"), "owns");
    assert.equal(shared.searchParams.get("asof"), "2025-03-05");
    assert.equal(shared.searchParams.get("tab"), "timeline");
    assert.doesNotMatch(shared.href, /77da730|catalog|owner%3A/);
    await page.reload();
    await inspector.getByText("77da730").waitFor();
    assert.equal(await page.getByRole("tab", { name: "Timeline" }).getAttribute("aria-selected"), "true");
    assert.equal(await page.getByRole("checkbox", { name: "owns", exact: true }).isChecked(), true);
    await page.getByRole("tab", { name: "Graph" }).click();
    assert.equal(await inspector.locator("h2").innerText(), "payments-api");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await host.close(); }
});

test("narrow Table opens the inspector drawer and invalid links recover", async () => {
  const host = await fixtureHost();
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.goto(new URL("?workspace=payments-demo&focus=bad-id&edge=missing&tab=table", host.url).href);
    await page.getByText(/That entity is unavailable/).waitFor();
    await page.getByRole("button", { name: "Filters & search" }).click();
    assert.equal(await page.getByRole("button", { name: "Filters & search" }).getAttribute("aria-expanded"), "true");
    await page.getByRole("button", { name: "Filters & search" }).click();
    await page.getByRole("button", { name: /payments-api depends on event-bus/ }).click();
    const drawer = page.getByRole("dialog", { name: "Inspector", exact: true });
    await drawer.waitFor();
    assert.match(await drawer.innerText(), /a4d19ef/);
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await drawer.waitFor({ state: "hidden" });
    await page.getByRole("tab", { name: "Timeline" }).click();
    await page.getByText("Ownership superseded").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  } finally { await browser.close(); await host.close(); }
});

test("live workspace uses real graph data and does not invent provenance or historical validity", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mnemos-live-ui-"));
  const graph = new GraphStore(join(dir, "graph.lbug"));
  let host: Awaited<ReturnType<typeof startExplorer>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    await graph.execute({ action: "upsert_entity", entity_type: "Repo", id: "repo", name: "Live repo", kind: "generic", localPath: "/src/payments" });
    await graph.execute({ action: "upsert_entity", entity_type: "Environment", id: "prod", name: "Production" });
    await graph.execute({ action: "upsert_edge", edge_type: "TARGETS", from: "repo", to: "prod", source: "javascript:alert(1)", description: "<img src=x onerror=alert(1)>" });
    host = await startExplorer(signal => graph.explorerSnapshot(signal));
    browser = await launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route("**/api/graph", route => route.fulfill({ status: 503 }), { times: 1 });
    await page.goto(host.url);
    await page.getByText(/HTTP 503/).waitFor();
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.getByText("Live graph · local, read-only snapshot").waitFor();
    const search = page.getByRole("combobox", { name: "Search entities" });
    await search.fill("/src/payments");
    await search.press("Enter");
    assert.equal(await page.locator("#focus-heading").innerText(), "Live repo");
    await page.getByRole("tab", { name: "Table" }).click();
    await page.getByRole("button", { name: /Live repo targets Production/ }).click();
    const inspector = page.locator("#inspector-content");
    assert.match(await inspector.innerText(), /Validity unknown[\s\S]*<img src=x onerror=alert\(1\)>/);
    assert.equal(await inspector.locator("img").count(), 0);
    assert.equal(await inspector.getByRole("link", { name: /Open source/ }).count(), 0);
    await page.getByLabel("Effective time").selectOption("historical");
    await page.getByLabel("As of date (UTC)").fill("2025-03-05");
    assert.match(await page.locator("#table-panel").innerText(), /No relationships match[\s\S]*Unknown effective time \(1\)/);
    await page.getByRole("tab", { name: "Timeline" }).click();
    await page.getByText(/The live snapshot has no claim history/).waitFor();
  } finally {
    await browser?.close(); await host?.close(); await graph.close(); await rm(dir, { recursive: true, force: true });
  }
});
