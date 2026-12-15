// Catalog controls operate on the workspace model, never a second snapshot.
export function catalogMatches(entries, filters) {
  const query = filters.search.trim().toLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  const hits = [];
  for (const { node, values, name, aliases } of entries) {
    if (filters.type && node.type !== filters.type) continue;
    if (filters.kind && node.attributes?.kind !== filters.kind) continue;
    if (filters.stage && node.attributes?.stage !== filters.stage) continue;
    if (!terms.every(term => values.some(value => value.includes(term)))) continue;
    const rank = name === query ? 0 : name.startsWith(query) ? 1 : aliases.includes(query) ? 2 : 3;
    hits.push({ id: node.id, rank });
  }
  if (query) hits.sort((a, b) => a.rank - b.rank);
  return new Set(hits.map(hit => hit.id));
}

export function overviewGraph(matches, edges, context) {
  const nodes = new Set(matches);
  const shown = new Map();
  for (const edge of edges) {
    const from = matches.has(edge.subject), to = matches.has(edge.object);
    if (!(context ? from || to : from && to)) continue;
    shown.set(edge.id, edge);
    nodes.add(edge.subject);
    nodes.add(edge.object);
  }
  return { nodes, shown, remaining: [], limited: false };
}

export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
export function button(text, fn, className) {
  const node = el("button", text, className);
  node.type = "button";
  node.addEventListener("click", fn);
  return node;
}
export function fields(values) {
  const list = el("dl", null, "attributes");
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined || value === "") continue;
    list.append(el("dt", key), el("dd", typeof value === "object" ? JSON.stringify(value) : String(value)));
  }
  return list;
}
export function graphLabel(label) {
  const name = label.split("/").filter(Boolean).at(-1) || label;
  const chars = Array.from(name);
  return chars.length > 26 ? `${chars.slice(0, 25).join("")}…` : name;
}

export function appendRelationships(details, title, edges, incoming, { label, inspectNode, inspectEdge }) {
  details.append(el("h3", `${title} (${edges.length})`));
  if (!edges.length) {
    details.append(el("p", "No relationships in this scope."));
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
      const neighborId = incoming ? edge.subject : edge.object;
      const key = edge.id;
      const type = edge.attributes?.edge_type ?? edge.predicate.replaceAll("_", " ");
      const item = button("", () => inspectNode(neighborId), "relation");
      item.append(el("span", incoming ? `← ${type}` : `${type} →`), el("small", label(neighborId)));
      const row = el("div", undefined, "relation-row");
      const evidence = button("Evidence", () => inspectEdge(key), "evidence");
      evidence.setAttribute("aria-label", `Inspect ${type} evidence`);
      item.dataset.control = JSON.stringify(["relation", incoming, key]);
      evidence.dataset.control = JSON.stringify(["evidence", incoming, key]);
      row.append(item, evidence);
      rows.append(row);
    }
  }
}

export function showSchema(details, schema) {
  details.replaceChildren(el("h2", `Schema v${schema.version}`));
  for (const [name, rel] of Object.entries(schema.relationships)) {
    const endpoint = (v) => {
      const types = Array.isArray(v.entity_type) ? v.entity_type.join(" / ") : v.entity_type;
      return types + Object.entries(v).filter(([k]) => k !== "entity_type").map(([k,val]) => ` (${k}=${val})`).join("");
    };
    details.append(el("h3", name), el("p", `${endpoint(rel.from)} → ${endpoint(rel.to)}`), el("p", rel.description), fields(rel.attributes || {}));
  }
  for (const [name, entity] of Object.entries(schema.entities)) {
    details.append(el("h3", name), el("p", entity.description), fields(entity.attributes || {}));
  }
  details.append(el("h3", "Shared attributes"), fields(schema.shared_attributes || {}));
}
