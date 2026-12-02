# Mnemos

![Mnemos wordmark](docs/assets/mnemos-readme.svg)

**Shared memory for coding agents.** Give a fresh Pi, OpenCode, or MCP session
access to the durable facts another session recorded, without replaying the old
chat or pasting the same context again.

Mnemos stores named things, the relationships between them, and references to
their sources in a local knowledge graph. Start with projects, repositories,
and environments. Add your own types in YAML when your work needs them.

[Get started](docs/getting-started.md) · [Read the docs](docs/README.md) · [Report an issue](https://github.com/LaurIndustries/mnemos/issues)

## Try a handoff

Start the shared service with `knowledge-graph service start`. Then, in one
connected agent session, ask:

> In Mnemos, record that the Payments project includes the `payments-api`
> repository. Use `project:payments` and `repo:payments/api` as IDs and
> record `README.md` as the source for the relationship.

Open another session with the **same Mnemos database**, then ask:

> Which repositories belong to `project:payments`? Include the source of each
> relationship you find in Mnemos.

The new session can read the saved relationship and its source reference. It
still needs to check that reference before relying on a stale or high-impact
claim. No model or agent required for the [terminal walkthrough](docs/getting-started.md#try-it-from-the-terminal).

## What you can do

| Need | Use Mnemos to… |
| --- | --- |
| Pick up where another session stopped | Save and retrieve durable project context across compatible clients. |
| Explain how things connect | Follow directed relationships, such as a Terragrunt repo calling a module or a repo targeting an environment. |
| Check where a fact came from | Attach a file path, URL, or other source reference to an entity or relationship. |
| Fit the graph to your work | Define your own types, attributes, and allowed relationships in [YAML](docs/ontology.md). |
| See the bigger picture | Open the local [read-only explorer](docs/operations.md#graph-explorer) to follow links and inspect evidence. |

## Get started

Use **Node 22.19.0+** and keep optional npm dependencies enabled; they supply
the native database binary. Linux x64 is the automated release target.

For the terminal commands, install from npm:

```bash
npm install -g @laurindustries/mnemos@0.8.0
```

Pi, OpenCode, and [MCP clients](docs/mcp.md) connect to the running service.
Use the CLI to start or stop it; a project-local CLI install works too. Upgrading from 0.3.1? [Rename your settings](docs/operations.md#rename-settings-from-031)
before starting 0.8.0. Your database stays where it is.

| Using | Start here |
| --- | --- |
| Pi | [Install the Pi extension](docs/getting-started.md#connect-pi) |
| OpenCode 2 | [Load the native plugin](docs/getting-started.md#connect-opencode-2) |
| An MCP client | [Install the local MCP server](docs/mcp.md) |
| A terminal | [Create and query a scratch graph](docs/getting-started.md#try-it-from-the-terminal) |

## Know what you’re storing

- **Facts, not transcripts.** Mnemos does not automatically index chats or code.
  A stored source reference is not independently verified. Use substring search
  for literal matches or [local semantic search](docs/cli.md#semantic-search)
  to find entities by meaning.
- **Local, not cloud-synced.** Clients on the same machine share a graph when
  pointed at the same database. No external database server is required.
- **Persistent by design.** Reloading or forking a chat does not undo graph
  writes. Deletion is permanent; keep [backups](docs/operations.md#back-up-and-restore)
  and don’t store secrets. The explorer is on by default and readable by other
  local users. Set `MNEMOS_EXPLORER=0` when starting the service to disable it.
- **Edit the schema manually.** The graph tool writes facts, not the
  [ontology YAML](docs/ontology.md#edit-the-ontology).

[CLI and tools](docs/cli.md) · [Release checks](docs/release.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
