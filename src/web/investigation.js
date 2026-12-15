import { demoWorkspace, liveWorkspace, demoFocus, demoEdge, readInvestigation, predicateLabel, safeSourceUrl,
  validDate, matchesScope, effectiveState, incident, neighborhood, traceDependents } from "./investigation-data.js";
import { el, button, catalogMatches, overviewGraph, graphLabel, fields as attributes, appendRelationships, showSchema } from "./app.js";
import { investigationCanvas } from "./investigation-graph.js";

const $ = id => document.getElementById(id);
const icons = {
  Service: "m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5m8 4.5v9",
  Team: "M3 19v-2a4 4 0 0 1 4-4h5a4 4 0 0 1 4 4v2M12.5 6.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM17 4a3 3 0 0 1 0 5.5m1 4a4 4 0 0 1 3 4v1.5",
  Repository: "M5 4h12a2 2 0 0 1 2 2v13H7a2 2 0 0 1-2-2V4Zm0 13c0-1.1.9-2 2-2h12M9 8h6",
  Infrastructure: "M4 5h16v6H4zM4 13h16v6H4zm3-5h1m-1 8h1",
  Environment: "M4 4h16v12H4zm4 16h8m-4-4v4",
  Decision: "M6 3h8l4 4v14H6zm8 0v5h4M9 12h6m-6 4h6",
  Job: "M4 7h16v13H4zM9 7V4h6v3m-4 5h2v3h-2z",
};
const iconAliases = { Repo: "Repository", Project: "Team", K8sContext: "Infrastructure", AzureSubscription: "Infrastructure" };
const colorFor = window.entityColor;
function icon(type) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", Object.hasOwn(icons, type) ? icons[type] : (icons[iconAliases[type]] ?? "m12 3 9 9-9 9-9-9 9-9Z"));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("type-icon");
  svg.style.color = colorFor(type);
  svg.append(path);
  return svg;
}
function pill(text, tone = "") { return el("span", text, `pill ${tone}`.trim()); }
const panelNarrow = matchMedia("(max-width: 1000px)");
const filtersNarrow = matchMedia("(max-width: 690px), (max-height: 475px)");
const tabs = ["graph", "table", "timeline"];
function parameters() {
  const query = new URLSearchParams(location.search);
  const workspace = query.get("workspace") === demoWorkspace ? demoWorkspace : liveWorkspace;
  const reference = workspace === demoWorkspace && !query.has("focus") && query.get("view") !== "all";
  const date = query.get("asof") || "";
  return {
    workspace, type: query.get("type") || "", kind: query.get("kind") || "", stage: query.get("stage") || "",
    search: query.get("q") || "", reveal: query.has("reveal"), context: query.get("context") !== "0", schema: query.has("schema"),
    layout: ["links", "type"].includes(query.get("layout")) ? query.get("layout") : workspace === liveWorkspace ? "type" : "links",
    focus: reference ? demoFocus : query.get("focus"), edge: reference && !query.has("edge") ? demoEdge : query.get("edge"),
    node: query.get("node"), impact: query.get("impact"), trace: query.get("trace") === "1" || query.has("impact"),
    env: query.get("env") || "", predicates: new Set(query.getAll("predicate").slice(0, 100)),
    date: validDate(date) ? date : "", timeMode: validDate(date) ? "historical" : "current",
    tab: tabs.includes(query.get("tab")) ? query.get("tab") : "graph",
    expansions: query.getAll("expand").slice(0, 40).flatMap(value => {
      try {
        const pair = JSON.parse(value);
        return Array.isArray(pair) && pair.length === 2 && pair.every(id => typeof id === "string") ? [pair] : [];
      } catch { return []; }
    }),
    notice: (query.has("workspace") && ![demoWorkspace, liveWorkspace].includes(query.get("workspace"))) || (date && !validDate(date))
      ? "Some view settings were unavailable and were reset." : "",
  };
}
let state = parameters();
let dataset;
let byId = new Map();
let edgesById = new Map();
let searchEntries = [];
let matches = new Set();
let historyEnd = history.state?.step ?? 0;
let missingSelection = "";
let resultOptions = [];
let searchCursor = -1;
let resultPage = 0;
let tablePage = 0;
let map;
let mapLayout = "type";
let mapDataset;
const canvasView = () => state.focus ? position : map;
let scope;
let flow;
let display;
let loadController;
let loadError;
let statusMessage = "";
let tableSort = { field: "predicate", direction: 1 };
const position = investigationCanvas($("canvas"), $("node-cards"), {
  node: id => inspectNode(id), edge: id => inspectEdge(id), card: nodeCard, cardState: nodeCardState,
});
function urlForView() {
  const url = new URL("./", location.href);
  const q = url.searchParams;
  q.set("workspace", state.workspace);
  if (state.focus) q.set("focus", state.focus);
  else q.set("view", "all");
  if (state.type) q.set("type", state.type);
  if (state.kind) q.set("kind", state.kind);
  if (state.stage) q.set("stage", state.stage);
  if (state.search) q.set("q", state.search);
  if (state.reveal && state.node) q.set("reveal", "1");
  if (!state.context) q.set("context", "0");
  if (state.schema) q.set("schema", "1");
  q.set("layout", state.layout);
  if (state.edge) q.set("edge", state.edge);
  else if (state.node && state.node !== state.focus) q.set("node", state.node);
  if (state.impact) q.set("impact", state.impact);
  if (state.trace && !state.impact) q.set("trace", "1");
  if (state.env) q.set("env", state.env);
  for (const predicate of [...state.predicates].sort()) q.append("predicate", predicate);
  if (state.timeMode === "historical" && state.date) q.set("asof", state.date);
  q.set("tab", state.tab);
  for (const expansion of state.expansions) q.append("expand", JSON.stringify(expansion));
  return url;
}
function commit(push = true) {
  if (!dataset || dataset.workspace !== state.workspace) return;
  const url = urlForView();
  let step = history.state?.step ?? 0;
  if (url.href !== location.href) {
    if (push) historyEnd = ++step;
    history[push ? "pushState" : "replaceState"]({ step }, "", url);
  }
  $("back").disabled = step === 0;
  $("forward").disabled = step >= historyEnd;
}
function label(id) { return byId.get(id)?.label ?? id; }
const showTime = time => time ? `${time.replace("T", " ").replace(/(?:\.\d+)?Z$/, " UTC")}` : "Unknown";
function textRow(list, label, value, mono = false) { list.append(el("dt", label), el("dd", value, mono ? "mono" : "")); }
function entityLine(node) {
  const line = el("span", null, "entity-line");
  const text = el("span", null, "entity-copy");
  text.append(el("strong", node.label, "mono"), el("small", node.type));
  line.append(icon(node.type), text);
  return line;
}
function nodeCard(node, expandable = true) {
  const card = el("div", null, "node-card");
  const select = button("", () => inspectNode(node.id), "node-select");
  select.setAttribute("aria-label", `Inspect ${node.label}`);
  select.append(entityLine(node));
  card.append(select);
  card.dataset.entity = node.id;
  select.title = node.label;
  if (!expandable) return card;
  const expand = button("+", () => expandNode(node.id, "", true), "node-expand");
  expand.setAttribute("aria-label", `Expand ${node.label}`);
  card.append(expand);
  return card;
}
function nodeCardState(card, node, selected, path) {
  card.classList.toggle("is-root", node.id === state.focus);
  card.classList.toggle("is-selected", selected);
  card.classList.toggle("is-path", path);
  card.querySelector(".node-select").setAttribute("aria-pressed", String(selected));
  const more = display.remaining.filter(edge => incident(edge, node.id)).length;
  const expand = card.querySelector(".node-expand");
  expand.hidden = !more;
  expand.disabled = display.limited || state.expansions.length >= 40;
  expand.title = `${more} more relationships`;
  expand.setAttribute("aria-label", `Expand ${node.label} (${more} more)`);
}
function renderResults() {
  const list = $("result-list");
  list.replaceChildren(); resultOptions = []; searchCursor = -1;
  const query = state.search.trim();
  const ids = [...matches].filter(id => !state.focus || query || display.nodes.has(id));
  const direct = new Set(ids);
  if (!query || !state.focus || direct.size) {
    for (const id of display.nodes) {
      if (!direct.has(id) && (!state.focus || id === state.focus || id === state.node)) ids.push(id);
    }
  }
  const size = 100;
  resultPage = Math.min(resultPage, Math.max(0, Math.ceil(ids.length / size) - 1));
  const start = resultPage * size;
  $("pages").hidden = ids.length <= size;
  $("prev").disabled = !start;
  $("next").disabled = start + size >= ids.length;
  $("range").textContent = `${start + 1}–${Math.min(start + size, ids.length)} of ${ids.length}`;
  $("result-count").textContent = String(ids.length);
  $("result-heading").textContent = query ? "Search results" : "Entities";
  $("search-note").textContent = byId.size ? "No matching entities. Try a shorter search or reset filters." : "No entities in this workspace.";
  $("search-note").hidden = !!ids.length;
  let previousGroup;
  for (const id of ids.slice(start, start + size)) {
    const node = byId.get(id);
    const context = !direct.has(id);
    const group = context ? `Context (${ids.length - direct.size})` : query ? `Matches (${direct.size})` : "";
    if (group && previousGroup !== group) list.append(el("p", group, "group-label catalog-group"));
    previousGroup = group;
    const item = button("", () => inspectNode(id, true), "result-option entity");
    item.id = `result-${resultOptions.length}`;
    item.dataset.entityId = id;
    item.style.setProperty("--entity-color", colorFor(node.type));
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", "false");
    const selected = id === (state.node || state.focus) && !state.edge;
    if (selected) item.setAttribute("aria-current", "true");
    item.classList.toggle("selected", selected);
    item.classList.toggle("active", selected);
    item.classList.toggle("context", context);
    item.append(entityLine(node));
    list.append(item);
    resultOptions.push({ item, node });
  }
  $("entity-search").removeAttribute("aria-activedescendant");
  $("entity-search").setAttribute("aria-expanded", String(!!query && resultOptions.length > 0));
}
function moveResult(step) {
  if (!resultOptions.length) return;
  resultOptions[searchCursor]?.item.setAttribute("aria-selected", "false");
  searchCursor = searchCursor < 0 && step < 0 ? resultOptions.length - 1 : (searchCursor + step + resultOptions.length) % resultOptions.length;
  const { item } = resultOptions[searchCursor];
  item.setAttribute("aria-selected", "true");
  $("entity-search").setAttribute("aria-expanded", "true");
  $("entity-search").setAttribute("aria-activedescendant", item.id);
  item.scrollIntoView({ block: "nearest" });
}
function setFilters(open) {
  $("filters-panel").classList.toggle("open", open);
  $("toggle-filters").setAttribute("aria-expanded", String(open));
}
function openDrawer() {
  if (!panelNarrow.matches || $("inspector-drawer").open) return;
  $("drawer-body").append($("inspector-content"));
  $("inspector-drawer").showModal();
}
function clearInspector() {
  missingSelection = "";
  state.reveal = false;
  state.schema = false;
  statusMessage = state.notice = "";
}
function showOverview(selected = null) {
  clearInspector();
  state.node = selected;
  state.focus = state.edge = state.impact = null;
  state.trace = false;
  state.expansions = [];
  render(); commit();
  if (!$("inspector-drawer").open) $("focus-heading").focus();
}
function focusEntity(id) {
  if (!byId.has(id)) return;
  clearInspector();
  resultPage = 0;
  state.focus = id; state.edge = null; state.trace = false; state.impact = null; state.expansions = [];
  state.node = id;
  statusMessage = "";
  setFilters(false);
  render(); commit();
  $("focus-heading").focus();
}
function inspectNode(id, navigate = false) {
  if (!byId.has(id)) return;
  clearInspector();
  if (state.focus && !display.nodes.has(id)) {
    if ($("inspector-drawer").open) $("inspector-drawer").close();
    return focusEntity(id);
  }
  state.node = id; state.edge = null; state.impact = null;
  state.reveal = !matches.has(id);
  render(); commit(); openDrawer();
  if (navigate) {
    if (!state.focus && state.tab === "graph") map?.ensureVisible(id, !matchMedia("(prefers-reduced-motion: reduce)").matches);
    $("inspector-content").focus();
  }
}
function inspectEdge(id, navigate = false) {
  if (!edgesById.has(id)) return;
  clearInspector();
  state.edge = id; state.impact = null; state.node = null;
  render(); commit(); openDrawer();
  if (navigate) $("inspector-content").focus();
}
function expandNode(id, predicate = "", fromCard = false) {
  if (state.expansions.length >= 40 || display.limited || !display.nodes.has(id)) return;
  const previous = display.shown.size;
  state.expansions.push([id, predicate]);
  statusMessage = "";
  render(); commit();
  $("status").textContent = `${display.shown.size - previous} additional relationships shown.`;
  if (fromCard && document.activeElement === document.body) {
    [...$("node-cards").children].find(card => card.dataset.entity === id)?.querySelector(".node-select")?.focus({ preventScroll: true });
  }
}
function showDependents(id) {
  clearInspector();
  if (state.focus !== id) state.expansions = [];
  state.focus = id; state.node = id; state.edge = null; state.impact = null; state.trace = true;
  if (!state.env && dataset.demo) state.env = "production";
  $("environment").value = state.env;
  statusMessage = "";
  if ($("inspector-drawer").open) $("inspector-drawer").close();
  if (filtersNarrow.matches) setFilters(true);
  render(); commit();
  $("impact-heading").focus();
  $("impact-section").scrollIntoView({ block: "nearest" });
}
function openPreview(item) {
  const preview = dataset.previews[item.preview];
  if (!preview) return;
  $("preview-title").textContent = item.source;
  const body = $("preview-body");
  body.replaceChildren(el("p", `${item.revision} · ${item.locator}`, "mono"));
  const code = el("pre", null, "source-lines");
  preview.lines.forEach((text, i) => {
    const line = preview.first + i;
    const row = el("span", null, "source-line");
    if (line >= preview.highlight[0] && line <= preview.highlight[1]) row.classList.add("source-highlight");
    row.append(el("span", String(line), "line-number"), el("span", text || " "));
    code.append(row);
  });
  body.append(code);
  $("source-preview").showModal();
}
function evidenceCard(item) {
  const card = el("article", null, "evidence-card");
  const top = el("div", null, "evidence-top");
  top.append(pill(item.stance, item.stance === "Contradicts" ? "warn" : item.stance === "Supports" ? "good" : ""));
  if (item.revision) top.append(el("code", item.revision, "revision"));
  card.append(top, el("h3", item.source, "mono"));
  if (item.locator) card.append(el("p", item.locator, "locator muted"));
  if (item.excerpt) card.append(el("pre", item.excerpt));
  if (dataset.previews[item.preview]) card.append(button("Open source ↗", () => openPreview(item), "source-action"));
  else {
    const source = safeSourceUrl(item.url);
    if (source) {
      const link = el("a", "Open source ↗", "source-action");
      link.href = source; link.target = "_blank"; link.rel = "noopener noreferrer"; card.append(link);
    }
  }
  return card;
}
function relatedButton(id) {
  const item = button(label(id), () => {
    if ($("inspector-drawer").open) $("inspector-drawer").close();
    focusEntity(id);
  }, "entity-link mono");
  return item;
}
function renderEdge(panel, edge) {
  panel.append(el("span", "Relationship", "eyebrow"), el("h2", edge.attributes?.edge_type || predicateLabel(edge.predicate)),
    pill(edge.status, edge.status === "Disputed" || edge.status === "Superseded" ? "warn" : edge.status === "Supported" ? "good" : ""));
  if (edge.attributes) {
    for (const [direction, id] of [["From", edge.subject], ["To", edge.object]]) {
      const endpoint = button(`${direction}: ${label(id)}`, () => inspectNode(id, true), "relation");
      endpoint.dataset.control = JSON.stringify([edge.id, direction]);
      panel.append(endpoint);
    }
  } else {
    const endpoints = el("dl", null, "endpoints");
    for (const [term, id] of [["Subject", edge.subject], ["Object", edge.object]]) {
      const value = el("dd"); value.append(relatedButton(id)); endpoints.append(el("dt", term), value);
    }
    panel.append(endpoints);
  }
  const times = el("dl", null, "metadata");
  textRow(times, "Environment", edge.environment || "Not specified");
  textRow(times, "Effective from (inclusive)", showTime(edge.validFrom), true);
  textRow(times, "Effective until (exclusive)", edge.validTo ? showTime(edge.validTo) : edge.validFrom ? "Open-ended" : "Unknown", true);
  textRow(times, "Recorded", showTime(edge.recorded), true);
  panel.append(times, el("h3", `Evidence (${edge.evidence.length})`, "inspector-section-title"));
  if (!edge.evidence.length) panel.append(el("p", "No evidence is available for this relationship.", "muted"));
  if (!dataset.demo) panel.append(el("p", "Live snapshots provide stored source references, not verified revisions, line ranges, or history.", "muted"));
  for (const item of edge.evidence) panel.append(evidenceCard(item));
  if (edge.attributes) panel.append(el("h3", "Attributes", "inspector-section-title"), attributes(edge.attributes));
}
function renderEntity(panel, node) {
  panel.append(el("span", "Entity", "eyebrow"), el("h2", node.label, "mono"), pill(node.type));
  if (node.description) panel.append(el("p", node.description, "muted"));
  if (!node.attributes) {
    const fields = el("dl", null, "metadata");
    textRow(fields, "Stable ID", node.id, true);
    if (node.aliases.length) textRow(fields, "Aliases", node.aliases.join(", "));
    if (node.identifiers.length) textRow(fields, "Source identifiers", node.identifiers.join(" · "), true);
    if (node.source) textRow(fields, "Recorded source", node.source, true);
    panel.append(fields);
  }
  const actions = el("div", null, "inspector-actions");
  if (node.id !== state.focus) actions.append(button("Focus entity", () => {
    if ($("inspector-drawer").open) $("inspector-drawer").close();
    focusEntity(node.id);
  }, "quiet"));
  actions.append(button("Show dependents", () => showDependents(node.id), "primary"));
  panel.append(actions);
  const options = display.remaining.filter(edge => incident(edge, node.id));
  if (options.length) {
    const group = el("section", null, "expansion");
    group.append(el("h3", "Expand one hop", "inspector-section-title"));
    const field = el("label", "Relationship type", "select-field");
    const select = el("select");
    const all = el("option", `All (${options.length})`); all.value = ""; select.append(all);
    const counts = new Map();
    for (const edge of options) counts.set(edge.predicate, (counts.get(edge.predicate) ?? 0) + 1);
    for (const [type, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
      const opt = el("option", `${predicateLabel(type)} (${count})`); opt.value = type; select.append(opt);
    }
    field.append(select);
    const expand = button("Expand", () => { expandNode(node.id, select.value); $("inspector-content").querySelector(".expansion button:not(:disabled)")?.focus(); });
    expand.disabled = display.limited || state.expansions.length >= 40;
    group.append(field, expand);
    panel.append(group);
  }
  if (node.attributes) {
    const url = safeSourceUrl(node.attributes.gitlabUrl);
    if (url) {
      const link = el("a", "Open GitLab");
      link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer";
      actions.append(link);
    }
    panel.append(el("h3", "Attributes", "inspector-section-title"), attributes(node.attributes));
  }
  const handlers = { label, inspectNode: id => inspectNode(id, true), inspectEdge: id => inspectEdge(id, true) };
  appendRelationships(panel, "Outgoing", scope.active.filter(edge => edge.subject === node.id), false, handlers);
  appendRelationships(panel, "Incoming", scope.active.filter(edge => edge.object === node.id), true, handlers);
}
function renderSummary(panel) {
  panel.append(el("span", "Workspace", "eyebrow"), el("h2", "Graph overview"));
  if (dataset.database) panel.append(el("p", dataset.database, "muted mono database"));
  if (!byId.size) {
    panel.append(el("p", "This workspace has no entities. Try the demo to explore a sample graph.", "muted"));
    return;
  }
  const counts = new Map(Object.keys(dataset.schema?.entities || {}).map(type => [type, 0]));
  for (const node of byId.values()) counts.set(node.type, (counts.get(node.type) || 0) + 1);
  const bar = el("div", null, "distribution");
  panel.append(el("p", "Select a node or relationship for details. Choose Focus entity to explore its neighborhood.", "muted"),
    el("h3", "Entity types", "inspector-section-title"), bar);
  for (const [type, count] of [...counts].sort((a,b) => b[1] - a[1])) {
    const segment = el("span");
    segment.style.flexGrow = count;
    segment.style.background = colorFor(type);
    bar.append(segment);
    const row = button("", () => changeType(state.type === type ? "" : type), "type-row");
    row.setAttribute("aria-pressed", String(type === state.type));
    const swatch = el("span", type, "type-name");
    swatch.style.setProperty("--entity-color", colorFor(type));
    row.disabled = !count;
    row.append(icon(type), swatch, el("span", count, "count"));
    panel.append(row);
  }
  const degree = new Map();
  for (const edge of display.shown.values()) {
    for (const id of [edge.subject, edge.object]) degree.set(id, (degree.get(id) || 0) + 1);
  }
  if (degree.size) panel.append(el("h3", "Most connected", "inspector-section-title"));
  for (const [id, count] of [...degree].sort((a,b) => b[1] - a[1]).slice(0, 5)) {
    const row = button("", () => inspectNode(id), "type-row");
    row.append(entityLine(byId.get(id)), el("span", count, "count"));
    panel.append(row);
  }
}
function renderInspector() {
  const panel = $("inspector-content");
  panel.replaceChildren();
  $("inspector").scrollTop = $("inspector-drawer").scrollTop = 0;
  $("drawer-dismiss").hidden = $("dismiss").hidden = !state.schema && !missingSelection && (!!state.focus || !(state.edge || state.node));
  if (state.schema && dataset.schema) return showSchema(panel, dataset.schema);
  if (missingSelection) {
    panel.append(el("h2", "Selection unavailable"), el("p", missingSelection));
    return;
  }
  const path = flow?.paths.get(state.impact);
  const edge = edgesById.get(state.edge);
  const node = byId.get(state.node ?? state.focus);
  if (path) {
    panel.append(el("span", "Impact path", "eyebrow"), el("h2", label(state.impact), "mono"));
    const steps = el("ol", null, "path-steps");
    for (const hop of path) steps.append(el("li", `${label(hop.subject)} → ${label(hop.object)}`, "mono"));
    panel.append(steps);
    const detail = el("section", null, "impact-detail");
    renderEdge(detail, path[0]);
    panel.append(detail);
  } else if (edge) renderEdge(panel, edge);
  else if (node) renderEntity(panel, node);
  else renderSummary(panel);
}
function inScope(edge) {
  if (state.focus) return incident(edge, state.focus);
  const from = matches.has(edge.subject), to = matches.has(edge.object);
  return state.context ? from || to : from && to;
}
function computeScope() {
  const timestamp = state.timeMode === "historical" && state.date ? Date.parse(state.date) : Date.now();
  const scoped = dataset.relationships.filter(edge => !state.env || edge.environment === state.env);
  const timeState = new Map(scoped.map(edge => [edge.id, effectiveState(edge, timestamp)]));
  const dateScoped = scoped.filter(edge => timeState.get(edge.id) === "active" || (state.timeMode === "current" && timeState.get(edge.id) === "unknown"));
  const active = dateScoped.filter(edge => !state.predicates.size || state.predicates.has(edge.predicate));
  const unknown = scoped.filter(edge => timeState.get(edge.id) === "unknown" && inScope(edge) && matchesScope(edge, state.env, state.predicates));
  return { active, dateScoped, unknown };
}
function renderPredicates() {
  const counts = new Map(dataset.relationships.map(edge => [edge.predicate, 0]));
  for (const edge of scope.dateScoped) if (state.focus ? display.nodes.has(edge.subject) || display.nodes.has(edge.object) : inScope(edge)) counts.set(edge.predicate, counts.get(edge.predicate) + 1);
  const list = $("predicate-list");
  list.replaceChildren();
  if (!counts.size) list.append(el("p", "No relationship types in this snapshot.", "muted"));
  for (const [predicate, count] of [...counts].sort(([a], [b]) => a.localeCompare(b))) {
    const wrap = el("label", null, "predicate");
    const input = el("input"); input.type = "checkbox"; input.checked = state.predicates.has(predicate);
    input.dataset.predicate = predicate;
    input.addEventListener("change", () => {
      statusMessage = "";
      if (input.checked) state.predicates.add(predicate); else state.predicates.delete(predicate);
      render(); commit();
      [...list.querySelectorAll("input")].find(candidate => candidate.dataset.predicate === predicate)?.focus();
    });
    const countChip = el("span", String(count), "count"); countChip.setAttribute("aria-hidden", "true");
    wrap.append(input, el("span", predicateLabel(predicate)), countChip); list.append(wrap);
  }
  $("clear-predicates").hidden = !state.predicates.size;
}
function pickImpact(id) {
  state.impact = id; state.edge = null; state.node = null;
  statusMessage = "";
  render(); commit();
  if (panelNarrow.matches) openDrawer();
  else [...$("impact-results").querySelectorAll("button")].find(item => item.dataset.impact === id)?.focus({ preventScroll: true });
}
function renderImpact() {
  $("impact-section").hidden = !flow;
  if (!flow) return;
  const results = $("impact-results");
  results.replaceChildren(el("p", `${flow.paths.size} dependents · ${state.env || "all environments"} · depth ≤ 5`, "impact-label muted"));
  if (flow.partial || dataset.truncated) results.append(pill("Partial results", "warn"));
  if (!flow.paths.size) results.append(el("p", "No incoming depends on paths match the scope.", "muted"));
  for (const [id, path] of flow.paths) {
    const item = button("", () => pickImpact(id), "impact-result");
    item.dataset.impact = id;
    item.setAttribute("aria-pressed", String(state.impact === id));
    item.append(el("strong", label(id), "mono"), el("small", `${path.length} ${path.length === 1 ? "hop" : "hops"} · ${path.map(edge => label(edge.subject)).concat(label(state.focus)).join(" → ")}`));
    results.append(item);
  }
}
function setTab(tab, focus = false) {
  state.tab = tab;
  statusMessage = "";
  render(); commit();
  if (focus) $(`tab-${tab}`).focus();
}
function renderTabs() {
  for (const tab of tabs) {
    const selected = tab === state.tab;
    $(`tab-${tab}`).setAttribute("aria-selected", String(selected));
    $(`tab-${tab}`).tabIndex = selected ? 0 : -1;
    $(`${tab}-panel`).hidden = !selected;
  }
}
function edgeButton(edge) {
  const item = button(predicateLabel(edge.predicate), () => inspectEdge(edge.id), "entity-link");
  item.setAttribute("aria-label", `Inspect relationship: ${label(edge.subject)} ${predicateLabel(edge.predicate)} ${label(edge.object)}`);
  item.dataset.viewKey = JSON.stringify(["edge", edge.id]);
  return item;
}
function tableEntity(id, context = "focus") {
  const item = button(label(id), () => inspectNode(id), "entity-link mono");
  item.setAttribute("aria-label", `Inspect ${label(id)}`);
  item.dataset.viewKey = JSON.stringify(["node", id, context]);
  if (!display.nodes.has(id)) return el("span", label(id), "mono");
  return item;
}
function relationshipsTable(edges, sortable) {
  const wrap = el("div", null, "table-wrap");
  const table = el("table");
  table.append(el("caption", sortable ? "Relationships shown in the graph" : "Relationships with unknown effective validity"));
  const header = el("thead");
  const headings = el("tr");
  for (const [field, title] of [["subject", "Subject"], ["predicate", "Predicate"], ["object", "Object"], ["environment", "Environment"], ["status", "Status"]]) {
    const th = el("th"); th.scope = "col";
    if (sortable) {
      if (tableSort.field === field) th.setAttribute("aria-sort", tableSort.direction === 1 ? "ascending" : "descending");
      const sort = button(title + (tableSort.field === field ? (tableSort.direction === 1 ? " ↑" : " ↓") : ""), () => {
        tablePage = 0;
        tableSort = { field, direction: tableSort.field === field ? -tableSort.direction : 1 };
        renderTable();
        $("table-panel").querySelector(`button[data-sort='${field}']`)?.focus();
      }, "table-sort");
      sort.dataset.sort = field;
      th.append(sort);
    } else th.textContent = title;
    headings.append(th);
  }
  header.append(headings); table.append(header);
  const value = edge => ["subject", "object"].includes(tableSort.field) ? label(edge[tableSort.field]) : edge[tableSort.field] ?? "";
  const ordered = sortable ? [...edges].sort((a, b) => tableSort.direction * value(a).localeCompare(value(b)) || a.id.localeCompare(b.id)) : edges;
  const body = el("tbody");
  if (sortable) tablePage = Math.min(tablePage, Math.max(0, Math.ceil(ordered.length / 100) - 1));
  if (sortable && ordered.length > 100) {
    const pages = el("div", null, "table-pages");
    const page = step => { tablePage += step; renderTable(); $("table-panel").scrollTop = 0; };
    const prev = button("Previous", () => page(-1));
    const next = button("Next", () => page(1));
    prev.disabled = !tablePage;
    next.disabled = (tablePage + 1) * 100 >= ordered.length;
    pages.append(prev, el("span", `Page ${tablePage + 1} of ${Math.ceil(ordered.length / 100)}`), next);
    wrap.append(pages);
  }
  for (const edge of sortable ? ordered.slice(tablePage * 100, tablePage * 100 + 100) : ordered) {
    const row = el("tr");
    row.classList.toggle("selected-row", state.edge === edge.id);
    const cells = [tableEntity(edge.subject, `${edge.id}:subject`), edgeButton(edge), tableEntity(edge.object, `${edge.id}:object`), el("span", edge.environment || "Not specified"),
      pill(edge.status, ["Disputed", "Superseded"].includes(edge.status) ? "warn" : "")];
    for (const cell of cells) { const td = el("td"); td.append(cell); row.append(td); }
    body.append(row);
  }
  table.append(body); wrap.append(table);
  return wrap;
}
function renderTable() {
  const panel = $("table-panel");
  panel.replaceChildren(el("h2", "Visible relationships"));
  if (state.focus) {
    const current = el("div", null, "table-focus");
    current.append(el("span", "Focus entity", "eyebrow"), tableEntity(state.focus));
    panel.append(current);
  }
  if (display.shown.size) panel.append(relationshipsTable([...display.shown.values()], true));
  else panel.append(el("p", "No relationships match the current scope.", "muted"));
  if (state.timeMode === "historical" && scope.unknown.length) {
    panel.append(el("h2", `Unknown effective time (${scope.unknown.length})`), el("p", "These claims could not be placed in the historical graph.", "muted"));
    panel.append(relationshipsTable(scope.unknown.slice(0, 40), false));
    if (scope.unknown.length > 40) panel.append(el("p", "Showing the first 40 unknown relationships. Use filters to narrow the results.", "muted"));
  }
}
function historyEntries() {
  return dataset.history.filter(item => {
    const edge = edgesById.get(item.relationship);
    return edge && inScope(edge) && matchesScope(edge, state.env, state.predicates);
  });
}
function renderTimeline(entries) {
  const panel = $("timeline-panel");
  panel.replaceChildren(el("h2", "Relationship changes"));
  if (!dataset.historyAvailable) {
    panel.append(el("p", "The live snapshot has no claim history. Effective dates are unknown; recorded timestamps in the inspector describe storage, not historical validity.", "muted"));
    return;
  }
  panel.append(el("p", "Effective time is when a change applies. Recorded time is when it was captured. This timeline shows all matching changes, including changes after an As of date.", "muted"));
  if (!entries.length) panel.append(el("p", "No relationship changes match this entity and scope.", "muted"));
  const list = el("ol", null, "timeline");
  for (const item of [...entries].sort((a, b) => Date.parse(b.effective) - Date.parse(a.effective) || Date.parse(b.recorded) - Date.parse(a.recorded))) {
    const edge = edgesById.get(item.relationship);
    const row = el("li");
    const heading = el("div", null, "timeline-entry");
    heading.append(el("h3", item.change), pill(edge.status, edge.status === "Superseded" ? "warn" : ""));
    const claim = el("div", null, "timeline-claim");
    const inspect = edgeButton(edge);
    inspect.dataset.viewKey = JSON.stringify(["history", edge.id, item.effective, item.change]);
    claim.append(el("span", label(edge.subject), "mono"), inspect, el("span", `→ ${label(edge.object)}`, "mono"));
    const time = el("dl", null, "metadata");
    textRow(time, "Effective", showTime(item.effective), true);
    textRow(time, "Recorded", showTime(item.recorded), true);
    row.append(heading, claim, time);
    list.append(row);
  }
  panel.append(list);
}
function render() {
  if (!dataset || dataset.workspace !== state.workspace) return;
  const focus = byId.get(state.focus);
  matches = catalogMatches(searchEntries, state);
  scope = computeScope();
  display = focus ? neighborhood(state.focus, scope.active, state.expansions) : overviewGraph(matches, scope.active, state.context);
  // Inspector traversal can reveal an endpoint without clearing catalog filters.
  const selectedEdge = edgesById.get(state.edge);
  if (selectedEdge && !display.shown.has(state.edge) && scope.active.includes(selectedEdge)) {
    display.shown.set(state.edge, selectedEdge);
    display.nodes.add(selectedEdge.subject);
    display.nodes.add(selectedEdge.object);
    display.remaining = display.remaining.filter(edge => edge !== selectedEdge);
  }
  const outside = !focus && state.reveal && state.node && byId.has(state.node) && !display.nodes.has(state.node);
  if (outside) display.nodes.add(state.node);
  flow = state.trace && state.focus ? traceDependents(state.focus, scope.active) : null;
  const path = flow?.paths.get(state.impact) ?? [];
  if (state.impact && !path.length) {
    state.impact = null; state.node = state.focus;
    statusMessage = "That dependent is not reachable within the current scope and traversal limits.";
  }
  for (const edge of path) {
    display.shown.set(edge.id, edge); display.nodes.add(edge.subject); display.nodes.add(edge.object);
  }
  if (path.length) display.remaining = scope.active.filter(edge => !display.shown.has(edge.id) && (display.nodes.has(edge.subject) || display.nodes.has(edge.object)));
  const entries = state.tab === "timeline" ? historyEntries() : [];
  const scopedSelection = display.shown.has(state.edge)
    || (state.tab === "timeline" && entries.some(item => item.relationship === state.edge))
    || (state.tab === "table" && state.timeMode === "historical" && scope.unknown.slice(0, 40).some(edge => edge.id === state.edge));
  if (state.edge && !scopedSelection) {
    state.edge = null; state.node = state.focus;
    statusMessage = "That relationship is unavailable in this view. The focus entity was kept.";
  }
  if (focus && state.node && !display.nodes.has(state.node)) {
    state.node = state.focus;
    statusMessage ||= "That entity is unavailable within the current view.";
  }
  const previous = document.activeElement?.closest("[data-view-key]");
  const region = previous?.closest("[role=tabpanel]");
  renderTabs();
  if (state.tab === "table") renderTable();
  else if (state.tab === "timeline") renderTimeline(entries);
  if (region && !region.hidden && !previous.isConnected) {
    const replacement = [...region.querySelectorAll("[data-view-key]")].find(item => item.dataset.viewKey === previous.dataset.viewKey);
    (replacement ?? region).focus({ preventScroll: true });
  }
  $("overview").hidden = !focus;
  $("focus-heading").textContent = focus?.label || (state.type ? state.type + " network" : "Knowledge graph");
  $("focus-scope").textContent = focus ? `${focus.type} · ${state.env || "All environments"} · ${state.timeMode === "historical" ? `As of ${state.date}, 00:00 UTC` : "Current"}` : outside ? `Outside current view: ${label(state.node)}` : matches.size < byId.size ? `${matches.size} matches${state.context ? " · Includes connected entities" : ""}` : "All entities";
  $("view-count").textContent = state.tab === "timeline" ? `${entries.length} changes` : `${display.nodes.size} entities · ${display.shown.size} relationships`;
  const control = document.activeElement?.dataset.control;
  renderResults(); renderPredicates(); renderImpact(); renderInspector();
  if (control) {
    const target = [...$("inspector-content").querySelectorAll("[data-control]")].find(item => item.dataset.control === control);
    (target || $("inspector-content")).focus({ preventScroll: true });
  }
  $("map").hidden = $("map-cards").hidden = !!focus;
  $("canvas").hidden = $("node-cards").hidden = !focus;
  $("relayout").hidden = $("layout").hidden = !!focus;
  if (!focus && state.tab === "graph" && byId.size) {
    map ??= window.graphView = window.createGraphView($("map"), {
      onNode: inspectNode, onEdge: inspectEdge, onUnavailable() {}, compactLayout: dataset.demo,
      layer: $("map-cards"), cardFor: id => nodeCard(byId.get(id), false),
    });
    map.update([...display.nodes].map(id => {
      const node = byId.get(id);
      return { id, label: graphLabel(node.label), type: node.type, color: colorFor(node.type), context: !matches.has(id) };
    }), [...display.shown.values()].map(edge => ({
      key: edge.id, from: edge.subject, to: edge.object, label: predicateLabel(edge.predicate),
    })), mapDataset !== dataset);
    mapDataset = dataset;
    if (mapLayout !== state.layout) map.setLayout(state.layout);
    mapLayout = $("layout").value = state.layout;
    map.highlight(state.edge ? { type: "edge", key: state.edge } : state.node ? { type: "node", id: state.node } : null);
  }
  const available = focus ? position.available : !!map?.renderer;
  const message = $("graph-message");
  $("empty-graph").hidden = !!byId.size;
  message.hidden = !byId.size || (available && (focus ? display.shown.size > 0 : display.nodes.size > 0));
  message.textContent = !available ? "WebGL 2 is unavailable. Use Table to inspect entities and relationships."
    : !focus ? "No entities match these filters." : "No relationships match the current scope.";
  $("graph-tools").hidden = !available || !display.nodes.size;
  $("canvas-caption").textContent = !focus ? (display.nodes.size ? "Drag to pan · Scroll to zoom" : "") : display.limited || state.expansions.length >= 40 ? "Expansion limit reached. Narrow the scope or focus another entity."
    : display.remaining.length ? `${display.remaining.length} additional relationships · expand a node to explore` : "Select an arrow to inspect its evidence";
  if (focus && state.tab === "graph") position.update(state.focus, [...display.nodes].map(id => ({ ...byId.get(id), color: colorFor(byId.get(id).type) })), [...display.shown.values()], state.edge || state.node || state.focus, path);
  const stats = dataset.demo ? "Read-only workspace" : `${byId.size} loaded / ${dataset.totalNodes} total entities · ${display.shown.size} shown / ${dataset.totalEdges} total relationships${dataset.truncated ? " · SNAPSHOT LIMITED" : ""}`;
  $("status").classList.toggle("error", !!loadError);
  $("status").textContent = [statusMessage || state.notice, loadError ? `Cannot refresh: ${loadError.message} Showing the previous snapshot.` : "", state.timeMode === "historical" && scope.unknown.length ? `${scope.unknown.length} relationships have unknown validity and are not plotted. See Table.` : ""].filter(Boolean).join(" · ") || stats;
  if ($("reload").disabled && !loadError) $("status").textContent = "Reading local graph…";
}
function controls() {
  const environments = [...new Set(dataset.relationships.map(edge => edge.environment).filter(Boolean))].sort();
  const select = $("environment");
  select.replaceChildren(el("option", "All environments")); select.options[0].value = "";
  for (const name of environments) { const opt = el("option", name); opt.value = name; select.append(opt); }
  if (state.env && !environments.includes(state.env)) { state.env = ""; state.notice = "That environment is unavailable; showing all environments."; }
  const predicates = new Set(dataset.relationships.map(edge => edge.predicate));
  if ([...state.predicates].some(value => !predicates.has(value))) state.notice = "Unavailable relationship filters were removed.";
  state.predicates = new Set([...state.predicates].filter(value => predicates.has(value)));
  select.value = state.env;
  syncDateControls();
}
function syncDateControls() {
  $("time-mode").value = state.timeMode;
  $("date-field").hidden = state.timeMode !== "historical";
  $("effective-date").value = state.date;
}
function prepareView() {
  const types = [...new Set(dataset.entities.map(node => node.type))].sort();
  if (!types.includes(state.type)) state.type = "";
  $("entity-type").replaceChildren(new Option("All entity types", ""), ...types.map(type => new Option(type, type)));
  $("entity-type").value = state.type;
  $("entity-search").value = state.search;
  $("context").checked = state.context;
  $("schema").disabled = !dataset.schema;
  $("schema").hidden = !dataset.schema;
  $("facets").hidden = dataset.demo;
  for (const id of ["kind", "stage"]) {
    const values = [...new Set(dataset.entities.map(node => node.attributes?.[id]).filter(Boolean))].sort();
    if (!values.includes(state[id])) state[id] = "";
    $(id).replaceChildren(new Option(id === "kind" ? "All kinds" : "All stages", ""), ...values.map(value => new Option(value, value)));
    $(id).value = state[id];
  }
  if (state.focus && !byId.has(state.focus)) {
    state.notice = "That entity is unavailable. Showing an available entity instead.";
    state.focus = (dataset.demo ? demoFocus : searchEntries[0]?.node.id) ?? null;
    state.edge = null; state.impact = null; state.expansions = [];
  }
  if (state.node && !byId.has(state.node)) {
    state.node = state.focus;
    state.notice = "That entity is unavailable. Showing the focus entity instead.";
  }
  controls(); render(); commit(false);
}
async function load() {
  loadController?.abort();
  const controller = new AbortController(); loadController = controller;
  loadError = null;
  $("status").textContent = "Reading local graph…";
  $("reload").disabled = true;
  try {
    const source = await readInvestigation(state.workspace, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
    if (controller.signal.aborted) return;
    const refreshing = dataset?.workspace === source.workspace;
    dataset = source;
    $("reload").disabled = false;
    byId = new Map(dataset.entities.map(node => [node.id, node]));
    edgesById = new Map(dataset.relationships.map(edge => [edge.id, edge]));
    missingSelection = "";
    if (refreshing && state.edge && !edgesById.has(state.edge)) {
      missingSelection = dataset.truncated ? "The relationship is not in the refreshed snapshot." : "The relationship is no longer present.";
      state.edge = null;
    }
    searchEntries = dataset.entities.map(node => ({ node, name: node.label.toLowerCase(), aliases: node.aliases.map(alias => alias.toLowerCase()),
      values: [node.label, node.id, node.description || "", ...node.aliases, ...node.identifiers, ...Object.values(node.attributes || {})].filter(value => typeof value === "string").map(value => value.toLowerCase()) })).sort((a, b) => a.name.localeCompare(b.name));
    $("workspace").textContent = source.name;
    $("demo-badge").hidden = !source.demo;
    $("data-note").textContent = source.demo ? "Demo data · synthetic claims and evidence" : "Live graph · local, read-only snapshot";
    $("workspace-link").href = source.demo ? "?workspace=live" : "?workspace=payments-demo&view=all";
    $("workspace-link").textContent = source.demo ? "Live graph" : "Try demo";
    prepareView();
  } catch (error) {
    if (controller.signal.aborted) return;
    loadError = error;
    $("status").textContent = `${error.message} Refresh to retry.`;
    if (dataset?.workspace === state.workspace) render();
    else {
      $("graph-message").hidden = false;
      $("graph-message").textContent = "Workspace unavailable. Use Refresh to retry or open the demo.";
      $("data-note").textContent = "Workspace unavailable";
      for (const id of ["table-panel", "timeline-panel"]) $(id).replaceChildren(el("p", "Workspace unavailable. Use Refresh to retry or open the demo.", "muted"));
    }
  } finally { if (!controller.signal.aborted) $("reload").disabled = false; }
}

function applyFilters() {
  resultPage = tablePage = 0;
  $("result-list").scrollTop = 0;
  if (!dataset) return;
  if (!state.focus) state.node = state.edge = null;
  state.reveal = false;
  statusMessage = state.notice = missingSelection = "";
  render(); commit();
}
function changeType(type) {
  state.type = $("entity-type").value = type;
  if ($("inspector-drawer").open) $("inspector-drawer").close();
  applyFilters();
}
$("entity-type").addEventListener("change", event => changeType(event.target.value));
for (const id of ["kind", "stage", "context"]) {
  $(id).addEventListener("change", () => {
    state[id] = id === "context" ? $(id).checked : $(id).value;
    applyFilters();
  });
}
$("reset").addEventListener("click", () => {
  if (!dataset) return;
  state.search = state.kind = state.stage = state.type = state.env = state.date = "";
  state.focus = state.impact = null;
  state.trace = state.reveal = false;
  state.expansions = [];
  state.timeMode = "current";
  state.predicates.clear();
  resultPage = tablePage = 0;
  prepareView();
});
$("back").addEventListener("click", () => history.back());
$("forward").addEventListener("click", () => history.forward());
$("schema").addEventListener("click", () => {
  if (!dataset?.schema) return;
  state.schema = !state.schema;
  render(); commit(); openDrawer();
  $("inspector-content").focus();
});
$("overview").addEventListener("click", () => showOverview(state.focus));
for (const id of ["dismiss", "drawer-dismiss"]) $(id).addEventListener("click", () => {
  if (state.schema) { clearInspector(); render(); commit(); }
  else showOverview();
});
$("relayout").addEventListener("click", () => map?.layout());
$("layout").addEventListener("change", event => { state.layout = event.target.value; render(); commit(); });
for (const [id, step] of [["prev", -1], ["next", 1]]) {
  $(id).addEventListener("click", () => { resultPage += step; renderResults(); $("result-list").scrollTop = 0; });
}
$("entity-search").addEventListener("input", event => {
  if (filtersNarrow.matches) setFilters(true);
  if (state.search === event.target.value) return;
  state.search = event.target.value;
  applyFilters();
});
$("entity-search").addEventListener("keydown", event => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); moveResult(event.key === "ArrowDown" ? 1 : -1); }
  else if (event.key === "Enter" && resultOptions.length) { event.preventDefault(); focusEntity(resultOptions[Math.max(0, searchCursor)].node.id); }
  else if (event.key === "Escape") { event.preventDefault(); $("entity-search").value = state.search = ""; applyFilters(); }
});
document.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !document.querySelector("dialog[open]")) {
    event.preventDefault(); if (filtersNarrow.matches) setFilters(true); $("entity-search").focus(); $("entity-search").select();
  }
});
if (/Mac|iPhone|iPad/.test(navigator.platform)) $("search-key").textContent = "⌘ K";
$("toggle-filters").addEventListener("click", () => setFilters(!$("filters-panel").classList.contains("open")));
$("hide-filters").addEventListener("click", () => { setFilters(false); $("toggle-filters").focus(); });
$("reload").addEventListener("click", () => { statusMessage = ""; load(); });
$("open-inspector").addEventListener("click", openDrawer);
$("close-inspector").addEventListener("click", () => $("inspector-drawer").close());
$("inspector-drawer").addEventListener("close", () => $("inspector").append($("inspector-content")));
panelNarrow.addEventListener("change", () => { if (!panelNarrow.matches && $("inspector-drawer").open) $("inspector-drawer").close(); });
$("close-preview").addEventListener("click", () => $("source-preview").close());
$("zoom-in").addEventListener("click", () => canvasView()?.zoom(1.25));
$("zoom-out").addEventListener("click", () => canvasView()?.zoom(0.8));
$("fit").addEventListener("click", () => canvasView()?.fit());
$("environment").addEventListener("change", event => { statusMessage = ""; state.env = event.target.value; render(); commit(); });
$("clear-predicates").addEventListener("click", () => { statusMessage = ""; state.predicates.clear(); render(); commit(); $("predicate-list").querySelector("input")?.focus(); });
$("time-mode").addEventListener("change", event => {
  state.timeMode = event.target.value;
  if (state.timeMode === "historical" && !state.date) state.date = new Date().toISOString().slice(0, 10);
  statusMessage = "";
  syncDateControls(); render(); commit();
});
$("effective-date").addEventListener("change", event => {
  const date = event.target.value;
  if (validDate(date)) { state.date = date; statusMessage = ""; render(); commit(); }
  else {
    event.target.value = state.date;
    $("status").textContent = "Enter a valid effective date. The previous date was kept.";
  }
});
for (const tab of tabs) {
  const indicator = $(`tab-${tab}`);
  indicator.addEventListener("click", () => setTab(tab));
  indicator.addEventListener("keydown", event => {
    const i = tabs.indexOf(tab);
    const target = { ArrowRight: tabs[(i + 1) % tabs.length], ArrowLeft: tabs[(i + tabs.length - 1) % tabs.length], Home: tabs[0], End: tabs.at(-1) }[event.key];
    if (target) { event.preventDefault(); setTab(target, true); }
  });
}
$("close-impact").addEventListener("click", () => {
  state.trace = false; state.impact = null; state.node = state.focus;
  render(); commit(); $("focus-heading").focus();
});
$("share").addEventListener("click", async () => {
  if (!dataset) return;
  const url = urlForView().href;
  try { await navigator.clipboard.writeText(url); $("status").textContent = "View link copied."; }
  catch { window.prompt("Copy this view link", url); }
});
window.addEventListener("popstate", () => {
  state = parameters(); statusMessage = missingSelection = "";
  if (dataset?.workspace === state.workspace) prepareView();
  else load();
});
renderTabs();
load();
