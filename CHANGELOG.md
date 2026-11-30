# Changelog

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
