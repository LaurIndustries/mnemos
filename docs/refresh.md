# Refresh reference

## Keeping the graph fresh

**Script:** `scripts/refresh.mjs`

**Configuration:** `~/.pi/agent/knowledge-graph/refresh.config.json` (or `--config`). Copy [the example](../scripts/refresh.config.example.json) and declare your own scan roots and confirmed mappings. No company-specific mappings are assumed.

```bash
# Preview: default mode does not change graph facts or the ownership manifest.
node scripts/refresh.mjs

# Apply discovered changes and prune only script-owned, unedited stale facts.
node scripts/refresh.mjs --apply

# Alternative configuration/database/state/report paths:
node scripts/refresh.mjs \
  --config /path/to/refresh.config.json --db /path/to/graph.lbug \
  --state /path/to/refresh-state.json --report-dir /path/to/reports --apply
```

`npm --prefix /absolute/path/to/knowledge-graph run refresh -- --apply` is equivalent. `--help` lists the CLI options. Relative configuration paths resolve against the configuration file; `~/` expands to the home directory. The database respects `PI_KNOWLEDGE_GRAPH_DB`, `PI_CODING_AGENT_DIR`, and `PI_KNOWLEDGE_GRAPH_PORT`, just like Pi. Independent databases need their own state file and HTTP port.

### What gets refreshed

- **Repos:** existing local checkouts, origin metadata, and immutable repository kinds. Existing IDs are reused by checkout path; duplicate origins remain separate checkouts. New mixed Terraform/Terragrunt repositories require a `repoKinds` override rather than guessing.
- **Module calls:** static Terragrunt sources, including local module checkout references and Git sources with `//subdirectory`/`?ref` suffixes. No individual unit/state entities are added. Caches, `.git`, `.pi`, `node_modules`, and build/vendor directories are excluded; no remote repositories are fetched or checked out.
- **Environments/TARGETS:** literal `env` declarations, or an existing environment name explicitly declared as `environment`. Names, directory names, and production/nonproduction stage are not guessed. Environment association does not prove deployment.
- **Contexts:** context names and cluster references projected through `kubectl config view`; no kubeconfig credential contents are saved and no cluster is contacted. Only explicit `contextEnvironments` entries create IN_ENVIRONMENT links; each entry is an array to support multiple environments. `kubeconfigDirectories`, `kubeconfigFiles`, and `KUBECONFIG` select inputs.
- **Subscriptions:** cached `az account list` projected to ID/name/state only, plus literal subscription UUIDs in HCL. IN_ENVIRONMENT links require subscription and environment to be declared together in the same configuration file. No login or live deployment discovery is performed. Unmapped subscriptions remain unlinked.

### Ownership, safety, and failures

The script writes a private ownership manifest beside the database, by default **`graph.lbug.refresh-state.json`**. It owns only facts it actually creates: **the existing imported graph and manual relationships are never automatically adopted or pruned**. Missing unmanaged facts are listed in reports for review. Existing manual labels, descriptions, evidence, stage, and kinds are preserved; verified repo checkout/origin metadata may be refreshed.

Owned facts are updated or pruned only if they still exactly match their last applied state, including timestamps. Operator edits release ownership. The private, token-protected **`POST /refresh`** API compares expected state and performs the mutation in the same queued database transaction, preventing races with other Pi sessions. Entity deletion refuses to remove any remaining relationships: manual links are never removed by detach deletion. Concurrent changes are skipped and reported, not overwritten.

- A failed/incomplete source scan disables pruning for that source family. Disabled sources are not treated as authoritative empty inventories. Unresolved/dynamic module sources preserve owned relationships originating from the affected repository.
- A per-state-file lock prevents overlapping refresh jobs. Reports, apply-mode before-snapshots, pending markers, and the ownership manifest are private (`0600`); updates are atomic. Only report files are written in dry-run mode, apart from the temporary job lock. A data read may start the shared service.
- Ownership is persisted after each successful operation. An interrupted request is not blindly retried or claimed: the next run releases ownership for its uncertain result, protecting any surviving fact as manual. Application is not one all-or-nothing transaction; completed operations and conflicts are reported.
- Refresh requires a complete snapshot. If the graph exceeds the current 1,000-node/4,000-edge API cap, it refuses writes/pruning rather than acting on a partial inventory.
- Exit code **0** means completion, **2** means an enabled source was incomplete or a concurrent conflict was skipped (some updates may have applied), and **1** means failure. Detailed plans, missing unmanaged facts, issues, and results live in `refresh-reports/` beside the state file. Review reports before the first apply.
- The conditional endpoint is advertised as a health capability, keeping existing tool clients compatible. Stop/restart an old owner once when installing this endpoint; the script refuses an unsafe apply against an owner without conditional-refresh support. Normal refresh runs do not restart the server or interrupt the browser.

### Optional scheduling

No schedule is installed. After reviewing a dry-run and first apply, schedule the same command with your chosen scheduler. Use absolute package/config paths and the same database, ontology, state and port settings. Ensure Node, git and any enabled kubectl/az sources are on PATH. Missing sources disable pruning; configure log/report retention yourself.
