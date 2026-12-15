/* global graphology, Sigma */
"use strict";

// Layout each connected component in breadth-first rings around its most connected
// node, then pack the components into rows. Traversal ignores edge direction;
// the renderer preserves it. This stays bounded for the largest snapshot.
function layoutConnections(graph) {
  const roots = graph.nodes().sort((a, b) => graph.degree(b) - graph.degree(a));
  const visited = new Set();
  const components = [];
  for (const root of roots) {
    if (visited.has(root)) continue;
    visited.add(root);
    const levels = [[root]];
    for (let depth = 0; depth < levels.length; depth++) {
      const next = [];
      for (const id of levels[depth]) {
        graph.forEachNeighbor(id, neighbor => {
          if (visited.has(neighbor)) return;
          visited.add(neighbor);
          next.push(neighbor);
        });
      }
      if (next.length) levels.push(next);
    }
    let radius = 0;
    const points = new Map([[root, { x: 0, y: 0 }]]);
    for (const ring of levels.slice(1)) {
      radius = Math.max(radius + 135, ring.length * 105 / (2 * Math.PI));
      ring.forEach((id, i) => {
        const angle = 2 * Math.PI * i / ring.length;
        points.set(id, { x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
      });
    }
    components.push({ width: 2 * radius + 180, points });
  }
  components.sort((a, b) => b.width - a.width);
  const rowWidth = Math.max(components[0]?.width ?? 0, Math.sqrt(components.reduce((area, { width }) => area + width ** 2, 0) * 1.5));
  const positions = new Map();
  let x = 0, y = 0, height = 0;
  for (const { width, points } of components) {
    if (x + width > rowWidth) { x = 0; y -= height; height = 0; }
    for (const [id, point] of points) positions.set(id, { x: x + width / 2 + point.x, y: y - width / 2 + point.y });
    x += width;
    height = Math.max(height, width);
  }
  graph.updateEachNodeAttributes((id, attrs) => ({ ...attrs, ...positions.get(id) }), { attributes: ["x", "y"] });
}

// Give each entity type an exclusive rectangular region. A grid within the
// region is deterministic, and the empty margin between types stays visible.
function layoutTypes(graph) {
  const groups = new Map();
  graph.forEachNode((id, { type }) => {
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type).push(id);
  });
  const gap = Math.max(1.7, Math.sqrt(graph.order) * 0.065);
  const tiles = [...groups].map(([type, ids]) => {
    const columns = Math.ceil(Math.sqrt(ids.length));
    const rows = Math.ceil(ids.length / columns);
    return { type, ids, columns, width: columns - 1 + gap, height: rows - 1 + gap };
  }).sort((a, b) => b.height - a.height || a.type.localeCompare(b.type));
  const rowWidth = Math.max(tiles[0]?.width ?? 0, Math.sqrt(tiles.reduce((area, tile) => area + tile.width * tile.height, 0) * 2));
  const positions = new Map();
  let x = 0, y = 0, rowHeight = 0;
  for (const { ids, columns, width, height } of tiles) {
    if (x + width > rowWidth && x !== 0) { x = 0; y -= rowHeight; rowHeight = 0; }
    ids.forEach((id, i) => positions.set(id, { x: x + i % columns, y: y - Math.floor(i / columns) }));
    x += width;
    rowHeight = Math.max(rowHeight, height);
  }
  graph.updateEachNodeAttributes((id, attrs) => ({ ...attrs, ...positions.get(id) }), { attributes: ["x", "y"] });
}

// Keep type colors consistent in the catalog, inspector and both graph renderers.
const entityColors = new Map(Object.entries({
  Service: "#5686fa", Infrastructure: "#17ae9b", Job: "#e57c36", Team: "#d45aa9",
  Environment: "#69ad46", Repository: "#966bee", Decision: "#d59832",
}));
function entityColor(type) {
  if (!entityColors.has(type)) {
    let hash = 2166136261;
    for (const char of type) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    const hue = ((hash >>> 0) % 360) / 30;
    const lightness = .56 + ((hash >>> 20) & 7) / 100;
    const chroma = .24 + ((hash >>> 12) & 15) / 100;
    const rgb = [0, 8, 4].map(offset => {
      const k = (offset + hue) % 12;
      const channel = lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(Math.min(1, channel) * 255).toString(16).padStart(2, "0");
    });
    entityColors.set(type, "#" + rgb.join(""));
  }
  return entityColors.get(type);
}

function createGraphView(container, { onNode, onEdge, onUnavailable, layer, cardFor, compactLayout = false }) {
  let light = document.documentElement.dataset.theme === "light";
  // Prefix entity IDs before passing them to renderer caches keyed by object properties.
  const nodeKey = id => `n:${id}`;
  let graph = new graphology.MultiDirectedGraph();
  let mode = "type";
  let markedNode, markedEdge;
  let markedIncident = [];
  let renderer;
  const cards = new Map();
  let cardWidth;
  function clearCards() {
    layer.replaceChildren();
    cards.clear();
  }
  // Keep the same HTML controls as the focused neighborhood, but don't create
  // thousands of overlapping buttons when looking at an entire snapshot.
  function syncCards() {
    if (!renderer || layer.hidden || !container.clientWidth) {
      if (cards.size) clearCards();
      return;
    }
    const { width, height } = renderer.getDimensions();
    cardWidth ??= parseFloat(getComputedStyle(layer).getPropertyValue("--card-width"));
    const visible = new Map();
    const place = attrs => {
      const { x, y } = renderer.graphToViewport(attrs);
      if (x < 0 || y < 0 || x > width || y > height) return;
      const left = Math.max(cardWidth / 2 + 3, Math.min(width - cardWidth / 2 - 3, x));
      for (const top of [y - 34, y + 34]) {
        if (top < 25 || top > height - 25) continue;
        let overlaps = false;
        for (const other of visible.values()) {
          if (Math.abs(other.left - left) < cardWidth + 6 && Math.abs(other.top - top) < 54) {
            overlaps = true;
            break;
          }
        }
        if (!overlaps) {
          visible.set(attrs.entityId, { left, top, selected: !!attrs.selected });
          break;
        }
      }
    };
    if (markedNode) place(graph.getNodeAttributes(markedNode));
    const density = graph.order * renderer.getCamera().ratio ** 2;
    if (density <= Math.max(36, width * height / (cardWidth * 40))) {
      graph.forEachNode((key, attrs) => { if (key !== markedNode) place(attrs); });
    }
    for (const [id, card] of cards) {
      if (visible.has(id)) continue;
      card.remove();
      cards.delete(id);
    }
    for (const [id, { left, top, selected }] of visible) {
      let card = cards.get(id);
      if (!card) {
        card = cardFor(id);
        cards.set(id, card);
        layer.append(card);
      }
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
      card.classList.toggle("is-selected", selected);
      card.querySelector("button").setAttribute("aria-pressed", String(selected));
    }
  }
  function applyLayout() {
    if (mode === "type") return layoutTypes(graph);
    if (!compactLayout || graph.order < 4 || graph.order > 12) return layoutConnections(graph);
    // A single ring keeps short chains and isolated nodes from compressing a small graph.
    const [hub, ...ring] = graph.nodes().sort((a, b) => graph.degree(b) - graph.degree(a));
    const aspect = Math.max(0.7, container.clientWidth / Math.max(1, container.clientHeight));
    graph.mergeNodeAttributes(hub, { x: 0, y: 0 });
    ring.forEach((id, i) => {
      const angle = 2 * Math.PI * i / ring.length;
      graph.mergeNodeAttributes(id, { x: aspect * Math.cos(angle), y: Math.sin(angle) });
    });
  }
  try {
    const { pathLine, pathCurved, pathLoop, extremityArrow, layerPlain } = Sigma.rendering;
    renderer = new Sigma(graph, container, {
      settings: {
        enableEdgeEvents: true, enableNodeDrag: true, renderEdgeLabels: true, edgeLabelAnchors: "allNodes",
        minCameraRatio: 0.015, maxCameraRatio: 8, stagePadding: 64, gestureTarget: "shared",
        labelRenderedSizeThreshold: 6, edgePickingPadding: 3, allowInvalidContainer: true,
        itemSizesReference: "screen",
        dragPositionToAttributes: ({ x, y }) => ({ x, y }),
      },
      primitives: { nodes: { shapes: [Sigma.rendering.sdfSquare()] }, edges: {
        paths: [pathLine(), pathCurved(), pathLoop()], layers: [layerPlain()],
        extremities: [extremityArrow({ lengthRatio: 5, widthRatio: 3 })], defaultHead: "arrow",
      } },
      styles: {
        nodes: {
          x: { attribute: "x" }, y: { attribute: "y" }, label: { attribute: "label" },
          color: { attribute: "color" }, opacity: ({ context }) => context ? 0.55 : 1,
          size: ({ selected, size }, { isHovered }) => selected ? Math.max(size, 5) : isHovered ? Math.max(size, 3) : size,
          depth: { whenData: "selected", then: "topNodes", else: "nodes" },
          labelColor: () => light ? "#243652" : "#d8e4f6", labelSize: 13, labelPosition: "below",
          labelVisibility: { whenState: "isHovered", then: "visible", else: "hidden" },
          backdropVisibility: (_, { isHovered }) => isHovered ? "visible" : "hidden",
          backdropColor: () => light ? "#ffffff" : "#172642", backdropBorderColor: "#a5c6ff", backdropBorderWidth: 1,
          backdropArea: "label", backdropPadding: 4, cursor: "pointer",
        },
        edges: {
          label: { attribute: "label" },
          parallelPath: "curved", selfLoopPath: "loop",
          color: ({ highlighted }, { isHovered }) => highlighted || isHovered ? (light ? "#275bdd" : "#b0c9ff") : (light ? "#92a7c7" : "#647c9e"),
          size: ({ selected, dense }) => selected ? 2.8 : dense ? 0.65 : 1.35,
          opacity: ({ highlighted, dense }, { isHovered }) => dense && !highlighted && !isHovered ? 0.24 : 1,
          depth: ({ highlighted }, { isHovered }) => highlighted || isHovered ? "topEdges" : "edges",
          labelVisibility: ({ selected }, { isHovered }) => selected || isHovered ? "visible" : "hidden",
          labelColor: "#d8e4f6", labelBackgroundColor: "#101724", labelBackgroundPadding: 3, cursor: "pointer",
        },
      },
    });
    window.addEventListener("themechange", () => {
      light = document.documentElement.dataset.theme === "light";
      renderer.refresh();
    });
    renderer.on("clickNode", ({ node }) => onNode(graph.getNodeAttribute(node, "entityId")));
    renderer.on("clickEdge", ({ edge }) => onEdge(edge));
    renderer.on("afterRender", syncCards);
    new ResizeObserver(() => { cardWidth = undefined; renderer.refresh(); }).observe(container);
  } catch (error) {
    console.warn("Unable to initialize the graph canvas", error);
    renderer = undefined;
    container.replaceChildren();
    onUnavailable();
  }
  const camera = renderer?.getCamera();
  function fit() {
    camera?.cancelAnimation().setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 });
  }
  function layout() {
    if (!renderer) return;
    applyLayout();
    renderer.refresh();
    fit();
  }
  return {
    get graph() { return graph; },
    renderer,
    update(nodes, edges, force) {
      const changed = force || graph.order !== nodes.length || graph.size !== edges.length
        || nodes.some(({ id }) => !graph.hasNode(nodeKey(id))) || edges.some(({ key }) => !graph.hasEdge(key));
      if (changed) {
        clearCards();
        graph = new graphology.MultiDirectedGraph();
        markedNode = markedEdge = undefined;
        markedIncident = [];
        const size = nodes.length < 60 ? 5 : nodes.length < 600 ? 4 : nodes.length < 3000 ? 2.5 : 1.5;
        for (const { id, ...attrs } of nodes) graph.addNode(nodeKey(id), { x: 0, y: 0, size, entityId: id, ...attrs });
        for (const { key, from, to, label } of edges) graph.addDirectedEdgeWithKey(key, nodeKey(from), nodeKey(to), { label, dense: edges.length > 1000 });
        if (renderer) {
          applyLayout();
          renderer.setGraph(graph);
          fit();
        }
      } else {
        const updated = new Map();
        for (const { id, context } of nodes) {
          const key = nodeKey(id);
          if (graph.getNodeAttribute(key, "context") !== context) updated.set(key, context);
        }
        if (updated.size > 250) {
          graph.updateEachNodeAttributes((id, attrs) => updated.has(id) ? { ...attrs, context: updated.get(id) } : attrs, { attributes: ["context"] });
        } else {
          for (const [id, context] of updated) graph.setNodeAttribute(id, "context", context);
        }
      }
    },
    highlight(view) {
      if (!renderer) return;
      const key = view?.type === "node" ? nodeKey(view.id) : undefined;
      const node = key && graph.hasNode(key) ? key : undefined;
      const edge = view?.type === "edge" && graph.hasEdge(view.key) ? view.key : undefined;
      if (node === markedNode && edge === markedEdge) return;
      if (markedNode) graph.setNodeAttribute(markedNode, "selected", false);
      if (node) graph.setNodeAttribute(node, "selected", true);
      const incident = node ? graph.edges(node) : [];
      const highlighted = new Set(incident);
      if (edge) highlighted.add(edge);
      const edgeFlags = id => ({ selected: id === edge, highlighted: highlighted.has(id) });
      const changed = new Set([...markedIncident, ...highlighted]);
      if (markedEdge) changed.add(markedEdge);
      // A bulk update is cheaper for a very high-degree hub, but a normal
      // selection only needs to touch the incident edges and the two nodes.
      if (changed.size > 250) {
        graph.updateEachEdgeAttributes((id, attrs) => ({ ...attrs, ...edgeFlags(id) }), { attributes: ["selected", "highlighted"] });
      } else {
        for (const id of changed) graph.mergeEdgeAttributes(id, edgeFlags(id));
      }
      markedNode = node;
      markedEdge = edge;
      markedIncident = incident;
    },
    ensureVisible(id, animate) {
      const key = nodeKey(id);
      if (!renderer || !graph.hasNode(key)) return;
      const point = renderer.graphToViewport(graph.getNodeAttributes(key));
      const { width, height } = renderer.getDimensions();
      const margin = 30;
      if (point.x >= margin && point.x <= width - margin && point.y >= margin && point.y <= height - margin) return;
      const position = renderer.viewportToFramedGraph(point);
      camera.cancelAnimation();
      if (animate) camera.animate(position, { duration: 160 });
      else camera.setState(position);
    },
    zoom(factor) { camera?.cancelAnimation().updateState(({ ratio }) => ({ ratio: ratio / factor })); },
    fit,
    layout,
    setLayout(value) { mode = value; layout(); },
  };
}
