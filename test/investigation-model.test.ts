import { test } from "node:test";
import assert from "node:assert/strict";

// The read-only model ships as a browser-native ES module with no build step.
const model = await import(new URL("../src/web/investigation-data.js", import.meta.url).href);

test("effective intervals include the start, exclude the end, and keep unknown claims separate", () => {
  const start = "2025-03-05T00:00:00Z";
  const end = "2025-03-06T00:00:00Z";
  const range = { validFrom: start, validTo: end };
  assert.equal(model.effectiveState(range, Date.parse(start) - 1), "inactive");
  assert.equal(model.effectiveState(range, Date.parse(start)), "active");
  assert.equal(model.effectiveState(range, Date.parse(end)), "inactive");
  assert.equal(model.effectiveState({ ...range, validTo: null }, Date.parse(end)), "active");
  assert.equal(model.effectiveState({ ...range, validFrom: null }, Date.parse(end)), "unknown");
  assert.equal(model.effectiveState({ ...range, validTo: "not a date" }, Date.parse(end)), "unknown");
  assert.equal(model.validDate("2025-02-29"), false);
  assert.equal(model.validDate("2024-02-29"), true);
});

const edge = (subject: string, object: string, predicate = "depends_on") => ({ id: `${subject}:${predicate}:${object}`, subject, predicate, object });

test("impact traces shortest incoming paths in edge direction and marks a truncated traversal", () => {
  const toRoot = edge("api", "bus"), toApi = edge("worker", "api"), direct = edge("worker", "bus");
  const cycle = edge("bus", "worker"), deeper = edge("nightly", "worker"), unrelated = edge("team", "bus", "owns");
  const edges = [toApi, toRoot, direct, cycle, deeper, unrelated];
  const full = model.traceDependents("bus", edges);
  assert.deepEqual(full.paths.get("worker"), [direct]);
  assert.deepEqual(full.paths.get("nightly"), [deeper, direct]);
  assert.equal(full.paths.has("bus"), false);
  assert.equal(full.paths.has("team"), false);
  assert.equal(full.partial, false);
  assert.equal(model.traceDependents("bus", edges, 1).partial, true);
  assert.equal(model.traceDependents("bus", edges, 5, 2).partial, true);
});

test("bounded expansion only visits visible nodes and does not duplicate prior edges", () => {
  const initial = edge("api", "bus"), next = edge("worker", "bus"), extra = edge("job", "worker");
  const result = model.neighborhood("api", [initial, next, extra], [["worker", ""], ["bus", "owns"], ["bus", "depends_on"], ["bus", ""]], 2);
  assert.deepEqual([...result.shown.values()], [initial, next]);
  assert.deepEqual([...result.nodes], ["api", "bus", "worker"]);
  assert.equal(result.limited, true);
  assert.deepEqual(result.remaining, [extra]);
});

test("source URLs cannot use executable schemes, embedded credentials, or protocol-relative links", () => {
  assert.equal(model.safeSourceUrl("https://example.test/repo?a=1"), "https://example.test/repo?a=1");
  for (const url of ["javascript:alert(1)", "data:text/html,test", "file:///etc/hosts", "//example.test", "https://user:pass@example.test/"]) {
    assert.equal(model.safeSourceUrl(url), null);
  }
});
