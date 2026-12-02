import { demoWorkspace, liveWorkspace, demoFocus, demoEdge, readInvestigation, predicateLabel, safeSourceUrl,
  validDate, matchesScope, effectiveState, incident, neighborhood, traceDependents } from "./investigation-data.js";
import { investigationCanvas } from "./investigation-graph.js";

const $ = id => document.getElementById(id);
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};
function button(text, fn, className) {
  const node = el("button", text, className);
  node.type = "button";
  node.addEventListener("click", fn);
  return node;
}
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
const typeColors = new Map();
function colorFor(type) {
  if (!typeColors.has(type)) {
    let hash = 2166136261;
    for (const char of type) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    const hue = ((hash >>> 0) % 360) / 30;
    const lightness = (65 + ((hash >>> 20) & 7)) / 100;
    const amplitude = (0.65 + ((hash >>> 12) & 15) / 100) * (1 - lightness);
    const channels = [0, 8, 4].map(offset => {
      const k = (offset + hue) % 12;
      return Math.round((lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255).toString(16).padStart(2, "0");
    });
    typeColors.set(type, `#${channels.join("")}`);
  }
  return typeColors.get(type);
}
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
  const reference = workspace === demoWorkspace && !query.has("focus");
  const date = query.get("asof") || "";
  return {
    workspace, focus: reference ? demoFocus : query.get("focus"), edge: reference && !query.has("edge") ? demoEdge : query.get("edge"),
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
let resultOptions = [];
let searchCursor = -1;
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
  const url = new URL(location.pathname, location.origin);
  const q = url.searchParams;
  q.set("workspace", state.workspace);
  if (state.focus) q.set("focus", state.focus);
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
  if (url.href !== location.href) history[push ? "pushState" : "replaceState"](null, "", url);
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
function nodeCard(node) {
  const card = el("div", null, "node-card");
  const select = button("", () => inspectNode(node.id), "node-select");
  select.setAttribute("aria-label", `Inspect ${node.label}`);
  select.append(entityLine(node));
  const expand = button("+", () => expandNode(node.id, "", true), "node-expand");
  expand.setAttribute("aria-label", `Expand ${node.label}`);
  card.append(select, expand);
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
  const query = $("entity-search").value.trim().toLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  const matches = [];
  for (const entry of searchEntries) {
    if (!terms.every(term => entry.values.some(value => value.includes(term)))) continue;
    const rank = entry.name === query ? 0 : entry.name.startsWith(query) ? 1 : entry.aliases.includes(query) ? 2 : 3;
    matches.push({ node: entry.node, rank });
  }
  if (query) matches.sort((a, b) => a.rank - b.rank);
  else matches.sort((a, b) => Number(b.node.id === state.focus) - Number(a.node.id === state.focus));
  const groups = new Map();
  for (const { node } of matches.slice(0, 24)) {
    if (!groups.has(node.type)) groups.set(node.type, []);
    groups.get(node.type).push(node);
  }
  $("result-count").textContent = String(matches.length);
  $("result-heading").textContent = query ? "Search results" : "Entities";
  $("search-note").textContent = matches.length > 24 ? "Showing 24 results. Refine the search to find others." : query ? "No matching entities. Try a name, alias, or identifier." : "No entities in this workspace.";
  $("search-note").hidden = matches.length > 0 && matches.length <= 24;
  const list = $("result-list");
  list.replaceChildren(); resultOptions = []; searchCursor = -1;
  for (const [type, nodes] of groups) {
    const group = el("div", null, "result-group");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", type);
    group.append(el("p", type, "group-label"));
    for (const node of nodes) {
      const item = button("", () => focusEntity(node.id), "result-option");
      item.id = `result-${resultOptions.length}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      item.classList.toggle("active", node.id === state.focus);
      item.append(entityLine(node));
      group.append(item);
      resultOptions.push({ item, node });
    }
    list.append(group);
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
function focusEntity(id) {
  if (!byId.has(id)) return;
  state.focus = id; state.edge = null; state.trace = false; state.impact = null; state.expansions = [];
  state.node = id;
  statusMessage = "";
  setFilters(false);
  render(); commit();
  $("focus-heading").focus();
}
function inspectNode(id) {
  if (!byId.has(id)) return;
  statusMessage = "";
  state.node = id; state.edge = null; state.impact = null;
  render(); commit(); openDrawer();
}
function inspectEdge(id) {
  if (!edgesById.has(id)) return;
  statusMessage = "";
  state.edge = id; state.impact = null; state.node = null;
  render(); commit(); openDrawer();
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
  panel.append(el("span", "Relationship", "eyebrow"), el("h2", predicateLabel(edge.predicate)),
    pill(edge.status, edge.status === "Disputed" || edge.status === "Superseded" ? "warn" : edge.status === "Supported" ? "good" : ""));
  const endpoints = el("dl", null, "endpoints");
  for (const [term, id] of [["Subject", edge.subject], ["Object", edge.object]]) {
    const value = el("dd"); value.append(relatedButton(id)); endpoints.append(el("dt", term), value);
  }
  panel.append(endpoints);
  const times = el("dl", null, "metadata");
  textRow(times, "Environment", edge.environment || "Not specified");
  textRow(times, "Effective from (inclusive)", showTime(edge.validFrom), true);
  textRow(times, "Effective until (exclusive)", edge.validTo ? showTime(edge.validTo) : edge.validFrom ? "Open-ended" : "Unknown", true);
  textRow(times, "Recorded", showTime(edge.recorded), true);
  panel.append(times, el("h3", `Evidence (${edge.evidence.length})`, "inspector-section-title"));
  if (!edge.evidence.length) panel.append(el("p", "No evidence is available for this relationship.", "muted"));
  if (!dataset.demo) panel.append(el("p", "Live snapshots provide stored source references, not verified revisions, line ranges, or history.", "muted"));
  for (const item of edge.evidence) panel.append(evidenceCard(item));
}
function renderEntity(panel, node) {
  panel.append(el("span", "Entity", "eyebrow"), el("h2", node.label, "mono"), pill(node.type));
  if (node.description) panel.append(el("p", node.description, "muted"));
  const fields = el("dl", null, "metadata");
  textRow(fields, "Stable ID", node.id, true);
  if (node.aliases.length) textRow(fields, "Aliases", node.aliases.join(", "));
  if (node.identifiers.length) textRow(fields, "Source identifiers", node.identifiers.join(" · "), true);
  if (node.source) textRow(fields, "Recorded source", node.source, true);
  panel.append(fields);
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
}
function renderInspector() {
  const panel = $("inspector-content");
  panel.replaceChildren();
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
  else panel.append(el("span", "Inspector", "eyebrow"), el("h2", "No selection"), el("p", "Find an entity to inspect its relationships and evidence.", "muted"));
}
function computeScope() {
  const timestamp = state.timeMode === "historical" && state.date ? Date.parse(state.date) : Date.now();
  const scoped = dataset.relationships.filter(edge => !state.env || edge.environment === state.env);
  const timeState = new Map(scoped.map(edge => [edge.id, effectiveState(edge, timestamp)]));
  const dateScoped = scoped.filter(edge => timeState.get(edge.id) === "active" || (state.timeMode === "current" && timeState.get(edge.id) === "unknown"));
  const active = dateScoped.filter(edge => !state.predicates.size || state.predicates.has(edge.predicate));
  const unknown = scoped.filter(edge => timeState.get(edge.id) === "unknown" && incident(edge, state.focus) && matchesScope(edge, state.env, state.predicates));
  return { active, dateScoped, unknown };
}
function renderPredicates() {
  const counts = new Map(dataset.relationships.map(edge => [edge.predicate, 0]));
  for (const edge of scope.dateScoped) if (display.nodes.has(edge.subject) || display.nodes.has(edge.object)) counts.set(edge.predicate, counts.get(edge.predicate) + 1);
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
  for (const edge of ordered) {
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
    return edge && incident(edge, state.focus) && matchesScope(edge, state.env, state.predicates);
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
  scope = computeScope();
  display = neighborhood(state.focus, scope.active, state.expansions);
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
  if (state.node && !display.nodes.has(state.node)) {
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
  $("focus-heading").textContent = focus?.label || "No entities";
  $("focus-scope").textContent = focus ? `${focus.type} · ${state.env || "All environments"} · ${state.timeMode === "historical" ? `As of ${state.date}, 00:00 UTC` : "Current"}` : "Search will be available when the graph contains entities.";
  $("view-count").textContent = state.tab === "timeline" ? `${entries.length} changes` : `${display.nodes.size} entities · ${display.shown.size} relationships`;
  renderResults(); renderPredicates(); renderImpact(); renderInspector();
  const message = $("graph-message");
  message.hidden = !!focus && position.available && display.shown.size > 0;
  message.textContent = !position.available ? "WebGL 2 is unavailable. Use Table to inspect entities and relationships."
    : !focus ? "No entities have been loaded into this workspace." : "No relationships match the current scope.";
  $("graph-tools").hidden = !position.available;
  $("canvas-caption").textContent = display.limited || state.expansions.length >= 40 ? "Expansion limit reached. Narrow the scope or focus another entity."
    : display.remaining.length ? `${display.remaining.length} additional relationships · expand a node to explore` : "Select an arrow to inspect its evidence";
  if (state.tab === "graph") position.update(state.focus, [...display.nodes].map(id => ({ ...byId.get(id), color: colorFor(byId.get(id).type) })), [...display.shown.values()], state.edge || state.node || state.focus, path);
  $("status").textContent = [statusMessage || state.notice, loadError ? `${loadError.message} Showing the previous snapshot. Refresh to retry.` : "", dataset.truncated ? "Snapshot limited; some live data was omitted." : "", state.timeMode === "historical" && scope.unknown.length ? `${scope.unknown.length} relationships have unknown validity and are not plotted. See Table.` : ""].filter(Boolean).join(" · ") || "Read-only investigation";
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
  if (!byId.has(state.focus)) {
    if (state.focus) state.notice = "That entity is unavailable. Showing an available entity instead.";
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
  $("status").textContent = "Loading workspace…";
  $("reload").disabled = true;
  try {
    const source = await readInvestigation(state.workspace, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]));
    if (controller.signal.aborted) return;
    dataset = source;
    byId = new Map(dataset.entities.map(node => [node.id, node]));
    edgesById = new Map(dataset.relationships.map(edge => [edge.id, edge]));
    searchEntries = dataset.entities.map(node => ({ node, name: node.label.toLowerCase(), aliases: node.aliases.map(alias => alias.toLowerCase()),
      values: [node.label, node.id, ...node.aliases, ...node.identifiers].map(value => value.toLowerCase()) })).sort((a, b) => a.name.localeCompare(b.name));
    $("workspace").textContent = source.name;
    $("demo-badge").hidden = !source.demo;
    $("data-note").textContent = source.demo ? "Demo data · synthetic claims and evidence" : "Live graph · local, read-only snapshot";
    $("workspace-link").href = source.demo ? "?workspace=live" : "?workspace=payments-demo";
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

$("entity-search").addEventListener("input", () => { if (filtersNarrow.matches) setFilters(true); if (dataset) renderResults(); });
$("entity-search").addEventListener("keydown", event => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); moveResult(event.key === "ArrowDown" ? 1 : -1); }
  else if (event.key === "Enter" && resultOptions.length) { event.preventDefault(); focusEntity(resultOptions[Math.max(0, searchCursor)].node.id); }
  else if (event.key === "Escape") { event.preventDefault(); $("entity-search").value = ""; renderResults(); }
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
$("zoom-in").addEventListener("click", () => position.zoom(1.25));
$("zoom-out").addEventListener("click", () => position.zoom(0.8));
$("fit").addEventListener("click", position.fit);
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
  state = parameters(); statusMessage = "";
  if (dataset?.workspace === state.workspace) prepareView();
  else load();
});
renderTabs();
load();
