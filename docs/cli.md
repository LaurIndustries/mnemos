# Cli reference

## Command CLI

The installed `knowledge-graph` bin is a general-purpose command CLI (not a TUI).
From the checkout use `npm run cli -- ...` or `node scripts/cli.mjs ...`.
It uses runtime `jiti`, the same `GraphClient` validation and lazy `SharedGraphStore`,
and the existing daemon; it does not open a native DB connection of its own.

```bash
knowledge-graph --help
knowledge-graph schema
knowledge-graph schema --human
knowledge-graph --db /tmp/example-graph.lbug upsert-entity project:demo --entity-type Project --name Demo
knowledge-graph --db /tmp/example-graph.lbug upsert-entity repo:demo --entity-type Repo --name Demo --kind generic --local-path /work/demo
knowledge-graph --db /tmp/example-graph.lbug upsert-edge --from project:demo --to repo:demo --edge-type HAS_REPO
knowledge-graph --db /tmp/example-graph.lbug get repo:demo
knowledge-graph --db /tmp/example-graph.lbug search --query demo --filters '{"kind":"generic"}' --limit 20
knowledge-graph --db /tmp/example-graph.lbug neighbors project:demo --direction out
knowledge-graph --db /tmp/example-graph.lbug delete-edge --from project:demo --to repo:demo --edge-type HAS_REPO
knowledge-graph --db /tmp/example-graph.lbug delete-entity repo:demo
knowledge-graph --db /tmp/example-graph.lbug request --input '{"action":"get","id":"project:demo"}'
```

`get`, `neighbors`, `upsert-entity`, and `delete-entity` accept a positional ID or
`--id`. Hyphenated flags map to shared request fields: `--entity-type` →
`entity_type`, `--edge-type` → `edge_type`, `--local-path` → `localPath`,
`--gitlab-url` → `gitlabUrl`. Other fields: `--name`, `--from`, `--to`, `--query`,
`--limit`, `--direction`, `--kind`, `--stage`, `--description`, `--source`.
Use `--attributes '{"replicas":3,"enabled":true}'` and `--filters` for configured
custom scalar attributes; consult `schema` for applicability and required fields.

Raw requests use underscore action names. `request` without `--input`,
`request --input -`, or `--input -` reads one JSON request from stdin.
`--input JSON` also works without a command; with a command its action must match.
Raw input cannot mix with field flags/positional IDs. `--flag=value` is supported.
Deletes are explicit and noninteractive; entity deletion removes incident edges.
There are no implicit deletes or automatic mutation retries.

JSON results are emitted only on stdout (also with explicit `--json`), without the
host-adapter text cap, so large results remain valid JSON. `schema --human` is the
only text result mode. Errors are JSON `{ "error": "..." }` on stderr, with empty
stdout. Exit codes: 0 success, 2 usage/input errors, 1 configuration/store errors,
130 SIGINT, 143 SIGTERM. Store-level semantic constraints use exit 1.
Cancellation cannot roll back a committed mutation; it closes only this client's
requests, never kills the shared daemon.

`--db FILE` and `--ontology FILE` override their shared environment variables
**before** ontology-dependent modules load. Defaults and relative paths follow
[Shared configuration](operations.md#shared-configuration-and-coexistence). `--help` works even
with invalid ontology/environment configuration, without creating DB directories
or spawning a service; `schema` is also lazy and does not start a daemon.
Existing `knowledge-graph-mcp` and `knowledge-graph-refresh` bins are unchanged.

## Tool: `knowledge_graph`

The table describes the default ontology's common fields. Configured custom
entity/edge scalar attributes use `attributes`; exact entity search uses `filters`.
Use `schema` for per-type applicability, enums, immutable and required fields.

| Action | Required fields | Optional fields |
| --- | --- | --- |
| `schema` | — | — |
| `upsert_entity` | `id`, `entity_type`, `name`; `kind` for a new Repo | `description`, `source`; Repo: `localPath`, `gitlabUrl`; Environment: `stage` |
| `upsert_edge` | `from`, `to`, `edge_type` | `description`, `source` |
| `get` | `id` | — |
| `search` | — | `query`, `entity_type`, `kind`, `stage`, `filters`, `limit` |
| `neighbors` | `id` | `direction` (`in`, `out`, `both`), `edge_type`, `limit` |
| `delete_edge` | `from`, `to`, `edge_type` | — |
| `delete_entity` | `id` | — |

Examples of tool arguments:

```json
{"action":"upsert_entity","id":"project:payments","entity_type":"Project","name":"Payments","source":"README.md"}
```

```json
{"action":"upsert_entity","id":"repo:platform/live-app","entity_type":"Repo","name":"Live app","kind":"terragrunt","localPath":"/home/me/git/live-app","gitlabUrl":"git@gitlab.example.com:platform/live-app.git"}
```

```json
{"action":"upsert_entity","id":"repo:modules/app","entity_type":"Repo","name":"App module","kind":"terraform-module","gitlabUrl":"https://gitlab.example.com/modules/app"}
```

```json
{"action":"upsert_edge","from":"project:payments","to":"repo:platform/live-app","edge_type":"HAS_REPO"}
```

```json
{"action":"upsert_edge","from":"repo:platform/live-app","to":"repo:modules/app","edge_type":"CALLS","source":"terragrunt.hcl terraform.source"}
```

```json
{"action":"neighbors","id":"repo:platform/live-app","direction":"out"}
```

```json
{"action":"search","query":"gitlab.example.com","entity_type":"Repo","kind":"terragrunt","limit":10}
```

Create an environment and link a repo using these tool arguments:

```json
{"action":"upsert_entity","id":"environment:payments:prod","entity_type":"Environment","name":"Payments Production","stage":"production","source":"confirmed environment catalog"}
```

```json
{"action":"upsert_edge","from":"repo:platform/live-app","to":"environment:payments:prod","edge_type":"TARGETS","source":"deployment configuration"}
```

Find production environments, then inspect an environment's incoming `TARGETS` edges to find its repos:

```json
{"action":"search","entity_type":"Environment","stage":"production"}
```

```json
{"action":"neighbors","id":"environment:payments:prod","edge_type":"TARGETS","direction":"in"}
```

Or ask Pi: “Remember that the payments project's live-app repo calls the app module repo and targets Payments Production.” Use `/kg` to open the graph explorer, or `/kg schema` to see the database path and a human-readable schema without a model call. It shows relationships as arrows, explains their direction, and lists required/optional attributes. For programmatic inspection, `knowledge_graph` with `action: "schema"` returns named `entities`, `relationships` (explicit `from`/`to` endpoints), `shared_attributes` instead of positional nested arrays. The schema presentation follows the selected YAML ontology (version 5 by default). For IN_ENVIRONMENT, `relationships.IN_ENVIRONMENT.from.entity_type` is an array of the two allowed source types; other relationships retain their single-string source type.

Record context/subscription metadata and explicit environment associations (create the environment first):

```json
{"action":"upsert_entity","id":"k8s-context:platform:prod","entity_type":"K8sContext","name":"platform-prod","source":"confirmed context inventory"}
```

```json
{"action":"upsert_entity","id":"azure-subscription:verified-subscription-id","entity_type":"AzureSubscription","name":"Platform subscription","source":"confirmed Azure subscription inventory"}
```

```json
{"action":"upsert_edge","from":"k8s-context:platform:prod","to":"environment:payments:prod","edge_type":"IN_ENVIRONMENT","source":"confirmed environment mapping"}
```

```json
{"action":"upsert_edge","from":"azure-subscription:verified-subscription-id","to":"environment:payments:prod","edge_type":"IN_ENVIRONMENT","source":"confirmed environment mapping"}
```

Use incoming IN_ENVIRONMENT neighbors of an Environment to find its contexts/subscriptions, or outgoing neighbors of either new type to find its environments. The browser filters include both types and the new relationship, with distinct node colors.

Upserts require the same stable IDs to avoid duplicates. Omitted `description`/`source` preserve existing values; an empty string clears them. Entity upserts always require a name. Source strings are references to evidence, not automatically verified claims. Delete operations are permanent: deleting an entity also removes incident edges. Missing entity IDs are errors; deleting an absent edge between existing compatible endpoints returns `deleted: 0`.

`search` uses case-insensitive substring matching on ID, name, description, local checkout path, and GitLab URL, not vector or full-text relevance ranking. Optional `entity_type`, repo `kind`, and environment `stage` filters are combined with the substring condition. `stage` filters environments, not the repos targeting them; use incoming `TARGETS` neighbors for the latter. Omit the query to list entities. Search and neighbor results are deterministic and limited to 20 by default, maximum 100; hitting the limit may omit more matches. No pagination cursor is provided. Host-adapter text output is capped at 40 KiB / 1500 lines; CLI JSON is not capped. Truncated adapter text ends with a marker; no full-result temporary file is created. Narrow the query or use CLI JSON for complete results.
