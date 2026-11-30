# Relocation and single-loader migration

If you have an archived Pi extension (for example,
`~/.pi/agent/extensions/pi-knowledge-graph`), its manifest may load a thin
`src/loader.ts` that delegates to `/path/to/knowledge-graph/src/index.ts`.
That wrapper is local to your installation. Neither the archive nor the loader
needs to be deleted.

Use exactly one active adapter. While the compatibility loader is enabled, do not
also install the destination through `pi install`, settings, or `-e`. To switch to
package discovery, disable the old loader in Pi configuration first, then install
the package directory or published npm source and reload. If keeping the loader,
update its import when relocating the package. Pi deduplicates equivalent package
sources but cannot identify an independent wrapper as the same adapter.

A reload closes only that client's resources; it does not restart the shared
owner or undo facts. Review ontology/protocol compatibility before an upgrade.
Never stop a live owner without coordinating all clients. The packaged loader
regression test uses a temporary wrapper; it does not modify your installation.
