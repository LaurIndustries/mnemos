# Refresh infrastructure facts

Use refresh when you want Mnemos to pick up changes from local infrastructure
configuration without asking an agent to re-enter every fact. Start with a
preview. The scanner reads selected local inventories; it does not audit live
deployments or discover arbitrary custom ontology types.

## Configure your sources

Copy [the example refresh configuration](../scripts/refresh.config.example.json)
and set your checkout roots and verified mappings. The default configuration is
`~/.pi/agent/knowledge-graph/refresh.config.json`; use `--config` to select another
file. Paths inside the configuration resolve relative to that file, and `~/`
expands to your home directory. No company-specific mappings are assumed.

## Preview, then apply

```bash
knowledge-graph-refresh --config /path/to/refresh.config.json --dry-run
knowledge-graph-refresh --config /path/to/refresh.config.json --apply
```

In a source checkout, use `node scripts/refresh.mjs` in place of
`knowledge-graph-refresh`. Dry run is the default; it writes a report, not graph
facts or ownership state. Reading the graph can start its local database owner.
Read the report before your first `--apply`, especially the proposed removals,
missing unmanaged facts, and failures. `--help` lists additional options.

The tool uses the same database, ontology, and port settings as the agent
adapters. Use `--db`, `--state`, and `--report-dir` to override locations. Give
each independent graph its own state file and port (or port `0`). Reports go to
`refresh-reports/` beside the state file by default.

## What it reads

| Source | What Mnemos records |
| --- | --- |
| Local Git checkouts | Checkout paths, origin metadata, and repository kind. Existing IDs are reused by checkout path; duplicate origins remain distinct. Mixed Terraform/Terragrunt repositories need an explicit `repoKinds` override. |
| Terragrunt | Static module sources, including local checkouts and Git sources with subdirectory or ref suffixes. No remote fetches, individual unit entities, or state discovery. Caches, `.git`, `.pi`, `node_modules`, and build/vendor directories are excluded. |
| Environment declarations | Literal `env` values, or an explicitly declared `environment` matching an existing name. Directory names and deployment stage are not inferred. A `TARGETS` edge is not evidence of a live deployment. |
| Kubernetes contexts | Context names and cluster references from `kubectl config view`, without cluster contact or stored credentials. `kubeconfigDirectories`, `kubeconfigFiles`, and `KUBECONFIG` choose inputs. Only entries in `contextEnvironments` create `IN_ENVIRONMENT` links; each maps to an array of environments. |
| Azure subscriptions | Cached IDs, names, and state from `az account list`, plus literal subscription IDs in HCL. A link requires subscription and environment in the same configuration file. No login or live deployment scan. |

Refresh expects the built-in infrastructure model or a compatible additive
extension. It refuses replacement ontologies that don't support its inputs;
custom facts remain unmanaged. See the [ontology guide](ontology.md).

## What it can change

**Refresh prunes only facts it created and that still match its last applied
state.** It does not adopt or prune pre-existing or manual facts. An operator edit
releases ownership. Verified checkout/origin metadata may still be refreshed;
manual names, descriptions, evidence, stages, and kinds are preserved. An entity
with remaining relationships is not removed by detach deletion.

- A failed, incomplete, or disabled source does not authorize pruning. An
  unresolved or dynamic module source protects owned edges from that repository.
- A per-state-file lock prevents overlapping refresh jobs. The owner compares
  expected and current state in the same transaction as each write. Concurrent
  changes are skipped and reported. An owner that lacks conditional refresh
  support refuses apply; coordinate its restart if upgrading an older owner.
- Ownership is recorded beside the database as `<database>.refresh-state.json`
  by default. Reports, before-snapshots, pending markers, and ownership state are
  private (`0600`). An interrupted write is not retried blindly; the next run
  releases ownership for the uncertain result. Some operations may have applied
  before an interruption because the whole run is not one transaction.
- Refresh refuses writes when the snapshot is truncated at the current
  **1,000 entity / 4,000 relationship** limits.

Exit codes: **0** completed, **2** skipped conflicts or incomplete enabled sources
(some updates may have applied), **1** failure. Review the report for details.

## Schedule refresh after verifying a run

Mnemos does not install a schedule. After the first reviewed preview and apply,
use your scheduler with absolute paths and the same database, ontology, port,
and state settings. Put Node, Git, and any enabled `kubectl` or `az` tools on
`PATH`. Plan report retention and check for nonzero exit codes. Normal refresh
runs do not restart the owner or interrupt the explorer.
