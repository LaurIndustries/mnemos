import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Entity, GraphSnapshot } from "../store.js";
import type { GraphInput, RepoKind } from "../ontology.js";
import { assertCompatible, legacyOntologyPath, loadOntology } from "../config.js";

export type Domain = "repos" | "contexts" | "subscriptions";
export interface RefreshConfig {
  repoRoots: string[];
  kubeconfigDirectories: string[];
  kubeconfigFiles?: string[];
  azureSubscriptions: boolean;
  contextEnvironments: Record<string, string[]>;
  repoKinds?: Record<string, RepoKind>;
}
export interface Fact { input: GraphInput; domains: Domain[] }
export interface Inventory {
  nodes: Map<string, Fact>;
  edges: Map<string, Fact>;
  complete: Record<Domain, boolean>;
  issues: string[];
  protectedEdgesFrom: Set<string>;
}
export const edgeKey = (from: string, type: string, to: string) => JSON.stringify([from, type, to]);
const exec = promisify(execFile);
export type Command = (name: string, args: string[]) => Promise<string>;
export const command: Command = async (name, args) => {
  try { return (await exec(name, args, { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" })).stdout; }
  catch { throw new Error(`${name} metadata command failed (stderr suppressed to avoid credential leakage)`); }
};
const excluded = new Set([".git", ".pi", ".terraform", ".terragrunt-cache", "node_modules", ".venv", "vendor", "dist", "build"]);
const within = (path: string, root: string) => path === root || path.startsWith(root + sep);
const evidence = (values: string[]) => [...new Set(values)].join("\n").slice(0, 2000);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** Strip comments without stripping URL fragments/slashes inside quoted strings; preserve line numbers. */
export function literals(content: string): { key: string; value: string; line: number }[] {
  let clean = "", quoted = false, block = false, lineComment = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i]!, next = content[i + 1];
    if (c === "\n") { clean += c; lineComment = false; continue; }
    if (lineComment) { clean += " "; continue; }
    if (block) { if (c === "*" && next === "/") { block = false; i++; clean += "  "; } else clean += " "; continue; }
    if (quoted && c === "\\") { clean += c + (next ?? ""); i++; continue; }
    if (c === '"') quoted = !quoted;
    if (!quoted && c === "/" && next === "*") { block = true; i++; clean += "  "; continue; }
    if (!quoted && (c === "#" || c === "/" && next === "/")) { lineComment = true; clean += " "; continue; }
    clean += c;
  }
  return clean.split("\n").flatMap((line, index) => {
    const match = /^\s*([A-Za-z_][\w-]*)\s*=\s*"((?:[^"\\]|\\.)*)"\s*[,}]?\s*$/.exec(line);
    if (!match || /\$\{|%\{/.test(match[2]!)) return [];
    try { return [{ key: match[1]!, value: JSON.parse(`"${match[2]}"`), line: index + 1 }]; } catch { return []; }
  });
}

/** Normalize identity only; discard credentials, query tokens, refs, and subdirectory suffixes. */
export function gitIdentity(value: string): string | undefined {
  value = value.trim().replace(/^git::/, "");
  const scp = /^(?:[^@/:]+@)?([^/:]+):(.+)$/.exec(value);
  if (scp && !value.includes("://") && !isAbsolute(value)) value = `ssh://${scp[1]}/${scp[2]}`;
  try {
    const url = new URL(value);
    if (!["ssh:", "https:", "http:", "git:"].includes(url.protocol)) return undefined;
    let path = url.pathname.replace(/^\/+|\/+$/g, "");
    path = path.split(/\.git(?:\/|$)/)[0]!;
    return `${url.hostname.toLowerCase()}/${path}`;
  } catch { return undefined; }
}

export async function collectInventory(config: RefreshConfig, snapshot: GraphSnapshot, configPath: string, run: Command = command): Promise<Inventory> {
  // This scanner has default-model semantics; replacement ontologies must fail before discovery.
  assertCompatible(loadOntology(legacyOntologyPath), {
    version: snapshot.schema.version,
    entities: Object.fromEntries(Object.entries(snapshot.schema.entities).map(([name,e]) => [name, {description: e.description, attributes: e.attribute_definitions}])),
    relationships: snapshot.schema.relationships,
    shared_attributes: snapshot.schema.shared_attribute_definitions,
  });
  const result: Inventory = { nodes: new Map(), edges: new Map(), complete: { repos: config.repoRoots.length > 0, contexts: true, subscriptions: config.azureSubscriptions }, issues: [], protectedEdgesFrom: new Set() };
  const issue = (domain: Domain, message: string, incomplete = false) => { result.issues.push(message); if (incomplete) result.complete[domain] = false; };
  const addNode = (input: GraphInput, domains: Domain[]) => {
    const prior = result.nodes.get(input.id!);
    result.nodes.set(input.id!, { input: prior ? { ...prior.input, ...input, source: evidence([prior.input.source ?? "", input.source ?? ""]) } : input,
      domains: [...new Set([...(prior?.domains ?? []), ...domains])] });
  };
  const addEdge = (input: GraphInput, domains: Domain[]) => {
    const key = edgeKey(input.from!, input.edge_type!, input.to!);
    const prior = result.edges.get(key);
    result.edges.set(key, { input: { ...input, source: evidence([prior?.input.source ?? "", input.source ?? ""].filter(Boolean)) }, domains });
  };
  const existingRepos = snapshot.nodes.filter((n) => n.entity_type === "Repo");
  const byPath = new Map(existingRepos.filter((n) => n.localPath).map((n) => [resolve(n.localPath!), n]));
  const environments = new Map<string, string>();
  for (const node of snapshot.nodes.filter((n) => n.entity_type === "Environment")) {
    if (environments.has(node.name)) throw new Error(`Ambiguous environment name: ${node.name}; use unique names before refreshing`);
    environments.set(node.name, node.id);
  }
  const env = (name: string, source: string, domain: Domain) => {
    const id = environments.get(name) ?? `environment:${name}`;
    environments.set(name, id);
    addNode({ action: "upsert_entity", id, entity_type: "Environment", name,
      description: "Explicitly declared environment; no stage or live deployment is inferred.", source }, [domain]);
    return id;
  };
  const repos: { path: string; root: string; node: Entity | GraphInput; files: { path: string; data: ReturnType<typeof literals>; uncertainSources: boolean }[] }[] = [];
  const discovered = new Set<string>();
  async function discover(directory: string, root: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    if (entries.some((e) => e.name === ".git")) {
      const path = await realpath(directory);
      if (!discovered.has(path)) { discovered.add(path); await scanRepo(path, root); }
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && !excluded.has(entry.name)) await discover(join(directory, entry.name), root);
    }
  }
  async function scanRepo(path: string, root: string) {
    const files: { path: string; data: ReturnType<typeof literals>; uncertainSources: boolean }[] = [];
    let hasTf = false;
    async function walk(directory: string) {
      for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        if (excluded.has(entry.name)) continue;
        const file = join(directory, entry.name);
        if (entry.isDirectory()) await walk(file);
        else if (entry.isFile() && entry.name.endsWith(".tf")) hasTf = true;
        else if (entry.isFile() && entry.name.endsWith(".hcl")) {
          if ((await stat(file)).size > 2 * 1024 * 1024) { issue("repos", `HCL exceeds scan limit: ${file}`, true); continue; }
          const content = await readFile(file, "utf8");
          const data = literals(content);
          files.push({ path: file, data, uncertainSources: content.split("\n").filter((line) => /^\s*source\s*=/.test(line)).length > data.filter((d) => d.key === "source").length });
        }
      }
    }
    await walk(path);
    const existing = byPath.get(path);
    const hasSource = files.some((f) => f.uncertainSources || f.data.some((d) => d.key === "source"));
    const override = config.repoKinds?.[path] ?? config.repoKinds?.[relative(root, path)];
    if (!existing && !override && hasTf && hasSource) { issue("repos", `Ambiguous new repo kind (set repoKinds; not imported): ${path}`); return; }
    const kind = existing?.kind ?? override ?? (hasTf ? "terraform-module" : hasSource ? "terragrunt" : "generic");
    let origin = existing?.gitlabUrl ? gitIdentity(existing.gitlabUrl) : undefined;
    try { origin = gitIdentity(await run("git", ["-C", path, "config", "--get", "remote.origin.url"])) ?? origin; }
    catch { issue("repos", `Origin metadata unavailable (preserving known URL): ${path}`); }
    const id = existing?.id ?? `repo:local:${basename(root)}:${relative(root, path) || basename(path)}`;
    const node: GraphInput = { action: "upsert_entity", id, entity_type: "Repo", name: relative(root, path) || basename(path), kind: kind as RepoKind,
      localPath: path, ...(origin ? { gitlabUrl: `https://${origin}` } : {}), description: "Local repository inventory; kind describes repository configuration, not deployment.", source: `${path}/.git; local repository scan` };
    addNode(node, ["repos"]);
    repos.push({ path, root, node, files });
  }
  for (const root of config.repoRoots) {
    try { const path = await realpath(root); await discover(path, path); }
    catch { issue("repos", `Repository root could not be completely scanned: ${root}`, true); }
  }
  const candidates = new Map(existingRepos.map((n) => [n.id, n] as const));
  for (const repo of repos) candidates.set(repo.node.id!, { ...repo.node, entity_type: "Repo" } as Entity);
  const targets = [...candidates.values()].sort((a, b) => (b.localPath?.length ?? 0) - (a.localPath?.length ?? 0));
  const subscriptionDeclarations: { id: string; environment: string; source: string }[] = [];
  for (const repo of repos) {
    if (repo.node.kind !== "terragrunt") continue; // Terraform module examples are not environment inventories.
    for (const file of repo.files) {
      const envValues = file.data.filter((d) => d.key === "env" || d.key === "environment" && environments.has(d.value));
      const direct = envValues.filter((d) => d.key === "env");
      const selected = direct.length ? direct : envValues;
      const names = [...new Set(selected.map((d) => d.value))];
      if (names.length === 1) {
        const declaration = evidence(selected.map((d) => `${file.path}:${d.line} (explicit ${d.key}=${d.value})`));
        const environment = env(names[0]!, declaration, "repos");
        if (repo.node.kind === "terragrunt") addEdge({ action: "upsert_edge", from: repo.node.id, to: environment, edge_type: "TARGETS",
          description: "Configuration explicitly targets this environment; not proof of live deployment.", source: declaration }, ["repos"]);
        const subs = file.data.filter((d) => d.key === "subscription_id" && uuid.test(d.value));
        if (new Set(subs.map((d) => d.value.toLowerCase())).size === 1) subscriptionDeclarations.push({ id: subs[0]!.value.toLowerCase(), environment,
          source: evidence([...subs.map((d) => `${file.path}:${d.line} (subscription_id)`), declaration]) });
      } else if (names.length > 1) issue("repos", `Ambiguous environment declarations: ${file.path}`, true);
      if (repo.node.kind !== "terragrunt") continue;
      if (file.uncertainSources) {
        result.protectedEdgesFrom.add(repo.node.id!);
        issue("repos", `Dynamic or unsupported source; preserving owned edges from this repo: ${file.path}`);
      }
      for (const source of file.data.filter((d) => d.key === "source")) {
        const identity = gitIdentity(source.value);
        const local = source.value.startsWith(".") || isAbsolute(source.value) ? resolve(dirname(file.path), source.value.split("//")[0]!) : undefined;
        let target: Entity | undefined;
        if (identity) {
          const matches = targets.filter((n) => {
            const url = gitIdentity(n.gitlabUrl ?? ""); return url && (identity === url || identity.startsWith(url + "/"));
          });
          const longest = Math.max(0, ...matches.map((n) => gitIdentity(n.gitlabUrl!)!.length));
          const exact = matches.filter((n) => gitIdentity(n.gitlabUrl!)!.length === longest);
          // Multiple origins can mean separate checkouts/branches. Prefer the canonical path,
          // never arbitrarily pick a feature checkout merely because its path is longer.
          const canonical = exact.filter((n) => n.localPath?.endsWith("/" + gitIdentity(n.gitlabUrl!)!.split("/").slice(1).join("/")));
          target = canonical.length === 1 ? canonical[0] : exact.length === 1 ? exact[0] : undefined;
        } else if (local) {
          target = targets.find((n) => n.localPath && within(local, n.localPath));
        }
        if (!target || target.kind !== "terraform-module") {
          result.protectedEdgesFrom.add(repo.node.id!);
          issue("repos", `Unresolved module reference; preserving owned edges from this repo: ${file.path}:${source.line}`); continue;
        }
        addEdge({ action: "upsert_edge", from: repo.node.id, to: target.id, edge_type: "CALLS", description: "Verified static Terragrunt source reference (including local checkouts); not proof of deployment.",
          source: `${file.path}:${source.line}` }, ["repos"]);
      }
    }
  }
  const contextFiles = new Set(config.kubeconfigFiles ?? []);
  for (const file of (process.env.KUBECONFIG ?? "").split(delimiter).filter(Boolean)) contextFiles.add(resolve(file));
  for (const directory of config.kubeconfigDirectories) {
    try { for (const file of await readdir(directory, { withFileTypes: true })) if (file.isFile() && (file.name === "config" || /\.ya?ml$/.test(file.name))) contextFiles.add(join(directory, file.name)); }
    catch { issue("contexts", `Kubeconfig directory unavailable: ${directory}`, true); }
  }
  if (!contextFiles.size && !config.kubeconfigDirectories.length) result.complete.contexts = false;
  const contexts = new Map<string, { cluster: string; sources: string[]; ambiguous?: boolean }>();
  for (const file of [...contextFiles].sort()) {
    try {
      const output = await run("kubectl", ["--kubeconfig", file, "config", "view", "-o", 'jsonpath={range .contexts[*]}{.name}{"\\t"}{.context.cluster}{"\\n"}{end}']);
      for (const line of output.trim().split("\n").filter(Boolean)) {
        const [name, cluster] = line.split("\t");
        if (!name || !cluster) throw new Error("Malformed context metadata");
        const prior = contexts.get(name);
        contexts.set(name, { cluster, sources: [...(prior?.sources ?? []), `${file}:contexts[name=${name}]`], ambiguous: prior?.ambiguous || !!prior && prior.cluster !== cluster });
      }
    } catch { issue("contexts", `Context metadata unavailable: ${file}`, true); }
  }
  for (const [name, context] of contexts) {
    const existing = snapshot.nodes.filter((n) => n.entity_type === "K8sContext" &&
      (n.name === name || context.sources.some((source) => n.source.includes(source))));
    if (context.ambiguous || existing.length > 1) { issue("contexts", `Ambiguous context name: ${name}`, true); continue; }
    const id = existing[0]?.id ?? `k8s-context:${name}`;
    addNode({ action: "upsert_entity", id, entity_type: "K8sContext", name, description: `Configured Kubernetes context referencing cluster entry ${context.cluster}; reachability is not verified. No credentials are recorded.`, source: evidence(context.sources) }, ["contexts"]);
    for (const nameEnv of config.contextEnvironments[name] ?? []) {
      const source = `${configPath}:contextEnvironments[${name}] (explicit operator-approved mapping)`;
      addEdge({ action: "upsert_edge", from: id, to: env(nameEnv, source, "contexts"), edge_type: "IN_ENVIRONMENT", description: "Explicit operator-approved context/environment association; not proof of live deployment.", source: evidence([...context.sources, source]) }, ["contexts"]);
    }
  }
  const subscriptions = new Map<string, { name: string; source: string }>();
  if (config.azureSubscriptions) {
    try {
      const records: unknown = JSON.parse(await run("az", ["account", "list", "--query", "[].{id:id,name:name,state:state}", "--output", "json"]));
      if (!Array.isArray(records)) throw new Error("Malformed account metadata");
      for (const record of records) {
        if (!uuid.test(record.id ?? "") || typeof record.name !== "string") throw new Error("Malformed subscription metadata");
        if (record.state === "Enabled") subscriptions.set(record.id.toLowerCase(), { name: record.name, source: "az account list (cached id/name/state metadata only; Enabled)" });
      }
    } catch { issue("subscriptions", "Azure account metadata unavailable; no subscription pruning", true); }
  }
  for (const [sid, subscription] of subscriptions) addNode({ action: "upsert_entity", id: `azure-subscription:${sid}`, entity_type: "AzureSubscription", name: subscription.name,
    description: `Azure subscription UUID ${sid}, present in the Enabled account cache; not proof of live deployment.`, source: subscription.source }, ["subscriptions"]);
  for (const declaration of subscriptionDeclarations) {
    const id = `azure-subscription:${declaration.id}`;
    const cached = subscriptions.get(declaration.id);
    const existing = snapshot.nodes.find((n) => n.id === id);
    addNode({ action: "upsert_entity", id, entity_type: "AzureSubscription", name: cached?.name ?? existing?.name ?? declaration.id,
      description: `Azure subscription UUID ${declaration.id}, explicitly referenced in configuration; not proof of live deployment.`, source: declaration.source }, ["repos", ...(cached ? ["subscriptions" as const] : [])]);
    addEdge({ action: "upsert_edge", from: id, to: declaration.environment, edge_type: "IN_ENVIRONMENT", description: "Subscription ID and environment are explicitly declared together in configuration; not proof of live deployment.", source: declaration.source }, ["repos"]);
  }
  return result;
}
