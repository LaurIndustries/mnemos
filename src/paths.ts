import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { mnemosEnv } from "./env.js";
/** Same compatibility default in every host; no Pi runtime import. */
export function getDataRoot() { return resolve(process.env.PI_CODING_AGENT_DIR?.replace(/^~/, homedir()) ?? join(homedir(), ".pi", "agent")); }
export function databasePath(cwd: string) {
  const configured = mnemosEnv("DB");
  if (configured === "") throw new Error("MNEMOS_DB cannot be empty");
  return configured !== undefined ? resolve(cwd, configured) : join(getDataRoot(), "knowledge-graph", "graph.lbug");
}
