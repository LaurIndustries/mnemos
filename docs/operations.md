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

Set these variables before starting Pi, OpenCode, MCP, or the CLI. Hosts sharing
a database must agree on the ontology, port, and explorer settings.

| Setting | Default | Use it to… |
| --- | --- | --- |
| `MNEMOS_DB` | `~/.pi/agent/knowledge-graph/graph.lbug` | Select a database; use an absolute path across hosts. |
| `MNEMOS_ONTOLOGY` | `<database>.ontology.yaml` | Override the adjacent [ontology](ontology.md), which is created from built-in definitions at first service startup. Relative overrides use the process working directory; the edit tool requires overrides to be absolute. |
| `MNEMOS_PORT` | `7450` | Change the loopback port. `0` requests an ephemeral port. |
| `MNEMOS_EXPLORER` | Off | Set to `1` to serve the unauthenticated, read-only explorer. |
| `MNEMOS_SEMANTIC` | On | Set to `0` before starting the owner to disable [local semantic search](cli.md#semantic-search). |
| `MNEMOS_NODE` | Host Node executable, or `node` on `PATH` under Bun | Select the Node executable that runs the database owner. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Change the root for the default database in every host, even without Pi installed. |

Mnemos uses one database owner per canonical file path. Different clients of
that file share one writer queue; symlink aliases do not create a second owner.
If a running owner has different settings, clients report the mismatch instead
of replacing it. Reload clients to pick up environment changes; reload alone
does not stop or reconfigure the owner.

## Storage

Use the default to share memory across your working directories. Use distinct
files when you want project isolation:

```bash
MNEMOS_DB="$HOME/.local/share/mnemos/payments.lbug" \
MNEMOS_PORT=8123 pi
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

On a trusted machine with Mnemos 0.5.0 or later, run
[`knowledge-graph explorer`](cli.md#start-the-browser-explorer) to opt in,
start the owner if needed, and open the browser. Add `--url` to print the address without launching a browser.

In Pi, `/kg` explicitly opts in and opens the explorer;
`/kg url` opts in and prints the address without launching a browser. `/kg schema`
does neither. Pi's print, JSON, and RPC modes never launch a desktop app.

The owner stays opted in until you stop it, even after the CLI exits or Pi
shuts down. Neither command changes your environment or account settings.
Use `MNEMOS_EXPLORER=1` on subsequent clients, including CLI invocations,
or stop the owner and start it with the explorer off. In a new Pi session,
`/kg` or `/kg url` can opt that session in again. If a private owner is already
running, an explorer command refuses to replace it; stop it before opting in.

With version 0.4.0, set `MNEMOS_EXPLORER=1` before the owner starts, then open
`http://127.0.0.1:7450/` with the default port or run `/kg` in Pi.

**Anyone on the local machine can read the graph while the explorer is on.**
It has no login and no write controls. Don't expose it publicly or enable it
where other users should not see the graph. Tool API routes on the same port
remain authenticated.
Changing this flag requires a coordinated owner restart; an older owner that was
already serving the explorer continues doing so until stopped.

- Search names, IDs, descriptions, paths, URLs, and other string attributes.
  Filter by entity type, relationship, repository kind, or environment stage.
- Select a node or arrow to inspect attributes, evidence, and incoming or
  outgoing relationships. Use the entity list for keyboard navigation.
- Focus the selected node's neighborhood, adjust the layout, or use **Schema**
  to see what the graph accepts. Use **Refresh** after writes from other clients.

The explorer shows at most **1,000 entities and 4,000 relationships** between
those entities. Filters operate within that snapshot, and the interface reports
truncation. There is no background polling or live telemetry. Assets are served
locally, without a CDN. GitLab links are opened only when clicked. The explorer
uses the same owner and queue as the tools; it cannot mutate facts but starting
its owner can initialize storage. For a trusted remote machine, use an explicit
SSH port forward rather than opening the service to the network.

## Shared service lifecycle and safety

The first operation that needs data starts the detached Node owner. Schema
inspection alone does not start it. Starting the explorer from the CLI or
starting an opted-in Pi session can also start the owner. Closing a session closes only that client;
the owner stays up without an idle timeout or automatic indexing.

On Linux, use `knowledge-graph service status` to check the selected owner and
`knowledge-graph service stop` to stop it. Add `--db FILE` for a non-default
database. Before stopping or restarting, pause other clients so they don't
automatically start another owner. Wait for `service stop` to finish before
copying the database. See the [CLI lifecycle commands](cli.md#manage-the-shared-service).

If the CLI can't verify a live owner, it will not signal it. If you need to
stop it manually, independently verify that the PID in `<database>.service.json`
belongs to the expected Mnemos process before sending `SIGTERM`. Don't share
the descriptor; it contains the owner's bearer token.

If a process is dead, the next request can recover its stale descriptor. Mnemos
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

The service has no remote, multi-tenant mode. Control which agents can call
`mnemos_edit_ontology` at the host level if you don't trust them to follow its
[explicit-request instruction](ontology.md#edit-on-explicit-request).
