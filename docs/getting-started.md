# Get started with Mnemos

Save one fact, read it in another process, then connect the agent you already use.

## Install from npm

Mnemos needs **Node 22.19.0 or later**. Keep optional npm dependencies enabled;
they supply LadybugDB's native binaries. Automated release checks target Linux
x64. LadybugDB 0.22.3 also provides binaries for Linux arm64, macOS x64/arm64,
and Windows x64; full host support there has not been verified. End users don't
need to download a browser binary.

Install the CLI, refresh command, and stdio MCP server on your `PATH`:

```bash
npm install -g @laurindustries/mnemos@0.2.0
```

For a project-local install, omit `-g` and run the CLI using
`npx --no-install knowledge-graph`. If you use only Pi or OpenCode, follow the
host instructions below instead of installing the command-line package globally.

## Try it from the terminal

This example uses the built-in ontology and creates a separate database. It
writes only fictional demo facts. Start in a fresh shell. The shell block
exports the database path so an agent launched from this terminal can find the
same facts.

```bash
demo=$(mktemp -d)
export PI_KNOWLEDGE_GRAPH_DB="$demo/graph.lbug"
unset PI_KNOWLEDGE_GRAPH_ONTOLOGY
export PI_KNOWLEDGE_GRAPH_PORT=0
export PI_KNOWLEDGE_GRAPH_EXPLORER=0

knowledge-graph schema --human
knowledge-graph upsert-entity project:payments --entity-type Project --name Payments
knowledge-graph upsert-entity repo:payments/api --entity-type Repo --name payments-api --kind generic
knowledge-graph upsert-edge --from project:payments --to repo:payments/api \
  --edge-type HAS_REPO --source 'demo: project repository list'
```

Now start a separate CLI process to read what the previous commands saved:

```bash
knowledge-graph neighbors project:payments --direction out --edge-type HAS_REPO
```

The response includes `repo:payments/api`, the `HAS_REPO` relationship, and its
source. A connected agent can query the same graph using `knowledge_graph`.
The first command that needs storage starts a database owner; exiting each CLI
command leaves that owner running. For cleanup, [stop the scratch database owner](operations.md#shared-service-lifecycle-and-safety)
before removing `$demo`. Use a fresh shell or unset the demo variables before
using your normal graph.

## Connect Pi

```bash
pi install npm:@laurindustries/mnemos@0.2.0
```

Use one active installation. `--local` puts the installation in a trusted
project's settings. If you already use an archived compatibility wrapper, see
[switching to the package loader](relocation.md) before installing again.

Start Pi with the database settings you want. `/kg schema` shows which schema
and database you selected without a model call. If you opt into the browser UI,
`/kg` opens it and `/kg url` prints its address without launching a browser.

## Connect OpenCode 2

Add Mnemos to the native `plugins` array in your OpenCode 2 configuration:

```json
{ "plugins": ["@laurindustries/mnemos@0.2.0"] }
```

Do not also declare an auto-discovered wrapper. OpenCode 1 is not supported.
The database owner uses Node even when OpenCode runs on Bun. Put Node on `PATH`
or set `PI_KNOWLEDGE_GRAPH_NODE` to its absolute executable path. See
[host verification notes](release.md#local-release-evidence) for what has been tested in
real hosts.

## Connect an MCP client

Mnemos provides stdio MCP, not an HTTP MCP server. Adapt this example to your
client's configuration format. To join the terminal demo, use the absolute
path shown by `printf '%s\n' "$demo/graph.lbug"` and add
`"PI_KNOWLEDGE_GRAPH_PORT": "0"` to the client's environment. Use matching
ontology and explorer settings in each client.

```json
{
  "mcpServers": {
    "mnemos": {
      "command": "knowledge-graph-mcp",
      "env": { "PI_KNOWLEDGE_GRAPH_DB": "/absolute/path/to/graph.lbug" }
    }
  }
}
```

This uses the executable from the global install. If your MCP client does not
inherit that `PATH`, give it the full executable path. For a project-local
install, use `node` with the absolute path to
`node_modules/@laurindustries/mnemos/scripts/mcp.mjs` as its argument. Stdout is
reserved for MCP messages; diagnostics go to stderr.

## Share memory across sessions

Point each host at the **same absolute database path**, with matching ontology,
port, and explorer settings. Without an override, the data lives at
`~/.pi/agent/knowledge-graph/graph.lbug` even if you don't use Pi. Choose separate
paths when you want separate graphs. See [configuration](operations.md#shared-configuration-and-coexistence)
for the full list of settings.

To check the handoff, ask one session to record a specific fact and its source,
then open another session and ask for that fact. Mnemos does not sync across
machines or automatically save conversation history.

## Install from source or a tarball

Use a checkout if you want to contribute or try changes before they ship:

```bash
git clone https://github.com/LaurIndustries/mnemos.git
cd mnemos
npm ci --include=optional
```

Run `node scripts/cli.mjs` in place of `knowledge-graph`, or use the absolute
checkout path as a local package in Pi or in OpenCode's `plugins` array.
For MCP, run `node` with the absolute path to `scripts/mcp.mjs`.

To test a package archive instead, run `npm pack` in the checkout, then install
the resulting archive in a separate project:

```bash
npm install /absolute/path/to/mnemos/laurindustries-mnemos-0.2.0.tgz
```

Next: [learn how the graph works](ontology.md) or [see the tool and CLI reference](cli.md).
