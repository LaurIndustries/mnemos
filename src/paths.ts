import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
/** Same compatibility default in every host; no Pi runtime import. */
export function getDataRoot() { return resolve(process.env.PI_CODING_AGENT_DIR?.replace(/^~/, homedir()) ?? join(homedir(), ".pi", "agent")); }
export function databasePath(cwd: string) {
  const configured = process.env.PI_KNOWLEDGE_GRAPH_DB;
  return configured ? isAbsolute(configured) ? configured : resolve(cwd, configured) : join(getDataRoot(), "knowledge-graph", "graph.lbug");
}
