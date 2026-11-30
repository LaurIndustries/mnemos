# Switch to the Mnemos Pi package

Most users can [install Mnemos directly](getting-started.md#connect-pi). Use this
guide if you already have a loader that points at an earlier checkout.

If you have an archived Pi extension (for example,
`~/.pi/agent/extensions/pi-knowledge-graph`), its manifest may load a thin
`src/loader.ts` that delegates to `/path/to/mnemos/src/index.ts`.
That wrapper is local to your installation. Neither the archive nor the loader
needs to be deleted.

Use exactly one active adapter. While the compatibility loader is enabled, do not
also install the destination through `pi install`, settings, or `-e`. To switch to
package discovery, disable the old loader in Pi configuration first, then install
Mnemos from npm or a local package directory and reload. If keeping the loader,
update its import when relocating the package. Pi deduplicates equivalent package
sources but cannot identify an independent wrapper as the same adapter.

Reloading closes only that client. It does not stop the shared graph owner or
undo facts. See [how to activate a schema change](ontology.md#compatibility-and-migration)
before upgrading an existing graph. The loader tests use a temporary wrapper;
they do not modify your installation.
