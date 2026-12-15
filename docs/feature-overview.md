# Mnemos feature and function overview

Mnemos 0.9.0 is a **local, persistent knowledge graph for coding agents**. It lets one session record a durable fact and another retrieve it with its source reference, without replaying the original conversation. It stores typed entities and directed relationships in LadybugDB. A stored claim is not proof: check its source before relying on it, especially for stale or high-impact information.

## Where you can use it

| Surface | Available functions |
| --- | --- |
| **CLI** (`knowledge-graph`) | Run every graph action, manage the shared service, validate and display the ontology, and launch the browser explorer or print its URL. No agent or model provider is needed for ordinary graph operations. |
| **Pi extension** | Call `knowledge_graph` in agent sessions. Use `/kg` to open the existing explorer in interactive TUI mode, `/kg url` to print its address, and `/kg schema` to inspect the ontology offline. Non-interactive modes do not open a browser. |
| **OpenCode 2 plugin** | Call the same `knowledge_graph` tool through the native plugin. |
| **Local MCP server** (`knowledge-graph-mcp`) | Exposes one `knowledge_graph` tool over stdio. The MCP client launches the adapter process, not the database owner. There is no MCP URL or sign-in. |
| **Browser explorer** | One read-only workspace for catalog browsing and investigation with search, filters, relationship inspection, and non-canvas navigation. |
| **JavaScript core export** (`@laurindustries/mnemos/core`) | `GraphClient` provides structured or agent-formatted access to the shared graph from application code. |

Install and configure these surfaces via [Getting started](getting-started.md) or the [MCP guide](mcp.md). Use either the native integration or MCP in a given agent host to avoid duplicate tools. The npm package requires Node **22.19.0+** and platform-native optional dependencies. Linux x64 is the automated release target; having a native binary for another platform does not imply full host verification. See [release compatibility](release.md#dependency-and-compatibility-notes).

## What the graph stores

- **Entities** have a caller-chosen stable ID, type, name, optional description and source, and creation/update timestamps. IDs are globally unique across types, and an existing ID cannot change type.
- **Relationships** are directed. Both endpoints must already exist and satisfy the ontology's rules. The tuple `(from, edge_type, to)` identifies a relationship; upserting the same tuple updates it instead of creating parallel copies. Relationships also have source, description, and timestamps.
- **Sources** are caller-provided references such as `README.md`, `terragrunt.hcl:12`, or an HTTP(S) URL. Mnemos does not fetch files, verify revisions, or validate the truth of the references. Repository paths and GitLab URLs are metadata, not commands or import instructions.
- **Typed attributes** describe entities and relationships. Omitted values are preserved on update. An empty string clears an optional non-enum text field; it is not a way to clear an enum.

### Built-in entities

| Type | Represents | Type-specific fields |
| --- | --- | --- |
| `Project` | A logical grouping of repositories | None |
| `Repo` | A Git repository | Required immutable `kind`: `generic`, `terragrunt`, or `terraform-module`; optional `localPath` and `gitlabUrl` |
| `Environment` | A named deployment environment | Optional `stage`: `production` or `nonproduction`; leave unset if not verified |
| `K8sContext` | A named Kubernetes client context, not a cluster inventory | None |
| `AzureSubscription` | An Azure subscription reference | None |

### Built-in relationships

| Type | Directed endpoints | Meaning |
| --- | --- | --- |
| `HAS_REPO` | `Project` → `Repo` | The project includes the repository. |
| `CALLS` | `Repo` (`terragrunt`) → `Repo` (`terraform-module`) | Configuration calls a Terraform module from that repo. Multiple calls between the same repo pair are represented by one edge. |
| `TARGETS` | `Repo` → `Environment` | Repository configuration targets that environment. It does not prove deployment. |
| `IN_ENVIRONMENT` | `K8sContext` or `AzureSubscription` → `Environment` | Explicit, many-to-many association. It does not prove deployment. |

The default model tracks repositories, not individual files, symbols, module subdirectories, Terragrunt units, or state dependencies. Missing edges mean **unknown**, not that a dependency or deployment does not exist.

## Graph functions

The CLI uses hyphenated names; tool and JSON action names use underscores. Requests accept only fields relevant to the action and reject unknown fields. Use `attributes` for configured custom writes and `filters` for exact entity-attribute matches.

| JSON action | CLI command | Inputs and result |
| --- | --- | --- |
| `schema` | `schema` | No fields. Returns configured types, shared and per-type attributes, and directed endpoint rules. Works without a running owner; `--human` prints a readable version. |
| `get` | `get` | Takes `id`; returns the entity or an error if it does not exist. |
| `search` | `search` | Case-insensitive substring matching across entity string fields. Omit `query` to list matching entities. Supports `entity_type`, `kind`, `stage`, exact `filters`, and `limit`; returns entities ordered by ID. |
| `semantic_search` | `semantic-search` | Takes a nonblank natural-language `query` with the same exact filters and limit options as `search`. Returns entities ranked by cosine similarity, with a score that measures similarity, not confidence. |
| `neighbors` | `neighbors` | Takes `id`; returns the entity and incident edges with explicit `from_id`/`to_id`, neighbor metadata, and relationship attributes. Filter by `edge_type`, `direction` (`in`, `out`, or `both`, the default), and `limit`. This is a one-hop lookup, not a transitive query. |
| `upsert_entity` | `upsert-entity` | Takes `id`, `entity_type`, `name`, and required attributes for a new entity. Creates or updates the entity and returns the stored record. |
| `upsert_edge` | `upsert-edge` | Takes `from`, `to`, `edge_type`, and any required attributes for a new relationship. Creates or updates the edge and returns its identity. |
| `delete_edge` | `delete-edge` | Takes `from`, `to`, and `edge_type`. Returns a deletion count; an absent edge between existing compatible endpoints returns `deleted: 0`. |
| `delete_entity` | `delete-entity` | Takes `id`. Permanently removes the entity and all incident edges. |

`search`, `semantic_search`, and `neighbors` default to **20** results and allow **1–100**, with no pagination cursor. Agent results can be clipped at approximately **40 KiB / 1,500 lines**, with a truncation notice. CLI JSON does not have that text cap but still honors each action's own limit. See the [CLI and tool reference](cli.md) for flags and examples.

### Terminal automation

- Pass named flags or `request --input '<JSON>'`. Use `request` or `--input -` to read one JSON request from stdin. Do not mix raw JSON with positional IDs or field flags.
- The CLI prints results on stdout and errors on stderr. Exit codes: `0` success, `2` usage/input error, `1` configuration/store error, `130` interrupt, `143` termination. `--help` works without loading the ontology.
- `service start`, `status`, `stop`, and `restart` manage the detached owner. `status` reports `running`, `stopped`, `stale`, or `unverified` without exposing its token. `stop`/`restart` verify a live owner before graceful shutdown on Linux; they do not force-kill it.
- `explorer` opens the enabled UI on the existing owner and prints `{url, opened}`. `explorer --url` prints just the address. Browser opener failure leaves the address usable.

### Local semantic search

Semantic search uses entity names, descriptions, IDs, types, and other string attributes except source references and timestamps. It does **not** search relationships. Exact filters reduce the candidate set before scoring; narrow the filters if more than **1,000** entities match. Only one semantic search runs at a time; model inference does not hold the native database queue.

The first search with candidates downloads a pinned, quantized English MiniLM model and tokenizer (about 24 MB). Inference runs locally using optional npm dependencies, and queries and entity text are not sent to a provider. Model files and entity vectors are cached; entity updates and deletes invalidate their vectors. The first uncached search can be slower. Set `MNEMOS_SEMANTIC=0` when starting or restarting the owner to turn it off. Plain substring search works without these model files. See [cache management](operations.md#semantic-search-cache).

## Browser explorer

Start the owner with `knowledge-graph service start`, then run `knowledge-graph explorer`. The explorer is read-only and enabled by default. **Other users on the same machine can read its snapshots without logging in.** Disable it with `MNEMOS_EXPLORER=0` on shared machines where this is inappropriate. The separate tool API remains authenticated.

| View | What it does |
| --- | --- |
| **Investigation** | Focus an entity by name, alias, or identifier (`Ctrl/Cmd+K`); inspect directed relationships in **Graph** or **Table**; read sources and recorded timestamps; filter by relationship type or explicit edge environment; expand one hop at a time. **Copy view link** preserves the workspace, selection, and filters without embedding excerpts. Links can still expose IDs and don't grant access. |
| **Graph overview** | Browse the bounded snapshot, including custom attributes. Search across string fields (all terms must match); filter by entity type, repo kind, environment stage, or displayed relationship type; inspect incoming and outgoing edges; focus a one-hop neighborhood; use Back/Forward, Type clusters or Connections layout, zoom, fit, re-layout, **Schema**, and manual **Refresh**. |
| **Payments demo** | Explore a built-in synthetic graph without writing to the database. Demonstrates revision-specific excerpts with highlighted lines, supporting and contradicting evidence, dependent paths, and comparing effective dates with recorded dates in **Timeline**. |

**Show dependents** follows only incoming `DEPENDS_ON` relationships, not every edge or the built-in `CALLS` type. `DEPENDS_ON` is available in the demo; to use that trace on a live graph it needs a corresponding custom relationship. The trace stops after **5 hops or 100 visited entities** and flags incomplete results. Investigation displays at most **40 neighborhood edges** at once. Live environment filtering uses a stored `environment` edge attribute when present; it does not infer a scope from environment nodes or stages.

**As of date** evaluates effective validity at midnight UTC with start-inclusive, end-exclusive intervals where validity is known. The live workspace does not supply verified revisions, historical claims, or effective validity intervals. It shows unknown validity separately, rather than treating a write timestamp as an effective date. Highlighted revision excerpts and claim history are demonstrated by the fixture, not automatically generated for live sources.

The browser uses a snapshot of up to **20,000 entities and 20,000 relationships** between included entities and reports truncation; filters cannot retrieve omitted records. The separate authenticated client snapshot has limits of **1,000 entities and 4,000 relationships**. The canvases require WebGL 2; the table, paged entity list and inspector work without it. Assets are served locally. There is no background polling or live telemetry. See the [explorer walkthrough](operations.md#graph-explorer).

## Customize the ontology

- The editable `<database>.ontology.yaml` is seeded from the built-in ontology on first successful default startup if absent, never overwritten. Set `MNEMOS_ONTOLOGY` or `--ontology FILE` to use your own full ontology instead. A new graph can use entirely different types.
- Define entities, directed relationship types, and shared attributes. Attributes support strings, finite numbers, and booleans. Strings support enums and length bounds; fields may be required on creation or immutable. Endpoints can allow one or several types and constrain immutable attributes.
- `knowledge-graph schema --human --ontology FILE` validates the configuration without opening storage. The active ontology drives tool parameters and explorer schema displays. No tool or browser function writes the YAML or watches for changes.
- Existing graphs support compatible additions such as new types, new relationships, and optional attributes; description edits are allowed. Removing or reinterpreting a definition, changing endpoints or enums, and adding a required field to an existing type are not automatic migrations. Bumping the YAML version does not bypass compatibility checks.
- Back up before activating an ontology change, restart the owner, and reload clients with matching settings. The owner checks the compatibility manifest and physical schema before applying additive changes. Clients check the owner's ontology fingerprint. See the [ontology guide](ontology.md) and [extended YAML example](../examples/ontology.extended.yaml).

## Storage, configuration, and service behavior

One detached Node process owns each canonical database path and queues native graph work. Pi, OpenCode, MCP, the CLI data commands, and the explorer all use the same owner rather than opening independent writers. Exiting a client does not stop the owner. There is no production idle timeout, and the graph is not tied to chat history: reloading, forking, or rewinding a session does not undo a write.

| Setting | Default | Purpose |
| --- | --- | --- |
| `MNEMOS_DB` | `~/.pi/agent/knowledge-graph/graph.lbug` | Select a shared graph or isolate a project. CLI override: `--db FILE`. |
| `MNEMOS_ONTOLOGY` | `<database>.ontology.yaml` | Select a custom ontology. CLI override: `--ontology FILE`. |
| `MNEMOS_PORT` | `7450` on `127.0.0.1` | Select a local port; `0` requests an ephemeral port. Independent owners need distinct ports. |
| `MNEMOS_EXPLORER` | On | Set to `0` at owner startup to disable the local read-only UI. |
| `MNEMOS_SEMANTIC` | On | Set to `0` at owner startup to disable semantic search. |
| `MNEMOS_NODE` | Host Node executable, or `node` on `PATH` when using Bun | Select the Node runtime for the detached owner. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Change the root for the default graph path, including non-Pi clients. |

- **Access:** The service binds to loopback. Private requests require a bearer token in the per-database discovery descriptor. Treat that descriptor as a credential. Do not expose the port publicly. Mnemos is not encrypted at rest and does not expire records; do not store secrets.
- **Write safety:** Mutations run in transactions and use validated inputs and parameterized values. Cancellation before commit rolls back the mutation; cancellation after commit cannot undo it. Mutations are not retried automatically—check graph state before repeating one after losing its response.
- **Limits:** The private API caps request bodies at 128 KiB and bounds concurrent active requests at 128. Native queries have a five-second timeout; client request deadlines are 30 seconds normally and 180 seconds for semantic search. See [service limits](operations.md#service-limits) for additional details.
- **Backups and upgrades:** Stop the owner before copying the database and LadybugDB companion files. Preserve the matching ontology YAML and `.ontology.json` manifest; omit the service descriptor and startup lock. Embedding caches are derived and can be rebuilt. Restore to a separate path and port to verify. See [backup and restore](operations.md#back-up-and-restore).

## Programmatic interface and source map

The package's `./core` export exposes `GraphClient`. Its `executeData(input, cwd, signal?)` returns structured results without the agent text cap. `execute(input, cwd, signal?)` returns capped text plus database and truncation metadata. `close()` aborts that client's pending requests without stopping the owner. The working directory determines relative database path resolution, so start a fresh client after changing the selected graph or reloading a changed ontology.

| Component | Responsibility |
| --- | --- |
| [`src/api.ts`](../src/api.ts), [`src/tool-contract.ts`](../src/tool-contract.ts) | Common client facade, graph action schema, input validation, and agent output shaping. |
| [`src/store.ts`](../src/store.ts), [`src/ladybug.ts`](../src/ladybug.ts) | LadybugDB bindings, type and endpoint checks, transactions, graph reads/writes, and snapshots. |
| [`src/config.ts`](../src/config.ts), [`src/ontology.ts`](../src/ontology.ts), [`src/ontology.yaml`](../src/ontology.yaml) | YAML validation, compatibility checks, schema rendering, and built-in ontology. |
| [`src/shared-store.ts`](../src/shared-store.ts), [`src/service.ts`](../src/service.ts), [`src/service-control.ts`](../src/service-control.ts) | Owner discovery, authenticated requests, shared service, and lifecycle commands. |
| [`src/semantic-search.ts`](../src/semantic-search.ts), [`src/embeddings.ts`](../src/embeddings.ts) | Candidate ranking, vector cache, model verification, and local inference. |
| [`src/explorer.ts`](../src/explorer.ts), [`src/web/index.html`](../src/web/index.html), [`src/web/app.js`](../src/web/app.js) | Explorer serving, unified workspace, and catalog controls. |
| [`src/index.ts`](../src/index.ts), [`src/opencode.ts`](../src/opencode.ts), [`src/mcp.ts`](../src/mcp.ts), [`src/cli.ts`](../src/cli.ts) | Pi, OpenCode, MCP, and terminal adapters. |

## What Mnemos does not do

Mnemos does not automatically ingest chats, index code, infer graph facts, discover infrastructure, or verify current deployments. It has no cloud sync, automatic database merging, remote multi-tenant access, raw Cypher interface, general multi-hop query language, live fact history, or built-in undo for committed writes. Treat it as shared memory for explicitly recorded facts, not as the authoritative system for live state.
