// Keep ontology-dependent modules behind the configuration/ help boundary.
const commands = ["schema", "get", "search", "neighbors", "upsert-entity", "upsert-edge", "delete-entity", "delete-edge"];
const flags: Record<string, string> = { id: "id", "entity-type": "entity_type", name: "name", from: "from", to: "to", "edge-type": "edge_type", query: "query", limit: "limit", direction: "direction", attributes: "attributes", filters: "filters", kind: "kind", stage: "stage", "local-path": "localPath", "gitlab-url": "gitlabUrl", description: "description", source: "source" };
const help = `Usage: knowledge-graph COMMAND [ID] [OPTIONS]
Commands: schema, get, search, neighbors, upsert-entity, upsert-edge,
          delete-entity, delete-edge, request
get/neighbors/upsert-entity/delete-entity accept one positional ID.
Flags: --id --entity-type --name --from --to --edge-type --query --limit
       --direction in|out|both --attributes JSON --filters JSON
       --kind --stage --local-path --gitlab-url --description --source
Raw: knowledge-graph [COMMAND|request] --input JSON (use - for stdin)
     knowledge-graph request (reads stdin); raw action uses underscores.
Raw input cannot be combined with field flags or positional IDs.
Output: JSON on stdout, no text cap. Errors: JSON on stderr.
        schema --human prints formatSchema text; --json is accepted explicitly.
Config: --db FILE overrides MNEMOS_DB; relative paths use cwd.
        Default: $PI_CODING_AGENT_DIR/knowledge-graph/graph.lbug
        (PI_CODING_AGENT_DIR defaults to ~/.pi/agent).
        --ontology FILE overrides MNEMOS_ONTOLOGY
        (default: packaged src/ontology.yaml).
        MNEMOS_PORT selects the loopback port (default 7450; 0 is ephemeral).
        MNEMOS_EXPLORER=1 opts in to the read-only explorer.
        MNEMOS_NODE overrides the Node executable for the shared service.
--help / -h works without loading ontology or starting a service.
Exit: 0 success, 2 usage/input error, 1 configuration/store error,
      130 SIGINT, 143 SIGTERM. Mutations are never automatically retried.
Deletes are explicit, noninteractive, and persistent; deleting an entity removes its edges.
Client exit only closes this client, never the shared daemon.`;
class UsageError extends Error {}
const json = (value: unknown) => JSON.stringify(value, (_key, v) => typeof v === "bigint" ? Number(v) : v, 2);
function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new UsageError("Invalid JSON input"); }
}
export async function main(argv: string[]) {
  if (argv.includes("--help") || argv.includes("-h")) { console.log(help); return; }
  let client: import("./api.js").GraphClient | undefined;
  const controller = new AbortController();
  let interrupted = 0;
  const interrupt = () => { interrupted = 130; controller.abort(); };
  const terminate = () => { interrupted = 143; controller.abort(); };
  process.once("SIGINT", interrupt); process.once("SIGTERM", terminate);
  try {
    const options: Record<string, string> = {};
    const positional: string[] = [];
    let human = false;
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!;
      if (arg === "--human") { human = true; continue; }
      if (arg === "--json") continue;
      if (!arg.startsWith("--")) { positional.push(arg); continue; }
      const [key, ...rest] = arg.slice(2).split("=");
      if (!key || !(key in flags || ["db", "ontology", "input"].includes(key))) throw new UsageError(`Unknown option: ${arg}`);
      if (key in options) throw new UsageError(`Duplicate option: --${key}`);
      const value = rest.length ? rest.join("=") : argv[++i];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`Missing value: --${key}`);
      options[key] = value;
    }
    const command = positional.shift();
    if (command && !commands.includes(command) && command !== "request") throw new UsageError(`Unknown command: ${command}`);
    const fields = Object.keys(options).filter(k => k in flags);
    let input: unknown;
    if (options.input !== undefined || command === "request") {
      if (fields.length || positional.length) throw new UsageError("Raw input cannot be mixed with fields or IDs");
      const source = options.input ?? "-";
      let text = source;
      if (source === "-") {
        text = "";
        process.stdin.setEncoding("utf8");
        const stop = () => process.stdin.destroy();
        controller.signal.addEventListener("abort", stop, { once: true });
        try { for await (const chunk of process.stdin) text += chunk; }
        finally { controller.signal.removeEventListener("abort", stop); }
      }
      input = parseJson(text);
      if (command && command !== "request" && (input as any)?.action !== command.replaceAll("-", "_")) throw new UsageError("Raw action does not match command");
    } else {
      if (!command) throw new UsageError("A command or --input is required; use --help");
      const result: Record<string, unknown> = { action: command.replaceAll("-", "_") };
      if (positional.length) {
        if (positional.length !== 1 || !["get", "neighbors", "upsert-entity", "delete-entity"].includes(command) || options.id !== undefined) throw new UsageError("Unexpected or duplicate positional ID");
        result.id = positional[0];
      }
      for (const k of fields) {
        const v = options[k]!;
        result[flags[k]!] = ["attributes", "filters"].includes(k) ? parseJson(v) : k === "limit" ? (/^\d+$/.test(v) ? Number(v) : NaN) : v;
      }
      input = result;
    }
    if (human && (input as any)?.action !== "schema") throw new UsageError("--human is only supported for schema");
    if (options.db !== undefined) { if (!options.db) throw new UsageError("--db cannot be empty"); process.env.MNEMOS_DB = options.db; }
    if (options.ontology !== undefined) { if (!options.ontology) throw new UsageError("--ontology cannot be empty"); process.env.MNEMOS_ONTOLOGY = options.ontology; }
    controller.signal.throwIfAborted();
    const { GraphClient } = await import("./api.js");
    const { validToolInput } = await import("./tool-contract.js");
    if (!validToolInput(input)) throw new UsageError("Invalid knowledge_graph input: does not match tool JSON schema");
    // Required action fields are checked before opening a DB, as well as by the store.
    const request = input;
    const required = request.action === "upsert_entity" ? ["id", "entity_type", "name"] as const
      : ["get", "neighbors", "delete_entity"].includes(request.action) ? ["id"] as const
      : ["upsert_edge", "delete_edge"].includes(request.action) ? ["from", "to", "edge_type"] as const : [];
    for (const key of required) if (typeof request[key] !== "string" || !String(request[key]).trim()) throw new UsageError(`Required nonblank field: ${key}`);
    client = new GraphClient();
    const data = await client.executeData(input, process.cwd(), controller.signal);
    controller.signal.throwIfAborted();
    console.log(human ? (await import("./ontology.js")).formatSchema() : json(data));
  } catch (error) {
    process.exitCode = interrupted || (error instanceof UsageError ? 2 : 1);
    console.error(json({ error: error instanceof Error ? error.message : String(error) }));
  } finally {
    await client?.close();
    process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", terminate);
  }
}
