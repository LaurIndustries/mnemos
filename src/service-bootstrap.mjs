// Runtime dependency, independent of Pi's loader and development-only tsx.
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const startup = new AbortController();
try {
  if (process.send) {
    // No storage work until the parent grants permission. From then on,
    // cancellation is cooperative so native schema setup can finish safely.
    await new Promise(resolve => {
      process.on("message", message => {
        if (message?.startup === "open") resolve();
        if (message?.startup === "cancel") startup.abort();
      });
      process.send({ startup: "booted" });
    });
  }
  const { runService } = await jiti.import("./service.ts");
  await runService(process.argv[2], process.argv[3], startup.signal);
} catch (error) {
  process.send?.({ error: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
