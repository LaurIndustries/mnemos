/* global createGraphView */
"use strict";
const $ = (id) => document.getElementById(id);
let snapshot;
let focusId;
let revealedId;
let view;
let loading = false;
let refreshError;
const filterIds = ["search", "type", "kind", "stage", "edge"];
const back = [];
const forward = [];
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const stacked = matchMedia("(max-width: 800px), (max-height: 530px)");
const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
let catalog = [];
let catalogEntries = [];
let catalogPage = 0;
let matchGroup, contextGroup;
const catalogPageSize = 100;
const edgeKey = (edge) => JSON.stringify([edge.from, edge.edge_type, edge.to]);
const edgeByKey = new Map();
let visible = new Set();
const nodeById = new Map();
const typeColors = new Map();
function typeColor(type) {
  if (typeColors.has(type)) return typeColors.get(type);
  // Derive the color from the name, not its position in the ontology.
  let hash = 2166136261;
  for (const char of type) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  const hue = ((hash >>> 0) % 360) / 30;
  const lightness = (65 + ((hash >>> 20) & 7)) / 100;
  const chroma = (0.65 + ((hash >>> 12) & 15) / 100) * (1 - lightness);
  // Sigma and CSS both accept hex; keep swatches and canvas colors identical.
  const rgb = [0, 8, 4].map(offset => {
    const k = (offset + hue) % 12;
    const channel = lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(channel * 255).toString(16).padStart(2, "0");
  });
  const color = `#${rgb.join("")}`;
  typeColors.set(type, color);
  return color;
}
const graphView = createGraphView($("graph"), {
  onNode: id => selectNode(id),
  onEdge: key => selectEdge(key),
  onUnavailable: () => {
    $("graph-unavailable").hidden = false;
    $("graph").hidden = true;
    document.querySelector(".graph-tools").hidden = true;
    $("graph-help").hidden = true;
  },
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
function graphLabel(node) {
  const name = node.name.split("/").filter(Boolean).at(-1) || node.name;
  const chars = Array.from(name);
  return chars.length > 26 ? `${chars.slice(0, 25).join("")}…` : name;
}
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
  const suffix = snapshot.truncated ? " · SNAPSHOT LIMITED: some data is omitted" : "";
  $("status").textContent = `${visible.size} shown · ${snapshot.nodes.length} loaded / ${snapshot.totalNodes} total entities · ${graphView.graph.size} shown / ${snapshot.totalEdges} total relationships${suffix}`;
}
function searchRank(entry, query, terms) {
  if (!terms.every(term => entry.values.some(value => value.includes(term)))) return -1;
  if (entry.name === query) return 0;
  if (entry.name.startsWith(query)) return 1;
  if (terms.every(term => entry.name.includes(term))) return 2;
  return 3;
}
function renderCatalog(matches, query) {
  const results = [...matches].filter(([id]) => visible.has(id)).sort((a, b) => a[1] - b[1]).map(([id]) => nodeById.get(id));
  const related = catalog.map(({ node }) => node).filter(node => visible.has(node.id) && !matches.has(node.id));
  catalogEntries = results.concat(related);
  matchGroup = { size: results.length, title: query ? `Matches (${results.length})` : "" };
  contextGroup = query ? `Context (${related.length})` : `Outside filters (${related.length})`;
  $("catalog-title").textContent = `Entities (${visible.size})`;
  renderCatalogPage();
}
function renderCatalogPage() {
  const list = $("entities");
  const count = catalogEntries.length;
  catalogPage = Math.min(catalogPage, Math.max(0, Math.ceil(count / catalogPageSize) - 1));
  const start = catalogPage * catalogPageSize;
  const end = Math.min(count, start + catalogPageSize);
  $("entity-pages").hidden = count <= catalogPageSize;
  $("prev-page").disabled = start === 0;
  $("next-page").disabled = end === count;
  $("page-range").textContent = count ? `${start + 1}–${end} of ${count}` : "";
  list.replaceChildren();
  if (!count) {
    list.append(el("p", snapshot.nodes.length ? "No matching entities. Try a shorter search or clear your filters." : "No entities have been loaded into this graph yet.", "catalog-note"));
    return;
  }
  if (matchGroup.title && !matchGroup.size) list.append(el("p", "No search matches in this view.", "catalog-note"));
  for (let i = start; i < end; i++) {
    const node = catalogEntries[i];
    const isContext = i >= matchGroup.size;
    const title = isContext ? contextGroup : matchGroup.title;
    if (title && (i === start || i === matchGroup.size)) list.append(el("h3", title, "catalog-group"));
    const item = button("", () => selectNode(node.id, true), "entity");
    item.dataset.control = JSON.stringify(["entity", node.id]);
    item.dataset.entityId = node.id;
    item.classList.toggle("context", isContext);
    item.style.setProperty("--entity-color", typeColor(node.entity_type));
    item.append(el("strong", node.name), el("small", [node.entity_type, node.kind, node.stage].filter(Boolean).join(" · ")));
    list.append(item);
  }
  updateCatalogSelection();
}
function changeCatalogPage(step) {
  catalogPage += step;
  renderCatalogPage();
  $("entities").scrollTop = 0;
  const control = $(step < 0 ? "prev-page" : "next-page");
  if (control.disabled) $(step < 0 ? "next-page" : "prev-page").focus();
}
function updateCatalogSelection() {
  for (const item of $("entities").querySelectorAll(".entity")) {
    const selected = view?.type === "node" && view.id === item.dataset.entityId;
    item.classList.toggle("selected", selected);
    if (selected) item.setAttribute("aria-current", "true");
    else item.removeAttribute("aria-current");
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
function renderGraph({ relayout = false } = {}) {
  if (!snapshot) return;
  const query = $("search").value.trim().toLowerCase();
  for (const id of filterIds.slice(1)) $(id).toggleAttribute("data-active", !!$(id).value);
  const terms = query ? query.split(/\s+/) : [];
  const filteredEdges = snapshot.edges.filter(edgeMatches);
  const neighborhood = new Set([focusId]);
  if (focusId !== undefined) {
    for (const edge of filteredEdges) {
      if (edge.from === focusId) neighborhood.add(edge.to);
      if (edge.to === focusId) neighborhood.add(edge.from);
    }
  }
  const matches = new Map();
  for (const entry of catalog) {
    const { node } = entry;
    if (!typeMatches(node) || (focusId !== undefined && !neighborhood.has(node.id))) continue;
    const rank = query ? searchRank(entry, query, terms) : 0;
    if (rank >= 0) matches.set(node.id, rank);
  }
  visible = new Set(matches.keys());
  if (query && $("context").checked) {
    const addContext = (match, neighbor) => {
      if (matches.has(match) && (focusId === undefined || neighborhood.has(neighbor)) && typeMatches(nodeById.get(neighbor))) visible.add(neighbor);
    };
    for (const edge of filteredEdges) {
      addContext(edge.from, edge.to);
      addContext(edge.to, edge.from);
    }
  }
  if (focusId !== undefined) visible.add(focusId);
  if (revealedId !== undefined) visible.add(revealedId);
  const nodes = snapshot.nodes.filter(node => visible.has(node.id)).map(node => ({
    id: node.id, type: node.entity_type, label: graphLabel(node), color: typeColor(node.entity_type), context: !matches.has(node.id),
  }));
  const edges = filteredEdges.filter(edge => visible.has(edge.from) && visible.has(edge.to)).map(edge => ({
    key: edgeKey(edge), from: edge.from, to: edge.to, label: edge.edge_type,
  }));
  graphView.update(nodes, edges, relayout);
  preserveControlFocus(() => renderCatalog(matches, query));
  $("graph-empty").textContent = snapshot.nodes.length ? "No entities match these filters." : "This graph has no entities yet.";
  $("graph-empty").hidden = visible.size > 0 || !graphView.renderer;
  const scopeText = [];
  if (focusId !== undefined) scopeText.push(`Neighborhood: ${nodeById.get(focusId).name}`);
  if (revealedId !== undefined) scopeText.push(`Outside current view: ${nodeById.get(revealedId).name}`);
  $("scope-text").textContent = scopeText.join(" · ");
  $("exit-focus").hidden = focusId === undefined;
  $("hide-reveal").hidden = revealedId === undefined;
  $("scope").hidden = !scopeText.length;
  updateStatus();
  highlightSelection();
}
function highlightSelection() {
  graphView.highlight(view);
  updateCatalogSelection();
}
function updateHistory() {
  $("back").disabled = !back.length;
  $("forward").disabled = !forward.length;
}
function captureView() {
  return { view, focusId, revealedId, catalogPage, filters: filterIds.map(id => $(id).value), context: $("context").checked };
}
function rememberView() {
  back.push(captureView());
  if (back.length > 100) back.shift();
  forward.length = 0;
  updateHistory();
}
function restoreView(from, to) {
  if (!from.length) return;
  to.push(captureView());
  const state = from.pop();
  view = state.view;
  focusId = nodeById.has(state.focusId) ? state.focusId : undefined;
  revealedId = nodeById.has(state.revealedId) ? state.revealedId : undefined;
  filterIds.forEach((id, index) => { $(id).value = state.filters[index]; });
  $("context").checked = state.context;
  catalogPage = state.catalogPage;
  renderGraph();
  renderDetails();
  updateHistory();
  focusDetails();
}
function focusDetails() {
  const details = $("details");
  details.scrollTop = 0;
  details.focus({ preventScroll: true });
  if (stacked.matches) details.scrollIntoView({ block: "start" });
}
function selectNode(id, pan = false) {
  if (!nodeById.has(id)) return;
  if (view?.type !== "node" || view.id !== id || !visible.has(id)) rememberView();
  view = { type: "node", id };
  const nextReveal = !visible.has(id) || id === revealedId ? id : undefined;
  if (nextReveal !== revealedId) {
    revealedId = nextReveal;
    renderGraph();
  } else highlightSelection();
  renderDetails();
  if (pan) graphView.ensureVisible(id, !reducedMotion.matches);
  if (pan || stacked.matches) focusDetails();
}
const welcome = [...$("details").childNodes].map(node => node.cloneNode(true));
function renderDetails() {
  if (view?.type === "schema") showSchema();
  else if (view?.type === "node") {
    const node = nodeById.get(view.id);
    if (node) showNode(node);
    else showMissing("entity");
  } else if (view?.type === "edge") {
    const edge = edgeByKey.get(view.key);
    if (edge) showEdge(edge, view.key);
    else showMissing("relationship");
  } else $("details").replaceChildren(...welcome.map(node => node.cloneNode(true)));
}
function showNode(node) {
  const id = node.id;
  const details = $("details");
  details.replaceChildren(el("h2", node.name), el("p", [node.entity_type, node.kind, node.stage].filter(Boolean).join(" · "), "detail-type"));
  const actions = el("div", undefined, "detail-actions");
  const focus = button("Focus neighborhood", () => {
    if (focusId !== id || revealedId !== undefined) {
      rememberView();
      focusId = id;
      revealedId = undefined;
      catalogPage = 0;
      renderGraph();
    }
    focusDetails();
  });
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
  details.append(actions, el("h3", "Attributes"), fields(node));
  appendRelationships(details, "Outgoing", snapshot.edges.filter(edge => edge.from === id), false);
  appendRelationships(details, "Incoming", snapshot.edges.filter(edge => edge.to === id), true);
  details.append(el("p", "TARGETS describes intended scope; IN_ENVIRONMENT records an explicitly evidenced association. Neither proves a live deployment. Missing edges can mean unknown or incomplete discovery."));
}
function appendRelationships(details, title, edges, incoming) {
  details.append(el("h3", `${title} (${edges.length})`));
  if (!edges.length) {
    details.append(el("p", "No relationships in this snapshot."));
    return;
  }
  const pageSize = 50;
  const rows = el("div");
  let start = 0;
  const range = el("span");
  range.setAttribute("aria-live", "polite");
  const changePage = step => {
    start += step * pageSize;
    render();
    if (previous.disabled) next.focus();
    if (next.disabled) previous.focus();
  };
  const previous = button("‹", () => changePage(-1));
  const next = button("›", () => changePage(1));
  if (edges.length > pageSize) {
    const pages = el("nav", undefined, "relation-pages");
    pages.setAttribute("aria-label", `${title} relationship pages`);
    previous.setAttribute("aria-label", `Previous ${title.toLowerCase()} relationships`);
    next.setAttribute("aria-label", `Next ${title.toLowerCase()} relationships`);
    pages.append(previous, range, next);
    details.append(pages);
  }
  details.append(rows);
  render();
  function render() {
    const end = Math.min(start + pageSize, edges.length);
    previous.disabled = start === 0;
    next.disabled = end === edges.length;
    range.textContent = `${start + 1}–${end} of ${edges.length}`;
    rows.replaceChildren();
    for (const edge of edges.slice(start, end)) {
      const neighborId = incoming ? edge.from : edge.to;
      const neighbor = nodeById.get(neighborId);
      const key = edgeKey(edge);
      const item = button("", () => selectNode(neighborId, true), "relation");
      item.append(el("span", incoming ? `← ${edge.edge_type}` : `${edge.edge_type} →`), el("small", neighbor ? neighbor.name : neighborId));
      const row = el("div", undefined, "relation-row");
      const evidence = button("Evidence", () => selectEdge(key, true), "evidence");
      evidence.setAttribute("aria-label", `Inspect ${edge.edge_type} evidence`);
      item.dataset.control = JSON.stringify(["relation", incoming, key]);
      evidence.dataset.control = JSON.stringify(["evidence", incoming, key]);
      row.append(item, evidence);
      rows.append(row);
    }
  }
}
function selectEdge(key, fromControls = false) {
  if (!edgeByKey.has(key)) return;
  if (view?.type !== "edge" || view.key !== key) rememberView();
  view = { type: "edge", key };
  renderDetails();
  highlightSelection();
  if (fromControls || stacked.matches) focusDetails();
}
function showEdge(edge, key) {
  const details = $("details");
  details.replaceChildren(el("h2", edge.edge_type), el("p", "Directed relationship", "detail-type"));
  for (const [label, id] of [["From", edge.from], ["To", edge.to]]) {
    const endpoint = button(`${label}: ${nodeById.get(id)?.name || id}`, () => selectNode(id, true), "relation");
    endpoint.dataset.control = JSON.stringify(["endpoint", key, label]);
    details.append(endpoint);
  }
  details.append(el("h3", "Evidence and attributes"), fields(edge));
}
function showSchema() {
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
    nodeById.clear(); edgeByKey.clear();
    for (const edge of snapshot.edges) edgeByKey.set(edgeKey(edge), edge);
    for (const node of snapshot.nodes) nodeById.set(node.id, node);
    catalog = snapshot.nodes.map(node => ({
      node, name: node.name.toLowerCase(),
      values: Object.values(node).filter(value => typeof value === "string").map(value => value.toLowerCase()),
    })).sort((a, b) => nameOrder.compare(a.node.name, b.node.name) || nameOrder.compare(a.node.id, b.node.id));
    document.querySelector(".legend").replaceChildren(...Object.keys(snapshot.schema.entities).map(type => {
      const span = el("span", type);
      span.style.setProperty("--entity-color", typeColor(type));
      return span;
    }));
    options("type", Object.keys(snapshot.schema.entities));
    options("kind", [...new Set(snapshot.nodes.map((n) => n.kind).filter(Boolean))].sort());
    options("stage", [...new Set(snapshot.nodes.map((n) => n.stage).filter(Boolean))].sort());
    options("edge", Object.keys(snapshot.schema.relationships));
    $("database").textContent = snapshot.database;
    if (!nodeById.has(focusId)) focusId = undefined;
    if (!nodeById.has(revealedId)) revealedId = undefined;
    renderGraph({ relayout: true });
    preserveControlFocus(renderDetails);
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
  const reason = snapshot.truncated ? "is not in the refreshed snapshot" : "is no longer present";
  $("details").replaceChildren(el("p", `The selected ${kind} ${reason}.`));
}
function applyFilters() {
  revealedId = undefined;
  catalogPage = 0;
  renderGraph();
  $("entities").scrollTop = 0;
}
$("prev-page").addEventListener("click", () => changeCatalogPage(-1));
$("next-page").addEventListener("click", () => changeCatalogPage(1));
$("search").addEventListener("input", applyFilters);
for (const id of [...filterIds.slice(1), "context"]) $(id).addEventListener("change", applyFilters);
$("reset").addEventListener("click", () => {
  if (!snapshot) return;
  if (focusId !== undefined || revealedId !== undefined || filterIds.some(id => $(id).value)) rememberView();
  for (const id of filterIds) $(id).value = "";
  focusId = undefined;
  applyFilters();
  $("search").focus();
});
$("exit-focus").addEventListener("click", () => {
  rememberView();
  focusId = undefined;
  applyFilters();
  (graphView.renderer ? $("fit") : $("search")).focus();
});
$("hide-reveal").addEventListener("click", () => {
  rememberView();
  applyFilters();
  (graphView.renderer ? $("fit") : $("search")).focus();
});
$("back").addEventListener("click", () => restoreView(back, forward));
$("forward").addEventListener("click", () => restoreView(forward, back));
$("refresh").addEventListener("click", refresh);
$("fit").addEventListener("click", graphView.fit);
$("zoom-in").addEventListener("click", () => graphView.zoom(1.25));
$("zoom-out").addEventListener("click", () => graphView.zoom(0.8));
$("layout").addEventListener("click", graphView.layout);
$("layout-mode").addEventListener("change", event => graphView.setLayout(event.target.value));
$("schema").addEventListener("click", () => {
  if (!snapshot) return;
  if (view?.type !== "schema") rememberView();
  view = { type: "schema" };
  renderDetails();
  highlightSelection();
  focusDetails();
});
refresh();
