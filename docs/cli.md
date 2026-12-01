# CLI and tool reference

Use `knowledge_graph` in agent sessions or `knowledge-graph` in a terminal to
query and change graph facts. Use `mnemos_edit_ontology` only when the user
asks to change the YAML schema itself. Facts and schema are separate. To
connect either tool over stdio, see the [MCP install guide](mcp.md).

## Command-line usage

Use `knowledge-graph` after installing the package. In a checkout, replace it
with `node scripts/cli.mjs` or run `npm run cli -- <arguments>`. To try these
operations without touching your default database, use the
[scratch graph walkthrough](getting-started.md#try-it-from-the-terminal).

```bash
knowledge-graph --help
knowledge-graph schema --human
knowledge-graph upsert-entity project:demo --entity-type Project --name Demo
knowledge-graph upsert-entity repo:demo --entity-type Repo --name Demo --kind generic
knowledge-graph upsert-edge --from project:demo --to repo:demo --edge-type HAS_REPO
knowledge-graph neighbors project:demo --direction out
knowledge-graph search --filters '{"kind":"generic"}' --limit 20
knowledge-graph request --input '{"action":"get","id":"project:demo"}'
```

With the exception of `schema`, the data commands above use or start the shared
owner. Use `--db FILE` and `--ontology FILE` to override the corresponding
[environment settings](operations.md#shared-configuration-and-coexistence)
before the CLI loads the ontology. `--help` works without valid settings or an
ontology; `schema` validates the configured ontology without opening storage.
By default the owner creates an editable `<database>.ontology.yaml` at startup
from the built-in definitions, unless the file already exists.

### Manage the shared service

```bash
knowledge-graph service start
knowledge-graph service status
knowledge-graph service stop
MNEMOS_SEMANTIC=0 knowledge-graph service restart
```

All four commands accept `--db FILE`. `start` and `restart` load the configured
ontology (`--ontology FILE` overrides it); `status` and `stop` do not require a
working ontology or create a database. `status` reports `running`, `stopped`,
`stale` (the recorded process is gone), or `unverified` (the recorded process
could not be confirmed). It never prints the owner's token.

`start` reuses a compatible running owner. `stop` is a no-op if no live owner
is recorded. On Linux, `stop` and `restart` verify the live owner and wait for
graceful shutdown without forcing a kill. `restart` then starts the owner with
the current settings, including `MNEMOS_SEMANTIC` and `MNEMOS_EXPLORER`.
[Pause other clients first](operations.md#shared-service-lifecycle-and-safety).

### Start the browser explorer

This command is available in Mnemos 0.5.0 and later. From source, run
`node scripts/cli.mjs explorer`.

```bash
knowledge-graph explorer
knowledge-graph explorer --url
knowledge-graph explorer --db /absolute/path/to/graph.lbug
```

`explorer` opts in to the local, unauthenticated read-only UI, starts or reuses
an explorer-enabled owner, and tries to open your default browser. It prints
JSON with the `url` and an `opened` flag. If the opener fails, the owner stays
running and you can open the printed URL manually. `--url` prints just the URL
and never invokes a browser.

This command won't replace an existing owner with the explorer disabled.
Other clients using this database must run with `MNEMOS_EXPLORER=1` to match.
See [explorer privacy and operation](operations.md#graph-explorer).

### Flags and JSON input

- Command names and field flags use hyphens. JSON uses the action and field
  names in the table below. For example, `--entity-type` maps to `entity_type`,
  `--edge-type` to `edge_type`, `--local-path` to `localPath`, and `--gitlab-url`
  to `gitlabUrl`. `--flag=value` is supported.
- `get`, `neighbors`, `upsert-entity`, and `delete-entity` accept one positional
  ID or `--id`. Other fields include `--name`, `--from`, `--to`, `--query`,
  `--limit`, `--direction`, `--kind`, `--stage`, `--description`, and `--source`.
  Pass custom values via `--attributes '{"replicas":3,"enabled":true}'` or
  query them with `--filters JSON`, based on the configured ontology.
- `request` with no input flag, `request --input -`, and `--input -` read one
  JSON request from stdin. `--input JSON` also works without a command. If you
  also name a command, its action must match the JSON. Don't mix raw JSON with
  positional IDs or field flags.

Fields are action-specific, even with raw JSON. For example, `get` only
accepts `id`, `schema` takes no fields, `search` takes filters but not
`attributes`, and `upsert_entity` takes attributes but not `filters`.
Required identity fields must be non-blank; unexpected fields are rejected
rather than ignored. This also applies to the MCP graph tool and other adapters.

### Output and exit status

Successful results are JSON on stdout (`--json` is optional). Exceptions:
`schema --human` prints readable text and `explorer --url` prints a bare URL.
A browser launch failure is reported as a warning alongside the usable URL.
Other errors are JSON of the form `{"error":"…"}` on stderr with empty stdout.
CLI JSON is not subject to the agent tool's output cap.

| Exit | Meaning |
| --- | --- |
| `0` | Success |
| `2` | Usage or input error |
| `1` | Configuration or store error, including graph constraints |
| `130` / `143` | Interrupted by `SIGINT` / `SIGTERM` |

Commands do not ask for confirmation or retry mutations. Closing the CLI does
not stop the detached graph owner. Cancellation does not undo a committed write.
If the explorer is already ready when interrupted, the CLI still reports its URL.

## Tool: `knowledge_graph`

Read and write facts using the selected [ontology](ontology.md). The table uses
the built-in model; call `schema` to see the actual per-type rules. Configured
custom scalar values go in `attributes` for writes and `filters` for exact
search matches.

| Action | Required fields | Common optional fields |
| --- | --- | --- |
| `schema` | — | — |
| `get` | `id` | — |
| `search` | — | `query`, `entity_type`, `kind`, `stage`, `filters`, `limit` |
| `semantic_search` | `query` | `entity_type`, `kind`, `stage`, `filters`, `limit` |
| `neighbors` | `id` | `direction` (`in`, `out`, `both`), `edge_type`, `limit` |
| `upsert_entity` | `id`, `entity_type`, `name`; `kind` for a new Repo | `description`, `source`, `attributes`; Repo: `localPath`, `gitlabUrl`; Environment: `stage` |
| `upsert_edge` | `from`, `to`, `edge_type` | `description`, `source`, `attributes` |
| `delete_edge` | `from`, `to`, `edge_type` | — |
| `delete_entity` | `id` | — |

### Record a relationship with evidence

Create both endpoints before linking them. For example, a Terragrunt repo can
point to a Terraform module repo using `CALLS`:

```json
{"action":"upsert_entity","id":"repo:payments/live","entity_type":"Repo","name":"Payments live","kind":"terragrunt"}
```

```json
{"action":"upsert_entity","id":"repo:modules/api","entity_type":"Repo","name":"API module","kind":"terraform-module"}
```

```json
{"action":"upsert_edge","from":"repo:payments/live","to":"repo:modules/api","edge_type":"CALLS","source":"terragrunt.hcl:12"}
```

Reuse stable IDs to update rather than duplicate facts. Omitted `description`
and `source` are preserved; an empty string clears them. A source is a reference
for the reader to check, not an independently verified claim.

### Query a relationship in the right direction

This asks which repositories target a known environment. Use `direction: "in"`
because a `TARGETS` edge points *from* a repository *to* an environment:

```json
{"action":"neighbors","id":"environment:payments:prod","edge_type":"TARGETS","direction":"in"}
```

Use the same pattern with `IN_ENVIRONMENT` to find associated Kubernetes
contexts and Azure subscriptions. The `stage` filter only matches environments;
it does not find the repositories that point to them. `schema` returns named
`entities`, `relationships` with explicit endpoints, and `shared_attributes`.
For `IN_ENVIRONMENT`, the source endpoint lists both allowed types in an array.
In `neighbors`, edge attributes that collide with metadata such as `from_id` or
`neighbor_id` appear under `edge_attributes`; other edge attributes stay flat.

### Semantic search

Local semantic search is enabled by default. To disable it, set
`MNEMOS_SEMANTIC=0` when starting or restarting the shared graph owner.
If an earlier owner was started with semantic search disabled, run
`knowledge-graph service restart` with `MNEMOS_SEMANTIC` unset.

```bash
knowledge-graph semantic-search --query 'services that handle customer payments' --limit 5
```

Agent clients can send `{"action":"semantic_search","query":"services that handle customer payments","limit":5}`.
The response contains `matches`, each with an `entity` and a cosine similarity
`score` (higher is closer, not a confidence value). Exact filters apply before
ranking; narrow them if more than 1,000 entities match. Semantic search uses
entity names, descriptions, types, IDs and other string attributes except
source references and timestamps. Long text is truncated. It does not search
relationships. Use `search` for exact terminology or IDs.

The first nonempty search downloads a pinned, quantized English MiniLM model
and tokenizer (~24 MB) from Hugging Face. Inference runs inside Mnemos with the
optional npm runtime (~145 MB installed); neither queries nor entity text are
sent to a provider. Subsequent searches use cached model files and persist
entity embeddings locally. The first search over uncached entities can be slow.

### Limits and destructive operations

`search` is case-insensitive substring matching on string attributes such as ID,
name, description, checkout path, and GitLab URL. Omit `query` to list matching
entities. Search, semantic search and neighbors default to 20 results and cap
at 100, with no pagination cursor. Agent graph
results are capped at 40 KiB/1,500 lines and marked when clipped. Narrow the
query or use CLI JSON for complete results within the action's limit. For a
clipped schema, run `knowledge-graph schema` with the same ontology settings.

Deletes are permanent. Deleting an entity also deletes incident edges. Missing
entity IDs are errors; deleting an absent edge between existing compatible
endpoints returns `deleted: 0`.

## Tool: `mnemos_edit_ontology`

Available in Pi, OpenCode, and MCP. The tool instructs agents to use it only
when the user explicitly asks to edit ontology YAML, not to add a graph fact.
This is a prompt rule, not access control: valid edits apply without a dialog.

| Action | Input | Result |
| --- | --- | --- |
| `inspect` | `{"action":"inspect"}` | Configured path, current YAML, and `base_sha256` |
| `apply` | `action: "apply"`, the `base_sha256` from `inspect`, and complete replacement `yaml` | Whether the file was replaced; leaves the database and owner unchanged |

The target is the configured, user-owned YAML file. The tool rejects stale or
incompatible edits and cannot edit the packaged default. Follow the
[ontology editing and activation guide](ontology.md#edit-on-explicit-request).
