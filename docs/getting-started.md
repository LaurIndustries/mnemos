# Get started with Mnemos

Save one fact, read it in another process, then connect the agent you already use.

## Install from npm

Mnemos needs **Node 22.19.0 or later**. Keep optional npm dependencies enabled;
they supply LadybugDB's native binaries. Automated release checks target Linux
x64. LadybugDB 0.22.3 also provides binaries for Linux arm64, macOS x64/arm64,
and Windows x64; full host support there has not been verified. End users don't
need to download a browser binary.

Install the CLI and stdio MCP server on your `PATH`:

```bash
npm install -g @laurindustries/mnemos@0.6.1
```

For a project-local install, omit `-g` and run the CLI using
`npx --no-install knowledge-graph`. If you use only Pi or OpenCode, follow the
host instructions below instead of installing the command-line package globally.

## Try it from the terminal

This example uses the built-in ontology and creates a separate database. It
writes only fictional demo facts. These examples use the `MNEMOS_*` settings
introduced in 0.4.0. If you are upgrading, [unset the old names](operations.md#rename-settings-from-031)
before starting.

Start in a fresh shell. The shell block exports the database path so an agent
launched from this terminal can find the same facts.

```bash
demo=$(mktemp -d)
export MNEMOS_DB="$demo/graph.lbug"
unset MNEMOS_ONTOLOGY
export MNEMOS_PORT=0
export MNEMOS_EXPLORER=0

knowledge-graph schema --human
knowledge-graph --db "$demo/graph.lbug" upsert-entity project:payments --entity-type Project --name Payments
knowledge-graph --db "$demo/graph.lbug" upsert-entity repo:payments/api --entity-type Repo --name payments-api --kind generic
knowledge-graph --db "$demo/graph.lbug" upsert-edge --from project:payments --to repo:payments/api \
  --edge-type HAS_REPO --source 'demo: project repository list'
```

Now start a separate CLI process to read what the previous commands saved:

```bash
knowledge-graph --db "$demo/graph.lbug" neighbors project:payments --direction out --edge-type HAS_REPO
```

The response includes `repo:payments/api`, the `HAS_REPO` relationship, and its
source. A connected agent can query the same graph using `knowledge_graph`.
The first command that needs storage starts a database owner; exiting each CLI
command leaves that owner running. For cleanup, [stop the scratch database owner](operations.md#shared-service-lifecycle-and-safety)
before removing `$demo`. Use a fresh shell or unset the demo variables before
using your normal graph.

## Connect Pi

```bash
pi install npm:@laurindustries/mnemos@0.6.1
```

Use one active installation. `--local` puts the installation in a trusted
project's settings. If you already use an archived compatibility wrapper, see
[switching to the package loader](relocation.md) before installing again.

Start Pi with the database settings you want. `/kg schema` shows the selected
schema and database without a model call. `/kg` opens the explorer and
`/kg url` prints its address. Both commands opt in to the local explorer for
that session. See [explorer privacy and operation](operations.md#graph-explorer).

## Connect OpenCode 2

Add Mnemos to the native `plugins` array in your OpenCode 2 configuration:

```json
{ "plugins": ["@laurindustries/mnemos@0.6.1"] }
```

Do not also declare an auto-discovered wrapper. OpenCode 1 is not supported.
The database owner uses Node even when OpenCode runs on Bun. Put Node on `PATH`
or set `MNEMOS_NODE` to its absolute executable path. See
[host verification notes](release.md#local-release-evidence) for what has been tested in
real hosts.

## Connect an MCP client

Follow [the MCP install guide](mcp.md) for Pi, OpenCode 2, or any client that
accepts a local stdio server. A global npm install is optional.

To join the terminal demo, set `MNEMOS_DB` in the client's server
environment to the absolute path shown by `printf '%s\n' "$demo/graph.lbug"`.
Set `MNEMOS_PORT` to `0` and keep the explorer off. Use the
[matching variable names for your installed version](operations.md#rename-settings-from-031).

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
For MCP, use the [source launcher](mcp.md#choose-how-to-launch-the-server).

To test a package archive instead, run `npm pack` in the checkout, then install
the resulting archive in a separate project:

```bash
npm install /absolute/path/to/mnemos/laurindustries-mnemos-0.6.1.tgz
```

Next: [learn how the graph works](ontology.md) or [see the tool and CLI reference](cli.md).
