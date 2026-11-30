# Operations reference

## Shared configuration and coexistence

All hosts default to `~/.pi/agent/knowledge-graph/graph.lbug`, deliberately preserving existing Pi data rather than silently creating a new graph. This default is independent of whether Pi is installed and independent of project cwd. `PI_CODING_AGENT_DIR` overrides the compatibility root **in every host**; use the same environment everywhere. `PI_KNOWLEDGE_GRAPH_DB` overrides the database (relative paths resolve against tool/session cwd; MCP uses its process cwd). `PI_KNOWLEDGE_GRAPH_ONTOLOGY` selects a complete validated YAML file, relative to process cwd. `PI_KNOWLEDGE_GRAPH_PORT` retains the existing loopback browser/daemon port behavior; `0` selects an ephemeral port. `PI_KNOWLEDGE_GRAPH_NODE` controls the Node daemon executable. `PI_KNOWLEDGE_GRAPH_EXPLORER=1` opts in to the otherwise disabled browser UI.

The same canonical path uses one owner, writer queue, startup lock and authenticated private API. All clients must use matching ontology fingerprints, port, and explorer settings. A live mismatched owner is refused, never automatically killed/replaced. Upgrades requiring a new owner need a separately authorized coordinated shutdown. Closing one adapter leaves other clients and the read-only browser working. Host-adapter text results are capped at 40 KiB/1500 lines and marked when clipped; narrow queries for complete results. CLI JSON output is uncapped.

For an additive YAML extension, start with `../examples/ontology.extended.yaml` and set `PI_KNOWLEDGE_GRAPH_ONTOLOGY` consistently for all hosts before starting an isolated database. Whole-file validation, immutable attributes, directed endpoint constraints, scalar attributes, enums, filters and compatibility migrations are preserved. Active `rules` is rejected; only historical baseline/manifest compatibility accepts and discards old prose. See the detailed ontology/refresh reference below.

## Graph explorer

The explorer is disabled by default. To enable it, set `PI_KNOWLEDGE_GRAPH_EXPLORER=1` in all clients before the owner starts, for example `PI_KNOWLEDGE_GRAPH_EXPLORER=1 pi` on a trusted single-user machine. Then open **`http://127.0.0.1:7450/`** or run **`/kg`** in interactive Pi. No login or token URL is needed for browsing. It provides:

- A pan/zoom graph with arrowheads and relationship labels.
- Search across all string attributes, including names, IDs, descriptions, checkout paths, and GitLab URLs.
- Entity type, repo kind, environment stage, and relationship filters.
- An optional one-hop context around search results and a neighborhood-focus action.
- Clickable nodes, incoming/outgoing navigation, and relationship evidence inspection.
- An entity list and buttons for keyboard navigation, plus a responsive narrow-screen layout.
- Manual refresh, fit/re-layout controls, and an in-browser schema view.

`/kg schema` prints the human-readable schema in Pi. `/kg url` starts/reuses the explorer and prints its URL **without** launching a browser; it is also useful when browser launching fails. Print/JSON/RPC modes never launch desktop applications. On remote hosts the loopback URL is local to that host; use an explicitly configured SSH port forward if needed, rather than exposing the server publicly.

If enabled, the explorer is served by the shared service on **127.0.0.1:7450**. Pi starts the service automatically only when opted in. Changing the flag on a client does not change a running owner: coordinate a shutdown and restart to change its setting. Upgrading from a pre-opt-in owner also requires a coordinated restart; the old explorer remains exposed until that owner stops. Read-only pages and `/api/graph` do not require authentication, so anyone with access to this host can read the graph. Host/Origin checks and a restrictive content security policy protect against browser cross-origin access. The browser UI has no mutation endpoints; the separate tool API's writes still require a bearer token, and no raw-query endpoint is exposed. Browser assets, including Cytoscape, are served from installed package dependencies—no CDN or external fonts. GitLab links are opened only when clicked. The explorer reads through the same shared service and queued database connection as model tools, so it does not contend for a second writer lock. It cannot edit graph data, though opening a database still performs the supported schema initialization/upgrade.

Snapshots include at most **1,000 entities and 4,000 relationships** between those entities, sorted deterministically. Counts and truncation warnings remain visible. Filters operate on that loaded snapshot, not the entire database beyond the cap. No live telemetry, background polling, or inferred edges are added. The shared server stays running through Pi shutdown, reload, session replacement, and idle periods, so the same browser URL remains usable. Stop the shared owner explicitly when needed; a later data operation (or Pi startup when opted in) restarts it.

## Storage

By default, the database lives at **`~/.pi/agent/knowledge-graph/graph.lbug`**, shared across working directories and concurrent sessions. The host-independent path resolver uses `PI_CODING_AGENT_DIR` when set, otherwise `~/.pi/agent`; no Pi installation is required. Branded installations should set that override explicitly in every host. By default the first data operation initializes the database. With the explorer enabled, Pi session startup can initialize it earlier. Loading the extension factory or inspecting the schema does not initialize storage.

**Existing databases are not moved or merged.** Previous versions used `<session cwd>/.pi/knowledge-graph/graph.lbug`. Those databases remain untouched; select an existing database with `PI_KNOWLEDGE_GRAPH_DB` if you want to continue using it. Otherwise the new user-wide default starts empty. Use project-scoped IDs in the shared graph to avoid collisions.

Override the location **before starting Pi**:

```bash
PI_KNOWLEDGE_GRAPH_DB="$HOME/.local/share/pi-kg/graph.lbug" pi
```

Relative overrides resolve against the session working directory. All sessions selecting the same canonical path share its service; different database overrides need distinct HTTP ports to run independent services simultaneously. Symlink aliases resolve to the same service identity. Do not change the environment override mid-session; reload first. For a project-scoped graph, explicitly set `PI_KNOWLEDGE_GRAPH_DB=.pi/knowledge-graph/graph.lbug` and exclude `.pi/knowledge-graph/` from Git. The database is external, durable memory: `/tree`, `/fork`, and session switching do **not** undo graph changes.

### HTTP port

The shared browser UI and tool API use **`http://127.0.0.1:7450`** by default. Choose another port before starting Pi:

```bash
PI_KNOWLEDGE_GRAPH_PORT=8123 pi
```

`PI_KNOWLEDGE_GRAPH_PORT` accepts integers from 0 to 65535; `0` explicitly requests an ephemeral port for tests or isolated services. A fixed port already in use produces a clear startup error—there is no silent fallback. If a service for the same database is already running on a different port, clients report the mismatch rather than ignoring configuration. To move or upgrade an existing service (for example, on a protocol upgrade), send SIGTERM to its descriptor PID and wait for it to stop, then start/reload sessions with the matching configuration. The root URL serves the unauthenticated read-only browser UI only when opted in. The tool API requires authentication regardless.

### Shared service lifecycle and safety

- Tool requests that need storage start or connect to a detached Node.js process. With the explorer enabled, Pi session startup and `/kg` can also start it. An atomic startup lock with heartbeat/stale recovery prevents simultaneous sessions from launching competing owners. No setup or service manager is required.
- The service holds one LadybugDB writer connection and serializes all tools and explorer snapshots. Closing/reloading/replacing a Pi session closes only its client, **not** the shared owner or browser UI. There is **no production idle timeout**: the owner stays running until explicitly stopped. No session heartbeats or background indexing are used.
- Discovery metadata lives beside the database at `graph.lbug.service.json`, with mode `0600`, recording PID, loopback port, protocol version, and a random bearer token. Startup lock directories are transient. Treat the descriptor as a credential and do not share it.
- The API binds only to `127.0.0.1` on port **7450** by default (configurable with `PI_KNOWLEDGE_GRAPH_PORT`). Read-only browser requests require the exact Host and accept only same-origin Origin headers. Tool API requests require the token and exact Host and reject browser Origin headers. It exposes only the existing fixed graph actions, bounded snapshots, and health—not raw Cypher, arbitrary database paths, or a shutdown endpoint. Requests are capped at 128 KiB and the active queue at 128 requests. The read-only explorer shares this port and retains its browser protections.
- A dead owner's stale descriptor is replaced on the next request. A live but unresponsive owner is reported as an error, not killed or replaced. Native LadybugDB locks are never bypassed: old extension versions and external clients holding the database still cause an open error. Reload **all** old Pi sessions using the chosen database before using the new shared service.
- Each native query has a five-second timeout. Cancellation is propagated over the client connection and checked before work and commit, but cannot immediately interrupt a native query. Transport failures and timeouts are **not automatically retried**: a mutation may have committed before its response was lost. Verify state before retrying. The client request deadline is 30 seconds.
- The owner's buffer pool is capped at 256 MiB with two query threads (not a cap on total process memory). Runtime loading uses the package's `jiti` dependency, independent of Pi's loader or development-only `tsx`.

There is no encryption, automatic expiry, extraction, or background indexing. Only explicit tool calls or the refresh script with `--apply` write facts. Do not store secrets; normal OS permissions apply. New storage parent directories are requested with mode `0700`. For backup, stop requests from every session, send SIGTERM to the owner PID from the descriptor and wait for it to exit, then copy the database and LadybugDB companion files. Exclude `.service.json` and `.service-start.lock` discovery/lock artifacts. Stopping one Pi session alone does not stop the shared owner. Version 3 and 4 schemas upgrade automatically and additively to version 5 on service startup or the first data operation. Migration adds any missing Environment/TARGETS/stage definitions, then K8sContext, AzureSubscription, and IN_ENVIRONMENT tables. Existing entities, relationships, IDs, attributes, and timestamps are preserved. Other incompatible ontologies require an explicit migration or a fresh database.
