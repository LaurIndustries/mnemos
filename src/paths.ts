import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { mnemosEnv } from "./env.js";
/** Same compatibility default in every host; no Pi runtime import. */
export function getDataRoot() { return resolve(process.env.PI_CODING_AGENT_DIR?.replace(/^~/, homedir()) ?? join(homedir(), ".pi", "agent")); }
export function databasePath(cwd: string) {
  const configured = mnemosEnv("DB");
  if (configured === "") throw new Error("MNEMOS_DB cannot be empty");
  return configured !== undefined ? resolve(cwd, configured) : join(getDataRoot(), "knowledge-graph", "graph.lbug");
}

/** Resolve the same database aliases during read-only configuration and service startup. */
export function canonicalDatabasePath(path: string): string {
  path = resolve(path);
  try { return realpathSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  let symlink = false;
  try { symlink = lstatSync(path).isSymbolicLink(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (symlink) throw new Error(`Database path is a dangling symlink: ${path}`);
  try { return join(realpathSync(dirname(path)), basename(path)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return path;
    throw error;
  }
}

export const adjacentOntologyPath = (database: string) => `${database}.ontology.yaml`;
