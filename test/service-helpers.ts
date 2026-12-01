import { setTimeout as delay } from "node:timers/promises";
import { readEndpoint } from "../src/service-protocol.js";
import { startOwner } from "../src/service-control.js";

export const startTestService = (path: string, ontologyPath?: string) =>
  startOwner(path, new AbortController().signal, { ontologyPath });

/** Test cleanup only: sessions never send a shared-service shutdown request. */
export async function stopService(path: string) {
  const endpoint = await readEndpoint(path);
  if (!endpoint) return;
  try { process.kill(endpoint.pid, "SIGTERM"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  for (let i = 0; i < 200; i++) {
    if (!await readEndpoint(path)) return;
    await delay(25);
  }
  throw new Error("Service did not shut down");
}
