# Changelog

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
