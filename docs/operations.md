# Run Mnemos locally

Choose what shares a graph, decide whether to enable the browser explorer, and
know how to stop and back up the database before you upgrade.

## Rename settings from 0.3.1

Mnemos 0.4.0 uses `MNEMOS_*`. Version 0.3.1 and earlier use the names in the
left column. When upgrading, preserve the values and
replace the names in your shell, MCP configuration, and scheduled jobs.

| 0.3.1 and earlier | 0.4.0 and later |
| --- | --- |
| `PI_KNOWLEDGE_GRAPH_DB` | `MNEMOS_DB` |
| `PI_KNOWLEDGE_GRAPH_ONTOLOGY` | `MNEMOS_ONTOLOGY` |
| `PI_KNOWLEDGE_GRAPH_PORT` | `MNEMOS_PORT` |
| `PI_KNOWLEDGE_GRAPH_EXPLORER` | `MNEMOS_EXPLORER` |
| `PI_KNOWLEDGE_GRAPH_NODE` | `MNEMOS_NODE` |

Unset every old name before restarting clients. Mnemos 0.4.0 rejects old names
even if empty or set alongside the replacement; it will not fall back to another
database. `PI_CODING_AGENT_DIR` and the default database path are unchanged.
No database files need to move.

## Shared configuration and coexistence

Clients sharing a database must use the same path and ontology. The owner
uses `MNEMOS_PORT`, `MNEMOS_EXPLORER`, `MNEMOS_SEMANTIC`, and `MNEMOS_NODE`
when started from the CLI; clients discover the existing endpoint.

| Setting | Default | Use it to… |
| --- | --- | --- |
| `MNEMOS_DB` | `~/.pi/agent/knowledge-graph/graph.lbug` | Select a database; use an absolute path across hosts. |
| `MNEMOS_ONTOLOGY` | `<database>.ontology.yaml` | Override the adjacent [ontology](ontology.md), which is created from built-in definitions at first service startup. Relative overrides use the process working directory. |
| `MNEMOS_PORT` | `7450` | Change the loopback port. `0` requests an ephemeral port. |
| `MNEMOS_EXPLORER` | On | Set to `0` before starting the owner to disable the unauthenticated, read-only explorer. |
| `MNEMOS_SEMANTIC` | On | Set to `0` before starting the owner to disable [local semantic search](cli.md#semantic-search). |
| `MNEMOS_NODE` | Host Node executable, or `node` on `PATH` under Bun | Select the Node executable that runs the database owner. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Change the root for the default database in every host, even without Pi installed. |

Mnemos uses one database owner per canonical file path. Different clients of
that file share one writer queue; symlink aliases do not create a second owner.
If a running owner uses a different ontology, clients report the mismatch instead
of replacing it. Reload clients to pick up environment changes; reload alone
does not stop or reconfigure the owner.

## Storage

Use the default to share memory across your working directories. Use distinct
files when you want project isolation:

```bash
export MNEMOS_DB="$HOME/.local/share/mnemos/payments.lbug"
MNEMOS_PORT=8123 knowledge-graph service start
pi
```

Relative database paths resolve against the session working directory for agent
tools and the process directory for MCP or CLI. Independent owners need distinct
ports, or port `0`. Use `1`–`65535` for a fixed port. A collision is an error,
not a silent fallback. Use project-scoped IDs in shared graphs, and
exclude databases and their companion files from Git.

Mnemos does not move or merge existing databases. Older Pi installations may
have a graph at `<session cwd>/.pi/knowledge-graph/graph.lbug`; select that exact
file if you want to use it. Inspect the schema before opening an old graph and
read the [migration notes](ontology.md#compatibility-and-migration).

Graph writes outlive the session. `/tree`, `/fork`, and reload do not undo them.
There is no encryption or automatic expiry. Don't store tokens, credentials,
or sensitive file contents. New storage directories are requested with mode
`0700`; existing directories retain their permissions.

## Graph explorer

The local read-only explorer is on by default. On a trusted machine, run
`knowledge-graph service start`. Then run
[`knowledge-graph explorer`](cli.md#open-the-browser-explorer) to open the
browser, or add `--url` to print the address without launching a browser.

In Pi, `/kg` opens an already-enabled explorer and `/kg url` prints its
address. `/kg schema` does not need the owner. Pi's print, JSON, and RPC modes
never launch a desktop app. These commands do not change the service settings.

**Anyone on the local machine can read the graph while the explorer is on.**
It has no login and no write controls. Don't expose it publicly or enable it
where other users should not see the graph. Tool API routes on the same port
remain authenticated.
On a shared machine, use `MNEMOS_EXPLORER=0 knowledge-graph service start`
(or `service restart` if it is already running). The owner keeps its current
setting until restarted.

### Investigation

The workspace opens on the running owner's full local snapshot. Select a node to
inspect it, then choose **Focus entity** to investigate its neighborhood.
Search by name, alias, repository path, or external ID (`Ctrl/Cmd+K`), then select
a directed relationship in **Graph** or **Table** to inspect its sources. Filter by
environment and relationship type, expand one hop at a time (up to 40
neighborhood relationships), or choose **Show dependents** to trace incoming
`depends on` relationships. Traces stop after five hops or 100 visited entities
and disclose partial results. The canvas requires WebGL 2; **Table** works without it.

The live snapshot supplies stored source references and recorded timestamps, not
verified evidence revisions or historical claims. **As of date** queries
effective time at 00:00 UTC using start-inclusive, end-exclusive intervals.
Unknown validity is listed separately in **Table**, not inferred from recorded
time. **Copy view link** preserves the workspace, selection, and filters without
including evidence excerpts. A link does not publish the graph or grant access;
it may still contain search terms, entity IDs and other scope identifiers.

### Try the Payments demo

Choose **Try demo** in the top bar, or append `?workspace=payments-demo` to the
explorer URL. The demo uses built-in synthetic data and does not write to the
live graph.

1. Search for `payments` and select `payments-api`. In **Graph**, select the
   **depends on** arrow to `event-bus`, or select the same row in **Table**.
2. In the inspector, open the supporting reference from
   `deploy/values-prod.yaml` at revision `a4d19ef`. **Open source** highlights
   lines 18–20. The disputed claim also shows a contradicting reference.
3. Focus `event-bus`, set **Environment** to `production`, choose **Show
   dependents**, and select `payments-worker` to highlight the two-hop path
   through `payments-api`.
4. Refocus `payments-api`, then compare **Table** as of `2025-03-04` and
   `2025-03-05`. **Timeline** shows the superseded ownership claim and separates
   its effective date from when it was recorded.

### Graph overview

The catalog and investigation share a single workspace. Old `overview.html`
bookmarks open the same tool. Use these controls to browse the snapshot:

- Search names, IDs, descriptions, paths, URLs, and other string attributes.
  Every search term must match; name matches appear first, with connected entities
  listed separately. Filter entities by type, repository kind, or stage. Use
  **Relationships** to choose which relationship types the graph draws.
- Select a node or arrow to inspect attributes, evidence, and incoming or
  outgoing relationships. Following a relationship can reveal an entity without
  clearing your filters. **Back** and **Forward** restore the selection and filters.
- **Focus entity** shows a neighborhood with expandable relationships.
  **All entities** returns to the filtered overview.
- The default **Type clusters** layout groups entities by type. Each type,
  including custom types, gets a stable color generated from its name.
  Switch **Layout** to **Connections** to group by links instead. Use
  **Fit graph**, **Re-layout**, or the zoom buttons to adjust the view.
  The Sigma.js canvas requires WebGL 2; the entity list and details panel work
  without it, support keyboard navigation, and page through large result sets.
- Use **Schema** to see what the graph accepts and **Refresh** after writes from
  other clients.

The explorer shows at most **20,000 entities and 20,000 relationships** between
those entities. Filters operate within that snapshot, and the interface reports
truncation. The separate authenticated client snapshot retains its existing
limits. There is no background polling or live telemetry. Assets are served
locally, without a CDN. Source links are opened only when clicked. The explorer
uses the same owner and queue as the tools; it cannot mutate facts. For a trusted remote machine, use an explicit
SSH port forward rather than opening the service to the network.

## Shared service lifecycle and safety

Start the detached Node owner with `knowledge-graph service start` before using
Pi, OpenCode, MCP, graph commands, or the explorer. None of those clients start
or stop the owner. Schema inspection works offline. The owner stays up without
an idle timeout or automatic indexing.

When upgrading from 0.6.1 or earlier, update both the CLI and your agent
adapters. Older adapters may still auto-start an owner. Restart the owner
explicitly after upgrading; on a shared machine, pass `MNEMOS_EXPLORER=0` if
you do not want the browser UI enabled.

On Linux, use `knowledge-graph service status` to check the selected owner and
`knowledge-graph service stop` to stop it. Add `--db FILE` for a non-default
database. Before restarting, finish any work in progress in other clients. Wait for `service stop` to finish before
copying the database. See the [CLI lifecycle commands](cli.md#manage-the-shared-service).

If the CLI can't verify a live owner, it will not signal it. If you need to
stop it manually, independently verify that the PID in `<database>.service.json`
belongs to the expected Mnemos process before sending `SIGTERM`. Don't share
the descriptor; it contains the owner's bearer token.

If a process is dead, an explicit `service start` can recover its stale descriptor. Mnemos
will not kill a live but unresponsive owner or bypass LadybugDB's writer lock.
An atomic startup lock with heartbeat and stale recovery prevents competing
owners from starting at the same time. Coordinate a shutdown before changing
ports, switching explorer or semantic search settings, or applying an ontology upgrade.

## Back up and restore

1. [Stop the shared owner](#shared-service-lifecycle-and-safety). Closing one
   agent session is not enough.
2. Copy the database and its LadybugDB companion files, including the adjacent
   `<database>.ontology.json` compatibility manifest. Preserve the matching
   `<database>.ontology.yaml` (or the explicit ontology override). If renaming
   the database, rename the adjacent YAML to match. Do not copy
   `.service.json` or `.service-start.lock` artifacts.
3. Restore into a separate path first and verify it with the matching ontology.
   Use a separate port (or `0`) while testing the restore. Never modify the
   compatibility manifest to force a schema change.

## Semantic search cache

The owner caches verified model files under `$XDG_CACHE_HOME/mnemos/models`
(or `~/.cache/mnemos/models`). Per-entity vectors are stored separately beside
the graph in `<database>.embeddings/`. Treat them as derived graph data, not
anonymized content. They are not required for a backup or relocation. With the
owner stopped, you can delete either cache; it will be rebuilt on demand.
Entity updates and deletes invalidate that entity's cached vector.

## Service limits

| Area | Limit or behavior |
| --- | --- |
| Network | Binds only to `127.0.0.1`. Explorer requests check Host and Origin and use a restrictive content security policy. Private tool API requests require the exact Host and bearer token and reject browser Origin headers. |
| API | Fixed graph actions, bounded snapshots, and health. No raw Cypher, arbitrary database paths, or shutdown endpoint. The private request body is capped at 128 KiB and the active queue at 128 requests. |
| Credentials | Owner discovery metadata (`<database>.service.json`) is written with mode `0600` and contains the PID, port, protocol version, and bearer token. Treat it as a credential. |
| Timeouts | Native queries have a five-second timeout. The client request deadline is 30 seconds (180 seconds for semantic search). Cancellation is checked before work and commit, but cannot immediately interrupt a native query or roll back a committed mutation. |
| Retries | Mutations are not automatically retried. If a response is lost, check whether it committed before issuing the write again. |
| Memory and output | The native buffer pool is capped at 256 MiB with two query threads; that is not a total process memory cap. Graph tool text is capped at 40 KiB/1,500 lines and marked when clipped. CLI JSON is not clipped. |

The service has no remote, multi-tenant mode.
