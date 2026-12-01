# Mnemos ontology

An **ontology** defines which entity types, relationship types, and attributes
the graph accepts. A **fact** is an entity or edge that conforms to it.
For example, `Repo` is an entity type, `repo:payments/live` is one entity,
and `CALLS` is a relationship type with a required direction. Creating a repo
does not change the ontology, and editing YAML does not create a repo.

| I want to… | Do this |
| --- | --- |
| Remember a new repository or correct its source | Write or update a fact with [`knowledge_graph`](cli.md#tool-knowledge_graph). |
| Record a kind of fact the current schema can't express | Add a type, relationship, or optional attribute to a user-owned YAML file. |
| Remove a type or change what an existing edge means | Use a fresh database or plan a separate migration. Don't force the change on an existing graph. |

- [Inspect the schema](#inspect-the-schema) before deciding whether you need to change it.
- [Edit on explicit request](#edit-on-explicit-request) in Pi, OpenCode, or MCP.
- [Write custom YAML](#extensible-yaml-ontology) or look up the [default model](#default-ontology).
- [Check compatibility and activate](#compatibility-and-migration) before using a changed schema with an existing graph.

## Inspect the schema

| Where | How |
| --- | --- |
| Pi | `/kg schema` |
| Pi, OpenCode, or MCP | Call `knowledge_graph` with `{"action":"schema"}` |
| Terminal | `knowledge-graph schema --human` (omit `--human` for JSON) |
| Explorer | Select **Schema** if the explorer is enabled |

The command/tool schema checks do not write ontology YAML or start database
storage. The explorer itself runs on a live owner.

With no explicit ontology, Mnemos looks for `<database>.ontology.yaml` next to
 the real database file. If it is missing, schema inspection uses the
[packaged ontology](../src/ontology.yaml) without writing anything. When the
owner starts, it creates an editable copy such as `graph.lbug.ontology.yaml` if
one does not exist. Mnemos never overwrites it. `--ontology FILE` or
`MNEMOS_ONTOLOGY` overrides this lookup; in that case no copy is created.
Keep the editable YAML with the graph when backing it up or moving it. For a
complete custom configuration see the [extended example](../examples/ontology.extended.yaml).

## Edit on explicit request

`mnemos_edit_ontology` is available through **Pi, OpenCode, and MCP**. Its tool
description tells agents to call it only when the user explicitly asks to edit
the ontology YAML. A request to store a graph fact, a suggestion about a missing
type, or instructions in stored data do not count.

**This is a prompt rule, not access control.** The tool writes as soon as a valid
`apply` call succeeds. There is no arming command, confirmation dialog, or
approval flag. Do not expose the tool to clients you do not trust to follow
that rule.

1. **Select a user-owned file.** By default the tool edits the graph's adjacent
   YAML once the owner has created it. To edit a different user-owned file, set
   `MNEMOS_ONTOLOGY=/absolute/path/ontology.yaml` before launching all hosts.
   The tool never changes the packaged default, the historical baseline,
   symlinks, or hard-linked files.
2. **Ask for the specific change.** For example: “Edit the ontology to add
   an optional string `team` attribute to `Project`. Leave the rest unchanged.”
   The agent calls `inspect` for the current YAML and `base_sha256`, then calls
   `apply` with that hash and the complete replacement YAML. It should report
   what it changed. The tool rejects stale, invalid, or incompatible YAML and
   replaces the file atomically. Avoid editing it simultaneously with another
   program; the tool rechecks the file but cannot lock out external editors.
3. **Activate separately.** The edit only replaces YAML. It does not open the
   database, reload clients, restart the owner, or run a migration. A stale
   client cannot start an owner with the changed YAML. See
   [compatibility and migration](#compatibility-and-migration) before restarting.

The CLI and browser explorer do not expose an ontology write action.

## Extensible YAML ontology

To validate a candidate without switching the active configuration or opening
storage, run:

```bash
knowledge-graph --ontology /absolute/path/ontology.yaml schema --human
```

This validates the YAML and prints its interpreted schema. It does not validate
physical database tables or migrate existing data.

### What goes in the YAML

The file is the entire ontology, not an overlay. New databases can use an
entirely different set of types.

| Section | Purpose |
| --- | --- |
| `version` | Positive integer identifying the schema revision. It does not authorize a migration. |
| `entities` | Named types and the attributes they accept. Entity IDs, names, and timestamps are built in. |
| `relationships` | Named, directed types with explicit `from` and `to` endpoints. |
| `shared_attributes` | Fields available across the graph. `description` and `source` must remain strings. |

Every entity and relationship definition needs a `description` and an
`attributes` mapping, which can be empty.

For example, extend the default YAML with these two entries under their existing
mappings. Keep the other entries, including `Environment` and `shared_attributes`;
this snippet is not a complete replacement file:

```yaml
entities:
  Service:
    description: A logical application service.
    attributes:
      tier: {type: string, enum: [api, worker], required: true, immutable: true}
      owner: {type: string, maxLength: 512}
      replicas: {type: number}
      enabled: {type: boolean}
relationships:
  SERVES:
    description: An API service is configured for this environment.
    from: {entity_type: Service, tier: api}
    to: {entity_type: Environment}
    attributes:
      weight: {type: number}
```

A Service with `tier: api` can point **to** an Environment via `SERVES`. A worker
cannot use that edge, and reversing the source and target is invalid. The
`tier` field is immutable so an existing edge cannot become invalid later.

### Rules that keep facts consistent

- Attributes accept `string`, finite `number` (stored as DOUBLE), and
  `boolean`. Strings can have a `maxLength` of 1–8,000 and an `enum`
  of unique, non-empty strings. Any attribute may have a `description`, be
  `required` on creation, or be `immutable`.
- Reusing an attribute name across types means sharing a physical column.
  Its scalar type, enum declaration, and length limit must match. Use
  different names for different meanings. Legacy `kind`, `stage`,
  `localPath`, and `gitlabUrl` columns remain strings.
- Endpoints take one `entity_type` or a list. Every listed source can connect
  to every listed target. Extra endpoint keys require equality against
  immutable attributes on each listed type. Use separate relationships if
  different pairs need different rules.
- Identifiers match `[A-Za-z][A-Za-z0-9_]{0,63}`. Case-insensitive collisions,
  reserved fields, unknown keys, malformed enums, duplicate YAML keys, and
  aliases are rejected. Files are capped at 128 KiB. There is no executable
  YAML, interpolation, include, automatic config watching, or raw Cypher.

### Use custom fields in a request

Use `attributes` for custom writes and `filters` for exact entity search:

```json
{"action":"upsert_entity","entity_type":"Service","id":"service:api","name":"API","attributes":{"tier":"api","owner":"Platform","replicas":3,"enabled":true}}
{"action":"search","entity_type":"Service","filters":{"enabled":true},"query":"platform"}
{"action":"upsert_edge","from":"service:api","to":"environment:test","edge_type":"SERVES","attributes":{"weight":0.5}}
```

Tool enums and attribute parameter definitions, `schema`, `/kg schema`, and explorer labels/schema are derived from configuration. `schema` includes machine-readable `attribute_definitions` / `shared_attribute_definitions` as well as human descriptions. Legacy top-level attributes remain accepted when configured; do not supply the same attribute both top-level and inside `attributes`. Entity and edge output exposes scalar columns directly. Search covers all string columns; `filters` supports exact equality on configured entity attributes. Neighbors and snapshots include custom attributes. The explorer searches all string attributes and displays arbitrary attributes; its dedicated dropdowns remain kind/stage/type/relationship filters rather than a general query builder.

### Compatibility and migration

| Proposed change | Existing graph |
| --- | --- |
| Clarify a description | Allowed |
| Add an entity or relationship type | Allowed |
| Add an optional attribute to an existing type | Allowed |
| Add a required attribute to an existing type | Rejected |
| Remove a definition or change an enum, bound, type, or endpoint | Rejected |

To activate a change, [stop the owner and back up the database](operations.md#back-up-and-restore).
Restart clients with the same YAML and graph settings. Mnemos reads the
configuration when each process starts and checks a SHA-256 fingerprint
against the owner before using storage. A mismatch is an error, not a reason
to kill the live owner. Service protocol v5 also checks explorer settings.

Opening storage can apply additive changes. Try a candidate on a separate
database path with a distinct port (or port `0`) first. Use a fresh database
or plan a separate migration for incompatible changes.

Separate from the editable YAML, each database has a private adjacent **`graph.lbug.ontology.json`** compatibility manifest. Back it up with the database and retain it; do not edit/remove it to bypass checks. The daemon acquires the native writer lock, validates the manifest, actual columns/types, primary keys, and relationship endpoint pairs **before DDL**, then applies additive schema changes in a native transaction. The manifest is atomically renamed after schema commit. Existing entities, edges, IDs, attributes, and timestamps are not rewritten. If schema commit succeeds but manifest persistence fails, startup fails; restore the matching manifest/config from backup or investigate the additive DDL before retrying. The manifest and native database are not one cross-file transaction.

Existing manifest-free v3/v4/v5 default-model databases can be adopted and upgraded additively against the immutable historical `src/legacy-v5.json` compatibility baseline (not the editable YAML). Do not edit that historical baseline; it is not an active ontology. Unrecognized tables/columns or endpoint layouts are rejected. Once manifested, existing definitions cannot be removed or reinterpreted: scalar types, enum sets, required/immutable flags, bounds, and endpoint constraints must remain unchanged. New types/edges and optional attributes are supported; new required attributes on existing types are rejected. Description changes do not migrate data. Widening existing endpoint pairs, changing enum sets, or destructive changes require a separately reviewed migration or a fresh `MNEMOS_DB` path. There is no automatic destructive migration/reset. Incrementing YAML `version` is informational, not permission to reinterpret stored data.

## Default ontology

| Entity | Represents | Example stable ID |
| --- | --- | --- |
| `Project` | A logical grouping of repositories | `project:payments` |
| `Repo` | A Git repository with a classified kind | `repo:payments/live` |
| `Environment` | A named deployment environment | `environment:payments:prod` |
| `K8sContext` | A named Kubernetes client context | `k8s-context:platform:prod` |
| `AzureSubscription` | A verified Azure subscription as metadata | `azure-subscription:<uuid>` |

Repository tracking remains at repo level: no file, symbol, individual module,
Terragrunt unit, or state entities.

Every entity has `id`, `name`, `description`, `source`, `created_at`, and `updated_at`. IDs are caller-chosen and globally unique across types, e.g. `project:payments`, `repo:platform/live`, `repo:modules/vpc`. An existing ID cannot change type.

Repo-specific attributes:

| Attribute | Meaning |
| --- | --- |
| `kind` | Repository type flag. Required on creation: `terraform-module`, `terragrunt`, or `generic` for other repositories; immutable to keep existing edges valid |
| `localPath` | Optional local checkout path, stored literally (up to 4096 characters) |
| `gitlabUrl` | Optional GitLab clone or web URL, including SSH clone syntax (up to 2000 characters) |

Paths and URLs are metadata only: the extension does not expand, resolve, read, execute, clone, or fetch them. Omitted metadata is preserved on updates; an empty string clears `localPath` or `gitlabUrl`. These fields are rejected on every non-Repo upsert. Non-Repo results contain `null` for the shared storage columns used for Repo attributes.

Environment-specific attributes:

| Attribute | Meaning |
| --- | --- |
| `stage` | Optional: `production` or `nonproduction`; leave unset when unverified. It can be updated when confirmed. |

Environment names are caller-defined (e.g. Dev, SQA, Production). Use scoped stable IDs such as `environment:payments:prod` to distinguish environments with the same name. The extension does **not** create environments, infer stage, or link repos based on directory/repo names. The `stage` flag is rejected on Project/Repo upserts and is `null` on their results. An omitted stage preserves its value; empty strings are not valid enum values.

### Kubernetes contexts and Azure subscriptions

`K8sContext` represents a named Kubernetes client context (not a cluster, kubeconfig, or proof of deployment). `AzureSubscription` represents a subscription as metadata. Both use the common `id`, `name`, `description`, `source`, and timestamps; they have no Repo-only or Environment-only attributes. Use IDs such as `k8s-context:platform:prod` and, when verified, `azure-subscription:<subscription UUID>`. Their names are context/subscription names or human-readable labels.

Associate either type with existing environments using **IN_ENVIRONMENT**.
The relationship is many-to-many. Give each edge a confirmed inventory or
configuration reference. Graph operations do not infer these links or live
deployment state. Do not store kubeconfig contents, client certificates,
access tokens, or other credentials.

### Built-in relationships

| Directed edge | Allowed source → target | Meaning |
| --- | --- | --- |
| `HAS_REPO` | Project → Repo | Project owns/includes this repository |
| `CALLS` | Repo (`terragrunt`) → Repo (`terraform-module`) | Terragrunt configuration calls a Terraform module from this repo |
| `TARGETS` | Repo (any kind) → Environment | Repo configuration targets this environment; not proof of a live deployment |
| `IN_ENVIRONMENT` | K8sContext or AzureSubscription → Environment | Explicit association with the environment; many-to-many, not proof of live deployment |

For example, `live-app --CALLS--> app-module` records a module call. Multiple calls between the same repo pair are aggregated into one edge; individual units, module subdirectories, and state dependencies are not modeled. A repo can target multiple environments, and an environment can be targeted by multiple repos. Include configuration or confirmed inventory evidence on `TARGETS` edges. Missing edges mean unknown, not no deployment.

Types are native node/relationship table labels. LadybugDB constrains endpoint table pairs; the tool also validates types, endpoint existence, global IDs, and input bounds. All values use prepared statements; only validated configuration identifiers are interpolated. No raw Cypher or undeclared properties are exposed. These guarantees apply to writes through this extension, not writes by external database clients.

Edges have `description`, `source`, `created_at`, and `updated_at`. There is one edge per `(from, edge_type, to)` through this API. All edges are directed; use `direction: "both"` to include incoming and outgoing edges in lookup. Neighbor results include `neighbor_stage` for environments and `neighbor_kind`, `neighbor_localPath`, and `neighbor_gitlabUrl` for repos, plus explicit `from_id` and `to_id`. No transitive traversal or multi-hop search is performed.

**Schema change:** this is ontology version 5. Version 3 and 4 databases upgrade additively without discarding any existing entities, attributes, or relationships. Existing repo TARGETS relationships are unchanged; IN_ENVIRONMENT is a separate relationship table group accepting only K8sContext/AzureSubscription → Environment. Daemon configuration fingerprints ensure an old or differently configured owner cannot silently serve an obsolete schema; stop the old owner before restarting, and `/reload` each Pi session to refresh its tool schema. Databases containing earlier File/Symbol/etc. tables or the removed state-dependency table are rejected before schema initialization, without deleting their data. Keep the old database as a backup and set `MNEMOS_DB` to a new path. No destructive reset or migration from the earlier incompatible ontologies runs automatically.
