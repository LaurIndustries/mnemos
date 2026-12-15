// The UI consumes this read-only model. Fixture claims are synthetic and never
// copied into the live workspace or passed off as enriched live data.
export const demoWorkspace = "payments-demo";
export const liveWorkspace = "live";
export const demoEdge = "pay-event";
export const demoFocus = "payments-api";
const seedDate = "2025-01-08T09:00:00Z";
const migrationDate = "2025-03-05T00:00:00Z";
const entity = (id, type, aliases = [], identifiers = [], description = "") => ({ id, label: id, type, aliases, identifiers, description });
const evidence = (id, source, revision, locator, excerpt, extra = {}) => ({ id, stance: "Supports", source, revision, locator, excerpt, ...extra });
const claim = (id, subject, predicate, object, environment, options = {}) => ({
  id, subject, predicate, object, environment, validFrom: seedDate, validTo: null,
  recorded: "2025-01-09T14:12:00Z", status: "Supported", evidence: [], ...options,
});
const fixture = {
  workspace: demoWorkspace, name: "Payments Platform", demo: true, historyAvailable: true,
  entities: [
    entity("payments-api", "Service", ["payments", "checkout api"], ["services/payments-api", "svc:pay-api"], "Handles payment initiation and the checkout API."),
    entity("payments-worker", "Service", ["payment jobs"], ["services/payments-worker", "svc:pay-worker"], "Processes payment work queued by the API."),
    entity("reconciliation-job", "Job", ["nightly reconciliation"], ["jobs/reconciliation"]),
    entity("event-bus", "Infrastructure", ["events", "message broker"], ["kafka:payments-events"], "Production event transport for the payments platform."),
    entity("platform-payments", "Team", ["payments platform"], ["team:platform-payments"]),
    entity("platform-core", "Team", ["core platform"], ["team:platform-core"]),
    entity("production", "Environment", ["prod"], ["env:production"]),
    entity("staging", "Environment", ["stage"], ["env:staging"]),
    entity("payments-repo", "Repository", ["pay repo"], ["platform/payments", "gitlab:1742"]),
    entity("ADR-042", "Decision", ["payments event transport"], ["docs/adr/042-event-transport.md"]),
  ],
  relationships: [
    claim(demoEdge, "payments-api", "depends_on", "event-bus", "production", {
      validFrom: "2025-02-14T00:00:00Z", recorded: "2025-02-15T10:42:00Z", status: "Disputed",
      evidence: [
        evidence("ev-values", "deploy/values-prod.yaml", "a4d19ef", "Lines 18–20", "eventBus:\n  enabled: true\n  topic: payments.events.v1", { preview: "values-prod" }),
        evidence("ev-adr", "docs/adr/042-event-transport.md", "71ce2b9", "Decision §3", "The broker integration is listed as planned in the decision record; deployment has not been confirmed there.", { stance: "Contradicts" }),
      ],
    }),
    claim("worker-api", "payments-worker", "depends_on", "payments-api", "production", {
      evidence: [evidence("ev-worker", "deploy/worker-prod.yaml", "4cc730f", "Lines 9–12", "apiEndpoint: http://payments-api")],
    }),
    claim("recon-worker", "reconciliation-job", "depends_on", "payments-worker", "production", {
      evidence: [evidence("ev-recon", "jobs/reconciliation.yaml", "e9a1f02", "spec.dependencies[0]", "dependencies: [payments-worker]")],
    }),
    claim("worker-stage", "payments-worker", "depends_on", "event-bus", "staging", {
      evidence: [evidence("ev-stage", "deploy/values-staging.yaml", "39b2afe", "Lines 25–27", "consumeFrom: staging-event-bus")],
    }),
    claim("own-new", "platform-payments", "owns", "payments-api", "production", {
      validFrom: migrationDate, recorded: "2025-03-07T11:24:00Z",
      evidence: [evidence("ev-owner", "catalog/payments-api.yaml", "e4afaf1", "spec.owner", "owner: platform-payments")],
    }),
    claim("own-old", "platform-core", "owns", "payments-api", "production", {
      validTo: migrationDate, status: "Superseded", evidence: [evidence("ev-old-owner", "catalog/payments-api.yaml", "77da730", "spec.owner", "owner: platform-core")],
    }),
    claim("pay-prod", "payments-api", "deployed_to", "production", "production", {
      evidence: [evidence("ev-prod", "deploy/values-prod.yaml", "a4d19ef", "Lines 15–17", "environment: production")],
    }),
    claim("worker-staging", "payments-worker", "deployed_to", "staging", "staging", {
      evidence: [evidence("ev-worker-stage", "deploy/worker-staging.yaml", "39b2afe", "environment", "environment: staging")],
    }),
    claim("pay-repo", "payments-api", "defined_in", "payments-repo", null, {
      evidence: [evidence("ev-repo", "catalog/payments-api.yaml", "e4afaf1", "metadata.repository", "repository: platform/payments")],
    }),
    claim("pay-adr", "payments-api", "documented_by", "ADR-042", null, {
      evidence: [evidence("ev-doc", "docs/adr/042-event-transport.md", "71ce2b9", "Title", "ADR-042: Adopt the event bus for payments")],
    }),
  ],
  history: [
    { relationship: "own-old", effective: seedDate, recorded: "2025-01-09T14:12:00Z", change: "Ownership recorded" },
    { relationship: demoEdge, effective: "2025-02-14T00:00:00Z", recorded: "2025-02-15T10:42:00Z", change: "Dependency recorded" },
    { relationship: "own-old", effective: migrationDate, recorded: "2025-03-07T11:24:00Z", change: "Ownership superseded" },
    { relationship: "own-new", effective: migrationDate, recorded: "2025-03-07T11:24:00Z", change: "Ownership replaced" },
  ],
  previews: {
    "values-prod": { first: 15, highlight: [18, 20], lines: ["replicas: 3", "service: payments-api", "environment: production", "eventBus:", "  enabled: true", "  topic: payments.events.v1", "resources:", "  requests:", "    cpu: 250m"] },
  },
};

const strings = values => (Array.isArray(values) ? values : [values]).filter(value => typeof value === "string" && value);
export function safeSourceUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
function fromSnapshot(snapshot) {
  return {
    workspace: liveWorkspace, name: "Local graph", demo: false, historyAvailable: false,
    database: snapshot.database, schema: snapshot.schema, totalNodes: snapshot.totalNodes, totalEdges: snapshot.totalEdges,
    truncated: snapshot.truncated, history: [], previews: {},
    entities: snapshot.nodes.map(node => ({
      attributes: node, id: node.id, label: node.name, type: node.entity_type,
      aliases: strings(node.aliases ?? node.alias),
      identifiers: [...strings(node.localPath), ...strings(node.gitlabUrl), ...strings(node.repoPath), ...strings(node.externalId), ...strings(node.externalIds)],
      description: node.description, source: node.source,
    })),
    relationships: snapshot.edges.map(edge => {
      const id = JSON.stringify([edge.from, edge.edge_type, edge.to]);
      return {
        attributes: edge, id, subject: edge.from, object: edge.to, predicate: edge.edge_type.toLowerCase(),
        environment: typeof edge.environment === "string" ? edge.environment : null,
        validFrom: null, validTo: null, recorded: edge.created_at || null, status: "Validity unknown",
        evidence: edge.source || edge.description ? [evidence(id, edge.source || "Stored description", null, null, edge.description || "", {
          stance: "Stored reference", url: safeSourceUrl(edge.source),
        })] : [],
      };
    }),
  };
}
export async function readInvestigation(workspace, signal) {
  if (workspace === demoWorkspace) return fixture;
  const response = await fetch("api/graph", { cache: "no-store", signal });
  if (!response.ok) throw new Error(`The local graph could not be read (HTTP ${response.status}).`);
  return fromSnapshot(await response.json());
}

export const predicateLabel = predicate => predicate.replaceAll("_", " ");
export const validDate = date => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
};
export function matchesScope(edge, environment, predicates) {
  return (!environment || edge.environment === environment) && (!predicates.size || predicates.has(edge.predicate));
}
// Start inclusive, end exclusive. Unknown starts (or invalid boundaries) do not
// participate in historical queries; an absent end is open-ended.
export function effectiveState(edge, timestamp) {
  const start = Date.parse(edge.validFrom);
  const end = edge.validTo == null ? Infinity : Date.parse(edge.validTo);
  if (!Number.isFinite(start) || Number.isNaN(end) || end <= start) return "unknown";
  return start <= timestamp && timestamp < end ? "active" : "inactive";
}
export const incident = (edge, id) => edge.subject === id || edge.object === id;
export function neighborhood(root, edges, expansions, limit = 40) {
  const nodes = new Set(root ? [root] : []);
  const shown = new Map();
  function include(id, predicate, page) {
    for (const edge of edges) {
      if (!page || shown.size >= limit) break;
      if (shown.has(edge.id) || !incident(edge, id) || (predicate && edge.predicate !== predicate)) continue;
      shown.set(edge.id, edge);
      nodes.add(edge.subject);
      nodes.add(edge.object);
      page--;
    }
  }
  if (root) include(root, "", 10);
  for (const [id, predicate] of expansions) if (nodes.has(id)) include(id, predicate, 8);
  const remaining = edges.filter(edge => !shown.has(edge.id) && (nodes.has(edge.subject) || nodes.has(edge.object)));
  return { nodes, shown, remaining, limited: shown.size >= limit && remaining.length > 0 };
}
export function traceDependents(root, edges, maxDepth = 5, maxVisited = 100) {
  const incoming = new Map();
  for (const edge of edges) if (edge.predicate === "depends_on") {
    if (!incoming.has(edge.object)) incoming.set(edge.object, []);
    incoming.get(edge.object).push(edge);
  }
  const queue = [{ id: root, path: [] }];
  const paths = new Map();
  const visited = new Set([root]);
  let partial = false;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const { id, path } = queue[cursor];
    for (const edge of incoming.get(id) ?? []) {
      if (visited.has(edge.subject)) continue;
      if (path.length >= maxDepth || visited.size >= maxVisited) { partial = true; continue; }
      const next = [edge, ...path];
      visited.add(edge.subject);
      paths.set(edge.subject, next);
      queue.push({ id: edge.subject, path: next });
    }
  }
  return { paths, partial };
}
