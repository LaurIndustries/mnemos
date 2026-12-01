# Install Mnemos as an MCP server

Mnemos is a **local stdio MCP server**. Your MCP client launches it as a process;
there is no MCP URL to paste and no sign-in required. Use **Node 22.19.0+** and
keep optional npm dependencies enabled for the native database binary.

## Choose how to launch the server

**From npm:** no global install is needed. Use `npx` as the executable and pass
these arguments separately:

```text
--yes --package=@laurindustries/mnemos@0.6.0 knowledge-graph-mcp
```

If npm returns `404`, use the source setup instead. If you already installed
Mnemos globally, `knowledge-graph-mcp` on `PATH` works without arguments.

**From source:** clone the repository and install its dependencies:

```bash
git clone https://github.com/LaurIndustries/mnemos.git
cd mnemos
npm ci --include=optional
```

Configure your client to run `node` with one argument: the **absolute** path to
`mnemos/scripts/mcp.mjs` in that checkout. For a project-local npm or tarball
install, that script lives at
`node_modules/@laurindustries/mnemos/scripts/mcp.mjs` instead.

## Pi

Add Mnemos from a shell, then check the connection:

```bash
pi mcp add mnemos -- npx --yes --package=@laurindustries/mnemos@0.6.0 knowledge-graph-mcp
pi mcp list
```

For source, replace everything after `--` with
`node /absolute/path/to/mnemos/scripts/mcp.mjs`. Use `/reload` if Pi is already
running and `/mcp` to inspect the connected tools. If you already installed the
native Pi extension, choose that **or** MCP rather than exposing Mnemos twice.

## OpenCode 2

Merge this entry into `opencode.json` or `opencode.jsonc`. In OpenCode 2, local
servers go under **`mcp.servers`**, and `command` is an array:

```json
{
  "mcp": {
    "servers": {
      "mnemos": {
        "type": "local",
        "command": ["npx", "--yes", "--package=@laurindustries/mnemos@0.6.0", "knowledge-graph-mcp"]
      }
    }
  }
}
```

For source, use `["node", "/absolute/path/to/mnemos/scripts/mcp.mjs"]` as the
`command`. Run `opencode mcp list` to check the connection. Use either MCP or
[the native plugin](getting-started.md#connect-opencode-2) in a given client.

## Other clients using `mcpServers`

Merge this entry into the client's MCP configuration:

```json
{
  "mcpServers": {
    "mnemos": {
      "command": "npx",
      "args": ["--yes", "--package=@laurindustries/mnemos@0.6.0", "knowledge-graph-mcp"]
    }
  }
}
```

For source, set `"command": "node"` and
`"args": ["/absolute/path/to/mnemos/scripts/mcp.mjs"]`. If a desktop client can't
find `node` or `npx`, use the executable's absolute path. The `npx` launcher
also needs Node on its `PATH`; the source launcher can use an absolute Node path
without relying on `npx`. Restart the client after editing its configuration.

## Pick a database and verify the connection

With no override, Mnemos uses `~/.pi/agent/knowledge-graph/graph.lbug`. To join
an existing graph or isolate a project, set `MNEMOS_DB` to the full
path of the intended database. If you are upgrading from 0.3.1, [rename your
existing settings](operations.md#rename-settings-from-031) before restarting.
Pass variables in `env` for `mcpServers`, or
`environment` for OpenCode 2. Sharing a graph also requires the same ontology,
port, and explorer settings. See [shared configuration](operations.md#shared-configuration-and-coexistence).

A connected client should discover `knowledge_graph` and `mnemos_edit_ontology`.
Some clients add the server name as a prefix. Call `knowledge_graph` with
`{"action":"schema"}` to check the connection without opening the database.
Running the server alone in a terminal normally waits for MCP input and prints
no ready message: stdout is reserved for the protocol; diagnostics go to stderr.

The graph tool can change facts. The ontology tool can change the configured
user-owned YAML without a confirmation dialog. Only enable it in clients you
trust to follow the [explicit-request instruction](ontology.md#edit-on-explicit-request).
