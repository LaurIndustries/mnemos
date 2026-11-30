/* global cytoscape */
"use strict";
const $ = (id) => document.getElementById(id);
let snapshot;
let selectedId;
let focusId;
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
  $("status").classList.remove("error");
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
    item.classList.toggle("selected", node.id === selectedId);
    item.classList.toggle("context", !matches.has(node.id));
    item.append(el("strong", node.name), el("small", [node.entity_type, node.kind, node.stage].filter(Boolean).join(" · ")));
    $("entities").append(item);
  }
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
      elements.push({ data: { id: `e${index}`, source: graphId.get(edge.from), target: graphId.get(edge.to), edge_type: edge.edge_type, edgeIndex: index } });
    }
  });
  cy.stop(true);
  cy.elements().remove();
  cy.add(elements);
  renderCatalog(matches);
  $("graph-empty").hidden = visible.size > 0;
  updateStatus();
  runLayout();
  if (selectedId && visible.has(selectedId)) highlight(selectedId);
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
  if (!visible.has(id)) { clearFilters(); renderGraph(); }
  highlight(id);
  if (pan) { cy.stop(true); cy.animate({ center: { eles: cy.getElementById(graphId.get(id)) }, duration: 200 }); }
  const shownNodes = snapshot.nodes.filter((n) => visible.has(n.id));
  document.querySelectorAll(".entity").forEach((item, index) => {
    const current = shownNodes[index];
    item.classList.toggle("selected", current && current.id === id);
  });
  const details = $("details");
  details.replaceChildren(el("h2", node.name), el("p", [node.entity_type, node.kind, node.stage].filter(Boolean).join(" · ")), fields(node));
  const actions = el("div", undefined, "detail-actions");
  actions.append(button("Focus neighborhood", () => { clearFilters(); focusId = id; renderGraph(); selectNode(id); }));
  if (node.gitlabUrl) {
    try {
      const url = new URL(node.gitlabUrl);
      if (["https:", "http:"].includes(url.protocol)) {
        const link = el("a", "Open GitLab"); link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer"; actions.append(link);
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
      const item = button("", () => selectNode(neighborId, true), "relation");
      item.append(el("span", incoming ? `← ${edge.edge_type}` : `${edge.edge_type} →`), el("small", neighbor ? neighbor.name : neighborId));
      const row = el("div", undefined, "relation-row");
      const evidence = button("Evidence", () => { selectEdge(snapshot.edges.indexOf(edge)); details.focus(); }, "evidence");
      evidence.setAttribute("aria-label", `Inspect ${edge.edge_type} evidence`);
      row.append(item, evidence);
      details.append(row);
    }
  }
  details.append(el("p", "TARGETS describes intended scope; IN_ENVIRONMENT records an explicitly evidenced association. Neither proves a live deployment. Missing edges can mean unknown or incomplete discovery."));
}
function selectEdge(index) {
  const edge = snapshot.edges[index];
  if (!edge) return;
  const details = $("details");
  details.replaceChildren(el("h2", edge.edge_type), el("p", "Directed relationship"));
  details.append(button(`From: ${nodeById.get(edge.from)?.name || edge.from}`, () => selectNode(edge.from, true), "relation"),
    button(`To: ${nodeById.get(edge.to)?.name || edge.to}`, () => selectNode(edge.to, true), "relation"), fields(edge));
}
function showSchema() {
  if (!snapshot) return;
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
  if (values.includes(value)) $(id).value = value;
}
async function refresh() {
  $("refresh").disabled = true;
  $("status").textContent = "Reading local graph…";
  try {
    const response = await fetch("api/graph", { cache: "no-store", signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(await response.text());
    snapshot = await response.json();
    nodeById.clear(); graphId.clear();
    snapshot.nodes.forEach((node, i) => { nodeById.set(node.id, node); graphId.set(node.id, `n${i}`); });
    document.querySelector(".legend").replaceChildren(...Object.keys(snapshot.schema.entities).map(type => { const span = el("span", `● ${type}`); span.style.color = colors[type] || "#8e9eb8"; return span; }));
    options("type", Object.keys(snapshot.schema.entities));
    options("kind", [...new Set(snapshot.nodes.map((n) => n.kind).filter(Boolean))].sort());
    options("stage", [...new Set(snapshot.nodes.map((n) => n.stage).filter(Boolean))].sort());
    options("edge", Object.keys(snapshot.schema.relationships));
    $("database").textContent = snapshot.database;
    if (!nodeById.has(focusId)) focusId = undefined;
    if (selectedId && !nodeById.has(selectedId)) { selectedId = undefined; $("details").replaceChildren(el("p", "The selected entity is no longer present.")); }
    renderGraph();
    if (selectedId) selectNode(selectedId);
  } catch (error) {
    $("status").classList.add("error");
    $("status").textContent = `Cannot refresh: ${error.message}. Run /kg to ensure the shared server is running, then refresh.`;
  } finally { $("refresh").disabled = false; }
}
cy.on("tap", "node", (event) => selectNode(event.target.data("entityId")));
cy.on("tap", "edge", (event) => selectEdge(event.target.data("edgeIndex")));
$("search").addEventListener("input", renderGraph);
for (const id of ["type", "kind", "stage", "edge", "context"]) $(id).addEventListener("change", renderGraph);
$("reset").addEventListener("click", () => { clearFilters(); renderGraph(); });
$("refresh").addEventListener("click", refresh);
$("fit").addEventListener("click", () => { cy.stop(true); cy.fit(undefined, 45); });
$("layout").addEventListener("click", runLayout);
$("schema").addEventListener("click", showSchema);
new ResizeObserver(() => cy.resize()).observe($("graph"));
refresh();
