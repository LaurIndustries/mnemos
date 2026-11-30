/* global cytoscape */
"use strict";
const $ = (id) => document.getElementById(id);
let snapshot;
let selectedId;
let focusId;
let view;
let loading = false;
let refreshError;
const edgeKey = (edge) => JSON.stringify([edge.from, edge.edge_type, edge.to]);
const edgeByKey = new Map();
let visible = new Set();
const nodeById = new Map();
const graphId = new Map();
const colors = { Project: "#be9af5", Repo: "#79adf8", Environment: "#5ad4b2", K8sContext: "#f6bc63", AzureSubscription: "#f18fb8" };
const cy = cytoscape({
  container: $("graph"), elements: [], minZoom: 0.08, maxZoom: 4, wheelSensitivity: 0.25,
  style: [
    { selector: "node", style: {
      "background-color": "data(color)", label: "data(label)", color: "#bdcce1", "font-size": 10,
      "text-valign": "bottom", "text-margin-y": 6, "text-wrap": "ellipsis", "text-max-width": 115,
      width: 23, height: 23, "border-width": 1, "border-color": "#18243a",
    } },
    { selector: "edge", style: {
      width: 1.2, "line-color": "#42536e", "target-arrow-color": "#647c9e", "target-arrow-shape": "triangle",
      "curve-style": "bezier", "arrow-scale": 0.8, label: "data(edge_type)", "font-size": 7,
      color: "#8d9fba", "text-rotation": "autorotate", "text-background-color": "#0c111b",
      "text-background-opacity": 0.8, "text-background-padding": 2,
    } },
    { selector: "node.context", style: { opacity: 0.45 } },
    { selector: "node:selected", style: { "border-width": 4, "border-color": "#ffffff", width: 32, height: 32, color: "#ffffff", "font-size": 12 } },
    { selector: "edge:selected", style: { width: 3, "line-color": "#b0c9ff", "target-arrow-color": "#b0c9ff", color: "#ffffff", "font-size": 11 } },
    { selector: "node.neighbor", style: { "border-width": 3, "border-color": "#c2d5ff" } },
    { selector: "edge.connected", style: { width: 2, "line-color": "#829fc8", "target-arrow-color": "#829fc8" } },
  ],
});
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, fn, className) {
  const node = el("button", text, className);
  node.type = "button";
  node.addEventListener("click", fn);
  return node;
}
function fields(values) {
  const list = el("dl");
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined || value === "") continue;
    list.append(el("dt", key), el("dd", typeof value === "object" ? JSON.stringify(value) : String(value)));
  }
  return list;
}
function shortName(node) { return node.name.split("/").filter(Boolean).at(-1) || node.name; }
function typeMatches(node) {
  return (!$("type").value || node.entity_type === $("type").value)
    && (!$("kind").value || node.kind === $("kind").value)
    && (!$("stage").value || node.stage === $("stage").value);
}
function edgeMatches(edge) { return !$("edge").value || edge.edge_type === $("edge").value; }
function updateStatus() {
  $("status").classList.toggle("error", !loading && refreshError !== undefined);
  if (loading || refreshError !== undefined) {
    $("status").textContent = loading ? "Reading local graph…" : refreshError;
    return;
  }
  if (!snapshot) return;
  const suffix = snapshot.truncated ? " · SNAPSHOT LIMITED to 1,000 entities / 4,000 relationships; some data is omitted" : "";
  $("status").textContent = `${visible.size} shown · ${snapshot.nodes.length} loaded / ${snapshot.totalNodes} total entities · ${cy.edges().length} shown / ${snapshot.totalEdges} total relationships${suffix}`;
}
function runLayout() {
  cy.stop(true);
  if (!cy.nodes().length) return;
  // Avoid expensive force simulation for large snapshots. Neither layout uses remote services.
  cy.layout(cy.nodes().length > 350
    ? { name: "grid", fit: true, padding: 45, avoidOverlap: true, nodeDimensionsIncludeLabels: true }
    : { name: "cose", animate: false, fit: true, padding: 45, randomize: true, numIter: 450,
      nodeRepulsion: 120000, idealEdgeLength: 110, gravity: 0.15, nodeDimensionsIncludeLabels: true }).run();
}
function renderCatalog(matches) {
  $("catalog-title").textContent = `Entities (${visible.size})`;
  $("entities").replaceChildren();
  for (const node of snapshot.nodes.filter((n) => visible.has(n.id))) {
    const item = button("", () => { selectNode(node.id, true); $("details").focus(); }, "entity");
    item.dataset.control = JSON.stringify(["entity", node.id]);
    item.classList.toggle("selected", node.id === selectedId);
    item.classList.toggle("context", !matches.has(node.id));
    item.append(el("strong", node.name), el("small", [node.entity_type, node.kind, node.stage].filter(Boolean).join(" · ")));
    $("entities").append(item);
  }
}
function preserveControlFocus(render) {
  const focused = document.activeElement;
  const key = focused?.dataset.control;
  const region = focused?.closest("#details, #entities");
  render();
  if (!key || !region || focused.isConnected) return;
  const replacement = [...region.querySelectorAll("[data-control]")].find(item => item.dataset.control === key);
  (replacement || (region.id === "details" ? region : $("search"))).focus({ preventScroll: true });
}
function renderGraph() {
  if (!snapshot) return;
  const query = $("search").value.trim().toLowerCase();
  const matches = new Set(snapshot.nodes.filter((node) => typeMatches(node)
    && (!query || Object.values(node).some((v) => typeof v === "string" && v.toLowerCase().includes(query))))
    .map((node) => node.id));
  visible = new Set(matches);
  if (query && $("context").checked) {
    for (const edge of snapshot.edges.filter(edgeMatches)) {
      if (matches.has(edge.from) && typeMatches(nodeById.get(edge.to))) visible.add(edge.to);
      if (matches.has(edge.to) && typeMatches(nodeById.get(edge.from))) visible.add(edge.from);
    }
  }
  if (focusId) {
    const neighborhood = new Set([focusId]);
    for (const edge of snapshot.edges.filter(edgeMatches)) {
      if (edge.from === focusId) neighborhood.add(edge.to);
      if (edge.to === focusId) neighborhood.add(edge.from);
    }
    visible = new Set([...visible].filter((id) => neighborhood.has(id)));
  }
  const elements = snapshot.nodes.filter((node) => visible.has(node.id)).map((node) => ({
    data: { id: graphId.get(node.id), entityId: node.id, label: shortName(node), color: colors[node.entity_type] || "#8e9eb8" },
    classes: matches.has(node.id) ? "" : "context",
  }));
  snapshot.edges.forEach((edge, index) => {
    if (edgeMatches(edge) && visible.has(edge.from) && visible.has(edge.to)) {
      elements.push({ data: { id: `e${index}`, source: graphId.get(edge.from), target: graphId.get(edge.to), edge_type: edge.edge_type, relationshipKey: edgeKey(edge) } });
    }
  });
  cy.stop(true);
  cy.elements().remove();
  cy.add(elements);
  preserveControlFocus(() => renderCatalog(matches));
  $("graph-empty").hidden = visible.size > 0;
  updateStatus();
  runLayout();
  highlightSelection();
}
function highlightSelection() {
  if (view?.type === "edge") {
    cy.elements().unselect().removeClass("neighbor connected");
    cy.edges().filter(edge => edge.data("relationshipKey") === view.key).select();
  } else if (selectedId && visible.has(selectedId)) highlight(selectedId);
}
function highlight(id) {
  cy.elements().unselect().removeClass("neighbor connected");
  const node = cy.getElementById(graphId.get(id));
  node.select();
  node.connectedEdges().addClass("connected");
  node.neighborhood("node").addClass("neighbor");
}
function clearFilters() {
  for (const id of ["search", "type", "kind", "stage", "edge"]) $(id).value = "";
  focusId = undefined;
}
function selectNode(id, pan = false) {
  const node = nodeById.get(id);
  if (!node) return;
  selectedId = id;
  showNode(node);
  if (!visible.has(id)) { clearFilters(); renderGraph(); }
  highlightSelection();
  if (pan) { cy.stop(true); cy.animate({ center: { eles: cy.getElementById(graphId.get(id)) }, duration: 200 }); }
  const shownNodes = snapshot.nodes.filter((n) => visible.has(n.id));
  document.querySelectorAll(".entity").forEach((item, index) => {
    const current = shownNodes[index];
    item.classList.toggle("selected", current && current.id === id);
  });
}
function showNode(node) {
  const id = node.id;
  view = { type: "node", id };
  const details = $("details");
  details.replaceChildren(el("h2", node.name), el("p", [node.entity_type, node.kind, node.stage].filter(Boolean).join(" · ")), fields(node));
  const actions = el("div", undefined, "detail-actions");
  const focus = button("Focus neighborhood", () => { clearFilters(); focusId = id; renderGraph(); showNode(node); details.focus(); });
  focus.dataset.control = JSON.stringify(["focus", id]);
  actions.append(focus);
  if (node.gitlabUrl) {
    try {
      const url = new URL(node.gitlabUrl);
      if (["https:", "http:"].includes(url.protocol)) {
        const link = el("a", "Open GitLab"); link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer"; link.dataset.control = JSON.stringify(["gitlab", id]); actions.append(link);
      }
    } catch { /* SSH clone URLs remain visible as text. */ }
  }
  details.append(actions);
  for (const [title, incoming] of [["Outgoing", false], ["Incoming", true]]) {
    const edges = snapshot.edges.filter((edge) => incoming ? edge.to === id : edge.from === id);
    details.append(el("h3", `${title} (${edges.length})`));
    if (!edges.length) details.append(el("p", "No relationships in this snapshot."));
    for (const edge of edges) {
      const neighborId = incoming ? edge.from : edge.to;
      const neighbor = nodeById.get(neighborId);
      const item = button("", () => { selectNode(neighborId, true); details.focus(); }, "relation");
      item.append(el("span", incoming ? `← ${edge.edge_type}` : `${edge.edge_type} →`), el("small", neighbor ? neighbor.name : neighborId));
      const row = el("div", undefined, "relation-row");
      const evidence = button("Evidence", () => { selectEdge(edgeKey(edge)); details.focus(); }, "evidence");
      evidence.setAttribute("aria-label", `Inspect ${edge.edge_type} evidence`);
      item.dataset.control = JSON.stringify(["relation", incoming, edgeKey(edge)]);
      evidence.dataset.control = JSON.stringify(["evidence", incoming, edgeKey(edge)]);
      row.append(item, evidence);
      details.append(row);
    }
  }
  details.append(el("p", "TARGETS describes intended scope; IN_ENVIRONMENT records an explicitly evidenced association. Neither proves a live deployment. Missing edges can mean unknown or incomplete discovery."));
}
function selectEdge(key) {
  const edge = edgeByKey.get(key);
  if (!edge) return;
  view = { type: "edge", key };
  const details = $("details");
  details.replaceChildren(el("h2", edge.edge_type), el("p", "Directed relationship"));
  for (const [label, id] of [["From", edge.from], ["To", edge.to]]) {
    const endpoint = button(`${label}: ${nodeById.get(id)?.name || id}`, () => { selectNode(id, true); details.focus(); }, "relation");
    endpoint.dataset.control = JSON.stringify(["endpoint", key, label]);
    details.append(endpoint);
  }
  details.append(fields(edge));
  selectedId = undefined;
  document.querySelector(".entity.selected")?.classList.remove("selected");
  highlightSelection();
}
function showSchema() {
  if (!snapshot) return;
  if (view?.type === "edge") cy.edges().unselect();
  view = { type: "schema" };
  const details = $("details");
  details.replaceChildren(el("h2", `Schema v${snapshot.schema.version}`));
  for (const [name, rel] of Object.entries(snapshot.schema.relationships)) {
    const endpoint = (v) => {
      const types = Array.isArray(v.entity_type) ? v.entity_type.join(" / ") : v.entity_type;
      return types + Object.entries(v).filter(([k]) => k !== "entity_type").map(([k,val]) => ` (${k}=${val})`).join("");
    };
    details.append(el("h3", name), el("p", `${endpoint(rel.from)} → ${endpoint(rel.to)}`), el("p", rel.description), fields(rel.attributes || {}));
  }
  for (const [name, entity] of Object.entries(snapshot.schema.entities)) {
    details.append(el("h3", name), el("p", entity.description), fields(entity.attributes));
  }
  details.append(el("h3", "Shared attributes"), fields(snapshot.schema.shared_attributes));
}
function options(id, values) {
  const value = $(id).value;
  $(id).replaceChildren($(id).options[0]);
  for (const item of values) { const opt = el("option", item); opt.value = item; $(id).append(opt); }
  if (value && !values.includes(value)) { const opt = el("option", value); opt.value = value; $(id).append(opt); }
  $(id).value = value;
}
async function refresh() {
  if (loading) return;
  const restoreRefresh = document.activeElement === $("refresh");
  $("refresh").disabled = true;
  loading = true;
  refreshError = undefined;
  updateStatus();
  try {
    const response = await fetch("api/graph", { cache: "no-store", signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(await response.text());
    snapshot = await response.json();
    nodeById.clear(); graphId.clear(); edgeByKey.clear();
    for (const edge of snapshot.edges) edgeByKey.set(edgeKey(edge), edge);
    snapshot.nodes.forEach((node, i) => { nodeById.set(node.id, node); graphId.set(node.id, `n${i}`); });
    document.querySelector(".legend").replaceChildren(...Object.keys(snapshot.schema.entities).map(type => { const span = el("span", `● ${type}`); span.style.color = colors[type] || "#8e9eb8"; return span; }));
    options("type", Object.keys(snapshot.schema.entities));
    options("kind", [...new Set(snapshot.nodes.map((n) => n.kind).filter(Boolean))].sort());
    options("stage", [...new Set(snapshot.nodes.map((n) => n.stage).filter(Boolean))].sort());
    options("edge", Object.keys(snapshot.schema.relationships));
    $("database").textContent = snapshot.database;
    if (!nodeById.has(focusId)) focusId = undefined;
    if (selectedId && !nodeById.has(selectedId)) selectedId = undefined;
    renderGraph();
    preserveControlFocus(() => {
      if (view?.type === "schema") showSchema();
      if (view?.type === "node") {
        const node = nodeById.get(view.id);
        if (node) showNode(node);
        else showMissing("entity");
      }
      if (view?.type === "edge") {
        if (edgeByKey.has(view.key)) selectEdge(view.key);
        else showMissing("relationship");
      }
    });
  } catch (error) {
    refreshError = `Cannot refresh: ${error.message}. Run /kg to ensure the shared server is running, then refresh.`;
  } finally {
    loading = false;
    $("refresh").disabled = false;
    if (restoreRefresh && document.activeElement === document.body) $("refresh").focus({ preventScroll: true });
    updateStatus();
  }
}
function showMissing(kind) {
  view = undefined;
  const reason = snapshot.truncated ? "is not in the refreshed snapshot" : "is no longer present";
  $("details").replaceChildren(el("p", `The selected ${kind} ${reason}.`));
}
cy.on("tap", "node", (event) => selectNode(event.target.data("entityId")));
cy.on("tap", "edge", (event) => selectEdge(event.target.data("relationshipKey")));
$("search").addEventListener("input", renderGraph);
for (const id of ["type", "kind", "stage", "edge", "context"]) $(id).addEventListener("change", renderGraph);
$("reset").addEventListener("click", () => { clearFilters(); renderGraph(); });
$("refresh").addEventListener("click", refresh);
$("fit").addEventListener("click", () => { cy.stop(true); cy.fit(undefined, 45); });
$("layout").addEventListener("click", runLayout);
$("schema").addEventListener("click", () => { if (snapshot) { showSchema(); $("details").focus(); } });
new ResizeObserver(() => cy.resize()).observe($("graph"));
refresh();
