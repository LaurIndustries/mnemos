import { execFile } from "node:child_process";

// Keep ontology-dependent modules behind the configuration/ help boundary.
const commands = ["schema", "get", "search", "semantic-search", "neighbors", "upsert-entity", "upsert-edge", "delete-entity", "delete-edge"];
const flags: Record<string, string> = { id: "id", "entity-type": "entity_type", name: "name", from: "from", to: "to", "edge-type": "edge_type", query: "query", limit: "limit", direction: "direction", attributes: "attributes", filters: "filters", kind: "kind", stage: "stage", "local-path": "localPath", "gitlab-url": "gitlabUrl", description: "description", source: "source" };
const help = `Usage: knowledge-graph COMMAND [ID] [OPTIONS]
Commands: schema, get, search, semantic-search, neighbors, upsert-entity,
          upsert-edge, delete-entity, delete-edge, request, explorer, service
Service: knowledge-graph service start|status|stop|restart [--db FILE] [--ontology FILE]
         Stop/restart of a running owner performs verified, graceful shutdown on Linux.
Explorer: knowledge-graph explorer [--url] [--db FILE] [--ontology FILE]
          Explicitly opts in to the local read-only explorer and opens a browser.
          --url starts the explorer and prints its URL without opening a browser.
get/neighbors/upsert-entity/delete-entity accept one positional ID.
Flags: --id --entity-type --name --from --to --edge-type --query --limit
       --direction in|out|both --attributes JSON --filters JSON
       --kind --stage --local-path --gitlab-url --description --source
Raw: knowledge-graph [COMMAND|request] --input JSON (use - for stdin)
     knowledge-graph request (reads stdin); raw action uses underscores.
Raw input cannot be combined with field flags or positional IDs.
Output: JSON on stdout, no text cap. Errors: JSON on stderr.
        schema --human prints readable text; explorer --url prints a bare URL.
        --json is accepted explicitly.
Config: --db FILE overrides MNEMOS_DB; relative paths use cwd.
        Default: $PI_CODING_AGENT_DIR/knowledge-graph/graph.lbug
        (PI_CODING_AGENT_DIR defaults to ~/.pi/agent).
        --ontology FILE overrides MNEMOS_ONTOLOGY
        (default: <database>.ontology.yaml, created from built-in definitions).
        MNEMOS_PORT selects the loopback port (default 7450; 0 is ephemeral).
        MNEMOS_EXPLORER=1 opts in to the read-only explorer.
        Local semantic search is enabled by default; MNEMOS_SEMANTIC=0 disables it.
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

function openBrowser(url: string, signal: AbortSignal) {
  const [command, ...args] = process.platform === "darwin" ? ["open", url] as const
    : process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler", url] as const
    : ["xdg-open", url] as const;
  return new Promise<boolean>(resolve => {
    execFile(command, args, { signal, timeout: 5_000, killSignal: "SIGKILL", windowsHide: true },
      error => resolve(!error));
  });
}

export async function main(argv: string[]) {
  if (argv.includes("--help") || argv.includes("-h")) { console.log(help); return; }
  let client: import("./api.js").GraphClient | undefined;
  const controller = new AbortController();
  let interrupted = 0;
  const stop = (code: number) => {
    interrupted ||= code;
    process.exitCode = interrupted;
    controller.abort();
  };
  const interrupt = () => stop(130);
  const terminate = () => stop(143);
  process.on("SIGINT", interrupt); process.on("SIGTERM", terminate);
  try {
    const options: Record<string, string> = {};
    const positional: string[] = [];
    let human = false, urlOnly = false;
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i]!;
      if (arg === "--human") { human = true; continue; }
      if (arg === "--url") { urlOnly = true; continue; }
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
    if (command && !commands.includes(command) && command !== "request" && command !== "explorer" && command !== "service") throw new UsageError(`Unknown command: ${command}`);
    const fields = Object.keys(options).filter(k => k in flags);
    const applyConfig = () => {
      if (options.db !== undefined) { if (!options.db) throw new UsageError("--db cannot be empty"); process.env.MNEMOS_DB = options.db; }
      else if (process.env.MNEMOS_DB === "") throw new UsageError("MNEMOS_DB cannot be empty");
      if (options.ontology !== undefined) { if (!options.ontology) throw new UsageError("--ontology cannot be empty"); process.env.MNEMOS_ONTOLOGY = options.ontology; }
    };
    const signal = controller.signal;
    if (command === "explorer") {
      if (positional.length || fields.length || options.input !== undefined || human) {
        throw new UsageError("Usage: knowledge-graph explorer [--url] [--db FILE] [--ontology FILE]");
      }
      applyConfig();
      signal.throwIfAborted();
      const { GraphClient } = await import("./api.js");
      client = new GraphClient();
      const url = await client.getStore(process.cwd()).url({ signal, optIn: true });
      if (urlOnly) { console.log(url); return; }
      const opened = !signal.aborted && await openBrowser(url, signal);
      console.log(json({ url, opened }));
      if (!opened && !interrupted) console.error(json({ warning: "Could not launch a browser. Open the explorer URL manually." }));
      return;
    }
    if (urlOnly) throw new UsageError("--url is only supported for explorer");
    if (command === "service") {
      const { serviceCommands, serviceStatus, stopOwner } = await import("./service-control.js");
      const [action] = positional;
      if (positional.length !== 1 || !serviceCommands.some(value => value === action) || fields.length || options.input !== undefined || human) {
        throw new UsageError("Usage: knowledge-graph service start|status|stop|restart [--db FILE] [--ontology FILE]");
      }
      applyConfig();
      signal.throwIfAborted();
      const { databasePath } = await import("./paths.js");
      const path = databasePath(process.cwd());
      if (action === "status" || action === "stop") {
        const info = await (action === "status" ? serviceStatus : stopOwner)(path, signal);
        signal.throwIfAborted();
        console.log(json(info));
        return;
      }
      // Catch invalid port/ontology settings before disturbing a running owner.
      const { servicePort, semanticEnabled } = await import("./service-protocol.js");
      servicePort();
      const { GraphClient } = await import("./api.js");
      client = new GraphClient();
      const store = client.getStore(process.cwd());
      if (action === "restart") await stopOwner(path, signal);
      await store.start(signal);
      const info = await serviceStatus(path, signal);
      signal.throwIfAborted();
      if (info.state !== "running") throw new Error("Could not verify the Mnemos owner after startup; run service status");
      if (info.semantic !== semanticEnabled()) {
        throw new Error("The running owner does not match MNEMOS_SEMANTIC; use service restart to apply it");
      }
      console.log(json(info));
      return;
    }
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
    applyConfig();
    signal.throwIfAborted();
    const { GraphClient } = await import("./api.js");
    const { toolInputError } = await import("./tool-contract.js");
    const inputError = toolInputError(input);
    if (inputError) throw new UsageError(inputError);
    client = new GraphClient();
    const data = await client.executeData(input, process.cwd(), controller.signal);
    controller.signal.throwIfAborted();
    console.log(human ? (await import("./ontology.js")).formatSchema() : json(data));
  } catch (error) {
    process.exitCode = interrupted || (error instanceof UsageError ? 2 : 1);
    console.error(json({ error: error instanceof Error ? error.message : String(error) }));
  } finally {
    try { await client?.close(); }
    finally {
      if (interrupted) process.exitCode = interrupted;
      process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", terminate);
    }
  }
}
