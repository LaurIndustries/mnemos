import { predicateLabel } from "./investigation-data.js";

// Draw the directed edges in Sigma. The HTML cards track the same world points
// so labels and expansion buttons remain accessible without canvas hit testing.
export function investigationCanvas(container, layer, handlers) {
  const Graph = window.graphology.MultiDirectedGraph;
  const Sigma = window.Sigma;
  let graph = new Graph();
  let renderer;
  let accent = document.documentElement.dataset.theme === "light" ? "#285ee6" : "#79bcff";
  const points = new Map();
  const cards = new Map();
  let root = null;
  let bounds;
  let columnWidth = 246;
  let pendingFit = false;
  const key = id => `n:${id}`;
  try {
    const { pathLine, pathCurved, pathLoop, extremityArrow, layerPlain } = Sigma.rendering;
    renderer = new Sigma(graph, container, {
      settings: { enableEdgeEvents: true, renderLabels: false, renderEdgeLabels: true, edgeLabelAnchors: "allNodes",
        itemSizesReference: "screen", stagePadding: 68, minCameraRatio: 0.18, maxCameraRatio: 8,
        gestureTarget: "shared", edgePickingPadding: 9, allowInvalidContainer: true },
      primitives: { edges: { paths: [pathLine(), pathCurved(), pathLoop()], layers: [layerPlain()],
        extremities: [extremityArrow({ lengthRatio: 6, widthRatio: 4 })], defaultHead: "arrow" } },
      styles: {
        nodes: { color: { attribute: "color" }, size: 4, cursor: "pointer" },
        edges: {
          parallelPath: "curved", selfLoopPath: "loop", label: { attribute: "label" },
          labelVisibility: ({ active }, { isHovered }) => active || isHovered ? "visible" : "hidden",
          labelColor: "#c9f8ff", labelBackgroundColor: "#11252d", labelBackgroundPadding: 4,
          size: ({ active }, { isHovered }) => active || isHovered ? 2 : 1.3,
          color: ({ active }, { isHovered }) => active || isHovered ? accent : "#8196b5",
          depth: ({ active }, { isHovered }) => active || isHovered ? "topEdges" : "edges", cursor: "pointer",
        },
      },
    });
    window.addEventListener("themechange", () => {
      accent = document.documentElement.dataset.theme === "light" ? "#285ee6" : "#79bcff";
      renderer.refresh();
    });
    renderer.on("clickEdge", ({ edge }) => handlers.edge(graph.getEdgeAttribute(edge, "id")));
    renderer.on("clickNode", ({ node }) => handlers.node(graph.getNodeAttribute(node, "id")));
    renderer.on("afterRender", syncCards);
    new ResizeObserver(() => {
      if (!container.clientWidth || !container.clientHeight) return;
      const padding = container.clientWidth < 500 ? 56 : 68;
      if (renderer.getSetting("stagePadding") !== padding) renderer.setSetting("stagePadding", padding);
      if (pendingFit) { pendingFit = false; fit(true); }
      renderer.refresh();
    }).observe(container);
  } catch (error) {
    console.warn("The investigation graph needs WebGL 2", error);
    renderer = undefined;
    container.replaceChildren();
  }
  function syncCards() {
    if (!renderer) return;
    const { width, height } = renderer.getDimensions();
    for (const [id, card] of cards) {
      const p = renderer.graphToViewport(points.get(id));
      card.style.left = `${p.x}px`;
      card.style.top = `${p.y}px`;
      card.style.visibility = p.x < -65 || p.x > width + 65 || p.y < 0 || p.y > height + 65 ? "hidden" : "visible";
    }
  }
  function positionNodes(nodes, edges) {
    if (root && !points.has(root)) points.set(root, { x: 0, y: 0 });
    const occupied = new Set([...points.values()].map(({ x, y }) => `${x},${y}`));
    for (const { id } of nodes) {
      if (points.has(id)) continue;
      const neighbor = edges.find(edge => edge.object === id && points.has(edge.subject)
        || edge.subject === id && points.has(edge.object));
      const anchor = neighbor && points.get(neighbor.subject === id ? neighbor.object : neighbor.subject);
      const base = anchor || { x: 0, y: 0 };
      const direction = neighbor?.subject === id ? -1 : 1;
      let point;
      for (let distance = 1; !point; distance++) {
        const x = base.x + direction * columnWidth * distance;
        for (const lane of [0, 1, -1, 2, -2]) {
          const y = base.y + lane * 136;
          if (!occupied.has(`${x},${y}`)) { point = { x, y }; break; }
        }
      }
      occupied.add(`${point.x},${point.y}`);
      points.set(id, point);
    }
  }
  function bbox(currentNodes, centerRoot = false) {
    const visible = currentNodes.map(id => points.get(id));
    const axis = coordinates => {
      const min = Math.min(-85, ...coordinates), max = Math.max(85, ...coordinates);
      return centerRoot ? [-Math.max(-min, max), Math.max(-min, max)] : [min, max];
    };
    return { x: axis(visible.map(p => p.x)), y: axis(visible.map(p => p.y)) };
  }
  function fit(centerRoot = false) {
    if (!renderer) return;
    bounds = bbox([...cards.keys()], centerRoot);
    renderer.setCustomBBox(bounds);
    renderer.getCamera().cancelAnimation().setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 });
    renderer.refresh();
  }
  return {
    available: !!renderer,
    update(nextRoot, nodes, edges, selection, path) {
      if (!renderer) return;
      const reset = root !== nextRoot || !bounds;
      root = nextRoot;
      if (reset) {
        points.clear(); bounds = undefined;
        // Match a three-column, five-lane neighborhood to the viewport aspect.
        columnWidth = Math.max(156, 272 * container.clientWidth / Math.max(1, container.clientHeight));
      }
      positionNodes(nodes, edges);
      bounds ??= bbox(nodes.map(node => node.id), true);
      const pathNodes = new Set(path.flatMap(edge => [edge.subject, edge.object]));
      const pathEdges = new Set(path.map(edge => edge.id));
      const next = new Graph();
      for (const node of nodes) next.addNode(key(node.id), { id: node.id, ...points.get(node.id), color: selection === node.id || pathNodes.has(node.id) ? accent : node.color });
      for (const edge of edges) next.addDirectedEdgeWithKey(`e:${edge.id}`, key(edge.subject), key(edge.object), {
        id: edge.id, label: predicateLabel(edge.predicate), active: selection === edge.id || pathEdges.has(edge.id),
      });
      const wanted = new Set(nodes.map(node => node.id));
      for (const [id, card] of cards) if (!wanted.has(id)) { card.remove(); cards.delete(id); }
      for (const node of nodes) {
        let card = cards.get(node.id);
        if (!card) {
          card = handlers.card(node);
          card.dataset.entity = node.id;
          cards.set(node.id, card);
          layer.append(card);
        }
        handlers.cardState(card, node, selection === node.id, pathNodes.has(node.id));
      }
      graph = next;
      renderer.setCustomBBox(bounds);
      renderer.setGraph(graph);
      if (reset) {
        if (container.clientWidth && container.clientHeight) fit(true);
        else pendingFit = true;
      }
      syncCards();
    },
    zoom(factor) { renderer?.getCamera().cancelAnimation().updateState(({ ratio }) => ({ ratio: ratio / factor })); },
    fit: () => fit(),
  };
}
