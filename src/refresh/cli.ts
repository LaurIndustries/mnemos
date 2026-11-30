import { mkdir, readFile, rename, rm, open } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import lockfile from "proper-lockfile";
import { getDataRoot as getAgentDir } from "../paths.js";
import { mnemosEnv } from "../env.js";
import { SharedGraphStore } from "../shared-store.js";
import { collectInventory, command, edgeKey, type RefreshConfig } from "./inventory.js";
import { applyPlan, buildPlan, emptyManifest, type Manifest, type Operation } from "./refresh.js";

export async function atomicJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try { await file.writeFile(JSON.stringify(value, null, 2)); await file.sync(); }
  finally { await file.close(); }
  try { await rename(temporary, path); } finally { await rm(temporary, { force: true }); }
}
async function optionalJson(path: string): Promise<any> {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
const expand = (path: string, base: string) => path.startsWith("~/") ? join(homedir(), path.slice(2)) : isAbsolute(path) ? path : resolve(base, path);
export function validateConfig(value: unknown, path: string): RefreshConfig {
  const config = value as RefreshConfig;
  const paths = (values: unknown, field: string) => {
    if (!Array.isArray(values) || values.some((v) => typeof v !== "string" || !v)) throw new Error(`Config ${field} must be a string array`);
    return values.map((v) => expand(v, dirname(path)));
  };
  if (!config || typeof config !== "object" || typeof config.azureSubscriptions !== "boolean" ||
      !config.contextEnvironments || typeof config.contextEnvironments !== "object" || Array.isArray(config.contextEnvironments)) throw new Error("Invalid refresh config");
  for (const [name, environments] of Object.entries(config.contextEnvironments)) {
    if (!name || !Array.isArray(environments) || environments.some((v) => typeof v !== "string" || !v || v.length > 512)) throw new Error("contextEnvironments must map context names to environment-name arrays");
  }
  if (config.repoKinds && (typeof config.repoKinds !== "object" || Array.isArray(config.repoKinds) || Object.values(config.repoKinds).some((v) => !["generic", "terragrunt", "terraform-module"].includes(v)))) throw new Error("Invalid repoKinds override");
  return { ...config, repoRoots: paths(config.repoRoots, "repoRoots"), kubeconfigDirectories: paths(config.kubeconfigDirectories, "kubeconfigDirectories"),
    kubeconfigFiles: paths(config.kubeconfigFiles ?? [], "kubeconfigFiles") };
}

export async function main(argv: string[]) {
  const values: Record<string, string> = {};
  let apply = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/refresh.mjs [--apply|--dry-run] [--config FILE] [--db FILE] [--state FILE] [--report-dir DIR]\nDefault: dry-run. Scans local metadata only; no fetch, checkout, deployment, kubeconfig changes, or login.\nPrunes only unedited script-created facts. Existing/manual facts and relationships are protected."); return;
    }
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") apply = false;
    else if (["--config", "--db", "--state", "--report-dir"].includes(arg) && argv[i + 1] && !argv[i + 1]!.startsWith("--")) values[arg] = argv[++i]!;
    else throw new Error(`Unknown or incomplete option: ${arg}`);
  }
  process.umask(0o077);
  const configPath = expand(values["--config"] ?? join(getAgentDir(), "knowledge-graph", "refresh.config.json"), process.cwd());
  const config = validateConfig(JSON.parse(await readFile(configPath, "utf8")), configPath);
  const database = expand(values["--db"] ?? mnemosEnv("DB") ?? join(getAgentDir(), "knowledge-graph", "graph.lbug"), process.cwd());
  const statePath = expand(values["--state"] ?? `${database}.refresh-state.json`, process.cwd());
  const pendingPath = `${statePath}.pending.json`;
  const reports = expand(values["--report-dir"] ?? join(dirname(statePath), "refresh-reports"), process.cwd());
  await mkdir(dirname(statePath), { recursive: true, mode: 0o700 });
  // No competing refresh jobs. Model tools remain available; CAS protects concurrent edits atomically.
  const release = await lockfile.lock(statePath, { realpath: false, stale: 60_000, update: 10_000, retries: 0 });
  const graph = new SharedGraphStore(database);
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort); process.once("SIGTERM", abort);
  const reportPath = join(reports, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.json`);
  let report: Record<string, unknown> = { mode: apply ? "apply" : "dry-run", database, config: configPath, report: reportPath };
  try {
    const before = await graph.snapshot();
    if (before.truncated) throw new Error("Graph snapshot is truncated; refusing any refresh or pruning");
    let manifest: Manifest = await optionalJson(statePath) ?? emptyManifest(before.database);
    if (manifest.version !== 1 || manifest.database !== before.database || !manifest.nodes || !manifest.edges) throw new Error("Invalid or wrong-database ownership manifest");
    const pending: Operation | undefined = await optionalJson(pendingPath);
    if (pending) {
      // Outcome of a previous interrupted request may be unknown. Never adopt its result or retry blindly.
      if (pending.input.action.endsWith("entity")) delete manifest.nodes[pending.input.id!];
      else delete manifest.edges[edgeKey(pending.input.from!, pending.input.edge_type!, pending.input.to!)];
      report.recovery = "Released ownership of the previous uncertain operation; any surviving fact is protected as manual";
      if (apply) { await atomicJson(statePath, manifest); await rm(pendingPath, { force: true }); }
    }
    const inventory = await collectInventory(config, before, configPath, async (name, args) => {
      controller.signal.throwIfAborted(); const value = await command(name, args); controller.signal.throwIfAborted(); return value;
    });
    const plan = buildPlan(before, inventory, manifest);
    report = { ...report, completeSources: inventory.complete, issues: plan.issues,
      discoveredNodes: inventory.nodes.size, discoveredRelationships: inventory.edges.size,
      plannedUpserts: plan.operations.filter((o) => o.input.action.startsWith("upsert")).length,
      plannedPrunes: plan.operations.filter((o) => o.input.action.startsWith("delete")).length,
      operations: plan.operations, missingUnmanagedNodes: plan.missingUnmanagedNodes, missingUnmanagedEdges: plan.missingUnmanagedEdges,
      before: { nodes: before.totalNodes, edges: before.totalEdges } };
    await atomicJson(reportPath, report);
    if (apply) {
      const backup = `${reportPath}.before.json`;
      await atomicJson(backup, before); // Logical snapshot; not a substitute for a physical DB backup.
      const result = await applyPlan(graph, plan, async (state, op) => {
        if (op) await atomicJson(pendingPath, op);
        await atomicJson(statePath, state);
        if (!op) await rm(pendingPath, { force: true });
      }, controller.signal);
      const after = await graph.snapshot();
      report = { ...report, backup, ...result, ownedNodes: Object.keys(plan.manifest.nodes).length, ownedEdges: Object.keys(plan.manifest.edges).length,
        after: { nodes: after.totalNodes, edges: after.totalEdges } };
      if (result.conflicts.length) process.exitCode = 2;
    }
    const enabled = { repos: config.repoRoots.length > 0, contexts: config.kubeconfigDirectories.length > 0 || !!config.kubeconfigFiles?.length || !!process.env.KUBECONFIG, subscriptions: config.azureSubscriptions };
    if (Object.entries(inventory.complete).some(([domain, complete]) => enabled[domain as keyof typeof enabled] && !complete)) process.exitCode = 2;
    await atomicJson(reportPath, report);
    console.log(JSON.stringify({ mode: report.mode, plannedUpserts: report.plannedUpserts, plannedPrunes: report.plannedPrunes,
      applied: report.applied ?? 0, conflicts: (report.conflicts as unknown[] | undefined)?.length ?? 0,
      completeSources: inventory.complete, issues: plan.issues.length, report: reportPath }, null, 2));
  } catch (error) {
    report.error = error instanceof Error ? error.message : "Refresh failed";
    await atomicJson(reportPath, report);
    console.error(`Refresh failed. Report: ${reportPath}`);
    throw error;
  } finally {
    process.removeListener("SIGINT", abort); process.removeListener("SIGTERM", abort);
    await graph.close(); await release();
  }
}
