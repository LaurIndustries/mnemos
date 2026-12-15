# Changelog

## [0.9.0]

- Combined catalog browsing and entity investigation in one workspace. Existing
  `overview.html` bookmarks open the unified explorer.
- Added shared filters, attribute search, schema inspection, and paginated
  relationship details alongside Graph, Table, and Timeline.
- Restored dark mode by default and added a persistent light mode toggle.
- Added labeled entity cards to the full graph, with compact squares for dense
  areas, and improved mobile controls and keyboard navigation.

## [0.8.0]

- Switched the explorer canvas to Sigma.js, with keyboard-accessible zoom controls
  and a browseable entity list and inspector when WebGL 2 is unavailable.
- Added explorer navigation history, filter-preserving relationship traversal,
  and ranked, multi-term search with connected entities shown separately.
- The explorer defaults to clustering by entity type and supports snapshots of
  up to 20,000 entities and 20,000 relationships. Large lists are paginated.
- Explorer type colors are generated from type names, including custom types.
- Added a default read-only investigation shell with Graph, Table, Timeline,
  shareable scopes, and dependency tracing. The labeled Payments demo includes
  dated and disputed evidence; Graph overview retains the full-snapshot layout.
- Use the official LadybugDB 0.22.3 prebuilt platform packages directly,
  removing the native build toolchain and its vulnerable archive dependency
  from production installations. Platforms without a prebuild are unsupported.

## [0.7.0]

- Only `knowledge-graph service start` and `restart` can launch the shared
  owner. Pi, OpenCode, MCP, graph commands, and explorer commands only attach.
- Removed the agent ontology edit tool. Edit ontology YAML manually.
- Enabled the local read-only explorer by default. Set `MNEMOS_EXPLORER=0`
  when starting the owner to keep it private.

## [0.6.1]

- Create an editable `<database>.ontology.yaml` from the bundled defaults on
  first service startup when no ontology override is set. Existing YAML is never
  overwritten.

## [0.6.0]

- Added CLI `service start`, `status`, `stop`, and `restart` commands, with
  verified graceful shutdown on Linux.

- Added semantic entity search with on-device MiniLM inference and a
  persistent vector cache. It is enabled by default; set `MNEMOS_SEMANTIC=0`
  to disable it. Existing substring search is unchanged. Restart older
  shared owners after upgrading.

## [0.5.0]

- Removed the `knowledge-graph-refresh` infrastructure scanner and its dedicated
  owner endpoint. Disable scheduled refresh jobs and restart any running owner
  after upgrading. Existing graph facts, local files, and the explorer's
  Refresh button are unchanged.
- Added `knowledge-graph explorer` to opt in to the local explorer, start its
  owner if needed, and open a browser. Use `--url` to print the address without
  opening a browser. In Pi, `/kg` and `/kg url` now apply the same opt-in for the
  current session. Neither command replaces an existing private owner.
- Improved graph validation, cancellation and service diagnostics. Cancelled
  requests are removed from the queue without delaying later requests.
- Fixed relationship selection and refresh feedback in the explorer, and
  improved keyboard focus and list contrast.
- Added an explicit package inventory check before publication; release CI
  smoke-tests the exact npm tarball.

## [0.4.0]

- **Breaking configuration change:** replace the five `PI_KNOWLEDGE_GRAPH_*`
  settings with `MNEMOS_*`. Old names cause a migration error instead of
  selecting the default graph. See the [migration table](docs/operations.md#rename-settings-from-031).
  The default database path and `PI_CODING_AGENT_DIR` are unchanged.

## [0.3.1]

- Renamed the Trusted Publishing workflow to `publish.yaml` and updated the
  pinned install examples. Includes the MCP setup and version reporting changes
  from the GitHub-only 0.3.0 release.

## [0.3.0]

- Added a dedicated [MCP install guide](docs/mcp.md) with stdio setup for Pi,
  OpenCode 2, and generic MCP clients. No global npm install is required;
  the guide also includes a source launcher.
- The MCP server reports the installed package version during initialization.
- GitHub Releases now drive npm publishing through Trusted Publishing, with
  no long-lived npm token and no publishing on ordinary pushes.

## [0.2.0]

- Mnemos branding, packaged explorer icons, and the `@laurindustries/mnemos`
  npm name. CLI commands, `/kg`, tool names, and database locations are unchanged.
- Standalone shared LadybugDB package with CLI, native Pi and OpenCode 2 adapters,
  and stdio MCP, sharing validation and one Node daemon per database.
- YAML ontology, custom scalar attributes, directed endpoint constraints,
  additive compatibility checks, and conditional refresh ownership/pruning.
- Shared ontology edit tool for Pi, OpenCode, and MCP. Its prompt restricts it
  to explicit user requests; it validates replacement YAML before writing and
  does not activate the change automatically.
- Read-only local graph explorer with packaged assets; disabled unless
  `PI_KNOWLEDGE_GRAPH_EXPLORER=1`. Stop and restart any older owner on upgrade.
- Install-first portable README and organized CLI, ontology, operations, refresh,
  development, relocation and release documentation.
- MIT license, package metadata cleanup, and repeatable production-tarball smoke
  validation without Pi or development dependencies.

See the [maintainer release checklist](docs/release.md) for packaging and compatibility checks.
